window.CAMPUS_CONFIG = {
  TARGET_SSID: "eduroam",
  DATABASE_URL: "https://YOUR-PROJECT-default-rtdb.firebaseio.com",   // <-- paste yours
  GOOGLE_MAPS_API_KEY: "AIzaSyAGy7boRw8ccLval2CKZB5TsSbAdH7oMKg"
};
window.CampusDB = (function () {
  const MIN_PHONES = 5, WINDOW_MS = 3600000;   // set MIN_PHONES to 1 while testing
  const NOW = { ".sv": "timestamp" };          // Firebase fills in server time (ms)
  async function db(path, method = "GET", body) {
    const url = CAMPUS_CONFIG.DATABASE_URL.replace(/\/$/, "") + "/" + path + ".json";
    const res = await fetch(url, { method, cache: "no-store", body: body && JSON.stringify(body) });
    if (!res.ok) throw new Error(`Firebase error ${res.status}`);
    return res.json();
  }
  const list = async p => Object.values(await db(p) || {});
  const readings = async () => (await Promise.all([list("baseline"), list("survey")])).flat();
  const mean = a => a.reduce((t, v) => t + v, 0) / a.length;
  const median = a => { a.sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  const clamp = v => Math.min(Math.max(v, 0), 1);

  // Heat map built in the browser from real readings only
  async function getMap() {
    const [rows, scans] = await Promise.all([readings(), list("scans")]);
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
        const gps = phones.filter(s => s.lat != null);
        cells.push({ cell_id: `${x}_${y}`, cell_x: x, cell_y: y, baseline_rssi: +base.toFixed(1), live_rssi: +(base + adj).toFixed(1),
          pending_phones: phones.length, required_phones: MIN_PHONES,
          lat: gps.length ? mean(gps.map(s => s.lat)) : null, lng: gps.length ? mean(gps.map(s => s.lng)) : null });
      }
    return { cells, aps };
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
    getDeviceId, scanNetwork, getMap,
    isConfigured: () => !CAMPUS_CONFIG.DATABASE_URL.includes("YOUR-PROJECT"),
    registerUser: async () => {},
    getTimeSlot: (d = new Date()) => { const h = d.getHours(); return h >= 5 && h < 12 ? "Morning" : h >= 12 && h < 17 ? "Afternoon" : h >= 17 && h < 21 ? "Evening" : "Night"; },
    submitScan: s => db(`scans/${s.cell_x}_${s.cell_y}_${s.device_id}`, "PUT", { ...s, epoch: NOW }),
    async getLatestEsp32Reading() { const r = await db("latest"); return r && { ...r, epoch: r.epoch / 1000 }; },
    saveBaselineReading: e => db("survey", "POST", { ...e, epoch: NOW, source: "survey" }),
    getAllBaselineReadings: readings,
    loadGoogleMaps(cb) {
      const key = window.CAMPUS_CONFIG.GOOGLE_MAPS_API_KEY;
      if (!key) return false;
      const s = document.createElement("script");
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=${cb}`;
      document.head.appendChild(s); return true;
    }
  };
})();

// ---- Location: a spot clicked on the map overrides the browser's estimate ----
(function () {
  const KEY = "campus_manual_loc", MAX_ACC = 50;   // metres; rougher fixes are shown but never saved
  const subs = [];
  let gps = null, error = "waiting...", manual = null;
  try { manual = JSON.parse(sessionStorage.getItem(KEY)); } catch (e) {}

  function current() {
    const p = manual || gps;
    const good = !!p && (!!manual || gps.acc <= MAX_ACC);
    return {
      pos: p ? { lat: p.lat, lng: p.lng } : null,   // what to show
      lat: good ? p.lat : null, lng: good ? p.lng : null,   // what to save
      text: manual ? "Location: set by you on the map"
        : !gps ? `Location: ${error}`
        : `Location: ±${Math.round(gps.acc)}m` + (good ? "" : " (too rough to save - click the map)")
    };
  }
  const notify = () => subs.forEach(f => f(current()));
  function setManual(p) {
    manual = p;
    try { p ? sessionStorage.setItem(KEY, JSON.stringify(p)) : sessionStorage.removeItem(KEY); } catch (e) {}
    notify();
  }

  if ("geolocation" in navigator) {
    navigator.geolocation.watchPosition(
      p => { gps = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }; notify(); },
      e => { error = e.message; notify(); },
      { enableHighAccuracy: true, maximumAge: 0 });
  } else error = "not supported";

  Object.assign(window.CampusDB, {
    location: current,
    onLocation(f) { subs.push(f); f(current()); },
    attachLocation(map, marker) {
      const btn = document.createElement("button");
      btn.style.cssText = "margin:12px 12px calc(150px + env(safe-area-inset-bottom,0px));padding:12px;border:0;border-radius:8px;background:#fff;color:#000;font-weight:600;cursor:pointer";
      btn.onclick = () => { setManual(null); if (gps) map.panTo({ lat: gps.lat, lng: gps.lng }); };
      map.controls[google.maps.ControlPosition.BOTTOM_CENTER].push(btn);
      map.addListener("click", e => setManual({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
      let centred = !!(manual || gps);
      this.onLocation(l => {
        btn.textContent = manual ? "Use automatic location" : "Click the map to set your location";
        if (!l.pos) return;
        marker.setPosition(l.pos);
        if (!centred) { map.panTo(l.pos); centred = true; }
      });
    }
  });
})();
