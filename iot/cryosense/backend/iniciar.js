// Arranca subscriber y dashboard juntos: npm run todo
// Si alguno se cae (por ejemplo MySQL se reinicia), lo vuelve a levantar solo a los 3 s.
// Ctrl+C los detiene a los dos.
const { spawn } = require('child_process');
const path = require('path');

const PROCESOS = [
  { nombre: 'subscriber', archivo: 'subscriber.js' },
  { nombre: 'dashboard', archivo: 'dashboard.js' },
];
let saliendo = false;
const hijos = new Map();

function prefijar(nombre, stream, salida) {
  let resto = '';
  stream.on('data', (d) => {
    const lineas = (resto + d.toString()).split('\n');
    resto = lineas.pop();
    for (const l of lineas) salida.write(`[${nombre}] ${l}\n`);
  });
  stream.on('end', () => { if (resto) salida.write(`[${nombre}] ${resto}\n`); });
}

function levantar(p) {
  const hijo = spawn(process.execPath, [path.join(__dirname, p.archivo)], { cwd: __dirname });
  hijos.set(p.nombre, hijo);
  prefijar(p.nombre, hijo.stdout, process.stdout);
  prefijar(p.nombre, hijo.stderr, process.stderr);
  hijo.on('exit', (codigo) => {
    hijos.delete(p.nombre);
    if (saliendo) return;
    console.log(`[${p.nombre}] se detuvo (codigo ${codigo}), se reinicia en 3 s`);
    setTimeout(() => !saliendo && levantar(p), 3000);
  });
}

function salir() {
  if (saliendo) return;
  saliendo = true;
  console.log('Deteniendo...');
  for (const h of hijos.values()) h.kill('SIGTERM');
  setTimeout(() => process.exit(0), 500);
}
process.on('SIGINT', salir);
process.on('SIGTERM', salir);

console.log('CryoSense: subscriber + dashboard (Ctrl+C para detener todo)');
PROCESOS.forEach(levantar);
