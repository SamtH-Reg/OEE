// Arma el tablero con lo que dice la asistencia de hoy (09-12-2026):
//   LÍNEA A · MANUAL            → Trío 1
//   LÍNEA B · MANUAL            → Trío 4
//   LÍNEA C · MECANIZADA 176    → Trío 2 + Trío 3 → Baader 176
// Crea las líneas si no existen, les pone la trama, crea el proceso del turno
// con las tres y lo activa con inicio 08:00.
import { readFileSync } from 'node:fs';

const API = 'http://localhost:8787';
const login = await fetch(API + '/api/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'jhuequen@friosur.cl', pass: 'capricornio1988' })
}).then(r => r.json());
const tok = login.token;
if (!tok) { console.error('sin login', login); process.exit(1); }
const H = { 'content-type': 'application/json', authorization: 'Bearer ' + tok };
const get = (p) => fetch(API + p, { headers: H }).then(r => r.json());
const send = (m, p, b) => fetch(API + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());

const cat = await get('/api/catalogo');
const maq = new Map(cat.maquinas.map(m => [m.nombre_corto.toUpperCase(), m.id]));
const T1 = maq.get('TRIO 1'), T2 = maq.get('TRIO 2'), T3 = maq.get('TRIO 3'), T4 = maq.get('TRIO 4');
const B176 = maq.get('BAADER 176');
const lineas = (await get('/api/lineas')).lineas;
const tramaActual = (await get('/api/lineas')).trama;

const PLAN = [
  { codigo: 'LINEA-A', nombre: 'LÍNEA A · MANUAL', equipos: [T1], cuello: T1 },
  { codigo: 'LINEA-B', nombre: 'LÍNEA B · MANUAL', equipos: [T4], cuello: T4 },
  { codigo: 'LINEA-C', nombre: 'LÍNEA C · MECANIZADA 176', equipos: [T2, T3, B176], cuello: B176 },
];

const ids = [];
for (const p of PLAN) {
  let l = lineas.find(x => x.codigo === p.codigo);
  if (!l && p.codigo === 'LINEA-A') l = lineas.find(x => /^LÍNEA A/i.test(x.nombre));
  if (!l) {
    l = await send('POST', '/api/lineas', { codigo: p.codigo, nombre: p.nombre });
    console.log('línea creada:', l.codigo, l.id);
  } else {
    console.log('línea existente:', l.codigo, l.id);
  }
  const propias = (Array.isArray(tramaActual) ? tramaActual : []).filter(t => t.linea_id === l.id);
  const eventual = propias.find(t => /eventualidades/i.test(t.nombre_corto || '')) || propias[0];
  const filas = [];
  let pos = 1;
  if (eventual) filas.push({ maquina_id: eventual.maquina_id, posicion: 1, rama: 1, detiene_linea: false, fin_linea: false });
  pos = 2;
  const ramas = p.equipos.length > 2 ? p.equipos.slice(0, -1) : p.equipos.slice(0, 1);
  const resto = p.equipos.length > 2 ? p.equipos.slice(-1) : p.equipos.slice(1);
  ramas.forEach((id, i) => filas.push({ maquina_id: id, posicion: pos, rama: i + 1, detiene_linea: false, fin_linea: false }));
  resto.forEach((id, i) => filas.push({ maquina_id: id, posicion: pos + 1, rama: 1, detiene_linea: id === p.cuello, fin_linea: true }));
  if (!resto.length) filas[filas.length - 1].detiene_linea = (filas[filas.length - 1].maquina_id === p.cuello);
  const conex = [];
  if (eventual) {
    for (const f of filas) if (f.posicion === 2) conex.push({ desde_maquina_id: eventual.maquina_id, hasta_maquina_id: f.maquina_id });
  }
  if (resto.length) for (const f of filas) if (f.posicion === 2) conex.push({ desde_maquina_id: f.maquina_id, hasta_maquina_id: resto[0] });
  const r = await send('PUT', `/api/lineas/${l.id}/trama`, { maquinas: filas, conexiones: conex });
  console.log('  trama:', r.ok ? 'ok (' + filas.length + ' equipos)' : JSON.stringify(r));
  ids.push(l.id);
}

// proceso del turno con las tres líneas
const rec = await send('POST', '/api/recetas', { nombre: 'Turno Día 09-dic · A + B + C' });
const rid = rec.id || rec.proceso?.id;
console.log('proceso:', rid, rec.nombre || '');
const et = await send('PUT', `/api/recetas/${rid}/etapas`, {
  etapas: ids.map((id, i) => ({ orden: i + 1, tipo: 'linea', linea_id: id }))
});
console.log('etapas:', JSON.stringify(et));
const turno = (await get('/api/catalogo')).turno;
const pt = await send('PATCH', `/api/turnos/${turno.id}/proceso`, { proceso_id: rid });
console.log('turno:', JSON.stringify(pt));
const corte = await send('PATCH', '/api/turnos/corte', { desde: '2026-12-09T08:00:00', hasta: null });
console.log('corte:', JSON.stringify(corte));
