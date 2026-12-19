// CryoSense - pagina de visualizacion en vivo
// Sebastián Noriega Olavarrieta
//
// Lee de MySQL (lo que guarda subscriber.js) y lo muestra en http://localhost:8080
// Se corre junto al subscriber: node dashboard.js

require('dotenv').config();
const http = require('http');
const mysql = require('mysql2/promise');

const PUERTO = parseInt(process.env.DASH_PORT || '8080', 10);
const TEMP_MIN = parseFloat(process.env.TEMP_MIN || '19.5'); // por debajo de esto esta muy frio (lo ideal es de 20 a 25)
const TEMP_MAX = parseFloat(process.env.TEMP_MAX || '25.5'); // por arriba de esto esta muy caliente
const FOTOS_URL = (process.env.FOTOS_URL || '').replace(/\/+$/, ''); // servidor de fotos de N4 (cambia si se reinicia el tunel)
const FOTOS_TOKEN = process.env.FOTOS_TOKEN || ''; // solo vive en el .env, nunca llega al navegador
const SIN_DATOS_S = parseInt(process.env.SIN_DATOS_S || '20', 10); // mas de esto sin telemetria = nodo caido

const NOMBRES = { 1: 'Temperatura y ventilador', 2: 'Temperatura interior', 3: 'Golpes', 4: 'Tapa y luz', 5: 'Carga presente' };

// Reglas de alerta. Recibe los nodos con su ultima lectura y devuelve la lista de avisos.
function calcularAlertas(nodos, eventos = []) {
  const alertas = [];
  for (const n of nodos) {
    const u = n.ultimo;
    const caido = n.estado === 'fuera_de_linea' || n.hace_s === null || n.hace_s > SIN_DATOS_S;
    if (caido) alertas.push({ nivel: 'aviso', nodo: n.nodo, texto: `Nodo ${n.nodo} sin conexión` });
    if (!u || caido) continue;
    if (u.temperatura_c !== null && (u.temperatura_c < TEMP_MIN || u.temperatura_c > TEMP_MAX)) {
      alertas.push({ nivel: 'critica', nodo: n.nodo, texto: `Temperatura ${u.temperatura_c > TEMP_MAX ? 'muy caliente' : 'muy fría'} en nodo ${n.nodo}: ${u.temperatura_c} °C` });
    }
    if (u.golpe === 1) alertas.push({ nivel: 'critica', nodo: n.nodo, texto: 'Golpe detectado' });
    if (u.tapa_abierta === 1) alertas.push({ nivel: 'aviso', nodo: n.nodo, texto: 'Tapa abierta' });
    if (u.carga_presente === 0) alertas.push({ nivel: 'aviso', nodo: n.nodo, texto: 'Sin carga dentro de la caja' });
  }
  return alertas;
}

async function leerEstado(db) {
  const [ultimos] = await db.query(
    `SELECT t.*, TIMESTAMPDIFF(SECOND, t.recibido_en, NOW(3)) AS hace_s
     FROM telemetria t JOIN (SELECT nodo, MAX(id) id FROM telemetria GROUP BY nodo) m ON t.id = m.id`
  );
  const [estados] = await db.query('SELECT nodo, estado FROM estado_nodo');
  const [eventos] = await db.query(
    `SELECT nodo, tipo, valor, recibido_en, JSON_UNQUOTE(JSON_EXTRACT(payload, '$.archivo')) AS archivo
     FROM eventos ORDER BY id DESC LIMIT 15`
  );
  const [fotos] = await db.query(
    `SELECT recibido_en, JSON_UNQUOTE(JSON_EXTRACT(payload, '$.archivo')) AS archivo
     FROM eventos WHERE tipo = 'foto' ORDER BY id DESC LIMIT 1`
  );
  const nodos = [1, 2, 3, 4, 5].map((n) => {
    const fila = ultimos.find((x) => x.nodo === n);
    const est = estados.find((x) => x.nodo === n);
    let ultimo = null;
    if (fila) {
      ultimo = {};
      for (const k of ['distancia_cm', 'carga_presente', 'pir', 'temperatura_c', 'humedad', 'setpoint_c', 'ventilador',
        'ax', 'ay', 'az', 'golpe', 'bateria_v', 'tapa_abierta', 'lux']) {
        ultimo[k] = fila[k] === null || fila[k] === undefined ? null : Number(fila[k]);
      }
    }
    return { nodo: n, nombre: NOMBRES[n], estado: est ? est.estado : 'sin_datos', hace_s: fila ? Number(fila.hace_s) : null, ultimo };
  });
  return { nodos, eventos, ultima_foto: fotos[0] || null, alertas: calcularAlertas(nodos, eventos), rango: { min: TEMP_MIN, max: TEMP_MAX } };
}

async function leerHistorial(db, nodo, campo, minutos) {
  const permitidos = ['temperatura_c', 'humedad', 'distancia_cm', 'lux', 'az', 'bateria_v'];
  if (!permitidos.includes(campo)) return [];
  const [filas] = await db.query(
    `SELECT UNIX_TIMESTAMP(recibido_en) AS t, ${campo} AS v FROM telemetria
     WHERE nodo = ? AND ${campo} IS NOT NULL AND recibido_en > NOW() - INTERVAL ? MINUTE
     ORDER BY id`,
    [nodo, minutos]
  );
  return filas.map((f) => ({ t: Number(f.t), v: Number(f.v) }));
}

// Datos para la seccion "Base de datos" del tablero: conteos y ultimas filas de cada tabla (solo lectura)
async function leerBD(db) {
  const [[c]] = await db.query(
    'SELECT (SELECT COUNT(*) FROM telemetria) AS telemetria, (SELECT COUNT(*) FROM eventos) AS eventos, (SELECT COUNT(*) FROM estado_nodo) AS estado_nodo');
  const [tele] = await db.query(
    'SELECT id, nodo, temperatura_c, humedad, distancia_cm, carga_presente, pir, golpe, tapa_abierta, lux, recibido_en FROM telemetria ORDER BY id DESC LIMIT 12');
  const [evs] = await db.query('SELECT id, nodo, tipo, valor, recibido_en FROM eventos ORDER BY id DESC LIMIT 12');
  const [est] = await db.query('SELECT nodo, estado, actualizado_en FROM estado_nodo ORDER BY nodo');
  const num = (filas) => filas.map((f) => Object.fromEntries(Object.entries(f).map(([k, v]) =>
    [k, v !== null && typeof v === 'string' && /^-?[0-9.]+$/.test(v) ? Number(v) : v])));
  return { conteos: { telemetria: Number(c.telemetria), eventos: Number(c.eventos), estado_nodo: Number(c.estado_nodo) },
    filas: { telemetria: num(tele), eventos: num(evs), estado_nodo: est } };
}

