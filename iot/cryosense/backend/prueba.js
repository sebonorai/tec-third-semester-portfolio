// Prueba rapida de la logica con una base falsa (no necesita MySQL ni internet)
const assert = require('assert');
const { procesarMensaje, parsearTopic } = require('./subscriber');

const B = 'cryosense/eq3g503/caja01';
const llamadas = [];
const dbFalsa = { execute: async (sql, p) => { llamadas.push({ sql, p }); return [{ insertId: llamadas.length }]; } };

// Orden de parametros de telemetria: nodo, nombre, distancia, carga, pir, temp, hum, setpoint,
// ventilador, ax, ay, az, golpe, bateria, tapa, lux, payload
const P = { distancia: 2, carga: 3, pir: 4, temp: 5, hum: 6, setpoint: 7, vent: 8, ax: 9, ay: 10, az: 11, golpe: 12, bat: 13, tapa: 14, lux: 15 };

(async () => {
  assert.deepStrictEqual(parsearTopic(B + '/nodo5/telemetria'), { nodo: 5, tipo: 'telemetria' });
  assert.strictEqual(parsearTopic('otro/tema/nodo5/telemetria'), null);
  assert.strictEqual(parsearTopic(B + '/config'), null);

  // N5 con booleanos true/false (formato actual del sketch)
  let r = await procesarMensaje(dbFalsa, B + '/nodo5/telemetria',
    '{"nodo":5,"nombre":"nodo5","distancia_cm":4.7,"carga_presente":true,"pir":false}');
  assert.strictEqual(r.tabla, 'telemetria');
  assert.deepStrictEqual(llamadas[0].p.slice(0, 5), [5, 'nodo5', 4.7, 1, 0]);

  // N5 sin lectura: -1 -> NULL
  await procesarMensaje(dbFalsa, B + '/nodo5/telemetria', '{"nodo":5,"distancia_cm":-1.0,"carga_presente":false,"pir":false}');
  assert.strictEqual(llamadas[1].p[P.distancia], null, 'el -1 debe guardarse como NULL');

  // N1 con 0/1
  await procesarMensaje(dbFalsa, B + '/nodo1/telemetria', '{"nodo":1,"temperatura_c":4.5,"humedad":60,"setpoint_c":5.0,"ventilador":1}');
  let p = llamadas[2].p;
  assert.deepStrictEqual([p[0], p[P.temp], p[P.hum], p[P.setpoint], p[P.vent], p[P.distancia]], [1, 4.5, 60, 5, 1, null]);

  // N2
  await procesarMensaje(dbFalsa, B + '/nodo2/telemetria', '{"nodo":2,"temperatura_c":4.2}');
  assert.strictEqual(llamadas[3].p[P.temp], 4.2);

  // N3
  await procesarMensaje(dbFalsa, B + '/nodo3/telemetria', '{"nodo":3,"ax":0.01,"ay":0.02,"az":1.0,"golpe":0,"bateria_v":3.9}');
  p = llamadas[4].p;
  assert.deepStrictEqual([p[P.ax], p[P.ay], p[P.az], p[P.golpe], p[P.bat]], [0.01, 0.02, 1, 0, 3.9]);

  // N4
  await procesarMensaje(dbFalsa, B + '/nodo4/telemetria', '{"nodo":4,"tapa_abierta":1,"pir":0,"lux":120}');
  p = llamadas[5].p;
  assert.deepStrictEqual([p[P.tapa], p[P.pir], p[P.lux]], [1, 0, 120]);

  // Strings en lugar de numeros se ignoran (NULL), no truenan
  await procesarMensaje(dbFalsa, B + '/nodo2/telemetria', '{"nodo":2,"temperatura_c":"4.2"}');
  assert.strictEqual(llamadas[6].p[P.temp], null);

  // Eventos
  r = await procesarMensaje(dbFalsa, B + '/nodo3/evento', '{"nodo":3,"tipo":"golpe","valor":2.4}');
  assert.strictEqual(r.tabla, 'eventos');
  assert.deepStrictEqual(llamadas[7].p.slice(0, 4), [3, 'golpe', null, 2.4]);

  // Estado: texto plano y JSON
  r = await procesarMensaje(dbFalsa, B + '/nodo4/estado', 'en_linea');
  assert.deepStrictEqual(llamadas[8].p, [4, 'en_linea']);
  await procesarMensaje(dbFalsa, B + '/nodo4/estado', 'fuera_de_linea');
  assert.deepStrictEqual(llamadas[9].p, [4, 'fuera_de_linea']);
  await procesarMensaje(dbFalsa, B + '/nodo5/estado', '{"nodo":5,"estado":"en_linea"}');
  assert.deepStrictEqual(llamadas[10].p, [5, 'en_linea']);

  // JSON invalido en telemetria se ignora
  assert.strictEqual(await procesarMensaje(dbFalsa, B + '/nodo5/telemetria', 'no es json'), null);
  assert.strictEqual(llamadas.length, 11);
  console.log('OK: 5 nodos, eventos y estado (texto y JSON) guardados; -1 y strings a NULL; JSON invalido ignorado');
})().catch((e) => { console.error('FALLO:', e.message); process.exit(1); });
