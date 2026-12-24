import network
import time
import socket
import json

ap = network.WLAN(network.AP_IF)
ap.active(True)
ap.config(essid="ESP-32", password="ESP32_RSSI", authmode=3)
print("ESP-32 AP has started, IP:", ap.ifconfig()[0])

sta = network.WLAN(network.STA_IF)
sta.active(True)

server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.bind(('0.0.0.0', 5000))
server.listen(2)
print("TCP server listening on port 5000")

scan = 0
while True:
    conn, addr = server.accept()
    print("Laptop connected from:", addr)
    try:
        while True:
            networks = sta.scan()
            timestamp = time.ticks_ms()
            data = "eduroam not found"
            # strongest first, so the break below picks the best eduroam router
            for net in sorted(networks, key=lambda n: n[3], reverse=True):
                ssid = net[0].decode()
                bssid = ':'.join("%02X" % b for b in net[1])
                channel = net[2]
                rssi = net[3]
                if ssid == "eduroam":
                    data = "{} , {}, {} , {}".format(timestamp, ssid, bssid, rssi)
                    break
            info = [scan, data]
            json_text = json.dumps(info)
            conn.sendall((json_text + '\n').encode())
            print(info)
            scan += 1
            time.sleep(0.5)
    except Exception as e:
        print("Client disconnected:", e)
    finally:
        conn.close()
