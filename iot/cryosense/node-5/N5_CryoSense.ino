// CryoSense - Nodo 5 (Presencia de carga)
// Equipo 3 - Implementación de Internet de las Cosas (Gpo 503)
// Sebastián Noriega Olavarrieta
//
// Sensores: HC-SR04 (distancia a la carga) y PIR HC-SR501 (presencia)
// Actuador: LED RGB (estado de la carga)
// Flujo: sensores -> NodeMCU -> Wi-Fi -> MQTT -> backend -> SQL
//
// Librerías: ESP8266WiFi, ESP8266HTTPClient, PubSubClient, ArduinoJson (v7)
//
// Conexiones:
//   HC-SR04: VCC -> 3V3, GND -> GND, TRIG -> D5, ECHO -> D6
//   PIR HC-SR501: VCC -> Vin (5V), GND -> GND, OUT -> D7
//   LED RGB (catodo comun): R -> D0 (con resistencia de 330 ohm), G -> D2, B -> D1, pata larga -> GND

#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

// ======================= CONFIGURACIÓN =======================
#define MI_ID 5
#define ANODO_COMUN false         // false = LED de cátodo común (HIGH enciende)

// Wi-Fi, URL de la API whoAmI y API key viven en secrets.h (no se sube a git).
// Copia secrets.h.example como secrets.h y pon tus datos.
#include "secrets.h"

// Broker MQTT. Se usa el público de HiveMQ, igual que en la actividad de clase.
const char* MQTT_SERVER = "broker.hivemq.com";
const char* BASE_TOPIC  = "cryosense/eq3g503/caja01";   // prefijo propio del equipo

// Si la distancia es menor a esto, se considera que la carga está dentro de la caja
const float UMBRAL_CARGA_CM = 20.0;
// =============================================================

// Pines
#define PIN_LED_R D2
#define PIN_LED_G D0
#define PIN_LED_B D1
#define PIN_TRIG  D5
#define PIN_ECHO  D6
#define PIN_PIR   D7

// Tiempos
const unsigned long INTERVALO_MEDICION   = 500;    // medir cada 0.5 s
const unsigned long INTERVALO_TELEMETRIA = 5000;   // publicar cada 5 s
const unsigned long INTERVALO_REINTENTO  = 5000;   // reintento de MQTT cada 5 s

WiFiClient espClient;
PubSubClient mqtt(espClient);

String nombreDispositivo = "";
String nombreEquipo = "";

char topicTelemetria[64];
char topicEvento[64];
char topicEstado[64];

float distanciaCm = -1;
bool sensorOk = false;
bool cargaPresente = false;
bool pirAnterior = false;
int cambiosSeguidos = 0;

unsigned long ultimaMedicion = 0;
unsigned long ultimaTelemetria = 0;
unsigned long ultimoIntentoMqtt = 0;
unsigned long azulHasta = 0;

// ---------- LED RGB ----------
void setColor(bool r, bool g, bool b) {
  int on  = ANODO_COMUN ? LOW  : HIGH;
  int off = ANODO_COMUN ? HIGH : LOW;
  digitalWrite(PIN_LED_R, r ? on : off);
  digitalWrite(PIN_LED_G, g ? on : off);
  digitalWrite(PIN_LED_B, b ? on : off);
}

// Verde = carga presente, Rojo = carga ausente,
// Amarillo = el sensor no responde, Azul (1 s) = el PIR detectó a alguien
void actualizarLED(unsigned long ahora) {
  if (ahora < azulHasta) {
    setColor(false, false, true);
  } else if (!sensorOk) {
    setColor(false, false, false);
  } else if (cargaPresente) {
    setColor(false, true, false);
  } else {
    setColor(true, false, false);
  }
}

