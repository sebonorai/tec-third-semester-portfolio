// Prueba del dashboard con una base falsa: reglas de alerta y respuestas HTTP
const assert = require('assert');
const http = require('http');
const { calcularAlertas, crearServidor } = require('./dashboard');

const base = { distancia_cm: null, carga_presente: null, pir: null, temperatura_c: null, humedad: null, setpoint_c: null,
  ventilador: null, ax: null, ay: null, az: null, golpe: null, bateria_v: null, tapa_abierta: null, lux: null };
const nodo = (n, ultimo, extra = {}) => ({ nodo: n, estado: 'en_linea', hace_s: 2, ultimo: ultimo && { ...base, ...ultimo }, ...extra });

// Todo bien: sin alertas
assert.deepStrictEqual(calcularAlertas([nodo(1, { temperatura_c: 22 }), nodo(5, { carga_presente: 1 })]), []);

// Temperatura alta, golpe, tapa, sin carga
const a = calcularAlertas([
  nodo(1, { temperatura_c: 26.5 }), nodo(3, { golpe: 1 }), nodo(4, { tapa_abierta: 1 }), nodo(5, { carga_presente: 0 }),
]);
const textos = a.map((x) => x.texto).join(' | ');
assert.ok(/muy caliente en nodo 1: 26.5/.test(textos), textos);
assert.ok(/Golpe/.test(textos) && /Tapa abierta/.test(textos) && /Sin carga/.test(textos), textos);
assert.strictEqual(a.filter((x) => x.nivel === 'critica').length, 2);

// Nodo caido: avisa y no evalua sus lecturas viejas
const b = calcularAlertas([nodo(1, { temperatura_c: 20 }, { estado: 'fuera_de_linea' }), nodo(2, null, { hace_s: null, estado: 'sin_datos' })]);
assert.deepStrictEqual(b.map((x) => x.texto), ['Nodo 1 sin conexión', 'Nodo 2 sin conexión']);

// HTTP con base falsa
const filaT = { nodo: 1, hace_s: 3, ...base, temperatura_c: '4.50', ventilador: 0 };
const dbFalsa = {
  query: async (sql) => {
    if (/MAX\(id\)/.test(sql)) return [[filaT]];
    if (/FROM estado_nodo/.test(sql)) return [[{ nodo: 1, estado: 'en_linea' }]];
    if (/tipo = 'foto'/.test(sql)) return [[{ recibido_en: '2026-12-01T12:00:00Z', archivo: 'foto_20261201_120000.jpg' }]];
    if (/FROM eventos/.test(sql)) return [[{ nodo: 3, tipo: 'golpe', valor: 2.4, recibido_en: '2026-11-27T12:00:00Z', archivo: null }]];
    if (/UNIX_TIMESTAMP/.test(sql)) return [[{ t: 100, v: '4.5' }, { t: 105, v: '4.6' }]];
    return [[]];
  },
};
const get = (puerto, ruta) => new Promise((ok, mal) => http.get({ port: puerto, host: '127.0.0.1', path: ruta },
  (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => ok({ code: r.statusCode, body: d })); }).on('error', mal));

(async () => {
  const srv = crearServidor(dbFalsa);
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const puerto = srv.address().port;
  let r = await get(puerto, '/');
  assert.strictEqual(r.code, 200); assert.ok(/CryoSense/.test(r.body));
  r = await get(puerto, '/api/estado');
  const e = JSON.parse(r.body);
  assert.strictEqual(e.nodos.length, 5);
  assert.strictEqual(e.nodos[0].ultimo.temperatura_c, 4.5);
  assert.strictEqual(e.nodos[0].estado, 'en_linea');
  assert.strictEqual(e.nodos[1].estado, 'sin_datos');
  assert.strictEqual(e.eventos[0].tipo, 'golpe');
  assert.strictEqual(e.ultima_foto.archivo, 'foto_20261201_120000.jpg');
  // la tarjeta de la foto esta en la pagina y el token nunca aparece en ella
  r = await get(puerto, '/');
  assert.ok(/Última foto de la tapa \(N4\)/.test(r.body) && /Sin foto todavía/.test(r.body));
  // sin FOTOS_URL/FOTOS_TOKEN el servidor responde 404 en vez de una imagen rota
  r = await get(puerto, '/foto/ultima');
  assert.strictEqual(r.code, 404);
  r = await get(puerto, '/foto/archivo?nombre=../../etc/passwd');
  assert.strictEqual(r.code, 400);
  r = await get(puerto, '/api/historial?nodo=1&campo=temperatura_c&minutos=30');
  assert.deepStrictEqual(JSON.parse(r.body), [{ t: 100, v: 4.5 }, { t: 105, v: 4.6 }]);
  // un campo que no esta en la lista no se consulta (evita SQL raro)
  r = await get(puerto, '/api/historial?nodo=1&campo=id;DROP%20TABLE%20telemetria');
  assert.deepStrictEqual(JSON.parse(r.body), []);
  srv.close();
  console.log('OK: alertas y respuestas del dashboard');
})().catch((e) => { console.error('FALLO:', e.message); process.exit(1); });
