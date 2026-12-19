// Simulador de los 5 nodos para probar subscriber y dashboard sin hardware.
// Publica al mismo broker y topics que los NodeMCU reales. Parar con Ctrl+C.
// Uso: node simulador.js            (usa los 5 nodos)
//      node simulador.js 1 3        (solo simula los nodos 1 y 3)
// OJO: usa un topic de pruebas distinto si los nodos reales estan prendidos:
//      MQTT_BASE_TOPIC=cryosense/pruebas/caja01 node simulador.js
require('dotenv').config();
const mqtt = require('mqtt');

const URL = process.env.MQTT_URL || 'mqtt://broker.hivemq.com:1883';
const BASE = process.env.MQTT_BASE_TOPIC || 'cryosense/eq3g503/caja01';
const nodos = process.argv.slice(2).map(Number).filter((n) => n >= 1 && n <= 5);
const activos = nodos.length ? nodos : [1, 2, 3, 4, 5];

const r = (min, max, d = 1) => +(min + Math.random() * (max - min)).toFixed(d);
let temp = 5;
const generar = {
  1: () => { temp += r(-0.3, 0.3, 2); return { nodo: 1, temperatura_c: +temp.toFixed(1), humedad: r(55, 65, 0), setpoint_c: 5, ventilador: temp > 6 ? 1 : 0 }; },
  2: () => ({ nodo: 2, temperatura_c: +(temp + r(-0.4, 0.4)).toFixed(1) }),
  3: () => ({ nodo: 3, ax: r(-0.05, 0.05, 2), ay: r(-0.05, 0.05, 2), az: r(0.97, 1.03, 2), golpe: 0, bateria_v: r(3.8, 3.9, 2) }),
  4: () => ({ nodo: 4, tapa_abierta: 0, pir: 0, lux: r(0, 5, 0) }),
  5: () => ({ nodo: 5, distancia_cm: r(10, 13), carga_presente: 1, pir: 0 }),
};

const cliente = mqtt.connect(URL, { clientId: 'cryosense-simulador-' + Math.random().toString(16).slice(2, 8) });
cliente.on('connect', () => {
  console.log('Simulando nodos', activos.join(', '), 'en', BASE);
  for (const n of activos) cliente.publish(`${BASE}/nodo${n}/estado`, 'en_linea', { retain: true });
  setInterval(() => {
    for (const n of activos) cliente.publish(`${BASE}/nodo${n}/telemetria`, JSON.stringify(generar[n]()));
  }, 5000);
});
process.on('SIGINT', () => {
  for (const n of activos) cliente.publish(`${BASE}/nodo${n}/estado`, 'fuera_de_linea', { retain: true });
  setTimeout(() => process.exit(0), 300);
});
