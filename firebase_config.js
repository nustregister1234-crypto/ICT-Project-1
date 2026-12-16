/**
 * Campus Wi-Fi Scanner — Serverless Firebase Configuration & Quorum Engine
 * =========================================================================
 * STEP 1: Paste your Firebase Realtime Database URL below (NO trailing slash).
 *   Example: "https://campus-wifi-12345-default-rtdb.firebaseio.com"
 *
 * STEP 2 (Optional): Paste your Google Maps JavaScript API key below.
 *   Leave empty "" to use the Compass Grid only (or add later).
 */
window.CAMPUS_CONFIG = {
  FIREBASE_DB_URL: "https://ict-project-3d0dc-default-rtdb.firebaseio.com",
  GOOGLE_MAPS_API_KEY: "YOUR_GOOGLE_MAPS_API_KEY",
  TARGET_SSID: "eduroam",

  // 5-Separate-Phones within 1-Hour Quorum Rules
  MIN_UNIQUE_PHONES: 5,
  WINDOW_SECONDS: 3600,       // 1 hour
  CHANGE_THRESHOLD_DBM: 5.0,  // Minimum dBm change required to self-update
  DECAY_SECONDS: 7200,        // Revert live override back to baseline after 2 hours
  PING_INTERVAL_SEC: 10,      // How often each phone samples latency and votes

  // ---- Phone data collection (fill these in) ----
  // Public IP prefixes of the campus network. Open https://api.ipify.org while on
  // eduroam and copy the start of the address, e.g. ["103.31.", "111.68.97."].
  // Leave empty to skip the check (phones on mobile data will then NOT be filtered).
  CAMPUS_IP_PREFIXES: ['111.68.99.'],
  REQUIRE_CAMPUS_NETWORK: true,
  // Real-world position of grid cell (0,0): stand at your chosen origin and read
  // GPS (e.g. from Google Maps). x grows east, y grows north.
  ORIGIN_LAT: 33.6422551,
  ORIGIN_LNG: 72.9923782,
  CELL_METERS: 10,            // Real-world size of one grid cell
  GPS_MAX_ACCURACY_M: 25,     // Ignore GPS fixes worse than this (indoors they often are)
  MAX_GRID_CELLS: 80          // Ignore votes this far from the origin (cells)
};

