"""
ESP32 MicroPython -> Firebase Realtime Database Enterprise RSSI Logger
----------------------------------------------------------------------
1. Connects to your phone's hotspot for internet + NTP wall-clock time.
2. Scans nearby university enterprise Wi-Fi ("eduroam") every SCAN_INTERVAL_SEC
   and selects the STRONGEST Access Point (BSSID + Channel + RSSI).
3. Pushes live reading over HTTPS to Firebase:
   - PUT  /esp32_live.json        (so rssi.html on your iPhone reads it live over HTTPS!)
   - POST /baseline_readings.json (permanent time-of-day database log)
4. Also writes a backup row to rssi_log.csv on the ESP32 flash memory.
"""

import network
import time
import json
import urequests

# ===== CONFIGURATION =====
HOTSPOT_SSID = "YOUR_PHONE_HOTSPOT"
HOTSPOT_PASS = "YOUR_HOTSPOT_PASSWORD"
TARGET_SSID = "eduroam"

# Paste your Firebase Realtime Database URL (NO trailing slash)
FIREBASE_DB_URL = "https://YOUR-PROJECT-default-rtdb.firebaseio.com"

UTC_OFFSET_SEC = 18000     # PKT = UTC+5 (5 * 3600 = 18000)
SCAN_INTERVAL_SEC = 5      # Scan every 5 seconds
LOG_TO_FLASH_CSV = True
# =========================


def connect_wifi():
    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    if not sta.isconnected():
        print("Connecting to hotspot:", HOTSPOT_SSID)
        sta.connect(HOTSPOT_SSID, HOTSPOT_PASS)
        while not sta.isconnected():
            time.sleep(0.5)
    print("Connected! IP:", sta.ifconfig()[0])
    return sta


def sync_ntp():
    try:
        import ntptime
        ntptime.settime()
        print("NTP wall-clock synced!")
    except Exception as e:
        print("NTP sync warning:", e)


def get_timestamp_and_slot():
    t = time.localtime(time.time() + UTC_OFFSET_SEC)
    if t[0] < 2024:
        return "uptime_{}ms".format(time.ticks_ms()), "Unknown"
    iso = "{:04d}-{:02d}-{:02d}T{:02d}:{:02d}:{:02d}+05:00".format(
        t[0], t[1], t[2], t[3], t[4], t[5]
    )
    h = t[3]
    if 5 <= h < 12:
        slot = "Morning"
    elif 12 <= h < 17:
        slot = "Afternoon"
    elif 17 <= h < 21:
        slot = "Evening"
    else:
        slot = "Night"
    return iso, slot


def append_csv(rec):
    if not LOG_TO_FLASH_CSV:
        return
    try:
        with open("rssi_log.csv", "a") as f:
            f.write("{},{},{},{},{},{}\n".format(
                rec["timestamp"], rec["time_slot"], rec["ssid"],
                rec["bssid"], rec["channel"], rec["rssi"]
            ))
    except Exception as e:
        print("CSV write error:", e)


def push_to_firebase(rec):
    if "YOUR-PROJECT" in FIREBASE_DB_URL:
        print("Skipped Firebase upload (paste FIREBASE_DB_URL first)")
        return
    base = FIREBASE_DB_URL.rstrip("/")
    try:
        # 1. Update live reading for rssi.html on your iPhone
        r1 = urequests.put(base + "/esp32_live.json", data=json.dumps(rec))
        r1.close()
        # 2. Append to permanent time-of-day log
        r2 = urequests.post(base + "/baseline_readings.json", data=json.dumps(rec))
        r2.close()
        print("Uploaded to Firebase:", rec["rssi"], "dBm @", rec["timestamp"])
    except Exception as e:
        print("Firebase upload error:", e)


def scan_best_ap(sta):
    networks = sta.scan()
    ts, slot = get_timestamp_and_slot()
    best = None
    ap_count = 0

    for net in networks:
        try:
            ssid = net[0].decode("utf-8")
        except UnicodeError:
            continue
        if ssid == TARGET_SSID:
            ap_count += 1
            rssi = net[3]
            if best is None or rssi > best["rssi"]:
                best = {
                    "timestamp": ts,
                    "epoch": time.time() + 946684800,  # MicroPython epoch (2000) -> Unix epoch (1970)
                    "time_slot": slot,
                    "ssid": ssid,
                    "bssid": ":".join("%02X" % b for b in net[1]),
                    "channel": net[2],
                    "rssi": rssi,
                    "ap_count": ap_count,
                    "cell_x": 0,
                    "cell_y": 0,
                    "source": "esp32"
                }

    if best:
        best["ap_count"] = ap_count
    return best


sta = connect_wifi()
sync_ntp()

while True:
    try:
        reading = scan_best_ap(sta)
        if reading:
            print(reading)
            append_csv(reading)
            push_to_firebase(reading)
        else:
            print(TARGET_SSID, "not found in scan")
    except Exception as e:
        print("Loop error:", e)
    time.sleep(SCAN_INTERVAL_SEC)