// Pide una foto al servidor de fotos con el token del .env. Devuelve null si no hay foto o no responde.
async function pedirFoto(ruta) {
  if (!FOTOS_URL || !FOTOS_TOKEN) return null;
  try {
    const r = await fetch(FOTOS_URL + ruta + (ruta.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(FOTOS_TOKEN),
      { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    return { tipo: r.headers.get('content-type') || 'image/jpeg', datos: Buffer.from(await r.arrayBuffer()) };
  } catch (e) {
    return null;
  }
}

const PAGINA = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CryoSense · Monitor de cadena de frío</title>
<style>
:root{--bg:#0b1120;--panel:#121a2e;--panel2:#18223a;--line:#24304d;--txt:#e6ebf5;--mut:#8a97b4;--ok:#22c55e;--warn:#f59e0b;--bad:#ef4444;--acc:#38bdf8;--acc2:#a78bfa;--off:#64748b}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background:radial-gradient(1200px 600px at 10% -10%,#1b2a4d 0%,transparent 60%),var(--bg);color:var(--txt);min-height:100vh}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 28px;border-bottom:1px solid var(--line);background:rgba(11,17,32,.8);backdrop-filter:blur(8px);position:sticky;top:0;z-index:5}
.marca{display:flex;align-items:center;gap:12px}
.logo{width:42px;height:42px;border-radius:12px;background:linear-gradient(135deg,var(--acc),var(--acc2));display:grid;place-items:center;font-size:22px;box-shadow:0 6px 20px rgba(56,189,248,.35)}
.marca h1{margin:0;font-size:20px;letter-spacing:.3px}
.marca small{color:var(--mut);font-size:12px}
nav{display:flex;gap:6px}
nav a{color:var(--mut);text-decoration:none;font-size:13px;padding:7px 12px;border-radius:8px}
nav a:hover{background:var(--panel2);color:var(--txt)}
.vivo{display:flex;align-items:center;gap:10px;color:var(--mut);font-size:13px}
.punto{width:9px;height:9px;border-radius:50%;background:var(--ok);animation:pulso 1.6s infinite}
.punto.off{background:var(--bad);animation:none}
@keyframes pulso{0%{box-shadow:0 0 0 0 rgba(34,197,94,.6)}70%{box-shadow:0 0 0 10px rgba(34,197,94,0)}100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}}
#reloj{font-variant-numeric:tabular-nums;color:var(--txt);font-weight:600}
main{padding:22px 28px 40px;max-width:1320px;margin:auto}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-bottom:18px}
.kpi,section,.nodo,.caja{background:linear-gradient(180deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:16px}
.kpi{padding:16px 18px}
.kpi .et{color:var(--mut);font-size:12px;text-transform:uppercase;letter-spacing:.8px}
.kpi .v{font-size:28px;font-weight:700;margin-top:6px;font-variant-numeric:tabular-nums}
.kpi .v small,.grande small{font-size:14px;color:var(--mut);font-weight:500}
.ok-t{color:var(--ok)}.warn-t{color:var(--warn)}.bad-t{color:var(--bad)}
#alertas{display:grid;gap:8px;margin-bottom:18px}
#alertas div{display:flex;align-items:center;gap:10px;padding:12px 16px;border-radius:12px;font-weight:600;border:1px solid}
#alertas div:before{content:"";width:10px;height:10px;border-radius:50%;flex:none}
#alertas .critica{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.45);color:#fecaca}
#alertas .critica:before{background:var(--bad);animation:parpadeo 1s infinite}
#alertas .aviso{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.45);color:#fde68a}
#alertas .aviso:before{background:var(--warn)}
#alertas .ok{background:rgba(34,197,94,.10);border-color:rgba(34,197,94,.4);color:#bbf7d0}
#alertas .ok:before{background:var(--ok)}
@keyframes parpadeo{50%{opacity:.25}}
section{padding:18px;margin-bottom:18px}
section h2{margin:0 0 12px;font-size:13px;text-transform:uppercase;letter-spacing:.8px;color:var(--mut);font-weight:600;display:flex;align-items:center;gap:10px}
section h2 .pista{text-transform:none;letter-spacing:0;font-weight:400;margin-left:auto;font-size:12px}
/* diagrama */
#diagrama svg{width:100%;height:auto;display:block}
.cable{fill:none;stroke:#2c3a5c;stroke-width:3}
.cable.vivo{stroke:var(--acc);stroke-dasharray:8 10;animation:fluye .9s linear infinite;opacity:.8}
@keyframes fluye{to{stroke-dashoffset:-36}}
.pk{fill:#e0f2fe;filter:drop-shadow(0 0 6px #38bdf8)}
.pk.off{display:none}
.caja-svg{fill:#18223a;stroke:#34446b;stroke-width:2}
.svg-t{fill:var(--txt);font-size:17px;font-weight:700;text-anchor:middle}
.svg-s{fill:var(--mut);font-size:13px;text-anchor:middle}
.svg-k{fill:var(--acc);font-size:14px;font-weight:700;text-anchor:middle}
.nsvg{cursor:pointer}
.nsvg circle{fill:#18223a;stroke-width:4;transition:stroke .3s}
.nsvg:hover circle{fill:#22304f}
.nsvg.ok circle{stroke:var(--ok)}.nsvg.alerta circle{stroke:var(--bad)}.nsvg.aviso circle{stroke:var(--warn)}.nsvg.caido circle{stroke:var(--off)}
.nsvg.alerta circle{animation:latido 1s infinite}
@keyframes latido{50%{stroke-width:8}}
/* nodos */
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px;margin-bottom:18px}
.nodo{position:relative;padding:16px;overflow:hidden;transition:transform .2s,border-color .2s;cursor:pointer}
.nodo:hover{transform:translateY(-3px);border-color:#4a5d8f}
.nodo:before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--ok)}
.nodo.alerta:before{background:var(--bad)}.nodo.aviso:before{background:var(--warn)}.nodo.caido:before{background:var(--off)}
.nodo.alerta{box-shadow:0 0 0 1px rgba(239,68,68,.35),0 8px 30px rgba(239,68,68,.15)}
.nodo.caido{opacity:.6}
.cab{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.nodo h3{margin:0;font-size:16px}
.nodo .sub{color:var(--mut);font-size:12px;margin-top:2px}
.ico{font-size:24px}
.grande{font-size:30px;font-weight:700;margin:12px 0 8px;font-variant-numeric:tabular-nums}
table.kv{width:100%;font-size:13px;border-collapse:collapse}
table.kv td{padding:5px 0;border-top:1px solid var(--line);color:var(--mut)}
table.kv td:last-child{text-align:right;color:var(--txt);font-weight:600}
.pie{display:flex;justify-content:space-between;align-items:center;margin-top:10px}
.pill{display:inline-block;font-size:11px;font-weight:600;padding:3px 9px;border-radius:999px;background:rgba(34,197,94,.12);color:#86efac}
.pill.off{background:rgba(148,163,184,.15);color:#cbd5e1}
.ver{font-size:11px;color:var(--acc)}
.cols{display:grid;grid-template-columns:2fr 1fr;gap:18px}
@media(max-width:1000px){.cols{grid-template-columns:1fr}}
canvas{width:100%;height:280px;display:block}
.ley{display:flex;gap:16px;flex-wrap:wrap;color:var(--mut);font-size:12px;margin-top:8px}
.ley i{display:inline-block;width:14px;height:4px;border-radius:2px;vertical-align:middle;margin-right:6px}
#foto{width:100%;max-height:300px;object-fit:cover;border-radius:12px;display:none;border:1px solid var(--line)}
#sinFoto{color:var(--mut);padding:50px 0;text-align:center;border:1px dashed var(--line);border-radius:12px}
#fotoHora{display:block;color:var(--mut);margin-top:8px;font-size:12px}
#eventos{list-style:none;margin:0;padding:0;max-height:340px;overflow:auto}
#eventos li{display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--line);font-size:13px}
.tag{font-size:11px;font-weight:700;padding:3px 8px;border-radius:6px;background:rgba(56,189,248,.15);color:#7dd3fc;white-space:nowrap}
.tag.r{background:rgba(239,68,68,.15);color:#fca5a5}.tag.a{background:rgba(245,158,11,.15);color:#fcd34d}.tag.v{background:rgba(34,197,94,.15);color:#86efac}
.hora{margin-left:auto;color:var(--mut);font-variant-numeric:tabular-nums}
a{color:var(--acc)}
/* base de datos */
.tabs{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.tabs button{background:#0f172a;border:1px solid var(--line);color:var(--mut);padding:9px 14px;border-radius:10px;cursor:pointer;font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px}
.tabs button.act{color:var(--txt);border-color:var(--acc);box-shadow:0 0 0 1px var(--acc) inset}
.tabs b{background:rgba(56,189,248,.15);color:#7dd3fc;padding:2px 7px;border-radius:6px;font-size:11px;font-variant-numeric:tabular-nums}
.sql{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#0a0f1c;border:1px solid var(--line);border-radius:10px;padding:10px 12px;color:#93c5fd;margin-bottom:12px;overflow:auto;white-space:nowrap}
.sql .kw{color:#c4b5fd;font-weight:700}
.tabla{overflow:auto;border:1px solid var(--line);border-radius:10px;max-height:380px}
.tabla table{border-collapse:collapse;width:100%;font-size:12.5px;font-family:ui-monospace,Menlo,Consolas,monospace}
.tabla th{position:sticky;top:0;background:#1d2945;color:var(--mut);text-align:left;padding:8px 10px;font-weight:600;white-space:nowrap}
.tabla td{padding:7px 10px;border-top:1px solid var(--line);white-space:nowrap;font-variant-numeric:tabular-nums}
.tabla tr.nueva td{animation:brillo 2s ease-out}
@keyframes brillo{from{background:rgba(56,189,248,.28)}to{background:transparent}}
.null{color:#475569;font-style:italic}
.er{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:14px}
@media(max-width:800px){.er{grid-template-columns:1fr}}
.ent{border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:12px;font-family:ui-monospace,Menlo,Consolas,monospace;cursor:pointer;transition:border-color .2s}
.ent:hover,.ent.act{border-color:var(--acc)}
.ent .t{background:#1d2945;padding:8px 10px;font-weight:700;color:var(--txt);display:flex;justify-content:space-between}
.ent div.c{padding:3px 10px;color:var(--mut)}
.ent div.c.pk2{color:#fcd34d}
.ent div.c.fk{color:#86efac}
.nota{color:var(--mut);font-size:12px;margin:-4px 0 12px}
/* modal */
.modal{position:fixed;inset:0;background:rgba(2,6,23,.7);backdrop-filter:blur(4px);display:none;align-items:center;justify-content:center;z-index:20;padding:20px}
.modal.ab{display:flex}
.caja{width:min(960px,100%);max-height:92vh;overflow:auto;padding:22px;position:relative}
#cerrar{position:absolute;top:14px;right:14px;background:#0f172a;border:1px solid var(--line);color:var(--txt);width:34px;height:34px;border-radius:9px;font-size:18px;cursor:pointer}
#mTitulo h3{margin:0;font-size:20px}#mTitulo div{color:var(--mut);font-size:13px;margin-top:4px}
.rangos{display:flex;gap:8px;margin:16px 0 10px}
.rangos button{background:#0f172a;border:1px solid var(--line);color:var(--mut);padding:6px 12px;border-radius:8px;cursor:pointer;font-size:12px}
.rangos button.act{color:var(--txt);border-color:var(--acc)}
.mgrid{display:grid;grid-template-columns:2fr 1fr;gap:18px;margin-top:10px}
@media(max-width:800px){.mgrid{grid-template-columns:1fr}}
footer{color:var(--mut);font-size:12px;text-align:center;padding:6px}
</style></head><body>
<header>
 <div class="marca"><div class="logo">❄</div><div><h1>CryoSense · Caja 01</h1><small>Monitoreo de cadena de frío · Equipo 3, Gpo 503</small></div></div>
 <nav><a href="#sistema">Sistema</a><a href="#nodos">Nodos</a><a href="#graficas">Gráfica</a><a href="#bd">Base de datos</a></nav>
 <div class="vivo"><span class="punto" id="punto"></span><span id="conexion">En vivo</span><span>·</span><span id="reloj"></span></div>
</header>
<main>
 <div class="kpis">
  <div class="kpi"><div class="et">Nodos en línea</div><div class="v" id="kNodos">-</div></div>
  <div class="kpi"><div class="et">Alertas activas</div><div class="v" id="kAlertas">-</div></div>
  <div class="kpi"><div class="et">Temperatura N1</div><div class="v" id="kT1">-</div></div>
  <div class="kpi"><div class="et">Temperatura N2</div><div class="v" id="kT2">-</div></div>
  <div class="kpi"><div class="et">Carga (N5)</div><div class="v" id="kCarga">-</div></div>
 </div>
 <div id="alertas"></div>

 <section id="sistema"><h2>Cómo viaja el dato · en vivo <span class="pista">Haz clic en un nodo para ver su detalle</span></h2><div id="diagrama"></div></section>

 <div class="grid" id="nodos"></div>

 <div class="cols" id="graficas">
  <div><section><h2>Temperatura · últimos 30 min</h2><canvas id="graf" width="1600" height="560"></canvas><div class="ley" id="leyenda"></div></section></div>
  <div>
   <section id="tarjetaFoto"><h2>Última foto de la tapa (N4)</h2>
    <img id="foto" alt="Última foto de la tapa"><div id="sinFoto">Sin foto todavía</div><small id="fotoHora"></small></section>
   <section><h2>Últimos eventos</h2><ul id="eventos"></ul></section>
  </div>
 </div>

 <section id="bd"><h2>Base de datos MySQL · cryosense <span class="pista">Elige una tabla · las filas nuevas se iluminan al llegar</span></h2>
  <div class="er" id="er"></div>
  <div class="nota">Las tres tablas se relacionan por el número de nodo (1 a 5). Índice idx_nodo_fecha para buscar rápido por nodo y fecha.</div>
  <div class="tabs" id="tabs"></div>
  <div class="sql" id="sql"></div>
  <div class="tabla" id="tablaBD"></div>
 </section>
 <footer>Datos leídos de MySQL · se actualiza cada 2 s</footer>
</main>

<div class="modal" id="modal"><div class="caja">
 <button id="cerrar" title="Cerrar">×</button>
 <div id="mTitulo"></div>
 <div class="rangos" id="rangos"><button data-m="15">15 min</button><button data-m="30" class="act">30 min</button><button data-m="60">1 hora</button><button data-m="180">3 horas</button></div>
 <div class="mgrid"><div><canvas id="mGraf" width="1600" height="640"></canvas><div class="ley" id="mLey"></div></div><div id="mDatos"></div></div>
</div></div>

<script>
const ETQ = { distancia_cm: ['Distancia', 'cm'], carga_presente: ['Carga', ''], pir: ['Movimiento', ''],
  temperatura_c: ['Temperatura', '°C'], humedad: ['Humedad', '%'], setpoint_c: ['Setpoint', '°C'], ventilador: ['Ventilador', ''],
  ax: ['Eje X', 'g'], ay: ['Eje Y', 'g'], az: ['Eje Z', 'g'], golpe: ['Golpe', ''], bateria_v: ['Batería', 'V'],
  tapa_abierta: ['Tapa', ''], lux: ['Luz', 'lx'] };
const TEXTO01 = { carga_presente: ['ausente', 'presente'], pir: ['no', 'sí'], ventilador: ['apagado', 'encendido'], golpe: ['no', 'sí'], tapa_abierta: ['cerrada', 'abierta'] };
const GRANDE01 = { carga_presente: ['Ausente', 'Presente'], golpe: ['Sin golpes', '¡Golpe!'], tapa_abierta: ['Cerrada', 'Abierta'] };
const PRINCIPAL = { 1: 'temperatura_c', 2: 'temperatura_c', 3: 'golpe', 4: 'tapa_abierta', 5: 'carga_presente' };
const CAMPO = { 1: 'temperatura_c', 2: 'temperatura_c', 3: 'az', 4: 'lux', 5: 'distancia_cm' };
const ICONO = { 1: '🌡️', 2: '🌡️', 3: '📳', 4: '📷', 5: '📦' };
const HW = { 1: 'NodeMCU + DHT11 + potenciómetro + relevador y ventilador', 2: 'NodeMCU + sensor de temperatura y humedad',
  3: 'NodeMCU + acelerómetro GY-61 + multiplexor', 4: 'NodeMCU + sensor de tapa + PIR + BH1750 + ESP32-CAM',
  5: 'NodeMCU + HC-SR04 (TRIG D5, ECHO D6) + PIR (D7) + LED RGB (D2, D0, D1)' };
const COLOR = { ok: '#22c55e', alerta: '#ef4444', aviso: '#f59e0b', caido: '#64748b' };
const TABLAS = {
  telemetria: { cols: ['id PK', 'nodo', 'temperatura_c', 'humedad', 'distancia_cm', 'carga_presente', 'pir', 'golpe', 'tapa_abierta', 'lux', 'recibido_en'],
    sql: 'SELECT id, nodo, temperatura_c, humedad, distancia_cm, carga_presente, pir, golpe, tapa_abierta, lux, recibido_en FROM telemetria ORDER BY id DESC LIMIT 12;' },
  eventos: { cols: ['id PK', 'nodo', 'tipo', 'valor', 'payload (JSON)', 'recibido_en'],
    sql: 'SELECT id, nodo, tipo, valor, recibido_en FROM eventos ORDER BY id DESC LIMIT 12;' },
  estado_nodo: { cols: ['nodo PK', 'estado', 'actualizado_en'],
    sql: 'SELECT nodo, estado, actualizado_en FROM estado_nodo ORDER BY nodo;' } };
let RANGO = { min: 19.5, max: 25.5 }, ULTIMO = null, BD = null, TABLA = 'telemetria', NODO_AB = null, MIN_AB = 30, MAXID = {};

function valor(k, v) { return TEXTO01[k] ? TEXTO01[k][v] : v + ' ' + ETQ[k][1]; }
function caidoDe(n) { return n.estado === 'fuera_de_linea' || n.hace_s === null || n.hace_s > 20; }
function claseNodo(n, alertas) {
  if (caidoDe(n)) return 'caido';
  const s = alertas.filter(a => a.nodo === n.nodo);
  return s.some(a => a.nivel === 'critica') ? 'alerta' : s.length ? 'aviso' : 'ok';
}
function claseTag(t) {
  if (['golpe', 'temp_alta', 'temp_baja', 'error_sensor', 'carga_ausente'].includes(t)) return 'r';
  if (['tapa_abierta', 'pir_deteccion'].includes(t)) return 'a';
  if (['tapa_cerrada', 'carga_presente', 'ventilador_on', 'ventilador_off'].includes(t)) return 'v';
  return '';
}
function setConexion(ok) {
  document.getElementById('punto').className = 'punto' + (ok ? '' : ' off');
  document.getElementById('conexion').textContent = ok ? 'En vivo' : 'Sin conexión con el servidor';
}
function kpiTemp(id, n) {
  const el = document.getElementById(id);
  if (!n || caidoDe(n) || !n.ultimo || n.ultimo.temperatura_c === null) { el.className = 'v'; el.innerHTML = '—'; return; }
  const t = n.ultimo.temperatura_c;
  el.className = 'v ' + (t < RANGO.min || t > RANGO.max ? 'bad-t' : 'ok-t');
  el.innerHTML = t + '<small> °C</small>';
}
function filasKV(n, sin) {
  if (!n.ultimo) return '';
  return Object.entries(n.ultimo).filter(([k, v]) => v !== null && k !== sin && ETQ[k])
    .map(([k, v]) => '<tr><td>' + ETQ[k][0] + '</td><td>' + valor(k, v) + '</td></tr>').join('');
}
function hora(x) { return new Date(x).toLocaleTimeString(); }

/* ---------- diagrama del sistema ---------- */
function armarDiagrama() {
  let s = '<svg viewBox="0 0 1200 330" xmlns="http://www.w3.org/2000/svg">';
  const ys = [45, 105, 165, 225, 285];
  ys.forEach((y, i) => { s += '<path id="c' + (i + 1) + '" class="cable" d="M134,' + y + ' C240,' + y + ' 250,165 330,165"/>'; });
  s += '<path id="cMain" class="cable vivo" d="M500,165 L1010,165"/>';
  ys.forEach((y, i) => {
    s += '<circle class="pk" id="p' + (i + 1) + '" r="6"><animateMotion dur="1.8s" begin="' + (i * 0.35) + 's" repeatCount="indefinite" path="M134,' + y + ' C240,' + y + ' 250,165 330,165"/></circle>';
  });
  for (let k = 0; k < 3; k++) s += '<circle class="pk" r="6"><animateMotion dur="2.4s" begin="' + (k * 0.8) + 's" repeatCount="indefinite" path="M500,165 L1010,165"/></circle>';
  ys.forEach((y, i) => {
    const n = i + 1;
    s += '<g class="nsvg ok" id="g' + n + '" data-nodo="' + n + '"><circle cx="110" cy="' + y + '" r="25"/>' +
      '<text x="110" y="' + (y + 7) + '" text-anchor="middle" font-size="20">' + ICONO[n] + '</text>' +
      '<text x="58" y="' + (y + 5) + '" text-anchor="end" class="svg-t" style="text-anchor:end;font-size:15px">N' + n + '</text></g>';
  });
  const caja = (x, t, sub, idk) => '<rect class="caja-svg" x="' + x + '" y="125" width="170" height="80" rx="14"/>' +
    '<text class="svg-t" x="' + (x + 85) + '" y="160">' + t + '</text><text class="svg-s" x="' + (x + 85) + '" y="183">' + sub + '</text>' +
    '<text class="svg-k" id="' + idk + '" x="' + (x + 85) + '" y="235"></text>';
  s += caja(330, '📡 HiveMQ', 'broker MQTT :1883', 'dBroker');
  s += caja(560, '⚙️ Node.js', 'suscriptor', 'dNode');
  s += '<path class="caja-svg" d="M790,135 v60 a85,16 0 0 0 170,0 v-60"/><ellipse class="caja-svg" cx="875" cy="135" rx="85" ry="16"/>' +
    '<text class="svg-t" x="875" y="172">🗄️ MySQL</text><text class="svg-s" x="875" y="195">base cryosense</text>' +
    '<text class="svg-k" id="dBD" x="875" y="245"></text>';
  s += caja(1010, '📊 Tablero', 'localhost:8080', 'dDash');
  s += '<text class="svg-s" x="110" y="322">5 nodos NodeMCU · Wi-Fi</text>';
  s += '<text class="svg-s" x="415" y="112">publican en cryosense/eq3g503/caja01/…</text>';
  s += '<text class="svg-s" x="645" y="112">INSERT parametrizado</text>';
  s += '<text class="svg-s" x="1095" y="112">consulta cada 2 s</text>';
  s += '</svg>';
  const d = document.getElementById('diagrama');
  d.innerHTML = s;
  d.addEventListener('click', ev => { const g = ev.target.closest('.nsvg'); if (g) abrirNodo(+g.dataset.nodo); });
}
function pintarDiagrama(e) {
  let vivos = 0;
  e.nodos.forEach(n => {
    const c = claseNodo(n, e.alertas), caido = c === 'caido';
    if (!caido) vivos++;
    const g = document.getElementById('g' + n.nodo); if (g) g.setAttribute('class', 'nsvg ' + c);
    const cab = document.getElementById('c' + n.nodo); if (cab) cab.setAttribute('class', 'cable' + (caido ? '' : ' vivo'));
    const p = document.getElementById('p' + n.nodo); if (p) p.setAttribute('class', 'pk' + (caido ? ' off' : ''));
  });
  document.getElementById('dBroker').textContent = vivos + ' de 5 nodos publicando';
  document.getElementById('dNode').textContent = 'guardando mensajes';
  document.getElementById('dDash').textContent = e.alertas.length + ' alerta' + (e.alertas.length === 1 ? '' : 's');
  if (BD) document.getElementById('dBD').textContent = BD.conteos.telemetria.toLocaleString() + ' lecturas guardadas';
}

/* ---------- graficas ---------- */
function dibujar(c, series, op) {
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  const todos = series.flatMap(s => s.pts);
  g.font = '24px -apple-system, Segoe UI, Arial';
  if (!todos.length) { g.fillStyle = '#8a97b4'; g.fillText('Sin datos en este periodo', c.width / 2 - 140, c.height / 2); return; }
  const extra = (op.lineas || []).concat(op.banda || []);
  let vmin = Math.min(...todos.map(p => p.v), ...extra), vmax = Math.max(...todos.map(p => p.v), ...extra);
  const pad = (vmax - vmin) * 0.15 || 1; vmin -= pad; vmax += pad;
  const L = 90, R = c.width - 24, T = 24, B = c.height - 50;
  const t0 = Math.min(...todos.map(p => p.t)), t1 = Math.max(...todos.map(p => p.t), t0 + 1);
  const X = t => L + (t - t0) / (t1 - t0) * (R - L), Y = v => B - (v - vmin) / (vmax - vmin) * (B - T);
  if (op.banda) { g.fillStyle = 'rgba(34,197,94,0.09)'; g.fillRect(L, Y(op.banda[1]), R - L, Y(op.banda[0]) - Y(op.banda[1])); }
  g.fillStyle = '#8a97b4'; g.strokeStyle = '#24304d'; g.lineWidth = 1;
  const dec = vmax - vmin < 6 ? 1 : 0;
  for (let i = 0; i <= 5; i++) {
    const v = vmin + i * (vmax - vmin) / 5;
    g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke(); g.fillText(v.toFixed(dec) + (op.unidad || ''), 6, Y(v) + 8);
  }
  for (const t of [t0, (t0 + t1) / 2, t1]) {
    const s = new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    g.fillText(s, Math.max(L, Math.min(X(t) - 30, R - 70)), c.height - 12);
  }
  g.setLineDash([14, 10]); g.strokeStyle = op.colorLinea || '#ef4444'; g.lineWidth = 3;
  for (const v of op.lineas || []) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke(); }
  g.setLineDash([]);
  for (const s of series) {
    const grad = g.createLinearGradient(0, T, 0, B);
    grad.addColorStop(0, s.color + '55'); grad.addColorStop(1, s.color + '00');
    g.beginPath(); s.pts.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.v)) : g.moveTo(X(p.t), Y(p.v)));
    g.lineTo(X(s.pts[s.pts.length - 1].t), B); g.lineTo(X(s.pts[0].t), B); g.closePath(); g.fillStyle = grad; g.fill();
    g.beginPath(); s.pts.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.v)) : g.moveTo(X(p.t), Y(p.v)));
    g.strokeStyle = s.color; g.lineWidth = 4; g.lineJoin = 'round'; g.stroke();
    const u = s.pts[s.pts.length - 1];
    g.beginPath(); g.arc(X(u.t), Y(u.v), 8, 0, Math.PI * 2); g.fillStyle = s.color; g.fill();
  }
}
async function historial(nodo, campo, min) {
  return await (await fetch('/api/historial?nodo=' + nodo + '&campo=' + campo + '&minutos=' + min)).json();
}
async function graficar(rango) {
  const series = [];
  for (const [nodo, color] of [[1, '#38bdf8'], [2, '#a78bfa']]) {
    const pts = await historial(nodo, 'temperatura_c', 30);
    if (pts.length) series.push({ nodo, color, pts });
  }
  document.getElementById('leyenda').innerHTML = series.length
    ? series.map(s => '<span><i style="background:' + s.color + '"></i>Nodo ' + s.nodo + '</span>').join('') +
      '<span><i style="background:rgba(34,197,94,.6)"></i>Rango aceptable ' + rango.min + ' a ' + rango.max + ' °C</span>' +
      '<span><i style="background:#ef4444"></i>Límites de alerta</span>'
    : '<span>Todavía no hay datos de temperatura.</span>';
  dibujar(document.getElementById('graf'), series, { banda: [rango.min, rango.max], lineas: [rango.min, rango.max], unidad: '°' });
}

/* ---------- detalle de un nodo ---------- */
function abrirNodo(n) { NODO_AB = n; document.getElementById('modal').classList.add('ab'); pintarModal(); }
function cerrarModal() { NODO_AB = null; document.getElementById('modal').classList.remove('ab'); }
async function pintarModal() {
  if (!NODO_AB || !ULTIMO) return;
  const n = ULTIMO.nodos.find(x => x.nodo === NODO_AB); if (!n) return;
  const c = claseNodo(n, ULTIMO.alertas), campo = CAMPO[n.nodo];
  document.getElementById('mTitulo').innerHTML = '<h3>' + ICONO[n.nodo] + ' Nodo ' + n.nodo + ' · ' + n.nombre + '</h3><div>' + HW[n.nodo] +
    '</div><div style="margin-top:8px"><span class="pill' + (c === 'caido' ? ' off' : '') + '">' +
    (c === 'caido' ? '● Sin conexión' : '● En línea · hace ' + n.hace_s + ' s') + '</span> · topic cryosense/eq3g503/caja01/nodo' + n.nodo + '/…</div>';
  const suyas = ULTIMO.alertas.filter(a => a.nodo === n.nodo).map(a => '<div class="tag ' + (a.nivel === 'critica' ? 'r' : 'a') + '" style="margin-top:8px;display:block">' + a.texto + '</div>').join('');
  const evs = ULTIMO.eventos.filter(x => x.nodo === n.nodo).slice(0, 5)
    .map(x => '<tr><td><span class="tag ' + claseTag(x.tipo) + '">' + x.tipo.split('_').join(' ') + '</span></td><td>' + hora(x.recibido_en) + '</td></tr>').join('');
  document.getElementById('mDatos').innerHTML = '<table class="kv">' + (filasKV(n, null) || '<tr><td>Sin datos todavía</td><td></td></tr>') + '</table>' + suyas +
    (evs ? '<div style="margin:14px 0 4px;color:var(--mut);font-size:12px">EVENTOS RECIENTES</div><table class="kv">' + evs + '</table>' : '');
  const pts = await historial(n.nodo, campo, MIN_AB);
  const op = { unidad: '' };
  if (campo === 'temperatura_c') { op.banda = [RANGO.min, RANGO.max]; op.lineas = [RANGO.min, RANGO.max]; op.unidad = '°'; }
  if (campo === 'distancia_cm') { op.lineas = [20]; op.colorLinea = '#f59e0b'; }
  dibujar(document.getElementById('mGraf'), pts.length ? [{ color: '#38bdf8', pts }] : [], op);
  document.getElementById('mLey').innerHTML = '<span><i style="background:#38bdf8"></i>' + ETQ[campo][0] + (ETQ[campo][1] ? ' (' + ETQ[campo][1] + ')' : '') + '</span>' +
    (campo === 'distancia_cm' ? '<span><i style="background:#f59e0b"></i>Umbral de carga: 20 cm</span>' : '') +
    (campo === 'temperatura_c' ? '<span><i style="background:#ef4444"></i>Límites ' + RANGO.min + ' y ' + RANGO.max + ' °C</span>' : '');
}

/* ---------- base de datos ---------- */
function armarBD() {
  document.getElementById('er').innerHTML = Object.entries(TABLAS).map(([t, d]) =>
    '<div class="ent" data-t="' + t + '"><div class="t"><span>' + t + '</span><span id="n_' + t + '" style="color:#7dd3fc"></span></div>' +
    d.cols.map(c => '<div class="c' + (c.indexOf('PK') > 0 ? ' pk2' : c === 'nodo' ? ' fk' : '') + '">' + (c.indexOf('PK') > 0 ? '🔑 ' : c === 'nodo' ? '🔗 ' : '') + c.replace(' PK', '') + '</div>').join('') + '</div>').join('');
  document.getElementById('er').addEventListener('click', ev => { const x = ev.target.closest('.ent'); if (x) { TABLA = x.dataset.t; pintarBD(); } });
  document.getElementById('tabs').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { TABLA = b.dataset.t; pintarBD(); } });
}
function resaltarSQL(q) {
  return q.split(' ').map(w => ['SELECT', 'FROM', 'ORDER', 'BY', 'DESC', 'LIMIT'].includes(w) ? '<span class="kw">' + w + '</span>' : w).join(' ');
}
function celda(k, v) {
  if (v === null || v === undefined) return '<span class="null">NULL</span>';
  if (k === 'recibido_en' || k === 'actualizado_en') return new Date(v).toLocaleString();
  return v;
}
function pintarBD() {
  if (!BD) return;
  document.getElementById('tabs').innerHTML = Object.keys(TABLAS).map(t =>
    '<button data-t="' + t + '" class="' + (t === TABLA ? 'act' : '') + '">' + t + ' <b>' + BD.conteos[t].toLocaleString() + ' filas</b></button>').join('');
  document.querySelectorAll('.ent').forEach(x => x.classList.toggle('act', x.dataset.t === TABLA));
  Object.keys(TABLAS).forEach(t => { const el = document.getElementById('n_' + t); if (el) el.textContent = BD.conteos[t].toLocaleString(); });
  document.getElementById('sql').innerHTML = resaltarSQL(TABLAS[TABLA].sql);
  const filas = BD.filas[TABLA] || [];
  if (!filas.length) { document.getElementById('tablaBD').innerHTML = '<div style="padding:20px;color:var(--mut)">Sin filas</div>'; return; }
  const cols = Object.keys(filas[0]), prev = MAXID[TABLA] || 0;
  document.getElementById('tablaBD').innerHTML = '<table><tr>' + cols.map(c => '<th>' + c + '</th>').join('') + '</tr>' +
    filas.map(f => '<tr class="' + (prev && f.id > prev ? 'nueva' : '') + '">' + cols.map(c => '<td>' + celda(c, f[c]) + '</td>').join('') + '</tr>').join('') + '</table>';
  if (filas[0].id) MAXID[TABLA] = Math.max(prev, ...filas.map(f => f.id));
}

/* ---------- ciclo principal ---------- */
async function actualizar() {
  try {
    const e = await (await fetch('/api/estado')).json();
    setConexion(true);
    ULTIMO = e; RANGO = e.rango;
    try { BD = await (await fetch('/api/bd')).json(); } catch (x) { BD = null; }
    document.getElementById('alertas').innerHTML = e.alertas.length
      ? e.alertas.map(a => '<div class="' + a.nivel + '">' + a.texto + '</div>').join('')
      : '<div class="ok">Todo en orden: sin alertas activas</div>';
    const enLinea = e.nodos.filter(n => !caidoDe(n)).length;
    const kN = document.getElementById('kNodos');
    kN.className = 'v ' + (enLinea === e.nodos.length ? 'ok-t' : 'warn-t');
    kN.innerHTML = enLinea + '<small> / ' + e.nodos.length + '</small>';
    const kA = document.getElementById('kAlertas');
    kA.className = 'v ' + (e.alertas.some(a => a.nivel === 'critica') ? 'bad-t' : e.alertas.length ? 'warn-t' : 'ok-t');
    kA.textContent = e.alertas.length;
    kpiTemp('kT1', e.nodos.find(n => n.nodo === 1));
    kpiTemp('kT2', e.nodos.find(n => n.nodo === 2));
    const n5 = e.nodos.find(n => n.nodo === 5), kC = document.getElementById('kCarga');
    if (!n5 || caidoDe(n5) || !n5.ultimo || n5.ultimo.carga_presente === null) { kC.className = 'v'; kC.textContent = '—'; }
    else { kC.className = 'v ' + (n5.ultimo.carga_presente ? 'ok-t' : 'warn-t'); kC.textContent = n5.ultimo.carga_presente ? 'Presente' : 'Ausente'; }

    pintarDiagrama(e);

    document.getElementById('nodos').innerHTML = e.nodos.map(n => {
      const clase = claseNodo(n, e.alertas), p = PRINCIPAL[n.nodo];
      let grande = '';
      if (n.ultimo && p && n.ultimo[p] !== null && n.ultimo[p] !== undefined) {
        grande = GRANDE01[p] ? GRANDE01[p][n.ultimo[p]] : n.ultimo[p] + '<small> ' + ETQ[p][1] + '</small>';
      }
      return '<div class="nodo ' + (clase === 'ok' ? '' : clase) + '" data-nodo="' + n.nodo + '"><div class="cab"><div><h3>Nodo ' + n.nodo + '</h3><div class="sub">' + n.nombre + '</div></div>' +
        '<div class="ico">' + (ICONO[n.nodo] || '') + '</div></div>' +
        '<div class="grande">' + (grande || '<small>Sin datos todavía</small>') + '</div>' +
        '<table class="kv">' + filasKV(n, p) + '</table>' +
        '<div class="pie"><span class="pill' + (clase === 'caido' ? ' off' : '') + '">' + (clase === 'caido' ? '● Sin conexión' : '● En línea · hace ' + n.hace_s + ' s') + '</span><span class="ver">ver detalle →</span></div></div>';
    }).join('');

    document.getElementById('eventos').innerHTML = e.eventos.length
      ? e.eventos.map(x => '<li><span class="tag ' + claseTag(x.tipo) + '">N' + x.nodo + ' · ' + x.tipo.split('_').join(' ') + '</span>' +
        (x.tipo === 'foto' && x.archivo ? '<a href="/foto/archivo?nombre=' + encodeURIComponent(x.archivo) + '" target="_blank">ver foto</a>'
          : (x.valor !== null ? '<span>' + x.valor + '</span>' : '')) +
        '<span class="hora">' + hora(x.recibido_en) + '</span></li>').join('')
      : '<li>Sin eventos</li>';
    document.getElementById('fotoHora').textContent = e.ultima_foto
      ? 'Tomada al abrir la tapa · ' + new Date(e.ultima_foto.recibido_en).toLocaleString()
      : 'Todavía no hay eventos de foto.';
    pintarBD();
    await graficar(e.rango);
    if (NODO_AB) await pintarModal();
  } catch (err) { console.error(err); setConexion(false); }
}
function cargarFoto() {
  const img = document.getElementById('foto'), aviso = document.getElementById('sinFoto');
  const prueba = new Image();
  prueba.onload = () => { img.src = prueba.src; img.style.display = 'block'; aviso.style.display = 'none'; };
  prueba.onerror = () => { img.style.display = 'none'; aviso.style.display = 'block'; };
  prueba.src = '/foto/ultima?t=' + Date.now();
}
function reloj() { document.getElementById('reloj').textContent = new Date().toLocaleTimeString(); }

document.getElementById('nodos').addEventListener('click', ev => { const d = ev.target.closest('.nodo'); if (d) abrirNodo(+d.dataset.nodo); });
document.getElementById('cerrar').onclick = cerrarModal;
document.getElementById('modal').addEventListener('click', ev => { if (ev.target.id === 'modal') cerrarModal(); });
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') cerrarModal(); });
document.getElementById('rangos').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  MIN_AB = +b.dataset.m;
  document.querySelectorAll('#rangos button').forEach(x => x.classList.toggle('act', x === b));
  pintarModal();
});
armarDiagrama(); armarBD();
reloj(); setInterval(reloj, 1000);
actualizar(); setInterval(actualizar, 2000);
cargarFoto(); setInterval(cargarFoto, 5000);
</script></body></html>`;

function crearServidor(db) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(PAGINA);
      }
      if (url.pathname === '/api/estado') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(await leerEstado(db)));
      }
      if (url.pathname === '/api/bd') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(await leerBD(db)));
      }
      if (url.pathname === '/api/historial') {
        const nodo = parseInt(url.searchParams.get('nodo'), 10) || 1;
        const minutos = Math.min(parseInt(url.searchParams.get('minutos'), 10) || 30, 1440);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(await leerHistorial(db, nodo, url.searchParams.get('campo') || 'temperatura_c', minutos)));
      }
      if (url.pathname === '/foto/ultima' || url.pathname === '/foto/archivo') {
        let ruta = '/ultima';
        if (url.pathname === '/foto/archivo') {
          const nombre = url.searchParams.get('nombre') || '';
          if (!/^[\w.-]+\.jpg$/i.test(nombre)) { res.writeHead(400); return res.end('Nombre invalido'); }
          ruta = '/fotos/' + encodeURIComponent(nombre);
        }
        const foto = await pedirFoto(ruta);
        if (!foto) { res.writeHead(404); return res.end('Sin foto'); }
        res.writeHead(200, { 'Content-Type': foto.tipo, 'Cache-Control': 'no-store' });
        return res.end(foto.datos);
      }
      res.writeHead(404); res.end('No encontrado');
    } catch (e) {
      console.error(e.message);
      res.writeHead(500); res.end('Error');
    }
  });
}

async function main() {
  const db = await mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'cryosense',
    connectionLimit: 3,
  });
  await db.query('SELECT 1');
  // Solo en esta maquina: no se expone a la red
  crearServidor(db).listen(PUERTO, '127.0.0.1', () => console.log('Dashboard en http://localhost:' + PUERTO));
}

if (require.main === module) {
  main().catch((e) => { console.error('No arranco:', e.message); process.exit(1); });
}

module.exports = { calcularAlertas, crearServidor };