window.CampusDB = (function () {
  const cfg = window.CAMPUS_CONFIG;

  function isConfigured() {
    return (
      typeof cfg.FIREBASE_DB_URL === "string" &&
      cfg.FIREBASE_DB_URL.startsWith("https://") &&
      !cfg.FIREBASE_DB_URL.includes("YOUR_FIREBASE")
    );
  }

  function baseUrl() {
    return cfg.FIREBASE_DB_URL.replace(/\/+$/, "");
  }

  async function fbReq(path, method = "GET", body = null) {
    const opts = { method, headers: {} };
    if (body !== null) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl()}/${path}.json`, opts);
    if (!res.ok) throw new Error(`Firebase ${method} ${path} failed (${res.status})`);
    return await res.json();
  }

  // Local fallback store (used only before user pastes their Firebase URL)
  function loadLocal() {
    return JSON.parse(localStorage.getItem("campus_fb_local_fallback") || '{"heatmap":{},"baseline_readings":{},"users":{}}');
  }
  function saveLocal(db) {
    localStorage.setItem("campus_fb_local_fallback", JSON.stringify(db));
  }

  function getTimeSlot(date = new Date()) {
    const h = date.getHours();
    if (h >= 5 && h < 12) return "Morning";
    if (h >= 12 && h < 17) return "Afternoon";
    if (h >= 17 && h < 21) return "Evening";
    return "Night";
  }

  function makeCellId(cx, cy) {
    return `cell_${Math.round(cx)}_${Math.round(cy)}`;
  }

  function median(nums) {
    const sorted = [...nums].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function getDeviceId() {
    let id = localStorage.getItem("campus_device_id");
    if (!id) {
      id = "phone_" + Math.random().toString(36).slice(2, 10);
      localStorage.setItem("campus_device_id", id);
    }
    return id;
  }

  async function registerUser(username, deviceId) {
    const payload = { username, device_id: deviceId, last_seen: Date.now() / 1000 };
    if (isConfigured()) {
      await fbReq(`users/${encodeURIComponent(deviceId)}`, "PUT", payload);
    } else {
      const db = loadLocal();
      db.users[deviceId] = payload;
      saveLocal(db);
    }
    return payload;
  }

  // Measure real network latency from the phone's browser by timing small HTTPS
  // requests to Firebase (or the local page in preview mode).
  async function measureBrowserPing() {
    const pingTarget = isConfigured()
      ? `${baseUrl()}/ping.json?t=`
      : `./index.html?t=`;
    const timeOne = async (tag) => {
      const t0 = performance.now();
      try {
        await fetch(pingTarget + Date.now() + "_" + tag, { cache: "no-store" });
        return performance.now() - t0;
      } catch (e) {
        return null;
      }
    };
    await timeOne("warm");                     // first request pays the TLS handshake: discard
    const samples = [];
    let lost = 0;
    const N = 5;
    for (let i = 0; i < N; i++) {
      const r = await timeOne(i);
      r === null ? lost++ : samples.push(r);
    }
    if (!samples.length) return { offline: true, pingMs: null, lossPct: 100, score: null };
    samples.sort((a, b) => a - b);
    const medianMs = Math.round(samples[Math.floor(samples.length / 2)]);
    // Convert RTT (ms) to dBm-equivalent quality score (-44 best to -92 worst)
    const score = Math.max(-92, Math.min(-44, Math.round(-44 - medianMs * 0.16)));
    return { offline: false, pingMs: medianMs, lossPct: Math.round((lost / N) * 100), score };
  }

  // Is this phone on the campus network (and not on mobile data)?
  let _netCache = null;
  async function checkCampusNetwork(force = false) {
    if (!cfg.REQUIRE_CAMPUS_NETWORK) return { ok: true, reason: "network check disabled" };
    if (_netCache && !force && Date.now() - _netCache.at < 60000) return _netCache.result;
    let result;
    const conn = navigator.connection;
    if (conn && conn.type === "cellular") {
      result = { ok: false, reason: "Mobile data detected: join eduroam" };
    } else if (!cfg.CAMPUS_IP_PREFIXES.length) {
      result = { ok: true, unchecked: true, reason: "network unverified (set CAMPUS_IP_PREFIXES)" };
    } else {
      try {
        const res = await fetch("https://api.ipify.org?format=json", { cache: "no-store" });
        const { ip } = await res.json();
        const ok = cfg.CAMPUS_IP_PREFIXES.some(p => String(ip).startsWith(p));
        result = { ok, ip, reason: ok ? "campus network" : `Not on campus Wi-Fi (${ip})` };
      } catch (e) {
        result = { ok: false, reason: "Could not verify network" };
      }
    }
    _netCache = { at: Date.now(), result };
    return result;
  }

  // GPS -> shared grid coordinates (cell units; x = east, y = north).
  // Returns null until ORIGIN_LAT / ORIGIN_LNG are configured.
  function gpsToGrid(lat, lng) {
    if (cfg.ORIGIN_LAT == null || cfg.ORIGIN_LNG == null) return null;
    const M_PER_DEG = 111320;
    const north = (lat - cfg.ORIGIN_LAT) * M_PER_DEG;
    const east = (lng - cfg.ORIGIN_LNG) * M_PER_DEG * Math.cos(cfg.ORIGIN_LAT * Math.PI / 180);
    return { x: east / cfg.CELL_METERS, y: north / cfg.CELL_METERS };
  }

  // Fetch latest reading pushed by ESP32 to Firebase (/esp32_live.json)
  async function getLatestEsp32Reading() {
    if (!isConfigured()) return null;
    try {
      const data = await fbReq("esp32_live", "GET");
      if (data && typeof data.rssi === "number" && data.rssi !== -999) {
        return data;
      }
    } catch (e) {
      console.warn("Could not read esp32_live from Firebase:", e);
    }
    return null;
  }

  // Save official baseline measurement (from rssi.html / ESP32)
  async function saveBaselineReading(entry) {
    const nowSec = Date.now() / 1000;
    const cx = Math.round(entry.cell_x || 0);
    const cy = Math.round(entry.cell_y || 0);
    const cellId = makeCellId(cx, cy);
    const record = {
      timestamp: entry.timestamp || new Date().toISOString(),
      epoch: nowSec,
      time_slot: entry.time_slot || getTimeSlot(),
      ssid: entry.ssid || cfg.TARGET_SSID,
      bssid: entry.bssid || "unknown",
      channel: entry.channel || 0,
      rssi: Number(entry.rssi),
      ping_ms: entry.ping_ms ?? null,
      lat: entry.lat ?? null,
      lng: entry.lng ?? null,
      cell_x: cx,
      cell_y: cy,
      source: entry.source || "web"
    };

    if (isConfigured()) {
      await fbReq("baseline_readings", "POST", record);
      const existing = await fbReq(`heatmap/${cellId}`, "GET");
      if (!existing) {
        await fbReq(`heatmap/${cellId}`, "PUT", {
          cell_id: cellId,
          cell_x: cx,
          cell_y: cy,
          lat: record.lat,
          lng: record.lng,
          baseline_rssi: record.rssi,
          live_rssi: record.rssi,
          last_updated: nowSec,
          update_count: 0
        });
      } else {
        const newBase = Math.round(((existing.baseline_rssi + record.rssi) / 2) * 10) / 10;
        await fbReq(`heatmap/${cellId}`, "PATCH", {
          baseline_rssi: newBase,
          live_rssi: newBase,
          lat: record.lat ?? existing.lat ?? null,
          lng: record.lng ?? existing.lng ?? null,
          last_updated: nowSec
        });
      }
    } else {
      const db = loadLocal();
      const key = "r_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
      db.baseline_readings[key] = record;
      const ex = db.heatmap[cellId];
      if (!ex) {
        db.heatmap[cellId] = {
          cell_id: cellId, cell_x: cx, cell_y: cy, lat: record.lat, lng: record.lng,
          baseline_rssi: record.rssi, live_rssi: record.rssi, last_updated: nowSec, update_count: 0, pending: {}
        };
      } else {
        const newBase = Math.round(((ex.baseline_rssi + record.rssi) / 2) * 10) / 10;
        ex.baseline_rssi = newBase;
        ex.live_rssi = newBase;
        ex.lat = record.lat ?? ex.lat ?? null;
        ex.lng = record.lng ?? ex.lng ?? null;
        ex.last_updated = nowSec;
      }
      saveLocal(db);
    }
    return { ok: true, cell_id: cellId };
  }

  /**
   * 5-Phone / 1-Hour Quorum Self-Update Engine (Serverless via Firebase)
   * Updates heatmap cell IF AND ONLY IF >= 5 separate devices report within 1 hour
   * AND the median differs from current live_rssi by >= CHANGE_THRESHOLD_DBM.
   */
  async function submitCrowdReport({ cell_x, cell_y, lat, lng, device_id, score, ping_ms }) {
    const nowSec = Date.now() / 1000;
    const cx = Math.round(cell_x || 0);
    const cy = Math.round(cell_y || 0);
    const cellId = makeCellId(cx, cy);
    const safeDev = String(device_id || getDeviceId()).replace(/[.#$\[\]\/]/g, "_");
    const numScore = Number(score);

    let cell;
    if (isConfigured()) {
      cell = await fbReq(`heatmap/${cellId}`, "GET");
      if (!cell) {
        cell = {
          cell_id: cellId, cell_x: cx, cell_y: cy,
          lat: lat ?? null, lng: lng ?? null,
          baseline_rssi: numScore, live_rssi: numScore,
          last_updated: nowSec, update_count: 0, pending: {}
        };
        await fbReq(`heatmap/${cellId}`, "PUT", cell);
      }
      // Write/overwrite ONLY this phone's vote (guarantees 1 vote per unique phone)
      await fbReq(`heatmap/${cellId}/pending/${safeDev}`, "PUT", {
        score: numScore,
        ping_ms: ping_ms ?? null,
        timestamp: nowSec
      });
      // Re-fetch cell to evaluate 5-phone quorum across all devices
      cell = await fbReq(`heatmap/${cellId}`, "GET");
    } else {
      const db = loadLocal();
      if (!db.heatmap[cellId]) {
        db.heatmap[cellId] = {
          cell_id: cellId, cell_x: cx, cell_y: cy,
          lat: lat ?? null, lng: lng ?? null,
          baseline_rssi: numScore, live_rssi: numScore,
          last_updated: nowSec, update_count: 0, pending: {}
        };
      }
      if (!db.heatmap[cellId].pending) db.heatmap[cellId].pending = {};
      db.heatmap[cellId].pending[safeDev] = { score: numScore, ping_ms: ping_ms ?? null, timestamp: nowSec };
      cell = db.heatmap[cellId];
      saveLocal(db);
    }

    const pendingObj = cell.pending || {};
    const validScores = [];
    const validPings = [];
    const expiredDevs = [];

    for (const [dev, v] of Object.entries(pendingObj)) {
      if (v && (nowSec - Number(v.timestamp)) <= cfg.WINDOW_SECONDS) {
        validScores.push(Number(v.score));
        if (v.ping_ms != null) validPings.push(Number(v.ping_ms));
      } else {
        expiredDevs.push(dev);
      }
    }

    // Clean expired votes (>1 hour old)
    if (expiredDevs.length) {
      if (isConfigured()) {
        for (const dev of expiredDevs) {
          fbReq(`heatmap/${cellId}/pending/${dev}`, "DELETE").catch(() => {});
        }
      } else {
        const db = loadLocal();
        for (const dev of expiredDevs) {
          if (db.heatmap[cellId]?.pending) delete db.heatmap[cellId].pending[dev];
        }
        saveLocal(db);
      }
    }

    const stale = (nowSec - Number(cell.last_updated || 0)) > cfg.DECAY_SECONDS;
    let currentLive = stale ? Number(cell.baseline_rssi) : Number(cell.live_rssi);
    let uniquePhones = validScores.length;
    let updated = false;
    const med = validScores.length ? Math.round(median(validScores) * 10) / 10 : currentLive;

    if (uniquePhones >= cfg.MIN_UNIQUE_PHONES && Math.abs(med - currentLive) >= cfg.CHANGE_THRESHOLD_DBM) {
      currentLive = med;
      updated = true;
      uniquePhones = 0;
      const patch = {
        live_rssi: currentLive,
        live_ping_ms: validPings.length ? Math.round(median(validPings)) : null,
        last_updated: nowSec,
        update_count: (cell.update_count || 0) + 1,
        pending: null
      };
      if (lat != null && lng != null && (cell.lat == null || cell.lng == null)) {
        patch.lat = lat;
        patch.lng = lng;
      }
      if (isConfigured()) {
        await fbReq(`heatmap/${cellId}`, "PATCH", patch);
      } else {
        const db = loadLocal();
        Object.assign(db.heatmap[cellId], patch, { pending: {} });
        saveLocal(db);
      }
    }

    return {
      ok: true,
      cell_id: cellId,
      updated,
      live_rssi: currentLive,
      baseline_rssi: Number(cell.baseline_rssi),
      pending_phones: uniquePhones,
      required_phones: cfg.MIN_UNIQUE_PHONES,
      pending_median: med
    };
  }

  async function getHeatmap() {
    const nowSec = Date.now() / 1000;
    const raw = isConfigured()
      ? (await fbReq("heatmap", "GET")) || {}
      : loadLocal().heatmap || {};

    const cells = [];
    for (const [cellId, c] of Object.entries(raw)) {
      if (!c) continue;
      const pendingObj = c.pending || {};
      let pendingCount = 0;
      for (const v of Object.values(pendingObj)) {
        if (v && (nowSec - Number(v.timestamp)) <= cfg.WINDOW_SECONDS) {
          pendingCount++;
        }
      }
      const stale = (nowSec - Number(c.last_updated || 0)) > cfg.DECAY_SECONDS;
      cells.push({
        cell_id: cellId,
        cell_x: Number(c.cell_x),
        cell_y: Number(c.cell_y),
        lat: c.lat ?? null,
        lng: c.lng ?? null,
        baseline_rssi: Number(c.baseline_rssi),
        live_rssi: stale ? Number(c.baseline_rssi) : Number(c.live_rssi),
        live_ping_ms: stale ? null : (c.live_ping_ms ?? null),
        pending_phones: pendingCount,
        required_phones: cfg.MIN_UNIQUE_PHONES,
        update_count: c.update_count || 0,
        last_updated: c.last_updated || nowSec
      });
    }
    return cells;
  }

  async function seedDemoCampus(centerLat = 33.6844, centerLng = 73.0479) {
    const demoPoints = [
      [0, 0, -64, "Main Lobby"],
      [2, 2, -48, "Library AP (Strongest)"],
      [-2, 3, -55, "CS Block Corridor"],
      [3, -1, -78, "Cafeteria (Congested)"],
      [-3, -2, -84, "Basement Stairs (Weak)"],
      [1, 4, -52, "Lab 204 AP"]
    ];
    for (const [cx, cy, rssi, label] of demoPoints) {
      await saveBaselineReading({
        cell_x: cx,
        cell_y: cy,
        lat: Number((centerLat + cy * 0.00015).toFixed(6)),
        lng: Number((centerLng + cx * 0.00018).toFixed(6)),
        ssid: cfg.TARGET_SSID,
        bssid: `AA:BB:CC:00:${Math.abs(cx).toString(16).padStart(2, "0")}:${Math.abs(cy).toString(16).padStart(2, "0")}`,
        channel: 6,
        rssi,
        ping_ms: Math.max(12, Math.round((-rssi - 35) * 2.5)),
        source: `demo:${label}`
      });
    }
  }

  async function getAllBaselineReadings() {
    const raw = isConfigured()
      ? (await fbReq("baseline_readings", "GET")) || {}
      : loadLocal().baseline_readings || {};
    return Object.values(raw).filter(Boolean);
  }

  async function clearAll() {
    if (isConfigured()) {
      await fbReq("heatmap", "DELETE");
      await fbReq("baseline_readings", "DELETE");
    } else {
      localStorage.removeItem("campus_fb_local_fallback");
    }
  }

  function loadGoogleMaps(callbackName = "initMap") {
    const key = cfg.GOOGLE_MAPS_API_KEY;
    if (!key || key.includes("YOUR_GOOGLE_MAPS")) return false;
    const s = document.createElement("script");
    s.async = true;
    s.defer = true;
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=${callbackName}`;
    document.head.appendChild(s);
    return true;
  }

  return {
    isConfigured,
    getDeviceId,
    getTimeSlot,
    registerUser,
    measureBrowserPing,
    checkCampusNetwork,
    gpsToGrid,
    getLatestEsp32Reading,
    saveBaselineReading,
    submitCrowdReport,
    getHeatmap,
    seedDemoCampus,
    getAllBaselineReadings,
    clearAll,
    loadGoogleMaps
  };
})();