// ---------- Wi-Fi ----------
void conectarWifi() {
  Serial.println();
  Serial.print("macAddress: ");
  Serial.println(WiFi.macAddress());
  Serial.print("Conectando WiFi --> ");
  Serial.println(WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  // Espera máximo 20 s. Si no conecta, el nodo sigue con control local del LED.
  unsigned long inicio = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - inicio < 20000) {
    delay(500);
    Serial.print(".");
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("WiFi conectado!");
    Serial.print("IP address: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("Sin WiFi, se sigue en modo local.");
  }
}

// ---------- API whoAmI: pide el nombre del NodeMCU según su MAC ----------
void solicitarNombreNodeMCU() {
  nombreDispositivo = "nodo5";   // valor por si la API no responde
  if (WiFi.status() != WL_CONNECTED) return;

  BearSSL::WiFiClientSecure httpClient;
  httpClient.setInsecure();               // sin validar certificado (solo para la práctica)
  httpClient.setBufferSizes(1024, 1024);  // ahorra memoria con HTTPS
  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  char url[192];
  snprintf(url, sizeof(url), "%s?mac_address=%s", SERVER_URL, WiFi.macAddress().c_str());
  Serial.println(url);

  http.setTimeout(4000);
  http.begin(httpClient, url);
  http.addHeader("x-api-key", API_KEY);
  int codigo = http.GET();

  if (codigo == 200) {
    String respuesta = http.getString();
    JsonDocument doc;
    DeserializationError error = deserializeJson(doc, respuesta);
    if (!error && doc.is<JsonArray>() && doc.size() > 0) {
      nombreDispositivo = doc[0]["nombre_dispositivo"].as<String>();
      nombreEquipo = doc[0]["nombre_equipo"].as<String>();
      Serial.printf("Nombre de este NodeMCU: %s\n", nombreDispositivo.c_str());
      Serial.printf("Equipo de este NodeMCU: %s\n", nombreEquipo.c_str());
    } else {
      Serial.println("Respuesta de la API sin datos o con error de JSON.");
    }
  } else if (codigo == 404) {
    // El API real responde "Ningún dispositivo con esa dirección MAC." si la MAC no está registrada.
    // Cualquier otro texto (p. ej. "Cannot GET /api/whoami") significa que la URL apunta a otro servidor.
    String cuerpo = http.getString();
    if (cuerpo.indexOf("Ningún dispositivo") >= 0) {
      Serial.println("Este dispositivo no está registrado en la base de datos del sistema IoT");
    } else {
      Serial.println("404: la URL del API no tiene la ruta /api/whoami (revisa SERVER_URL)");
    }
  } else {
    Serial.printf("La API falló con código HTTP: %d\n", codigo);
  }
  http.end();
}

// ---------- HC-SR04 ----------
float leerDistanciaUnaVez() {
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long duracion = pulseIn(PIN_ECHO, HIGH, 30000UL);   // máx ~5 m
  if (duracion == 0) return -1;                                // sin eco
  return duracion * 0.0343f / 2.0f;
}

// Toma 3 lecturas y regresa la de en medio, para filtrar picos
float medirDistanciaCm() {
  float a = leerDistanciaUnaVez(); delay(10);
  float b = leerDistanciaUnaVez(); delay(10);
  float c = leerDistanciaUnaVez();
  if (a > b) { float t = a; a = b; b = t; }
  if (b > c) { float t = b; b = c; c = t; }
  if (a > b) { float t = a; a = b; b = t; }
  return b;
}

// ---------- MQTT ----------
void publicar(const char* topic, const char* json, bool retener) {
  if (!mqtt.connected()) return;
  mqtt.publish(topic, json, retener);
}

void publicarEvento(const char* tipo) {
  char json[160];
  snprintf(json, sizeof(json),
           "{\"nodo\":%d,\"tipo\":\"%s\",\"distancia_cm\":%.1f}",
           MI_ID, tipo, distanciaCm);
  Serial.print("EVENTO -> ");
  Serial.println(json);
  publicar(topicEvento, json, false);
}

void publicarTelemetria(bool pir) {
  char json[200];
  snprintf(json, sizeof(json),
           "{\"nodo\":%d,\"nombre\":\"%.24s\",\"distancia_cm\":%.1f,\"carga_presente\":%s,\"pir\":%s}",
           MI_ID, nombreDispositivo.c_str(), distanciaCm,
           cargaPresente ? "true" : "false", pir ? "true" : "false");
  Serial.print("TELEMETRIA -> ");
  Serial.println(json);
  publicar(topicTelemetria, json, false);
}

void mantenerMqtt(unsigned long ahora) {
  if (WiFi.status() != WL_CONNECTED) return;

  if (mqtt.connected()) {
    mqtt.loop();
    return;
  }

  if (ultimoIntentoMqtt != 0 && ahora - ultimoIntentoMqtt < INTERVALO_REINTENTO) return;
  ultimoIntentoMqtt = ahora;

  Serial.print("Intentando conexion MQTT ...");
  String clientId = "cryosense-nodo5";
  char willMsg[64];
  snprintf(willMsg, sizeof(willMsg), "{\"nodo\":%d,\"estado\":\"fuera_de_linea\"}", MI_ID);

  // Last Will: si el nodo se cae, el broker avisa que está fuera de línea
  if (mqtt.connect(clientId.c_str(), topicEstado, 0, true, willMsg)) {
    Serial.println(" conectado al broker MQTT!");
    char enLinea[64];
    snprintf(enLinea, sizeof(enLinea), "{\"nodo\":%d,\"estado\":\"en_linea\"}", MI_ID);
    publicar(topicEstado, enLinea, true);
  } else {
    Serial.print(" error, rc=");
    Serial.println(mqtt.state());
  }
}

// ---------- Setup / Loop ----------
void setup() {
  Serial.begin(115200);

  pinMode(PIN_LED_R, OUTPUT);
  pinMode(PIN_LED_G, OUTPUT);
  pinMode(PIN_LED_B, OUTPUT);
  pinMode(PIN_TRIG, OUTPUT);
  pinMode(PIN_ECHO, INPUT);
  pinMode(PIN_PIR, INPUT);

  // Prueba del LED: rojo, verde, azul
  Serial.println();
  Serial.println("Prueba de LED: rojo, verde, azul");
  setColor(true, false, false);  delay(500);
  setColor(false, true, false);  delay(500);
  setColor(false, false, true);  delay(500);
  setColor(false, false, false);

  snprintf(topicTelemetria, sizeof(topicTelemetria), "%s/nodo%d/telemetria", BASE_TOPIC, MI_ID);
  snprintf(topicEvento, sizeof(topicEvento), "%s/nodo%d/evento", BASE_TOPIC, MI_ID);
  snprintf(topicEstado, sizeof(topicEstado), "%s/nodo%d/estado", BASE_TOPIC, MI_ID);

  conectarWifi();
  randomSeed(micros());
  solicitarNombreNodeMCU();
  mqtt.setServer(MQTT_SERVER, 1883);
}

void loop() {
  unsigned long ahora = millis();
  mantenerMqtt(ahora);

  // PIR: evento en cuanto detecta a alguien
  bool pir = (digitalRead(PIN_PIR) == HIGH);
  if (pir && !pirAnterior) {
    azulHasta = ahora + 1000;
    publicarEvento("pir_deteccion");
  }
  pirAnterior = pir;

  // Ultrasónico: se necesitan 2 lecturas seguidas distintas para cambiar el estado
    if (ahora - ultimaMedicion >= INTERVALO_MEDICION) {
    ultimaMedicion = ahora;
    distanciaCm = medirDistanciaCm();

    // Sin eco = nada enfrente = no hay carga
    sensorOk = true;
    bool hayCarga = (distanciaCm > 0 && distanciaCm < UMBRAL_CARGA_CM);

    if (hayCarga != cargaPresente) {
      cambiosSeguidos++;
      if (cambiosSeguidos >= 2) {
        cargaPresente = hayCarga;
        cambiosSeguidos = 0;
        publicarEvento(cargaPresente ? "carga_presente" : "carga_ausente");
      }
    } else {
      cambiosSeguidos = 0;
    }
    Serial.printf("Distancia: %.1f cm | Carga: %s | PIR: %s\n",
                  distanciaCm, cargaPresente ? "PRESENTE" : "AUSENTE", pir ? "si" : "no");
   }

   // Telemetría periódica
  if (ahora - ultimaTelemetria >= INTERVALO_TELEMETRIA) {
    ultimaTelemetria = ahora;
    publicarTelemetria(pir);

    char enLinea[64];
    snprintf(enLinea, sizeof(enLinea), "{\"nodo\":%d,\"estado\":\"en_linea\"}", MI_ID);
    publicar(topicEstado, enLinea, true);
  }

  actualizarLED(ahora);
}
