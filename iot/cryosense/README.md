# CryoSense (TC1004B — Group 503, Team 3)

Team project: a cold-chain monitor for a shipping box. Five NodeMCU (ESP8266) nodes each watch one thing and publish JSON over MQTT, a subscriber stores everything in MySQL, and a local dashboard shows the live state, history and alerts.

| Folder | What it is |
| --- | --- |
| [`node-5/`](node-5) | Arduino sketch for node 5 (load presence). |
| [`backend/`](backend) | Node.js MQTT subscriber, live dashboard, node simulator, tests and the MySQL schema. |

The sketches for nodes 1 to 4 are not in this folder. Column names, topics and most comments are in Spanish, as submitted.

---

## The five nodes

| Node | Watches | Fields it publishes |
| --- | --- | --- |
| 1 | Temperature, humidity and a fan | `temperatura_c`, `humedad`, `setpoint_c`, `ventilador` |
| 2 | Interior temperature | `temperatura_c` |
| 3 | Knocks (accelerometer) | `ax`, `ay`, `az`, `golpe`, `bateria_v` |
| 4 | Lid and light, plus photos | `tapa_abierta`, `pir`, `lux` |
| 5 | Whether the load is in the box | `distancia_cm`, `carga_presente`, `pir` |

```
5 NodeMCU --MQTT--> broker.hivemq.com --> subscriber.js --> MySQL --> dashboard.js (http://localhost:8080)
```

Topics are `<prefix>/nodo<N>/telemetria` (JSON), `/evento` (JSON, when something happens) and `/estado` (retained: `en_linea` or `fuera_de_linea`). The default prefix is `cryosense/eq3g503/caja01`; change it with `MQTT_BASE_TOPIC`.

---

## node-5 — load presence

- An HC-SR04 ultrasonic sensor measures the distance every 0.5 s (median of three readings). The load counts as present when it is closer than 20 cm, and the state only flips after two consecutive readings that disagree with it, so one noisy reading does not toggle it.
- An HC-SR501 PIR publishes a `pir_deteccion` event when it detects someone. The sketch also publishes `carga_presente` / `carga_ausente` events when the state changes, and telemetry every 5 s.
- RGB LED: green when the load is present, red when it is not, blue for 1 s when the PIR fires.
- It publishes `en_linea` as a retained message and registers an MQTT Last Will, so the broker announces `fuera_de_linea` if the node drops.
- At boot it asks the course's "whoAmI" API for its device name, using its MAC address, and falls back to `nodo5` if the API does not answer. If Wi-Fi fails it keeps running locally.

Wiring: HC-SR04 `TRIG` → `D5`, `ECHO` → `D6`; PIR `OUT` → `D7`. The LED pins are defined at the top of the sketch.

Setup:

1. Install the ESP8266 board package and the `ESP8266WiFi`, `ESP8266HTTPClient`, `PubSubClient` and `ArduinoJson` (v7) libraries.
2. Copy `secrets.h.example` to `secrets.h` and fill in the Wi-Fi name and password, the whoAmI URL and its API key. `secrets.h` is git-ignored.
3. Set `ANODO_COMUN` in `N5_CryoSense.ino` for your LED (`false` for a common-cathode LED) and upload.

---

## backend

```bash
cd backend
npm install
cp .env.example .env            # set DB_USER / DB_PASSWORD; .env is git-ignored
mysql -u root -p < schema.sql   # or run schema.sql in MySQL Workbench
npm start                       # subscriber: saves what the nodes publish
npm run dashboard               # http://localhost:8080
```

- `npm run todo` starts both and restarts either one if it dies.
- `npm run simulador` publishes fake data for the five nodes, so you can try everything without hardware. If real nodes are on, use another topic prefix (for example `MQTT_BASE_TOPIC=cryosense/pruebas/caja01` in `.env`) so the data does not mix.
- `npm test` runs `prueba.js` (message parsing and the SQL the subscriber issues) and `prueba_dashboard.js` (alert rules and HTTP responses) against a fake database. It needs neither MySQL nor internet.
- `verificar.sql` shows the latest rows of each table.
- If the `telemetria` table comes from an older version of the schema, the subscriber adds the missing columns when it starts.

The dashboard serves `/api/estado` (last reading of each node, alerts), `/api/historial?nodo=&campo=&minutos=` (series for the charts) and `/api/bd` (row counts and latest rows). If `FOTOS_URL` and `FOTOS_TOKEN` are set in `.env`, it also proxies the latest photo from node 4's photo server; the token stays on the server and never reaches the browser.

| Alert | Level | When |
| --- | --- | --- |
| Node without connection | warning | state is `fuera_de_linea`, or no telemetry for more than `SIN_DATOS_S` (20 s) |
| Temperature too hot / too cold | critical | `temperatura_c` outside `TEMP_MIN`–`TEMP_MAX` (defaults 19.5–25.5 °C) |
| Knock detected | critical | `golpe = 1` |
| Lid open | warning | `tapa_abierta = 1` |
| No load in the box | warning | `carga_presente = 0` |

---

## Limits

- The MQTT broker is the public HiveMQ one and is unauthenticated: anyone who knows the topic prefix can read or publish to it. Don't send anything sensitive.
- The dashboard has no login. It listens only on `127.0.0.1`.
- Node 5 calls the whoAmI API over HTTPS with certificate validation turned off (`setInsecure()`), which is fine for a lab exercise and not for production.
- No credentials are committed: Wi-Fi and API settings live in `secrets.h` and database settings in `.env`, both git-ignored.
