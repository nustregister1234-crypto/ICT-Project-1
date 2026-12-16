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

import time
import json

try:
    import network
except ImportError:
    network = None

try:
    import urequests
except ImportError:
    urequests = None

# ===== CONFIGURATION =====
HOTSPOT_SSID = "YOUR_PHONE_HOTSPOT"
HOTSPOT_PASS = "YOUR_HOTSPOT_PASSWORD"
TARGET_SSID = "eduroam"

# Paste your Firebase Realtime Database URL (NO trailing slash)
FIREBASE_DB_URL = "https://YOUR-PROJECT-default-rtdb.firebaseio.com"

UTC_OFFSET_SEC = 18000     # PKT = UTC+5 (5 * 3600 = 18000)
SCAN_INTERVAL_SEC = 5      # Scan every 5 seconds
LOG_TO_FLASH_CSV = True
WIFI_TIMEOUT_SEC = 30
MICROPYTHON_UNIX_EPOCH_OFFSET = 946684800
NTP_RETRY_COUNT = 3
NTP_RETRY_DELAY_SEC = 2
NTP_HOSTS = (
    "pool.ntp.org",
    "time.google.com",
    "time.cloudflare.com",
)
# =========================


def connect_wifi():
    if network is None:
        print("Wi-Fi unavailable: run this script on MicroPython ESP32")
        return None
    if not hasattr(network, "WLAN"):
        print("Wi-Fi unavailable: desktop 'network' module has no WLAN")
        return None

    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    if not sta.isconnected():
        print("Connecting to hotspot:", HOTSPOT_SSID)
        sta.connect(HOTSPOT_SSID, HOTSPOT_PASS)
        started = time.ticks_ms()
        while not sta.isconnected():
            if time.ticks_diff(time.ticks_ms(), started) >= WIFI_TIMEOUT_SEC * 1000:
                print("Wi-Fi connection timed out")
                return None
            time.sleep(0.5)
    print("Connected! IP:", sta.ifconfig()[0])
    return sta


def sync_ntp():
    try:
        import ntptime  # type: ignore[reportMissingImports]
    except ImportError as e:
        print("NTP sync warning: ntptime module unavailable:", e)
        return False

    for host in NTP_HOSTS:
        try:
            ntptime.host = host
        except Exception:
            pass

        for attempt in range(1, NTP_RETRY_COUNT + 1):
            try:
                ntptime.settime()
                print("NTP wall-clock synced via", host)
                return True
            except Exception as e:
                print("NTP sync warning:", host, "attempt", attempt, "failed:", e)
                if attempt < NTP_RETRY_COUNT:
                    time.sleep(NTP_RETRY_DELAY_SEC)

    print("NTP sync failed: the script will keep the current wall-clock time")
    return False


def get_timestamp_and_slot():
    raw_now = time.time()
    t = time.localtime(raw_now + UTC_OFFSET_SEC)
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


def unix_epoch_seconds(raw_now=None):
    now = time.time() if raw_now is None else raw_now
    # ESP32 MicroPython commonly uses the 2000 epoch; CPython and newer
    # MicroPython builds use the Unix 1970 epoch.
    if now < MICROPYTHON_UNIX_EPOCH_OFFSET:
        return now + MICROPYTHON_UNIX_EPOCH_OFFSET
    return now


def push_to_firebase(rec):
    if "YOUR-PROJECT" in FIREBASE_DB_URL:
        print("Skipped Firebase upload (paste FIREBASE_DB_URL first)")
        return
    if urequests is None:
        print("Firebase upload unavailable: urequests is not installed")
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
    unix_now = unix_epoch_seconds()
    best = None
    ap_count = 0

    for net in networks:
        try:
            ssid = net[0].decode("utf-8") if isinstance(net[0], bytes) else str(net[0])
        except (UnicodeError, AttributeError):
            continue
        if ssid == TARGET_SSID:
            ap_count += 1
            rssi = net[3]
            if best is None or rssi > best["rssi"]:
                bssid = net[1]
                if isinstance(bssid, str):
                    bssid_text = bssid
                else:
                    bssid_text = ":".join("%02X" % b for b in bssid)
                best = {
                    "timestamp": ts,
                    "epoch": unix_now,
                    "time_slot": slot,
                    "ssid": ssid,
                    "bssid": bssid_text,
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


def main():
    sta = connect_wifi()
    if sta is None:
        return

    sync_ntp()

    while True:
        try:
            if not sta.isconnected():
                print("Wi-Fi disconnected; reconnecting")
                sta = connect_wifi()
                if sta is None:
                    time.sleep(SCAN_INTERVAL_SEC)
                    continue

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


if __name__ == "__main__":
    main()
