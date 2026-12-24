"""Run on the laptop: reads the ESP32 and uploads each reading to Firebase."""
import json, socket, time, urllib.request

ESP32 = ("192.168.4.1", 5000)   # the ESP32 on its own "ESP-32" Wi-Fi
DB_URL = "https://ict-project-3d0dc-default-rtdb.firebaseio.com"

while True:
    try:
        with socket.create_connection(ESP32, timeout=20) as s, s.makefile() as lines:
            print("Connected to ESP32")
            for line in lines:
                number, text = json.loads(line)
                parts = [p.strip() for p in text.split(",")]
                if len(parts) != 4:
                    print("ESP32:", text)
                    continue
                _, ssid, bssid, rssi = parts
                data = {"ssid": ssid, "bssid": bssid, "rssi": int(rssi), "epoch": {".sv": "timestamp"}}
                req = urllib.request.Request(DB_URL + "/latest.json", data=json.dumps(data).encode(), method="PUT")
                urllib.request.urlopen(req, timeout=10).close()
                print(f"Uploaded #{number}: {rssi} dBm")
    except (OSError, ValueError) as e:
        print("Retrying. Check the ESP-32 Wi-Fi and the internet:", e)
    time.sleep(3)
