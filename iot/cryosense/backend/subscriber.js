// CryoSense - suscriptor MQTT que guarda en MySQL (los 5 nodos)
// Sebastián Noriega Olavarrieta
//
// Flujo: NodeMCU -> MQTT (HiveMQ) -> este script -> MySQL
// El NodeMCU nunca habla directo con la base de datos.

require('dotenv').config();
const mqtt = require('mqtt');
const mysql = require('mysql2/promise');

const MQTT_URL = process.env.MQTT_URL || 'mqtt://broker.hivemq.com:1883';
const BASE = process.env.MQTT_BASE_TOPIC || 'cryosense/eq3g503/caja01';

// Acepta true/false y 0/1. Si no viene el dato, deja null.
function aBool(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === 0 || v === 1) return v;
  return null;
}

function aNum(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// -1 significa "sin lectura" en el sketch, no es una distancia real
function aDistancia(v) {
  return typeof v === 'number' && v >= 0 ? v : null;
}

// El BH1750 manda -1 cuando no logra leer: no es una luz real
function aLux(v) {
  return typeof v === 'number' && v >= 0 ? v : null;
}

// Columnas de telemetria en orden, con su conversor. Las primeras 5 son las de N5.
const COLUMNAS = [
  ['distancia_cm', aDistancia],
  ['carga_presente', aBool],
  ['pir', aBool],
  ['temperatura_c', aNum],
  ['humedad', aNum],
  ['setpoint_c', aNum],
  ['ventilador', aBool],
  ['ax', aNum],
  ['ay', aNum],
  ['az', aNum],
  ['golpe', aBool],
  ['bateria_v', aNum],
  ['tapa_abierta', aBool],
  ['lux', aLux],
];

const TIPOS_COLUMNA = {
  temperatura_c: 'DECIMAL(5,2)', humedad: 'DECIMAL(5,1)', setpoint_c: 'DECIMAL(5,2)',
  ventilador: 'BOOLEAN', ax: 'DECIMAL(6,3)', ay: 'DECIMAL(6,3)', az: 'DECIMAL(6,3)',
  golpe: 'BOOLEAN', bateria_v: 'DECIMAL(4,2)', tapa_abierta: 'BOOLEAN', lux: 'DECIMAL(8,1)',
};

// Si la tabla viene de la version anterior (solo N5), le agrega lo que falte.
async function asegurarColumnas(db) {
  const [filas] = await db.query(
    `SELECT TABLE_NAME t, COLUMN_NAME c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('telemetria','eventos')`
  );
  const existe = (t, c) => filas.some((f) => f.t === t && f.c === c);
  for (const [col, tipo] of Object.entries(TIPOS_COLUMNA)) {
    if (!existe('telemetria', col)) {
      await db.query(`ALTER TABLE telemetria ADD COLUMN ${col} ${tipo} NULL`);
      console.log('Columna agregada: telemetria.' + col);
    }
  }
  if (!existe('eventos', 'valor')) {
    await db.query('ALTER TABLE eventos ADD COLUMN valor DECIMAL(10,3) NULL');
    console.log('Columna agregada: eventos.valor');
  }
}

// cryosense/eq3g503/caja01/nodo5/telemetria -> { nodo: 5, tipo: 'telemetria' }
function parsearTopic(topic, base = BASE) {
  if (!topic.startsWith(base + '/')) return null;
  const partes = topic.slice(base.length + 1).split('/');
  const m = /^nodo(\d+)$/.exec(partes[0] || '');
  if (!m || !partes[1]) return null;
  return { nodo: parseInt(m[1], 10), tipo: partes[1] };
}

async function procesarMensaje(db, topic, texto, base = BASE) {
  const info = parsearTopic(topic, base);
  if (!info) return null;

  // El estado puede llegar como texto plano ("en_linea") o como JSON {"estado":"en_linea"}
  if (info.tipo === 'estado') {
    let estado = texto.trim();
    try {
      const j = JSON.parse(texto);
      if (j && typeof j === 'object' && j.estado) estado = String(j.estado);
    } catch (e) { /* era texto plano */ }
    estado = estado.replace(/^"|"$/g, '').slice(0, 20) || 'desconocido';
    await db.execute(
      `INSERT INTO estado_nodo (nodo, estado) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE estado = VALUES(estado), actualizado_en = CURRENT_TIMESTAMP(3)`,
      [info.nodo, estado]
    );
    return { tabla: 'estado_nodo', nodo: info.nodo, estado };
  }

  let datos;
  try {
    datos = JSON.parse(texto);
  } catch (e) {
    console.warn(`JSON invalido en ${topic}: ${texto}`);
    return null;
  }
  if (!datos || typeof datos !== 'object') return null;

  if (info.tipo === 'telemetria') {
    const nombres = COLUMNAS.map(([c]) => c);
    const valores = COLUMNAS.map(([c, conv]) => conv(datos[c]));
    const [r] = await db.execute(
      `INSERT INTO telemetria (nodo, nombre, ${nombres.join(', ')}, payload)
       VALUES (?, ?, ${nombres.map(() => '?').join(', ')}, ?)`,
      [
        info.nodo,
        typeof datos.nombre === 'string' ? datos.nombre : null,
        ...valores,
        JSON.stringify(datos),
      ]
    );
    return { tabla: 'telemetria', id: r.insertId, nodo: info.nodo, distancia_cm: aDistancia(datos.distancia_cm), temperatura_c: aNum(datos.temperatura_c) };
  }

  if (info.tipo === 'evento') {
    const [r] = await db.execute(
      `INSERT INTO eventos (nodo, tipo, distancia_cm, valor, payload) VALUES (?, ?, ?, ?, ?)`,
      [info.nodo, String(datos.tipo || 'desconocido').slice(0, 40), aDistancia(datos.distancia_cm), aNum(datos.valor), JSON.stringify(datos)]
    );
    return { tabla: 'eventos', id: r.insertId, nodo: info.nodo, tipo: datos.tipo };
  }

  return null;
}

async function main() {
  const db = await mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'cryosense',
    connectionLimit: 5,
  });
  await db.query('SELECT 1');
  console.log('Conectado a MySQL');
  await asegurarColumnas(db);

  const client = mqtt.connect(MQTT_URL, {
    clientId: 'cryosense-sub-' + Math.random().toString(16).slice(2, 10),
    reconnectPeriod: 3000,
  });

  client.on('connect', () => {
    console.log('Conectado al broker', MQTT_URL);
    client.subscribe(BASE + '/#', { qos: 0 }, (err) => {
      if (err) console.error('No se pudo suscribir:', err.message);
      else console.log('Suscrito a', BASE + '/#');
    });
  });

  client.on('message', async (topic, payload) => {
    try {
      const res = await procesarMensaje(db, topic, payload.toString());
      if (res) console.log(new Date().toISOString(), 'guardado', JSON.stringify(res));
    } catch (e) {
      console.error('Error guardando', topic, e.message);
    }
  });

  client.on('error', (e) => console.error('MQTT:', e.message));
}

if (require.main === module) {
  main().catch((e) => {
    console.error('No arranco:', e.message);
    process.exit(1);
  });
}

module.exports = { procesarMensaje, parsearTopic };
