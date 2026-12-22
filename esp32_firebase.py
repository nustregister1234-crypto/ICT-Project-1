"""ESP32 MicroPython: scans eduroam and sends readings to Firebase."""

import network
import time
import json
import urequests

# ===== CONFIGURATION =====
HOTSPOT_SSID = "YOUR_PHONE_HOTSPOT"
HOTSPOT_PASS = "YOUR_HOTSPOT_PASSWORD"
TARGET_SSID = "eduroam"

DB_URL = "https://YOUR-PROJECT-default-rtdb.firebaseio.com"   # no trailing slash
# Only if the ESP32 stays in one place: its coordinates from Google Maps.
# Leave as None if you carry it and tap "Measure signal here" on the phone.
LAT, LNG = None, None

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


def scan_aps(sta):
    ts, slot = get_timestamp_and_slot()
    return [{"time_slot": slot, "ssid": TARGET_SSID, "bssid": ":".join("%02X" % b for b in n[1]),
             "timestamp": ts, "channel": n[2], "rssi": n[3], "lat": LAT, "lng": LNG}
            for n in sta.scan() if n[0] == TARGET_SSID.encode()]


totals = {}   # running average per AP for this grid square (resets on restart)


def upload(readings):
    stamp = {".sv": "timestamp"}
    best = max(readings, key=lambda r: r["rssi"])
    update = {"latest": dict(best, epoch=stamp, source="esp32")}
    for r in (readings if LAT is not None else []):
        t = totals.setdefault(r["bssid"], [0, 0])
        t[0] += r["rssi"]
        t[1] += 1
        key = "baseline/{}_{}_{}".format(r["bssid"], int(LAT * 10000), int(LNG * 10000))
        update[key] = dict(r, rssi=round(t[0] / t[1], 1), epoch=stamp, source="esp32")
    res = urequests.patch(DB_URL + "/.json", data=json.dumps(update))
    print("Sent", len(readings), "APs, status", res.status_code)
    res.close()


sta = connect_wifi()
sync_ntp()

while True:
    try:
        readings = scan_aps(sta)
        for rec in readings:
            append_csv(rec)
        if readings:
            upload(readings)
        else:
            print(TARGET_SSID, "not found")
    except Exception as e:
        print("Loop error:", e)
    time.sleep(SCAN_INTERVAL_SEC)
