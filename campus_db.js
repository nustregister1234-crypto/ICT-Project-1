window.CAMPUS_CONFIG = {
  TARGET_SSID: "eduroam",
  DATABASE_URL: "https://ict-project-3d0dc-default-rtdb.firebaseio.com",
  GOOGLE_MAPS_API_KEY: "AIzaSyAGy7boRw8ccLval2CKZB5TsSbAdH7oMKg"
};
window.CampusDB = (function () {
  const MIN_PHONES = 5, WINDOW_MS = 3600000;   // phones needed in a square before they adjust it
  const NOW = { ".sv": "timestamp" };          // Firebase fills in its time (ms)
  async function db(path, method = "GET", body) {
    const url = CAMPUS_CONFIG.DATABASE_URL + "/" + path + ".json";
    const res = await fetch(url, { method, cache: "no-store", body: body && JSON.stringify(body) });
    if (!res.ok) throw new Error(`Firebase error ${res.status}`);
    return res.json();
  }
  const list = async p => Object.values(await db(p) || {});
  const readings = async () => (await Promise.all([list("baseline"), list("survey")])).flat();
  const mean = a => a.reduce((t, v) => t + v, 0) / a.length;
  const median = a => { a.sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  const clamp = v => Math.min(Math.max(v, 0), 1);

  // Squares of CELL_M metres, worked out from real GPS positions
  const CELL_M = 10, LAT0 = 33.6425, LNG0 = 72.9903;   // NUST H-12
  const M_LAT = 110900, M_LNG = 111320 * Math.cos(LAT0 * Math.PI / 180);
  const toCell = (lat, lng) => ({ cell_x: Math.round((lng - LNG0) * M_LNG / CELL_M), cell_y: Math.round((lat - LAT0) * M_LAT / CELL_M) });
  const fromCell = (x, y) => ({ lat: LAT0 + y * CELL_M / M_LAT, lng: LNG0 + x * CELL_M / M_LNG });

  // Heat map built in the browser from real readings only
  async function getMap() {
    const [all_, scans] = await Promise.all([readings(), list("scans")]);
    const rows = all_.filter(r => r.lat != null && r.lng != null).map(r => ({ ...r, ...toCell(r.lat, r.lng) }));
    const groups = {};
    for (const r of rows) (groups[`${r.bssid}|${r.cell_x}|${r.cell_y}`] ||= []).push(r);
    const pts = Object.values(groups).map(g => ({ bssid: g[0].bssid, x: g[0].cell_x, y: g[0].cell_y, r: mean(g.map(p => p.rssi)) }));
    if (!pts.length) return { cells: [], aps: [] };
    const best = new Map(), byAp = {};
    for (const p of pts) {
      const k = `${p.x}_${p.y}`;
      if (!best.has(k) || p.r > best.get(k).r) best.set(k, p);
      (byAp[p.bssid] ||= []).push(p);
    }
    const aps = Object.entries(byAp).map(([bssid, ps]) => {   // weighted toward strongest readings
      const top = ps.sort((a, b) => b.r - a.r).slice(0, 6), w = top.map(p => 10 ** (p.r / 10));
      const sum = w.reduce((t, v) => t + v, 0);
      return { bssid, x: top.reduce((t, p, i) => t + w[i] * p.x, 0) / sum, y: top.reduce((t, p, i) => t + w[i] * p.y, 0) / sum };
    });
    const all = [...best.values()], xs = all.map(p => p.x), ys = all.map(p => p.y), cells = [];
    for (let x = Math.min(...xs); x <= Math.max(...xs); x++)
      for (let y = Math.min(...ys); y <= Math.max(...ys); y++) {
        const near = all.map(p => ({ r: p.r, d: Math.hypot(x - p.x, y - p.y) })).filter(p => p.d <= 2.5);
        if (!near.length) continue;
        const w = near.map(p => 1 / (0.2 + p.d * p.d));
        const base = near.reduce((t, p, i) => t + w[i] * p.r, 0) / w.reduce((t, v) => t + v, 0);
        const phones = scans.filter(s => s.cell_x === x && s.cell_y === y && s.epoch > Date.now() - WINDOW_MS);
        let adj = 0;
        if (phones.length >= MIN_PHONES)   // at most +/-8 dB
          adj = (median(phones.map(s => 0.5 * clamp((300 - s.ping) / 280) + 0.5 * clamp(s.mbps / 20))) - 0.5) * 16;
        cells.push({ cell_id: `${x}_${y}`, cell_x: x, cell_y: y, baseline_rssi: +base.toFixed(1), live_rssi: +(base + adj).toFixed(1),
          pending_phones: phones.length, required_phones: MIN_PHONES,
          ...fromCell(x, y) });
      }
    return { cells, aps: aps.map(a => ({ ...a, ...fromCell(a.x, a.y) })) };
  }
  function getDeviceId() {
    let id = localStorage.getItem("campus_device_id");
    if (!id) localStorage.setItem("campus_device_id", id = "phone_" + Math.random().toString(36).slice(2, 10));
    return id;
  }
  // Real measurements only: a failed request throws instead of inventing a value
  async function scanNetwork() {
    const times = [];
    for (let i = 0; i < 3; i++) { const t = performance.now(); await fetch("ping.txt?" + Date.now(), { cache: "no-store" }); times.push(performance.now() - t); }
    const t0 = performance.now();
    const res = await fetch("blob.bin?" + Date.now(), { cache: "no-store" });
    if (!res.ok) throw new Error("Speed test failed");
    const bytes = (await res.arrayBuffer()).byteLength;
    return { ping: Math.round(times.sort((a, b) => a - b)[1]), mbps: +(bytes * 8 / (performance.now() - t0) / 1000).toFixed(2) };
  }
  return {
    getDeviceId, scanNetwork, getMap, toCell, fromCell,
    registerUser: async () => {},
    getTimeSlot: (d = new Date()) => { const h = d.getHours(); return h >= 5 && h < 12 ? "Morning" : h >= 12 && h < 17 ? "Afternoon" : h >= 17 && h < 21 ? "Evening" : "Night"; },
    submitScan: s => db(`scans/${s.cell_x}_${s.cell_y}_${s.device_id}`, "PUT", { ...s, epoch: NOW }),
    async getLatestEsp32Reading() { const r = await db("latest"); return r && { ...r, epoch: r.epoch / 1000 }; },
    saveBaselineReading: e => db("survey", "POST", { ...e, epoch: NOW, source: "survey" }),
    getAllBaselineReadings: readings,
    loadGoogleMaps(cb, onFail) {
      window.gm_authFailure = () => onFail("Google rejected the Maps API key.");
      const s = document.createElement("script");
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(CAMPUS_CONFIG.GOOGLE_MAPS_API_KEY)}&callback=${cb}`;
      s.onerror = () => onFail("Google Maps did not load. Check your internet.");
      document.head.appendChild(s);
    }
  };
})();

// ---- Location: only the phone's own GPS moves the pointer ----
(function () {
  const MAX_ACC = 50;   // metres; rougher fixes are shown but never saved
  const subs = [];
  let state = { pos: null, lat: null, lng: null, text: "Finding your location..." };
  const set = s => { state = s; subs.forEach(f => f(state)); };
  let manual = false, lastGps = null;   // tapping the map overrides GPS
  const gps = s => { lastGps = s; if (!manual) set(s); };
  if ("geolocation" in navigator) navigator.geolocation.watchPosition(
    p => {
      const { latitude: lat, longitude: lng, accuracy } = p.coords, good = accuracy <= MAX_ACC;
      gps({ pos: { lat, lng }, acc: accuracy, lat: good ? lat : null, lng: good ? lng : null,
        text: `Location accurate to ${Math.round(accuracy)} m` + (good ? "" : " (too rough: tap the map)") });
    },
    e => gps({ pos: null, lat: null, lng: null, text: "GPS unavailable: tap the map where you are" }),
    { enableHighAccuracy: true, maximumAge: 0 });
  else set({ ...state, text: "No location support: tap the map" });

  Object.assign(window.CampusDB, {
    location: () => state,
    onLocation(f) { subs.push(f); f(state); },
    startMap(ready, onFail) {
      window.initMap = () => {
        const map = new google.maps.Map(document.getElementById("map"), {
          center: state.pos || { lat: 33.6425, lng: 72.9903 }, zoom: 19, mapTypeId: "roadmap",
          disableDefaultUI: true, gestureHandling: "greedy", clickableIcons: false });
        const dot = new google.maps.Marker({ map, zIndex: 999, visible: false, icon: {
          path: google.maps.SymbolPath.CIRCLE, scale: 9, fillColor: "#29b6f6", fillOpacity: 1, strokeColor: "#fff", strokeWeight: 3 } });
        let follow = true;
        map.addListener("dragstart", () => follow = false);
        const recentre = () => { manual = false; follow = true; if (lastGps) set(lastGps); if (state.pos) map.panTo(state.pos); };
        map.addListener("click", e => {
          const lat = e.latLng.lat(), lng = e.latLng.lng();
          manual = true; follow = false;
          set({ pos: { lat, lng }, lat, lng, text: "Position set by tapping the map" });
        });
        this.onLocation(l => {
          dot.setVisible(!!l.pos);
          if (!l.pos) return;
          dot.setPosition(l.pos);
          if (follow) map.panTo(l.pos);
        });
        ready(map, recentre);
      };
      this.loadGoogleMaps("initMap", onFail);
    }
  });
})();
