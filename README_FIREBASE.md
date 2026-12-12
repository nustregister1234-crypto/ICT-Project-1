# Campus Wi-Fi Scanner (24/7 Serverless Firebase + GitHub Pages)

## Files Included
- `firebase_config.js` — Paste your Firebase Database URL & Google Maps API key here (one place!). Contains the 5-phone / 1-hour Quorum Consensus engine.
- `index.html` — Student login & Wi-Fi Scanner landing page (auto-loaded by GitHub Pages).
- `login.html` — Redirects to `index.html`.
- `compass_grid.html` — Live crowdsourced heatmap, Best Wi-Fi guidance arrow, continuous mobile ping, 5-phone quorum tester, and Google Maps view.
- `rssi.html` — Baseline RSSI measurement (ESP32 via Firebase HTTPS, Phone Ping, or Simulated), Google Maps pins, and CSV export.
- `esp32_firebase.py` — MicroPython script for ESP32 (hotspot + NTP time + Firebase HTTPS upload + flash CSV backup).

## 5-Minute 24/7 Free Deployment

### Step 1: Create Firebase Realtime Database (2 mins)
1. Go to https://console.firebase.google.com and click **Add project**.
2. In the left menu, go to **Build → Realtime Database → Create Database**.
3. Choose **Start in test mode** and click **Enable**.
4. Copy the database URL at the top (looks like `https://your-project-default-rtdb.firebaseio.com`).

### Step 2: Paste Your URL
1. Open `firebase_config.js` and replace `YOUR_FIREBASE_DATABASE_URL` with your Firebase URL.
2. *(Optional)* Replace `YOUR_GOOGLE_MAPS_API_KEY` with your Google Maps JavaScript API key.
3. When you get your ESP32, paste the same Firebase URL + your phone hotspot credentials into `esp32_firebase.py`.

### Step 3: Publish 24/7 Free on GitHub Pages (3 mins)
1. Create a new public repository on https://github.com (e.g., `campus-wifi-scanner`).
2. Upload `index.html`, `login.html`, `compass_grid.html`, `rssi.html`, and `firebase_config.js`.
3. Go to **Settings → Pages → Build and deployment → Branch: `main` / `(root)` → Save**.
4. Wait ~1 minute and open `https://<your-username>.github.io/campus-wifi-scanner/`.
   - Runs **24/7 for free**, never sleeps, and has **automatic HTTPS** so live iPhone GPS works everywhere on campus!
