import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hashSecreto, verificarSecreto, firmarToken, verificarToken,
  ROLES, pinValido, DIAS_TOKEN
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('Falta DATABASE_URL (cadena de conexión de Neon).');
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL.includes('neon.tech') ? { rejectUnauthorized: false } : undefined,
  max: 8,
  connectionTimeoutMillis: 5000,     // no se queda colgado esperando una conexión
  idleTimeoutMillis: 30000,
  query_timeout: 15000
});

// Base de la app UPM (muestreo de despieladoras Trío). Si no está configurada,
// el informe funciona igual y simplemente no muestra el rendimiento.
const UPM_URL = process.env.UPM_DATABASE_URL || null;
const poolUpm = UPM_URL ? new pg.Pool({
  connectionString: UPM_URL,
  ssl: UPM_URL.includes('neon.tech') ? { rejectUnauthorized: false } : undefined,
  max: 3,
  connectionTimeoutMillis: 4000,     // si la base de UPM no responde, el informe sigue
  idleTimeoutMillis: 10000,
  query_timeout: 8000
}) : null;

const app = Fastify({ logger: { level: 'warn' } });
const q = (sql, params) => pool.query(sql, params);

// ---------------------------------------------------------------------------
// Usuarios y sesiones: admin con correo y contraseña, operadores con PIN.
// El token (JWT HS256) viaja en Authorization: Bearer y dura 30 días.
// ---------------------------------------------------------------------------
// El administrador inicial sale de las variables de entorno (nunca del código):
// si no están, la app funciona pero no se siembra ningún usuario.
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const ADMIN_NOMBRE = process.env.ADMIN_NOMBRE || 'Administrador';

async function asegurarAdmin() {
  if (!ADMIN_EMAIL || !ADMIN_PASS) {
    console.log('sin ADMIN_EMAIL / ADMIN_PASS: no se siembra administrador');
    return;
  }
  try {
    const ya = await q("select id from usuarios where rol = 'admin' limit 1");
    if (ya.rowCount) return;
    await q(
      `insert into usuarios (nombre, email, rol, pass_hash, activo)
       values ($1, lower($2), 'admin', $3, true)
       on conflict (email) do nothing`,
      [ADMIN_NOMBRE, ADMIN_EMAIL, hashSecreto(ADMIN_PASS)]);
    console.log('usuario administrador creado:', ADMIN_EMAIL);
  } catch (e) {
    console.error('no se pudo crear el administrador:', e.message);
  }
}

const RUTAS_LIBRES = ['/api/login', '/api/login-pin', '/api/health'];

// Qué rol mínimo pide cada ruta (el admin puede todo).
function rolMinimo(url, metodo) {
  const m = metodo || 'GET';
  if (url.startsWith('/api/usuarios') || url.startsWith('/api/roles')) return 3;
  if (/^\/api\/(areas|maquinas|causas|especies|productos|demo|simulacion)/.test(url) && m !== 'GET') return 3;
  if (url.startsWith('/api/settings')) return 2;
  if (url.startsWith('/api/analisis')) return 2;
  if (url.startsWith('/api/turnos')) return 2;
  if (url.startsWith('/api/procesos') && m !== 'GET') return 2;
  if (url.startsWith('/api/recetas')) return 2;
  if (url.startsWith('/api/lineas') && m !== 'GET') return 2;
  if (url.startsWith('/api/historial')) return 2;
  return 1;
}

app.addHook('onRequest', async (req, reply) => {
  const url = String(req.url || '').split('?')[0];
  if (!url.startsWith('/api/')) return;                     // assets y SPA
  if (RUTAS_LIBRES.includes(url)) return;

  const cabecera = req.headers.authorization || '';
  const token = cabecera.startsWith('Bearer ') ? cabecera.slice(7) : null;
  const sesion = verificarToken(token);
  if (!sesion) return reply.code(401).send({ error: 'sesión vencida, volvé a entrar' });

  req.usuario = sesion;                                     // { id, nombre, rol, nivel }
  const minimo = rolMinimo(url, req.method);
  const nivel = Number(sesion.nivel) || ROLES[sesion.rol] || 0;
  if (nivel < minimo) {
    return reply.code(403).send({ error: 'tu rol no tiene permiso para esto' });
  }
});

// ---- login y usuarios ----
app.get('/api/health', async () => ({ ok: true, ahora: new Date().toISOString() }));

app.post('/api/login', async (req, reply) => {
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  const pass = String(b.pass || '');
  if (!email || !pass) return reply.code(400).send({ error: 'correo y contraseña son obligatorios' });
  try {
    const r = await q('select * from usuarios where lower(email) = $1 limit 1', [email]);
    const u = r.rows[0];
    if (!u || !u.activo || !u.pass_hash || !verificarSecreto(pass, u.pass_hash)) {
      return reply.code(401).send({ error: 'correo o contraseña incorrectos' });
    }
    if (u.bloqueado_hasta && new Date(u.bloqueado_hasta) > new Date()) {
      return reply.code(429).send({ error: 'usuario bloqueado por intentos fallidos' });
    }
    const nr = await q('select nivel from roles where codigo = $1', [u.rol]);
    const nivel = nr.rows[0] ? nr.rows[0].nivel : (ROLES[u.rol] || 1);
    // Con correo y contraseña entra sólo el administrador; el resto usa su PIN.
    if (nivel < 3) {
      return reply.code(403).send({ error: 'los usuarios entran con su PIN' });
    }
    await q('update usuarios set ultimo_acceso = now(), intentos = 0, bloqueado_hasta = null where id = $1', [u.id]);
    const datos = { id: u.id, nombre: u.nombre, rol: u.rol, email: u.email, nivel };
    return { token: firmarToken(datos), usuario: datos, expira_en_dias: DIAS_TOKEN };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

app.post('/api/login-pin', async (req, reply) => {
  const pin = String((req.body || {}).pin || '');
  if (!pinValido(pin)) return reply.code(400).send({ error: 'PIN inválido' });
  try {
    const r = await q(
      `select u.*, coalesce(ro.nivel, 1) as nivel
         from usuarios u left join roles ro on ro.codigo = u.rol
        where u.activo and u.pin_hash is not null
          and (u.bloqueado_hasta is null or u.bloqueado_hasta < now())
        order by ro.nivel desc, u.nombre`);
    let encontrado = null;
    for (const u of r.rows) {
      if (verificarSecreto(pin, u.pin_hash)) { encontrado = u; break; }
    }
    if (!encontrado) return reply.code(401).send({ error: 'PIN incorrecto' });
    await q('update usuarios set ultimo_acceso = now() where id = $1', [encontrado.id]);
    const datos = { id: encontrado.id, nombre: encontrado.nombre, rol: encontrado.rol,
                    nivel: encontrado.nivel || 1 };
    return { token: firmarToken(datos), usuario: datos, expira_en_dias: DIAS_TOKEN };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

app.get('/api/me', async (req) => {
  const r = await q(
    `select u.id, u.nombre, u.email, u.rol, u.activo, coalesce(ro.nivel, 1) as nivel
       from usuarios u left join roles ro on ro.codigo = u.rol
      where u.id = $1`, [req.usuario.id]);
  return r.rows[0] || req.usuario;
});

// ---- roles: catálogo con nivel (1 operador, 2 supervisor, 3 administrador) ----
app.get('/api/roles', async () => {
  const r = await q('select codigo, nombre, nivel from roles order by nivel, nombre');
  return { roles: r.rows };
});

app.post('/api/roles', async (req, reply) => {
  const b = req.body || {};
  const nombre = texto(b.nombre, 40);
  const nivel = Number(b.nivel);
  if (!nombre) return reply.code(400).send({ error: 'poné un nombre para el rol' });
  if (![1, 2, 3].includes(nivel)) return reply.code(400).send({ error: 'elegí el nivel del rol' });
  try {
    const r = await q(
      'insert into roles (codigo, nombre, nivel) values ($1, $2, $3) returning codigo, nombre, nivel',
      [slug(nombre), nombre, nivel]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'ya existe un rol con ese nombre' : e.message });
  }
});

app.get('/api/usuarios', async () => {
  const r = await q(`select id, nombre, email, rol, activo, creado_en, ultimo_acceso,
                            (pin_hash is not null) as tiene_pin
                       from usuarios order by rol, nombre`);
  return { usuarios: r.rows };
});

app.post('/api/usuarios', async (req, reply) => {
  const b = req.body || {};
  const nombre = texto(b.nombre);
  const email = texto(b.email) ? String(b.email).trim().toLowerCase() : null;
  const rol = texto(b.rol, 40) || 'operador';
  if (!nombre) return reply.code(400).send({ error: 'el nombre es obligatorio' });
  const rolOk = await q('select 1 from roles where codigo = $1', [rol]);
  if (!rolOk.rowCount) return reply.code(400).send({ error: 'ese rol no existe' });
  if (b.pin && !pinValido(b.pin)) return reply.code(400).send({ error: 'el PIN debe tener 4 a 6 dígitos' });
  const rolNivel = (await q('select nivel from roles where codigo = $1', [rol])).rows[0]?.nivel || 1;
  if (rolNivel >= 3) {
    if (!b.pass) return reply.code(400).send({ error: 'un administrador necesita contraseña' });
    if (!email) return reply.code(400).send({ error: 'un administrador necesita correo' });
  } else if (!b.pin) {
    return reply.code(400).send({ error: 'poné un PIN de 4 a 6 dígitos para la tablet' });
  }
  try {
    const r = await q(
      `insert into usuarios (nombre, email, rol, pass_hash, pin_hash, activo)
       values ($1, $2, $3, $4, $5, true)
       returning id, nombre, email, rol, activo, (pin_hash is not null) as tiene_pin`,
      [nombre, email, rol,
       b.pass ? hashSecreto(b.pass) : null,
       b.pin ? hashSecreto(String(b.pin)) : null]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'ese correo ya está en uso' : e.message });
  }
});

app.put('/api/usuarios/:id', async (req, reply) => {
  const b = req.body || {};
  const id = Number(req.params.id);
  try {
    const r = await q(
      `update usuarios set
          nombre = coalesce($2, nombre),
          email  = coalesce(lower($3), email),
          rol    = coalesce($4, rol),
          activo = coalesce($5, activo)
        where id = $1
        returning id, nombre, email, rol, activo, (pin_hash is not null) as tiene_pin`,
      [id, texto(b.nombre) || null,
       b.email === undefined ? null : (String(b.email || '').trim().toLowerCase() || null),
       ['admin', 'supervisor', 'operador'].includes(b.rol) ? b.rol : null,
       b.activo === undefined ? null : Boolean(b.activo)]);
    if (!r.rowCount) return reply.code(404).send({ error: 'usuario no existe' });
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'ese correo ya está en uso' : e.message });
  }
});

app.post('/api/usuarios/:id/clave', async (req, reply) => {
  const b = req.body || {};
  const id = Number(req.params.id);
  if (!b.pin && !b.pass) return reply.code(400).send({ error: 'mandá un PIN o una contraseña' });
  if (b.pin && !pinValido(b.pin)) return reply.code(400).send({ error: 'el PIN debe tener 4 a 6 dígitos' });
  try {
    const r = await q(
      `update usuarios set
          pin_hash  = case when $2 then $3 else pin_hash end,
          pass_hash = case when $4 then $5 else pass_hash end
        where id = $1
        returning id, (pin_hash is not null) as tiene_pin`,
      [id, Boolean(b.pin), b.pin ? hashSecreto(String(b.pin)) : null,
       Boolean(b.pass), b.pass ? hashSecreto(String(b.pass)) : null]);
    if (!r.rowCount) return reply.code(404).send({ error: 'usuario no existe' });
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

asegurarAdmin();

// En local, cada carga del HTML invalida la caché del navegador: evita quedarse
// con un build viejo servido por el service worker.
app.addHook('onSend', async (req, reply, payload) => {
  const host = req.headers.host || '';
  if (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) &&
      req.method === 'GET' &&
      (req.url === '/' || req.url.startsWith('/?'))) {
    reply.header('Clear-Site-Data', '"cache"');
  }
  return payload;
});

// Una tablet que sincroniza es una tablet real: se registra sola la primera vez.
async function asegurarDispositivo(id) {
  if (!id) return;
  await q(`insert into dispositivos (id, nombre, ultima_sincronizacion)
           values ($1, $1, now())
           on conflict (id) do update set ultima_sincronizacion = now()`, [id]);
}

// ---------------- catálogo ----------------
app.get('/api/catalogo', async () => {
  // El turno se asegura en una sentencia aparte: si se llamara dentro del SELECT,
  // la fila recién insertada no sería visible para esa misma sentencia.
  await q('select fn_asegurar_turno(now())');
  const [areas, maquinas, categorias, causas, turno, maquinaCausas, generalAbierta] = await Promise.all([
    q('select id, codigo, nombre from areas where activa order by orden, nombre'),
    q(`select id, area_id, codigo, nombre, nombre_corto, criticidad
         from maquinas where activa order by area_id, orden, nombre`),
    q('select id, codigo, nombre, icono, color from categorias_falla where activa order by orden'),
    q(`select id, categoria_id, codigo, descripcion, es_planificada, requiere_comentario, direccion,
              fuera_servicio
         from codigos_causa where activo order by categoria_id, descripcion`),
    q(`select t.id, t.fecha, t.nombre, t.supervisor, t.proceso_id, t.cerrado,
              r.nombre as proceso
         from turnos t
         left join recetas r on r.id = t.proceso_id
        where t.id = fn_turno_para(now())`),
    q('select maquina_id, codigo_causa_id from maquina_causas'),
    q(`select id, hora_inicio, personas, areas from detenciones_generales
        where hora_fin is null order by hora_inicio desc limit 1`),
    q('select * from v_receta_etapas'),
    q('select id, proceso_id, cerrado from turnos where id = fn_turno_para(now())'),
    q(`select id, linea_id, linea, proceso, archivada_en, usuario
         from v_lineas_archivadas where reactivada_en is null
        order by archivada_en desc limit 40`)
  ]);
  return {
    general: generalAbierta.rows[0] || null,
    areas: areas.rows,
    maquinas: maquinas.rows,
    categorias: categorias.rows,
    causas: causas.rows,
    maquina_causas: maquinaCausas.rows,
    turno: turno.rows[0] || null,
    ahora: new Date().toISOString()
  };
});

// ---------------- asistencia del día (base de UCO) ----------------
// La asistencia vive en la base de UCO (tabla registros). Se consultan sólo los
// agregados por línea y función a través de funciones de esa base: no sale ningún
// nombre ni ficha, únicamente cuántas personas hay en cada puesto.
const ASIS_URL = process.env.UCO_SUPABASE_URL || null;
const ASIS_KEY = process.env.UCO_SUPABASE_ANON_KEY || null;

function diaLocal() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Punta_Arenas', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

// Personas de la asistencia que tienen especie: son las áreas de producción, las que
// se afectan cuando hay una detención general (corte de luz, desabastecimiento).
async function personasConEspecie(fecha) {
  if (!ASIS_URL || !ASIS_KEY) return { personas: 0, areas: [], especies: {} };
  const cab = { apikey: ASIS_KEY, authorization: `Bearer ${ASIS_KEY}`, 'content-type': 'application/json' };
  try {
    const r = await fetch(`${ASIS_URL}/rest/v1/rpc/asistencia_especie`,
      { method: 'POST', headers: cab, body: JSON.stringify({ p_fecha: fecha }) });
    if (!r.ok) return { personas: 0, areas: [], especies: {} };
    const filas = await r.json();
    const porArea = new Map();
    const especies = {};
    for (const f of filas) {
      if (!f.especie) continue;
      const k = String(f.linea || '').trim().toUpperCase();
      porArea.set(k, Math.max(porArea.get(k) || 0, Number(f.personas) || 0));
      especies[k] = f.especie;
    }
    return {
      personas: [...porArea.values()].reduce((a, b) => a + b, 0),
      areas: [...porArea.keys()],
      especies
    };
  } catch { return { personas: 0, areas: [], especies: {} }; }
}

// Hora de término del proceso de un día según la asistencia (max proceso_termino).
// La asistencia guarda la hora local como si fuera UTC: se devuelve en ISO -03:00.
async function finAsistencia(fecha) {
  if (!ASIS_URL || !ASIS_KEY) return null;
  const cab = { apikey: ASIS_KEY, authorization: `Bearer ${ASIS_KEY}`, 'content-type': 'application/json' };
  try {
    const r = await fetch(`${ASIS_URL}/rest/v1/rpc/asistencia_fin`,
      { method: 'POST', headers: cab, body: JSON.stringify({ p_fecha: fecha }) });
    if (!r.ok) return null;
    const v = await r.json();
    const txt = String(v || '');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(txt)) return null;
    return `${txt.slice(0, 10)}T${txt.slice(11, 16)}:00-03:00`;
  } catch { return null; }
}

// id de especie (la crea si la asistencia trae una que no está) y de producto (sólo busca).
async function idEspecieCat(nombre) {
  if (!nombre) return null;
  const original = String(nombre).trim();
  const busca = original.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const r = await q(`select id from especies
                      where upper(normalize(nombre, NFD)) like '%' || $1 || '%'
                         or upper(normalize(codigo, NFD)) = $1 limit 1`, [busca]);
  if (r.rowCount) return r.rows[0].id;
  const codigo = busca.replace(/[^A-Z0-9]+/g, '-').slice(0, 24) || 'ESPECIE';
  const nueva = await q(`insert into especies (codigo, nombre, activa)
                         values ($1, $2, true)
                         on conflict (codigo) do update set nombre = excluded.nombre
                         returning id`,
    [codigo, original.charAt(0).toUpperCase() + original.slice(1).toLowerCase()]);
  return nueva.rows[0]?.id || null;
}
async function idProductoCat(nombre) {
  if (!nombre) return null;
  const busca = String(nombre).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const r = await q(`select id from productos
                      where upper(normalize(nombre, NFD)) = $1
                         or upper(normalize(codigo, NFD)) = $1
                         or upper(normalize(nombre, NFD)) like $1 || '%'
                         or $1 like upper(normalize(nombre, NFD)) || '%'
                      order by (upper(normalize(nombre, NFD)) = $1 or upper(normalize(codigo, NFD)) = $1) desc, id asc
                      limit 1`, [busca]);
  return r.rows[0]?.id || null;
}

app.get('/api/asistencia', async (req, reply) => {
  if (!ASIS_URL || !ASIS_KEY) {
    return reply.code(503).send({ error: 'la asistencia no está configurada (UCO_SUPABASE_URL / UCO_SUPABASE_ANON_KEY)' });
  }
  const hoy = diaLocal();
  const pedida = String(req.query?.fecha || '');
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(pedida) ? pedida : hoy;
  const cab = { apikey: ASIS_KEY, authorization: `Bearer ${ASIS_KEY}`, 'content-type': 'application/json' };
  try {
    const rpc = (fn) => fetch(`${ASIS_URL}/rest/v1/rpc/${fn}`,
      { method: 'POST', headers: cab, body: JSON.stringify({ p_fecha: fecha }) });
    let r = await rpc('asistencia_armado_dia');
    if (!r.ok && r.status === 404) r = await rpc('asistencia_armado');   // versión anterior
    const u = await fetch(`${ASIS_URL}/rest/v1/rpc/asistencia_ultima`,
      { method: 'POST', headers: cab, body: '{}' });
    if (!r.ok) return reply.code(502).send({ error: `la asistencia respondió ${r.status}` });
    const filas = await r.json();
    const ultima = u.ok ? await u.json() : null;
    const porLinea = new Map();
    let exacto = true;
    for (const f of filas) {
      const clave = String(f.linea || '').trim().toUpperCase();
      if (!clave) continue;
      if (!porLinea.has(clave)) porLinea.set(clave, { linea: clave, personas: 0, funciones: [] });
      const a = porLinea.get(clave);
      const total = Number(f.personas_linea);
      if (Number.isFinite(total)) a.personas = Math.max(a.personas, total);
      else { a.personas += Number(f.personas) || 0; exacto = false; }
      a.funciones.push({
        nombre: String(f.funcion || '').trim().toUpperCase() || 'SIN FUNCIÓN',
        personas: Number(f.personas) || 0
      });
    }
    // La asistencia guarda la hora local del proceso como si fuera UTC (08:00 +00
    // con la planta a las 08:00): se toma la hora tal cual y se marca en Punta Arenas.
    const horaInicio = String(filas.find(f => f && f.inicio)?.inicio || '');
    const inicio = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(horaInicio)
      ? `${horaInicio}:00-03:00` : null;
    // Equipos que se alimentan de funciones de la asistencia (empaque): cada máquina
    // suma las personas de las funciones que tiene mapeadas en maquinas.funciones_asistencia.
    let equipos = [];
    try {
      const mapa = await q(`select id, nombre_corto, funciones_asistencia
                              from maquinas where funciones_asistencia is not null and activa`);
      equipos = mapa.rows.map((m) => {
        const buscadas = (m.funciones_asistencia || []).map((f) => String(f).toUpperCase().trim());
        const usadas = filas.filter((f) => buscadas.includes(String(f.funcion || '').toUpperCase().trim()));
        return {
          maquina_id: m.id,
          nombre: m.nombre_corto,
          personas: usadas.reduce((a, f) => a + (Number(f.personas) || 0), 0),
          funciones: usadas.map((f) => ({ nombre: f.funcion, personas: Number(f.personas) || 0 }))
        };
      }).filter((e) => e.personas > 0);
    } catch { equipos = []; }

    // Tramos del día y detalle por línea: se arman más abajo con el detalle por
    // operación (asistencia_detalle_op) y los «activos» (último tramo por persona).
    let inicios = [];
    let detallePorLinea = {};
    let activosPorLinea = {};

    // la especie marca las áreas de producción: las líneas sin especie (servicios,
    // materia prima, subproducto) quedan fuera del armado
    let especies = {};
    try { especies = (await personasConEspecie(fecha)).especies || {}; } catch { especies = {}; }
    // detalle por línea, tramos e «activos» (último tramo de cada persona)
    try {
      let rd = await fetch(`${ASIS_URL}/rest/v1/rpc/asistencia_detalle_op`,
        { method: 'POST', headers: cab, body: JSON.stringify({ p_fecha: fecha }) });
      if (!rd.ok) {
        rd = await fetch(`${ASIS_URL}/rest/v1/rpc/asistencia_armado_detalle`,
          { method: 'POST', headers: cab, body: JSON.stringify({ p_fecha: fecha }) });
      }
      if (rd.ok) {
        const fd = await rd.json();
        // personas por hora de inicio (tramos) y detalle de cada tramo
        const porHora = new Map();
        for (const x of fd) {
          const k = String(x.linea || '').trim().toUpperCase();
          const hh = String(x.tramo || '').slice(11, 16);
          if (!hh) continue;
          if (!porHora.has(hh)) porHora.set(hh, { personas: 0, lineas: new Set(), especies: new Map(), detalle: [] });
          const h = porHora.get(hh);
          h.personas += Number(x.personas) || 0;
          h.lineas.add(k);
          if (x.especie) h.especies.set(x.especie, (h.especies.get(x.especie) || 0) + (Number(x.personas) || 0));
          if (!h.detalle.some((z) => z.linea === k)) {
            h.detalle.push({ linea: k, especie: x.especie || null, producto: x.producto || null,
                             operacion: x.operacion || null });
          }
        }
        // tramos del día: horas donde cambia gente/proceso (>= 5 personas; los
        // arranques sueltos de 1–3 personas no son un cambio de proceso)
        inicios = [...porHora.entries()]
          .filter(([, h]) => h.personas >= 5)
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([hh, h]) => ({
            hora: hh,
            iso: `${fecha}T${hh}:00-03:00`,
            personas: h.personas,
            lineas: [...h.lineas],
            especie: [...h.especies.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null,
            detalle: h.detalle
          }));

        // Activos: el último tramo de cada persona (estado «Activo» del registro de
        // UCO); la dotación y las secciones de la línea son las de esa gente.
        try {
          const ra = await fetch(`${ASIS_URL}/rest/v1/rpc/asistencia_activos`,
            { method: 'POST', headers: cab, body: JSON.stringify({ p_fecha: fecha }) });
          if (ra.ok) {
            const fa = await ra.json();
            for (const x of (Array.isArray(fa) ? fa : [])) {
              const k = String(x.linea || '').trim().toUpperCase();
              const a = (activosPorLinea[k] = activosPorLinea[k] || { personas: 0, detalle: [] });
              a.personas = Math.max(a.personas, Number(x.personas_linea) || 0);
              a.detalle.push({
                nombre: String(x.funcion || '').trim().toUpperCase() || 'SIN FUNCIÓN',
                personas: Number(x.personas) || 0,
                especie: x.especie || null, producto: x.producto || null, operacion: x.operacion || null
              });
            }
          }
        } catch { activosPorLinea = {}; }
        for (const k of Object.keys(activosPorLinea)) detallePorLinea[k] = activosPorLinea[k].detalle;

        // Qué funciones corresponden al producto según el catálogo de producción de
        // UCO: p. ej. FILETE no tiene DESPARASITADO ni DESCABEZADO (eso es de HG),
        // aunque la asistencia arrastre la función de la mañana.
        const cacheValidas = new Map();
        const validasDe = async (producto) => {
          if (!producto) return null;
          const k = String(producto).toUpperCase();
          if (!cacheValidas.has(k)) {
            let set = null;
            try {
              const rf = await fetch(`${ASIS_URL}/rest/v1/rpc/asistencia_funciones_producto`,
                { method: 'POST', headers: cab, body: JSON.stringify({ p_producto: producto }) });
              if (rf.ok) {
                const fj = await rf.json();
                if (Array.isArray(fj) && fj.length) {
                  set = new Set(fj.map((y) => String(y.funcion || '').trim().toUpperCase()));
                }
              }
            } catch { /* sin catálogo se dejan todas */ }
            cacheValidas.set(k, set);
          }
          return cacheValidas.get(k);
        };
        for (const k of Object.keys(detallePorLinea)) {
          const filasL = detallePorLinea[k];
          const salida = [];
          for (const f of filasL) {
            // cada función se valida contra el catálogo de SU producto
            const validas = f.producto ? await validasDe(f.producto) : null;
            if (!validas || validas.has(f.nombre)) salida.push(f);
          }
          detallePorLinea[k] = salida;
        }
      }
    } catch { detallePorLinea = {}; }

    const hayActivos = Object.keys(activosPorLinea).length > 0;
    const lineas = [...porLinea.values()]
      .filter((l) => !hayActivos || activosPorLinea[l.linea])
      .map((l) => {
        const act = activosPorLinea[l.linea] || null;
        const det = detallePorLinea[l.linea] || null;
        const porProd = new Map();
        const porEsp = new Map();
        for (const f of (det || [])) {
          if (f.producto) porProd.set(f.producto, (porProd.get(f.producto) || 0) + f.personas);
          if (f.especie) porEsp.set(f.especie, (porEsp.get(f.especie) || 0) + f.personas);
        }
        const producto = [...porProd.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
        // la especie sale del detalle del tramo vigente (la de más gente); el mapa
        // por línea puede quedar con la especie vieja cuando la línea cambió de producto
        const especieDet = [...porEsp.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
        const operacion = (det || []).map((x) => x.operacion).find(Boolean) || null;
        return { ...l, personas: act ? act.personas : l.personas,
                 especie: especieDet || especies[l.linea] || null, producto, operacion, detalle: det };
      })
      .sort((a, b) => a.linea.localeCompare(b.linea));
    // especie del día: la de la línea con más gente (para marcarla en las líneas armadas)
    const especie = lineas
      .filter((l) => l.especie)
      .sort((a, b) => b.personas - a.personas)[0]?.especie || null;

    // la hora de inicio del proceso es el primer tramo con gente (no el min() de la
    // asistencia, que puede ser una marcación aislada de madrugada)
    const inicioReal = inicios.length ? inicios[0].iso : inicio;
    // hora de término que informa la asistencia (P. Término): con eso se cierra el
    // corte cuando el proceso ya terminó (si todavía no llegó, no se toca)
    const fin = await finAsistencia(fecha);
    return { fecha, hoy, ultima, exacto, inicio: inicioReal, fin, inicios, equipos, lineas, especie };
  } catch (e) {
    return reply.code(502).send({ error: 'no pude leer la asistencia: ' + e.message });
  }
});

// ---------------- líneas y tramas ----------------
app.get('/api/lineas', async () => {
  const [lineas, trama, funciones] = await Promise.all([
    q(`select v.*, l.personas_afectadas, l.clave,
              (select e.nombre from especies e where e.id = l.especie_id) as especie,
              (select p.nombre from productos p where p.id = l.producto_id) as producto
         from v_linea_estado v join lineas l on l.id = v.linea_id
        order by v.orden, v.nombre`),
    q(`select lm.linea_id, lm.posicion, lm.rama, lm.detiene_linea, lm.fin_linea, lm.pos_x, lm.pos_y,
              m.id as maquina_id, m.codigo, m.nombre, m.nombre_corto, m.criticidad,
              a.nombre as area
         from linea_maquinas lm
         join maquinas m on m.id = lm.maquina_id
         join areas a on a.id = m.area_id
        order by lm.linea_id, lm.posicion, lm.rama`),
    q(`select id, linea_id, nombre, personas, orden
         from linea_funciones order by linea_id, orden, id`)
  ]);
  const conexiones = await q('select linea_id, desde_maquina_id, hasta_maquina_id from linea_conexiones');
  return { lineas: lineas.rows, trama: trama.rows,
           conexiones: conexiones.rows, funciones: funciones.rows };
});

// Orden del flujo de las líneas de HG (producto HG): grupos de secciones por etapa;
// las de una misma etapa comparten columna y se reparten en ramas. La tarjeta de
// Eventualidades (equipo propio) va primero, en su propia columna.
const ORDEN_HG = [
  ['ABASTECIMIENTO', 'CLASIFICADO MP'],
  ['DESCABEZADO', 'DESPARASITADO', 'ORDENADO', 'LIMPIEZA'],
  ['CALIBRADO', 'MOLDEO'],
  ['DOSIFICADO', 'APOYO'],
  ['PALETIZADO'],
  ['ARMADO DE CAJAS']
];

// Armado del día desde la asistencia: deja la dotación de cada línea y sus funciones.
// El que arma el proceso es el tablero (mismas líneas del turno), acá sólo se graban
// las personas para que los indicadores salgan con la gente real del día.
app.put('/api/lineas/armado', async (req, reply) => {
  const filas = Array.isArray(req.body?.lineas) ? req.body.lineas : [];
  const maquinasArmado = Array.isArray(req.body?.maquinas) ? req.body.maquinas : [];
  if (!filas.length && !maquinasArmado.length) {
    return reply.code(400).send({ error: 'no hay líneas ni equipos para cargar' });
  }
  const hechas = [];
  // catálogos para resolver especie y producto de las secciones sin ir a la base por cada una
  const normCat = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
  let espCat = [];
  let prodCat = [];
  try {
    const [re, rp] = await Promise.all([
      q('select id, nombre, codigo from especies'),
      q('select id, nombre, codigo from productos')
    ]);
    espCat = re.rows.map((r) => ({ id: r.id, n: normCat(r.nombre), c: normCat(r.codigo) }));
    prodCat = rp.rows.map((r) => ({ id: r.id, n: normCat(r.nombre), c: normCat(r.codigo) }));
  } catch { /* sin catálogos se usan null */ }
  const buscarEspecie = async (nombre) => {
    if (!nombre) return null;
    const b = normCat(nombre);
    const hit = espCat.find((x) => x.n === b || x.c === b || x.n.includes(b));
    if (hit) return hit.id;
    const codigo = b.replace(/[^A-Z0-9]+/g, '-').slice(0, 24) || 'ESPECIE';
    const r = await q(`insert into especies (codigo, nombre, activa) values ($1, $2, true)
                       on conflict (codigo) do update set nombre = excluded.nombre returning id`,
      [codigo, String(nombre).trim().toLowerCase().replace(/^\w/, (c) => c.toUpperCase())]);
    const id = r.rows[0]?.id || null;
    if (id) espCat.push({ id, n: b, c: codigo });
    return id;
  };
  const buscarProducto = (nombre) => {
    if (!nombre) return null;
    const b = normCat(nombre);
    const hit = prodCat.find((x) => x.n === b || x.c === b || x.n.startsWith(b));
    return hit ? hit.id : null;
  };

  try {
    // Una línea por CLAVE de la asistencia (LÍNEA 1, LÍNEA 2, LÍNEA 3, EMPAQUE…).
    // Si la clave cambia de producto se actualiza ESA línea (nombre, especie,
    // producto y secciones); no se crea una línea nueva.
    const resolverClave = async (clave, o = {}) => {
      const k = String(clave || '').trim().toUpperCase();
      if (!k) return null;
      const esp = o.especie ? String(o.especie).trim() : null;
      const prod = o.producto ? String(o.producto).trim() : null;
      const op = /MECANIZAD/i.test(String(o.operacion || '')) ? 'MECANIZADA' : 'MANUAL';
      const esServicio = k === 'EMPAQUE' || k === 'SUBPRODUCTO';
      const nombre = esServicio ? k : `LÍNEA ${k} · ${String(esp || '').toUpperCase()} · ${op}`.slice(0, 90);
      const byClave = await q(`select id from lineas where upper(coalesce(clave,'')) = $1 order by id limit 1`, [k]);
      if (byClave.rowCount) return byClave.rows[0].id;
      const slugOp = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 40);
      const codigo = esServicio ? k : (`L${k}-${slugOp(esp)}-${slugOp(op)}`).slice(0, 60);
      const ex = await q('select id from lineas where codigo = $1 limit 1', [codigo]);
      if (ex.rowCount) {
        await q('update lineas set clave = $2 where id = $1', [ex.rows[0].id, k]);
        return ex.rows[0].id;
      }
      const espId = esp ? await idEspecieCat(esp) : null;
      const prodId = prod ? await idProductoCat(prod) : null;
      const ord = (await q('select coalesce(max(orden), 0) + 1 as o from lineas')).rows[0].o;
      const ins = await q(`insert into lineas (codigo, nombre, orden, activa, especie_id, producto_id, personas_afectadas, clave)
                           values ($1, $2, $3, true, $4, $5, 0, $6) returning id`,
        [codigo, nombre || `LÍNEA ${k}`, Number(ord), espId, prodId, k]);
      hechas.push({ linea_id: ins.rows[0].id, nueva: true, nombre });
      return ins.rows[0].id;
    };

    for (const f of filas) {
      let id = Number(f?.linea_id) || null;
      const claveF = f?.clave ? String(f.clave).trim().toUpperCase() : null;
      if (!Number.isInteger(id) && claveF) id = await resolverClave(claveF, f);
      if (!Number.isInteger(id) && f?.crear) {
        // línea nueva por especie + producto: el tablero no tenía una para ese proceso
        const c = f.crear || {};
        const codigo = String(c.codigo || '').trim().toUpperCase().slice(0, 60);
        const nombre = String(c.nombre || '').trim().slice(0, 90);
        if (!codigo || !nombre) continue;
        const ex = await q('select id from lineas where codigo = $1 limit 1', [codigo]);
        if (ex.rowCount) {
          id = ex.rows[0].id;
        } else {
          const espId = c.especie ? await idEspecieCat(c.especie) : null;
          const prodId = await idProductoCat(c.producto);
          const ord = (await q('select coalesce(max(orden), 0) + 1 as o from lineas')).rows[0].o;
          const ins = await q(`insert into lineas (codigo, nombre, orden, activa, especie_id, producto_id, personas_afectadas, clave)
                               values ($1, $2, $3, true, $4, $5, 0, $6) returning id`,
            [codigo, nombre, Number(ord), espId, prodId, f.clave ? String(f.clave).trim().toUpperCase() : null]);
          id = ins.rows[0].id;
          hechas.push({ linea_id: id, nueva: true, nombre });
        }
      }
      if (!Number.isInteger(id)) continue;
      // la línea toma nombre, especie y producto de SU tramo (el producto cambia
      // sin cambiar de línea)
      if (claveF) {
        const espF = f?.especie ? String(f.especie).trim() : null;
        const prodF = f?.producto ? String(f.producto).trim() : null;
        const opF = /MECANIZAD/i.test(String(f?.operacion || '')) ? 'MECANIZADA' : 'MANUAL';
        const esServ = claveF === 'EMPAQUE' || claveF === 'SUBPRODUCTO';
        const nombreF = esServ ? claveF : `LÍNEA ${claveF} · ${String(espF || '').toUpperCase()} · ${opF}`.slice(0, 90);
        const espId = espF ? await idEspecieCat(espF) : null;
        const prodId = prodF ? await idProductoCat(prodF) : null;
        await q('update lineas set nombre = $2, especie_id = $3, producto_id = $4, clave = $5 where id = $1',
          [id, nombreF, espId, prodId, claveF]);
      }
      // la dotación y las funciones de la línea son las de su tramo (detalle); si no
      // viene detalle (listado pegado a mano) se usa el total de la línea del día
      const detalle = (Array.isArray(f?.detalle) && f.detalle.length) ? f.detalle : null;
      const personas = detalle
        ? Math.max(0, Math.min(9999, Math.round(detalle.reduce((a, x) => a + (Number(x?.personas) || 0), 0))))
        : Math.max(0, Math.min(9999, Math.round(Number(f?.personas) || 0)));
      const r = await q('update lineas set personas_afectadas = $2 where id = $1 returning id', [id, personas]);
      if (!r.rowCount) continue;
      const funcs = detalle || (Array.isArray(f?.funciones) ? f.funciones : null);
      if (funcs) {
        const limpias = funcs
          .map((x, i) => ({ nombre: String(x?.nombre ?? '').trim().slice(0, 60),
                            personas: Math.max(0, Math.min(999, Math.round(Number(x?.personas) || 0))),
                            orden: i + 1 }))
          .filter(x => x.nombre);
        await q('delete from linea_funciones where linea_id = $1', [id]);
        if (limpias.length) {
          await q(`insert into linea_funciones (linea_id, nombre, personas, orden)
                   select $1, t.nombre, t.personas, t.orden
                     from unnest($2::text[], $3::int[], $4::int[]) as t(nombre, personas, orden)`,
            [id, limpias.map(x => x.nombre), limpias.map(x => x.personas), limpias.map(x => x.orden)]);
        }
      }
      // Secciones: equipos manuales con las funciones de la asistencia. Las funciones
      // que ya tienen un equipo mapeado (túnel, loteadora, IQF 10 kilos…) actualizan
      // ese equipo; el resto son secciones.
      const listaTodo = (Array.isArray(f?.detalle) && f.detalle.length
        ? f.detalle
        : (Array.isArray(f?.funciones) ? f.funciones : []))
        .map((x) => ({
          nombre: String(x?.nombre || '').trim().toUpperCase(),
          personas: Math.max(0, Math.min(999, Math.round(Number(x?.personas) || 0))),
          especie: x?.especie ? String(x.especie).trim() : null,
          producto: x?.producto ? String(x.producto).trim() : null
        })).filter((x) => x.nombre);

      if (req.body?.secciones === true && listaTodo.length) {
        const mapeo = await q(`select id, funciones_asistencia from maquinas
                                where funciones_asistencia is not null and activa`);
        const maquinaDeFuncion = new Map();
        for (const r of mapeo.rows) {
          for (const fn of (r.funciones_asistencia || [])) maquinaDeFuncion.set(String(fn).trim().toUpperCase(), r.id);
        }
        const gentePorMaquina = new Map();
        const lista = [];
        for (const fn of listaTodo) {
          const mid = maquinaDeFuncion.get(fn.nombre);
          if (mid) gentePorMaquina.set(mid, (gentePorMaquina.get(mid) || 0) + fn.personas);
          else lista.push(fn);
        }
        for (const [mid, p] of gentePorMaquina) {
          await q('update maquinas set personas_afectadas = $2 where id = $1', [mid, p]);
        }

        const primera = (await q(`select m.area_id from linea_maquinas lm join maquinas m on m.id = lm.maquina_id
                                   where lm.linea_id = $1 order by lm.posicion, lm.rama limit 1`, [id])).rows[0];
        const area = primera?.area_id || 1;
        const nomLinea = (await q('select nombre from lineas where id = $1', [id])).rows[0]?.nombre || `Línea ${id}`;

        const seccionIds = [];
        if (lista.length) {
          const veces = new Map();
          for (const x of lista) veces.set(x.nombre, (veces.get(x.nombre) || 0) + 1);
          const codigos = [];
          const nombres = [];
          const cortos = [];
          const gentes = [];
          const espIds = [];
          const prodIds = [];
          for (const fn of lista) {
            const repetida = veces.get(fn.nombre) > 1;
            codigos.push((`SEC-${id}-${slug(fn.nombre)}` + (fn.especie ? `-${slug(fn.especie)}` : '')
              + (fn.producto ? `-${slug(fn.producto)}` : '')).slice(0, 40));
            nombres.push(`${fn.nombre} · ${nomLinea} · ${fn.especie || 'sin especie'} · ${fn.producto || 'sin producto'}`.slice(0, 120));
            cortos.push((repetida && fn.producto ? `${fn.nombre} · ${fn.producto}` : fn.nombre).slice(0, 40));
            gentes.push(fn.personas);
            espIds.push(await buscarEspecie(fn.especie));
            prodIds.push(buscarProducto(fn.producto));
          }
          // Si el nombre de una sección ya existe en el área en OTRA máquina (una
          // sección vieja con el mismo rótulo, p. ej. la LÍNEA A · REINETA anterior a
          // las claves), se adopta esa máquina: se le pone este código y se la saca de
          // la otra línea. Si no, el insert choca contra unique (area_id, nombre).
          const codMap = new Map();
          const exCod = await q('select id, codigo, nombre from maquinas where codigo = any($1::text[])', [codigos]);
          const infoCod = new Map(exCod.rows.map((r) => [r.codigo, { id: r.id, nombre: r.nombre }]));
          for (const r of exCod.rows) codMap.set(r.codigo, r.id);
          const exNom = await q('select id, codigo, nombre from maquinas where area_id = $1 and nombre = any($2::text[])',
            [area, nombres]);
          const porNombre = new Map(exNom.rows.map((r) => [r.nombre, r]));
          const pendientes = [];
          for (let i = 0; i < codigos.length; i += 1) {
            const ya = codMap.get(codigos[i]);
            if (ya) {
              // si el nombre nuevo ya lo usa otra máquina, se libera renombrando esa
              const info = infoCod.get(codigos[i]);
              const otra = porNombre.get(nombres[i]);
              if (info && info.nombre !== nombres[i] && otra && otra.id !== ya) {
                await q(`update maquinas set nombre = left(nombre, 105) || ' (anterior)' where id = $1`, [otra.id]);
                porNombre.delete(nombres[i]);
              }
              pendientes.push(i);
              continue;
            }
            const otra = porNombre.get(nombres[i]);
            if (otra && otra.codigo !== codigos[i]) {
              await q(`update maquinas set codigo = $2, nombre_corto = $3, criticidad = 2, activa = true,
                                              personas_afectadas = $4, especie_id = $5, producto_id = $6
                          where id = $1`, [otra.id, codigos[i], cortos[i], gentes[i], espIds[i], prodIds[i]]);
              await q('delete from linea_maquinas where maquina_id = $1 and linea_id <> $2', [otra.id, id]);
              await q(`delete from linea_conexiones where linea_id <> $2
                          and (desde_maquina_id = $1 or hasta_maquina_id = $1)`, [otra.id, id]);
              codMap.set(codigos[i], otra.id);
              porNombre.delete(nombres[i]);
            } else {
              pendientes.push(i);
            }
          }
          if (pendientes.length) {
            const ups = await q(`
              insert into maquinas (area_id, codigo, nombre, nombre_corto, criticidad, activa,
                                    personas_afectadas, especie_id, producto_id)
              select $1, t.codigo, t.nombre, t.corto, 2, true, t.personas, t.esp, t.prod
                from unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::int[], $7::int[])
                  as t(codigo, nombre, corto, personas, esp, prod)
              on conflict (codigo) do update
                 set nombre = excluded.nombre, nombre_corto = excluded.nombre_corto,
                     personas_afectadas = excluded.personas_afectadas,
                     especie_id = excluded.especie_id, producto_id = excluded.producto_id
              returning id, codigo`,
              [area, pendientes.map((i) => codigos[i]), pendientes.map((i) => nombres[i]),
               pendientes.map((i) => cortos[i]), pendientes.map((i) => gentes[i]),
               pendientes.map((i) => espIds[i]), pendientes.map((i) => prodIds[i])]);
            for (const r of ups.rows) codMap.set(r.codigo, r.id);
          }
          for (let i = 0; i < codigos.length; i += 1) {
            const mid = codMap.get(codigos[i]);
            if (mid) seccionIds.push({ id: mid, nombre: lista[i].nombre });
          }
        }

        // En las líneas de HG las secciones van en el orden del flujo, por etapas
        // (las de la misma etapa comparten columna y se reparten en ramas):
        // DESPARASITADO → ABASTECIMIENTO/CLASIFICADO MP → DESCABEZADO/ORDENADO/LIMPIEZA
        // → CALIBRADO/MOLDEO → DOSIFICADO/APOYO → PALETIZADO → ARMADO DE CAJAS.
        const esHG = lista.length > 0 && lista.every((x) => /^HG/i.test(String(x.producto || '').trim()));
        // Rearma una línea: sus equipos propios (eventualidades primero, después
        // tríos y el resto en su orden) + las secciones al final.
        const rearmar = async (lineaId, secs, hg) => {
          const actuales = (await q(`select lm.maquina_id, m.nombre_corto, m.codigo, lm.detiene_linea
                                       from linea_maquinas lm join maquinas m on m.id = lm.maquina_id
                                      where lm.linea_id = $1 order by lm.posicion, lm.rama`, [lineaId])).rows;
          const propias = actuales.filter((x) => !/^SEC-/i.test(x.codigo || ''));
          const propiasOrden = [
            ...propias.filter((x) => /^EVENTUALIDAD/i.test(x.nombre_corto)),
            ...propias.filter((x) => /^TRIO\b/i.test(x.nombre_corto)),
            ...propias.filter((x) => !/^EVENTUALIDAD/i.test(x.nombre_corto) && !/^TRIO\b/i.test(x.nombre_corto))
          ];
          let filas;
          if (hg) {
            const normN = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
            const etapa = new Map();
            ORDEN_HG.forEach((grupo, gi) => grupo.forEach((nom, ri) => etapa.set(normN(nom), { pos: gi + 1, rama: ri + 1 })));
            filas = [];
            // los equipos propios (Eventualidades) van al inicio, una columna cada uno
            let base = 0;
            for (const x of propiasOrden) {
              base += 1;
              filas.push({ maquina_id: x.maquina_id, pos: base, rama: 1, cuello: !!x.detiene_linea });
            }
            let extra = base + ORDEN_HG.length;
            for (const s of secs) {
              const p = etapa.get(normN(s.nombre));
              if (p) filas.push({ maquina_id: s.id, pos: base + p.pos, rama: p.rama, cuello: false });
              else { extra += 1; filas.push({ maquina_id: s.id, pos: 100 + extra, rama: 1, cuello: false }); }
            }
            filas.sort((a, b) => a.pos - b.pos || a.rama - b.rama);
          } else {
            const candidatos = [...propiasOrden, ...secs.map((s) => ({ maquina_id: s.id, detiene_linea: false }))];
            const vistos = new Set();
            filas = candidatos
              .filter((x) => (vistos.has(x.maquina_id) ? false : (vistos.add(x.maquina_id), true)))
              .map((x, i) => ({ maquina_id: x.maquina_id, pos: i + 1, rama: 1, cuello: !!x.detiene_linea }));
          }
          const idsFinal = filas.map((x) => x.maquina_id);
          await q('delete from linea_maquinas where linea_id = $1', [lineaId]);
          await q(`delete from linea_conexiones where linea_id = $1
                    and (not (desde_maquina_id = any($2::int[])) or not (hasta_maquina_id = any($2::int[])))`,
            [lineaId, idsFinal]);
          // el fin de línea es la última columna (mayor posicion)
          const maxP = filas.reduce((m, x) => Math.max(m, x.pos), 0);
          await q(`insert into linea_maquinas (linea_id, maquina_id, posicion, rama, detiene_linea, fin_linea)
                   select $1, t.mid, t.pos, t.rama, t.cuello, t.fin
                     from unnest($2::int[], $3::int[], $4::int[], $5::bool[], $6::bool[])
                       as t(mid, pos, rama, cuello, fin)`,
            [lineaId, idsFinal, filas.map((x) => x.pos), filas.map((x) => x.rama),
             filas.map((x) => !!x.cuello), filas.map((x) => x.pos === maxP)]);
        };

        // cada línea armada tiene su tarjeta de Eventualidades
        await q('select fn_asegurar_eventualidades($1)', [id]);
        await rearmar(id, seccionIds, esHG);
      }

      hechas.push({ linea_id: id, personas });
    }
    // equipos que no pertenecen a una línea (empaque / túnel) pero también tienen gente
    for (const m of maquinasArmado) {
      const mid = Number(m?.maquina_id);
      if (!Number.isInteger(mid)) continue;
      const personas = Math.max(0, Math.min(9999, Math.round(Number(m?.personas) || 0)));
      const r = await q('update maquinas set personas_afectadas = $2 where id = $1 returning id', [mid, personas]);
      if (r.rowCount) hechas.push({ maquina_id: mid, personas });
    }
    // Especie: la de cada tramo del día se marca en sus líneas (el último tramo manda)
    // y en el proceso del turno.
    const idEspecie = async (nombre) => {
      if (!nombre) return null;
      const original = String(nombre).trim();
      const busca = original.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
      const r = await q(`select id from especies
                          where upper(normalize(nombre, NFD)) like '%' || $1 || '%'
                             or upper(normalize(codigo, NFD)) = $1 limit 1`, [busca]);
      if (r.rowCount) return r.rows[0].id;
      // si la especie que informa la asistencia no está en el catálogo, se crea
      const codigo = busca.replace(/[^A-Z0-9]+/g, '-').slice(0, 24) || 'ESPECIE';
      const nueva = await q(`insert into especies (codigo, nombre, activa)
                             values ($1, $2, true)
                             on conflict (codigo) do update set nombre = excluded.nombre
                             returning id`,
        [codigo, original.charAt(0).toUpperCase() + original.slice(1).toLowerCase()]);
      return nueva.rows[0]?.id || null;
    };
    let especieProceso = null;
    for (const ini of (Array.isArray(req.body?.inicios) ? req.body.inicios : [])) {
      const id = await idEspecie(ini?.especie);
      if (!id) continue;
      especieProceso = id;
    }
    if (!especieProceso && req.body?.especie) especieProceso = await idEspecie(req.body.especie);
    if (especieProceso) {
      await q(`update recetas set especie_id = $1
                where id = (select proceso_id from turnos where id = fn_turno_para(now()))`, [especieProceso]);
    }

    // Tramos por línea (cambio de proceso POR LÍNEA, no un corte general): llegan
    // como tramos: [{ iso, lineas: [{ clave, especie, producto, operacion }] }].
    const tramosIn = (Array.isArray(req.body?.tramos) ? req.body.tramos : [])
      .map((x) => ({ iso: new Date(x?.iso).toISOString(), lineas: Array.isArray(x?.lineas) ? x.lineas : [] }))
      .filter((x) => !Number.isNaN(new Date(x.iso).getTime()))
      .sort((a, b) => a.iso.localeCompare(b.iso));
    let cortes = 0;
    if (tramosIn.length) {
      const tt = await q('select id from turnos where id = fn_turno_para(now())');
      const turnoId = tt.rows[0]?.id || null;
      if (turnoId) {
        // Se juntan por clave los tramos que CAMBIAN de especie/producto: si la
        // línea sigue con el mismo producto no se abre otro tramo (el anterior sigue).
        const porClave = new Map();
        for (const tr of tramosIn) {
          for (const l of tr.lineas) {
            const clave = String(l?.clave || '').trim().toUpperCase();
            if (!clave) continue;
            const esp = l?.especie ? String(l.especie).trim() : null;
            const prod = l?.producto ? String(l.producto).trim() : null;
            const espId = esp ? await idEspecieCat(esp) : null;
            const prodId = prod ? await idProductoCat(prod) : null;
            const esServ = clave === 'EMPAQUE' || clave === 'SUBPRODUCTO';
            const op = /MECANIZAD/i.test(String(l?.operacion || '')) ? 'MECANIZADA' : 'MANUAL';
            const nombre = esServ ? clave : `LÍNEA ${clave} · ${String(esp || '').toUpperCase()} · ${op}`.slice(0, 90);
            if (!porClave.has(clave)) porClave.set(clave, []);
            const arr = porClave.get(clave);
            const prev = arr[arr.length - 1];
            if (prev && prev.espId === espId && prev.prodId === prodId && prev.nombre === nombre) continue;
            arr.push({ iso: tr.iso, espId, prodId, nombre, especie: esp, producto: prod, operacion: l?.operacion || null });
          }
        }
        await q('delete from turno_linea_tramos where turno_id = $1', [turnoId]);
        let primeraIso = null;
        let n = 0;
        for (const [clave, arr] of porClave.entries()) {
          for (let j = 0; j < arr.length; j += 1) {
            const t = arr[j];
            const lineaId = await resolverClave(clave, t);
            if (!lineaId) continue;
            const hasta = j + 1 < arr.length ? arr[j + 1].iso : null;
            await q(`insert into turno_linea_tramos (turno_id, linea_id, clave, desde, hasta, especie_id, producto_id, nombre)
                     values ($1, $2, $3, $4, $5, $6, $7, $8)
                     on conflict (turno_id, linea_id, desde) do update
                       set hasta = excluded.hasta, especie_id = excluded.especie_id,
                           producto_id = excluded.producto_id, nombre = excluded.nombre, clave = excluded.clave`,
              [turnoId, lineaId, clave, t.iso, hasta, t.espId, t.prodId, t.nombre]);
            n += 1;
            if (!primeraIso || t.iso < primeraIso) primeraIso = t.iso;
          }
        }
        cortes = n;
        // Un solo corte por turno (el del día: P. Inicio -> P. Término): se limpian
        // los cortes por tramo viejos y el base queda abierto desde el primer tramo.
        const base = (await q('select id from turno_procesos where turno_id = $1 order by desde asc limit 1', [turnoId])).rows[0];
        if (base) {
          await q('delete from turno_procesos where turno_id = $1 and id <> $2', [turnoId, base.id]);
          if (primeraIso) {
            await q('update turno_procesos set hasta = null, desde = $2 where id = $1', [base.id, primeraIso]);
          } else {
            await q('update turno_procesos set hasta = null where id = $1', [base.id]);
          }
        }
      }
    }
    // Los cortes de días anteriores que quedaron abiertos se cierran con la hora de
    // término que informa la asistencia de ese día.
    let cerrados = 0;
    try {
      const abiertos = await q(`select c.id, t.fecha::date::text as fecha
                                  from turno_procesos c join turnos t on t.id = c.turno_id
                                 where c.hasta is null
                                   and c.turno_id <> (select id from turnos where id = fn_turno_para(now()))`);
      for (const c of abiertos.rows) {
        const fin = await finAsistencia(c.fecha);
        if (!fin) continue;
        await q('update turno_procesos set hasta = $2 where id = $1', [c.id, fin]);
        cerrados += 1;
      }
    } catch { /* si la asistencia no responde quedan como estaban */ }

    return { ok: true, lineas: hechas, cortes, cerrados };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Funciones de una línea: qué puestos se detienen y con cuánta gente.
app.put('/api/lineas/:id/funciones', async (req, reply) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: 'línea inválida' });
  const filas = Array.isArray(req.body?.funciones) ? req.body.funciones : [];
  const limpias = filas
    .map((f, i) => ({
      nombre: String(f?.nombre ?? '').trim().slice(0, 60),
      personas: Math.max(0, Math.min(999, Math.round(Number(f?.personas) || 0))),
      orden: i + 1
    }))
    .filter(f => f.nombre);
  try {
    await q('delete from linea_funciones where linea_id = $1', [id]);
    if (limpias.length) {
      await q(`insert into linea_funciones (linea_id, nombre, personas, orden)
               select $1, t.nombre, t.personas, t.orden
                 from unnest($2::text[], $3::int[], $4::int[]) as t(nombre, personas, orden)`,
        [id, limpias.map(f => f.nombre), limpias.map(f => f.personas), limpias.map(f => f.orden)]);
    }
    return { ok: true, funciones: limpias };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// ---------------- equipos repetidos en líneas armadas ----------------
// Un equipo físico no puede estar en dos líneas del turno al mismo tiempo.

// Equipos de `maquinaIds` que ya están en OTRA línea armada del turno vigente.
async function equiposEnOtrasLineasArmadas(lineaId, maquinaIds) {
  if (!maquinaIds.length) return [];
  const r = await q(`
    select m.id, m.nombre_corto, l.id as linea_id, l.nombre as linea
      from linea_maquinas lm
      join maquinas m on m.id = lm.maquina_id
      join lineas l on l.id = lm.linea_id
     where lm.maquina_id = any($1::int[])
       and lm.linea_id <> $2
       and lm.linea_id in (
             select e.linea_id
               from receta_etapas e
               join turnos t on t.proceso_id = e.receta_id
              where t.id = fn_turno_para(now()) and e.tipo = 'linea')
     order by m.nombre_corto`, [maquinaIds, lineaId]);
  return r.rows;
}

// Equipos que aparecen en más de una de las líneas dadas.
async function equiposRepetidosEnLineas(lineaIds) {
  if (!lineaIds.length) return [];
  const r = await q(`
    select m.id, m.nombre_corto, array_agg(l.nombre order by l.nombre) as lineas
      from linea_maquinas lm
      join maquinas m on m.id = lm.maquina_id
      join lineas l on l.id = lm.linea_id
     where lm.linea_id = any($1::int[])
     group by m.id, m.nombre_corto
    having count(distinct lm.linea_id) > 1
     order by m.nombre_corto`, [lineaIds]);
  return r.rows;
}

function mensajeEquipoRepetido(choque) {
  const partes = [...new Set(choque.map(c => `${c.nombre_corto} ya está en ${c.linea}`))];
  return 'No se puede sumar el equipo: ' + partes.join('; ') +
    '. Un equipo no puede estar en dos líneas armadas a la vez — detené su proceso en esa línea ' +
    '(o quitá esa línea del turno) antes de pasarlo a otra.';
}

function mensajeTurnoConRepetidos(rep) {
  const partes = rep.slice(0, 5).map(x => `${x.nombre_corto} en ${x.lineas.join(' y ')}`);
  return 'Estas líneas comparten equipos: ' + partes.join('; ') +
    (rep.length > 5 ? ` y ${rep.length - 5} más` : '') +
    '. Un equipo no puede estar en dos líneas armadas al mismo tiempo: detené su proceso en la ' +
    'primera línea o queda una sola de las dos en el turno.';
}

// Mover un equipo de una línea a otra: el equipo cambia de proceso, no se duplica.
app.post('/api/lineas/:id/mover-equipo', async (req, reply) => {
  const desde = Number(req.params.id);
  const b = req.body || {};
  const maq = Number(b.maquina_id);
  const dest = Number(b.destino_id);
  if (!Number.isInteger(desde) || !Number.isInteger(maq) || !Number.isInteger(dest)) {
    return reply.code(400).send({ error: 'faltan datos para mover el equipo' });
  }
  if (dest === desde) return reply.code(400).send({ error: 'es la misma línea' });

  const activa = await q(`select 1 from registro_paradas where maquina_id = $1 and estado = 'activa' limit 1`, [maq]);
  if (activa.rowCount) {
    return reply.code(409).send({ error: 'ese equipo tiene una parada en curso: reanudá la operación antes de moverlo' });
  }

  const client = await pool.connect();
  try {
    await client.query('begin');
    const ya = await client.query('select 1 from linea_maquinas where linea_id = $1 and maquina_id = $2', [dest, maq]);
    if (ya.rowCount) {
      await client.query('rollback');
      return reply.code(409).send({ error: 'el equipo ya está en esa línea' });
    }
    const del = await client.query(
      'delete from linea_maquinas where linea_id = $1 and maquina_id = $2 returning maquina_id', [desde, maq]);
    if (!del.rowCount) {
      await client.query('rollback');
      return reply.code(404).send({ error: 'el equipo no está en esa línea' });
    }
    await client.query(
      `delete from linea_conexiones
        where linea_id = $1 and (desde_maquina_id = $2 or hasta_maquina_id = $2)`, [desde, maq]);
    await client.query(
      `insert into linea_maquinas (linea_id, maquina_id, posicion, rama, detiene_linea, fin_linea)
       values ($1, $2, (select coalesce(max(posicion), 0) + 1 from linea_maquinas where linea_id = $1), 1, false, false)`,
      [dest, maq]);
    await client.query('commit');
    return { ok: true, desde, destino: dest, maquina_id: maq };
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: e.message });
  } finally {
    client.release();
  }
});

// Reemplaza la trama completa de una línea (orden + cuello de botella).
app.put('/api/lineas/:id/trama', async (req, reply) => {
  const lineaId = Number(req.params.id);
  const maquinas = (req.body && req.body.maquinas) || [];

  if (!Number.isInteger(lineaId)) return reply.code(400).send({ error: 'línea inválida' });
  if (!Array.isArray(maquinas) || maquinas.length === 0) {
    return reply.code(400).send({ error: 'la trama no puede quedar vacía' });
  }
  if (maquinas.filter(m => m.detiene_linea).length > 1) {
    return reply.code(400).send({ error: 'solo puede haber un cuello de botella por línea' });
  }
  const ids = new Set(maquinas.map(m => Number(m.maquina_id)));
  if (ids.size !== maquinas.length) {
    return reply.code(400).send({ error: 'hay máquinas repetidas en la trama' });
  }

  // Un equipo que HOY está en otra línea armada del turno no puede sumarse a
  // ésta: el mismo equipo físico no puede correr en dos líneas a la vez. Pero
  // esta línea puede NO estar armada todavía (se arma para el próximo cambio),
  // así que la regla sólo aplica cuando la línea que se edita está en el turno.
  try {
    const armada = await q(`
      select 1 from receta_etapas e
        join turnos t on t.proceso_id = e.receta_id
       where t.id = fn_turno_para(now()) and e.tipo = 'linea' and e.linea_id = $1
       limit 1`, [lineaId]);
    const previas = await q('select maquina_id from linea_maquinas where linea_id = $1', [lineaId]);
    const antes = new Set(previas.rows.map(r => Number(r.maquina_id)));
    const nuevas = [...ids].filter(id => !antes.has(id));
    const choque = armada.rowCount ? await equiposEnOtrasLineasArmadas(lineaId, nuevas) : [];
    if (choque.length) {
      return reply.code(409).send({ error: mensajeEquipoRepetido(choque) });
    }
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }

  const client = await pool.connect();
  try {
    await client.query('begin');
    // La tarjeta de Eventualidades es estándar de cada línea: si el editor no la
    // manda, se conserva en su posición (no se pierde al guardar la trama).
    const ever = await client.query(
      `select lm.* from linea_maquinas lm join maquinas m on m.id = lm.maquina_id
        where lm.linea_id = $1 and m.nombre_corto like 'Eventualidades%' limit 1`, [lineaId]);

    await client.query('delete from linea_maquinas where linea_id = $1', [lineaId]);
    for (let i = 0; i < maquinas.length; i++) {
      await client.query(
        `insert into linea_maquinas (linea_id, maquina_id, posicion, rama, detiene_linea, fin_linea, pos_x, pos_y)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [lineaId, maquinas[i].maquina_id,
         maquinas[i].posicion ?? i + 1,
         maquinas[i].rama ?? 1,
         Boolean(maquinas[i].detiene_linea),
         Boolean(maquinas[i].fin_linea),
         maquinas[i].pos_x ?? null,
         maquinas[i].pos_y ?? null]
      );
    }
    if (ever.rowCount && !ids.has(Number(ever.rows[0].maquina_id))) {
      const e = ever.rows[0];
      const ocupado = await client.query(
        `select 1 from linea_maquinas where linea_id = $1 and posicion = $2 and rama = $3`,
        [lineaId, e.posicion, e.rama]);
      if (!ocupado.rowCount) {
        await client.query(
          `insert into linea_maquinas (linea_id, maquina_id, posicion, rama, detiene_linea, fin_linea, pos_x, pos_y)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [lineaId, e.maquina_id, e.posicion, e.rama, e.detiene_linea, e.fin_linea, e.pos_x, e.pos_y]);
      } else {
        await client.query(
          `insert into linea_maquinas (linea_id, maquina_id, posicion, rama, detiene_linea, fin_linea)
           select $1, $2, coalesce(max(posicion), 0) + 1, 1, false, false
             from linea_maquinas where linea_id = $1`,
          [lineaId, e.maquina_id]);
      }
    } else if (!ever.rowCount) {
      // línea nueva: la tarjeta de Eventualidades viene con la línea
      await client.query('select fn_asegurar_eventualidades($1)', [lineaId]);
    }
    // conexiones entre bloques (quién alimenta a quién)
    await client.query('delete from linea_conexiones where linea_id = $1', [lineaId]);
    for (const c of (req.body.conexiones || [])) {
      if (!c.desde_maquina_id || !c.hasta_maquina_id) continue;
      await client.query(
        `insert into linea_conexiones (linea_id, desde_maquina_id, hasta_maquina_id)
         values ($1, $2, $3) on conflict do nothing`,
        [lineaId, c.desde_maquina_id, c.hasta_maquina_id]);
    }

    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: e.message });
  } finally {
    client.release();
  }
  return { ok: true, linea_id: lineaId, maquinas: maquinas.length };
});

// ---------------- tablero ----------------
// Devuelve cada máquina con su línea/posición, su parada propia (si es el
// origen) y la parada que la afecta por propagación (si viene de otra máquina).
app.get('/api/tablero', async () => {
  const r = await q(`
    with primaria as (
      select distinct on (maquina_id) maquina_id, linea_id, posicion, detiene_linea
        from linea_maquinas
       order by maquina_id, linea_id
    )
    select m.id, m.codigo, m.nombre, m.nombre_corto, m.area_id,
           a.nombre as area, a.orden as area_orden,
           pr.linea_id, pr.posicion, pr.detiene_linea,
           p.uuid_cliente, p.causa, p.categoria, p.es_planificada,
           m.personas_afectadas, m.funciones_asistencia,
           (select cc.fuera_servicio from codigos_causa cc where cc.id = p.codigo_causa_id) as fuera_servicio,
           p.hora_inicio, p.duracion_minutos, p.impacto, p.alcance,
           af.parada_uuid as af_uuid, af.causa as af_causa,
           (select mm.nombre_corto from maquinas mm where mm.id = af.origen_id) as af_origen,
           af.alcance as af_alcance,
           af.hora_inicio as af_inicio, af.duracion_minutos as af_duracion
      from maquinas m
      join areas a on a.id = m.area_id
      left join primaria pr on pr.maquina_id = m.id
      left join v_paradas p
             on p.maquina_id = m.id and p.estado = 'activa'
      left join lateral (
           select v.* from v_maquinas_afectadas v
            where v.maquina_id = m.id and v.afectada
            order by v.hora_inicio
            limit 1
      ) af on true
     where m.activa
     order by a.orden, pr.posicion nulls last, m.orden`);

  const lineas = await q('select * from v_linea_estado');
  return { maquinas: r.rows, lineas: lineas.rows, ahora: new Date().toISOString() };
});

// ---------------- abrir parada ----------------
app.post('/api/paradas', async (req, reply) => {
  const b = req.body || {};
  if (!b.maquina_id || !b.causa_id) {
    return reply.code(400).send({ error: 'maquina_id y causa_id son obligatorios' });
  }
  try {
    await asegurarDispositivo(b.dispositivo_id);
    await q('select fn_asegurar_turno($1)', [b.hora_inicio || new Date().toISOString()]);
    const r = await q(
      `select * from fn_abrir_parada(
         p_maquina_id      => $1::int,
         p_codigo_causa_id => $2::int,
         p_hora_inicio     => $3::timestamptz,
         p_uuid_cliente    => $4::uuid,
         p_impacto         => $5::text,
         p_pct_afectacion  => $6::numeric,
         p_comentario      => $7::text,
         p_dispositivo_id  => $8::text,
         p_usuario         => $9::text,
         p_linea_id        => $10::int,
         p_alcance         => $11::text)`,
      [b.maquina_id, b.causa_id, b.hora_inicio || new Date().toISOString(), b.uuid,
       b.impacto || 'Total', b.porcentaje_afectacion ?? null, b.comentario ?? null,
       b.dispositivo_id ?? null, b.usuario ?? 'tablet', b.linea_id ?? null, b.alcance ?? null]
    );
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// ---------------- cerrar parada ----------------
app.patch('/api/paradas/:uuid/cerrar', async (req, reply) => {
  const b = req.body || {};
  try {
    const r = await q('select * from fn_cerrar_parada($1::uuid, $2::timestamptz, $3::text, $4::text)',
      [req.params.uuid, b.hora_fin || new Date().toISOString(), b.comentario ?? null, b.usuario ?? 'tablet']);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// ---------------- sincronización del lote offline ----------------
// El lote llega desordenado y puede traer aperturas y cierres mezclados.
// Se aplican primero las aperturas (fn_sync_lote) y después los cierres.
app.post('/api/sync', async (req, reply) => {
  const eventos = (req.body && req.body.eventos) || [];
  if (!Array.isArray(eventos) || eventos.length === 0) {
    return reply.code(400).send({ error: 'eventos vacío' });
  }
  if (eventos.length > 100) {
    return reply.code(413).send({ error: 'máximo 100 eventos por lote' });
  }

  const aperturas = eventos.filter(e => e.tipo !== 'cerrar');
  const cierres = eventos.filter(e => e.tipo === 'cerrar');
  const resultados = [];

  try {
    await asegurarDispositivo(req.body.dispositivo_id);

    if (aperturas.length) {
      const lote = aperturas.map(e => ({
        uuid_cliente: e.uuid,
        maquina_id: e.maquina_id,
        codigo_causa_id: e.causa_id,
        hora_inicio: e.hora_inicio,
        hora_fin: e.hora_fin ?? null,
        impacto: e.impacto || 'Total',
        porcentaje_afectacion: e.porcentaje_afectacion ?? null,
        comentarios_operador: e.comentario ?? null,
        linea_id: e.linea_id ?? null
      }));
      const r = await q('select * from fn_sync_lote($1::jsonb, $2::text, $3::text)',
        [JSON.stringify(lote), req.body.dispositivo_id ?? null, req.body.usuario ?? 'tablet']);

      const aplicados = new Map(r.rows.map(x => [String(x.uuid_cliente), x.estado]));
      for (const e of aperturas) {
        const estado = aplicados.get(String(e.uuid));
        resultados.push({
          id: e.id,
          uuid: e.uuid,
          ok: Boolean(estado),
          error: estado ? null : 'no aplicado'
        });
      }
    }

    for (const e of cierres) {
      try {
        await q('select * from fn_cerrar_parada($1::uuid, $2::timestamptz, $3::text, $4::text)',
          [e.uuid, e.hora_fin, e.comentario ?? null, req.body.usuario ?? 'tablet']);
        resultados.push({ id: e.id, uuid: e.uuid, ok: true });
      } catch (err) {
        resultados.push({ id: e.id, uuid: e.uuid, ok: false, error: err.message });
      }
    }
  } catch (err) {
    return reply.code(400).send({ error: err.message });
  }

  return { resultados, pendientes: eventos.length - resultados.filter(r => r.ok).length };
});

// ---------------- historial ----------------
app.get('/api/historial', async (req) => {
  const { desde, hasta, area, maquina } = req.query || {};
  const r = await q(
    `select * from v_paradas
      where fecha between coalesce($1::date, current_date - 1) and coalesce($2::date, current_date)
        and ($3::int is null or area_id = $3)
        and ($4::int is null or maquina_id = $4)
      order by hora_inicio desc limit 500`,
    [desde ?? null, hasta ?? null, area ?? null, maquina ?? null]);
  return { paradas: r.rows };
});

// ---------------- administración (ajustes) ----------------
app.get('/api/settings', async () => {
  const [areas, maquinas, lineas, trama, conexiones, especies, productos, recetas, distribucion,
         causas, categorias, maquinaCausas, etapas, turno, lineasArch,
         funciones] = await Promise.all([
    q('select id, codigo, nombre, orden, activa from areas order by orden, nombre'),
    q(`select m.id, m.area_id, m.codigo, m.nombre, m.nombre_corto, m.criticidad, m.activa,
              (select count(*) from registro_paradas p where p.maquina_id = m.id)::int as paradas
         from maquinas m order by m.area_id, m.orden, m.codigo`),
    q(`select l.id, l.codigo, l.nombre, l.descripcion, l.orden, l.activa,
              l.especie_id, l.producto_id, e.nombre as especie, p.nombre as producto
         from lineas l
         left join especies e on e.id = l.especie_id
         left join productos p on p.id = l.producto_id
        order by l.orden, l.codigo`),
    q(`select linea_id, maquina_id, posicion, rama, detiene_linea, fin_linea, pos_x, pos_y
         from linea_maquinas order by linea_id, posicion, rama`),
    q('select linea_id, desde_maquina_id, hasta_maquina_id from linea_conexiones'),
    q('select id, codigo, nombre, activa from especies order by nombre'),
    q('select id, codigo, nombre, especie_id, activo from productos order by nombre'),
    q('select * from v_recetas'),
    q('select receta_id, maquina_id, porcentaje from receta_maquinas'),
    q(`select id, codigo, categoria_id, descripcion, es_planificada, activo, direccion, fuera_servicio
         from codigos_causa order by categoria_id, descripcion`),
    q('select id, codigo, nombre, icono, orden from categorias_falla where activa order by orden'),
    q('select maquina_id, codigo_causa_id from maquina_causas'),
    q('select * from v_receta_etapas'),
    q('select id, proceso_id, cerrado from turnos where id = fn_turno_para(now())'),
    q(`select id, linea_id, linea, proceso, archivada_en, usuario
         from v_lineas_archivadas where reactivada_en is null
        order by archivada_en desc limit 40`),
    q(`select id, linea_id, nombre, personas, orden
         from linea_funciones order by linea_id, orden, id`)
  ]);
  return {
    areas: areas.rows, maquinas: maquinas.rows, lineas: lineas.rows, trama: trama.rows,
    especies: especies.rows, productos: productos.rows,
    recetas: recetas.rows, distribucion: distribucion.rows,
    causas: causas.rows, categorias: categorias.rows, maquina_causas: maquinaCausas.rows,
    etapas: etapas.rows, conexiones: conexiones.rows,
    funciones: funciones.rows,
    turno: turno.rows[0] || null,
    lineas_archivadas: lineasArch.rows
  };
});

const texto = (v, max = 120) => (v == null ? null : String(v).trim().slice(0, max));
const codigo = (v) => texto(v, 24)?.toUpperCase();

// El código es interno: si no lo escriben, se arma desde el nombre.
const slug = (t) => String(t || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  .slice(0, 18) || 'EQ';

async function nombreMaquinaUnico(client, areaId, base) {
  const limpio = texto(base, 80) || 'EQUIPO';
  const libre = async (n) => !(await client.query(
    'select 1 from maquinas where area_id = $1 and lower(nombre) = lower($2)', [areaId, n])).rowCount;
  if (await libre(limpio)) return limpio;
  // si el nombre ya trae número, se sigue la serie (LINEA 1 → LINEA 2); si no, 2, 3…
  const m = /^(.*?)[\s-]*(\d+)$/.exec(limpio);
  const raiz = m ? m[1].trim() : limpio.replace(/\s*\(copia\)\s*$/i, '').trim();
  let k = m ? Number(m[2]) + 1 : 2;
  while (k < 500) {
    const cand = `${raiz} ${k}`;
    if (await libre(cand)) return cand;
    k += 1;
  }
  return `${raiz} ${Date.now().toString().slice(-4)}`;
}

// Mismo criterio para el nombre corto: dos equipos del área no pueden llamarse igual.
async function cortoMaquinaUnico(client, areaId, base) {
  const limpio = texto(base, 40) || 'EQUIPO';
  const libre = async (n) => !(await client.query(
    'select 1 from maquinas where area_id = $1 and lower(nombre_corto) = lower($2)', [areaId, n])).rowCount;
  if (await libre(limpio)) return limpio;
  const m = /^(.*?)[\s-]*(\d+)$/.exec(limpio);
  const raiz = m ? m[1].trim() : limpio;
  let k = m ? Number(m[2]) + 1 : 2;
  while (k < 500) {
    const cand = `${raiz} ${k}`;
    if (await libre(cand)) return cand;
    k += 1;
  }
  return `${raiz} ${Date.now().toString().slice(-4)}`;
}

// 23505 puede ser el código o el nombre dentro del área: hay que distinguirlos.
function mensajeMaquina(e) {
  if (e.code !== '23505') return e.message;
  if ((e.constraint || '').includes('codigo')) return 'Ya existe un equipo con ese código.';
  return 'Ya existe un equipo con ese nombre en el área. Cambiá el nombre.';
}

async function codigoUnico(tabla, base) {
  let code = base, n = 1;
  while (n < 100) {
    const r = await q(`select 1 from ${tabla} where codigo = $1`, [code]);
    if (!r.rowCount) return code;
    n += 1;
    code = `${base}-${n}`.slice(0, 24);
  }
  return `${base}-${Date.now().toString().slice(-4)}`;
}

// Copiar una línea con su configuración: trama y, opcionalmente, equipos y recetas.
app.post('/api/lineas/:id/copiar', async (req, reply) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const duplicar = b.duplicar_equipos !== false;
  const copiarRecetas = b.copiar_recetas !== false;
  const sufijo = texto(b.sufijo, 24) || ' (copia)';

  const client = await pool.connect();
  try {
    await client.query('begin');
    const orig = await client.query('select * from lineas where id = $1', [id]);
    if (!orig.rowCount) {
      await client.query('rollback');
      return reply.code(404).send({ error: 'línea no existe' });
    }
    const L = orig.rows[0];
    const nombre = texto(b.nombre, 80) || `${L.nombre}${sufijo}`;
    const nuevoCodigo = codigo(b.codigo) || await codigoUnico('lineas', slug(nombre));

    const nueva = await client.query(
      `insert into lineas (codigo, nombre, descripcion, orden, especie_id, producto_id)
       values ($1, $2, $3, (select coalesce(max(orden), 0) + 1 from lineas), $4, $5)
       returning *`,
      [nuevoCodigo, nombre, L.descripcion, L.especie_id, L.producto_id]);
    const lineaId = nueva.rows[0].id;

    const trama = await client.query(
      'select * from linea_maquinas where linea_id = $1 order by posicion', [id]);
    const mapa = new Map();

    for (const t of trama.rows) {
      let maquinaId = t.maquina_id;
      if (duplicar) {
        const m = await client.query('select * from maquinas where id = $1', [t.maquina_id]);
        const M = m.rows[0];
        const nombreNuevo = await nombreMaquinaUnico(client, M.area_id, `${M.nombre}${sufijo}`);
        const cortoNuevo = await cortoMaquinaUnico(client, M.area_id, `${M.nombre_corto}${sufijo}`);
        const cod = await codigoUnico('maquinas', slug(cortoNuevo));
        const nm = await client.query(
          `insert into maquinas (area_id, codigo, nombre, nombre_corto, criticidad, orden, activa)
           values ($1, $2, $3, $4, $5,
                   (select coalesce(max(orden), 0) + 1 from maquinas where area_id = $1), true)
           returning id`,
          [M.area_id, cod, nombreNuevo, cortoNuevo, M.criticidad]);
        maquinaId = nm.rows[0].id;
        await client.query(
          `insert into maquina_causas (maquina_id, codigo_causa_id)
           select $1, codigo_causa_id from maquina_causas where maquina_id = $2`,
          [maquinaId, t.maquina_id]);
      }
      mapa.set(t.maquina_id, maquinaId);
      await client.query(
        `insert into linea_maquinas (linea_id, maquina_id, posicion, rama, detiene_linea, fin_linea, pos_x, pos_y)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [lineaId, maquinaId, t.posicion, t.rama || 1, t.detiene_linea, t.fin_linea, t.pos_x, t.pos_y]);
    }

    // las conexiones se copian apuntando a los equipos nuevos
    const cons = await client.query(
      'select desde_maquina_id, hasta_maquina_id from linea_conexiones where linea_id = $1', [id]);
    for (const c of cons.rows) {
      const desde = mapa.get(c.desde_maquina_id);
      const hasta = mapa.get(c.hasta_maquina_id);
      if (!desde || !hasta) continue;
      await client.query(
        `insert into linea_conexiones (linea_id, desde_maquina_id, hasta_maquina_id)
         values ($1, $2, $3) on conflict do nothing`, [lineaId, desde, hasta]);
    }

    let recetas = 0;
    if (copiarRecetas) {
      const rs = await client.query('select * from recetas where linea_id = $1', [id]);
      for (const r of rs.rows) {
        const codR = await codigoUnico('recetas', slug(`${r.codigo}-C`));
        const nr = await client.query(
          `insert into recetas (codigo, nombre, especie_id, producto_id, linea_id,
                                toneladas_turno, rendimiento_pct, vigente_desde, vigente_hasta, activa, notas)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
          [codR, `${r.nombre}${sufijo}`, r.especie_id, r.producto_id, lineaId,
           r.toneladas_turno, r.rendimiento_pct, r.vigente_desde, r.vigente_hasta, r.activa, r.notas]);

        const dist = await client.query('select * from receta_maquinas where receta_id = $1', [r.id]);
        for (const d of dist.rows) {
          await client.query(
            `insert into receta_maquinas (receta_id, maquina_id, porcentaje) values ($1, $2, $3)`,
            [nr.rows[0].id, mapa.get(d.maquina_id) || d.maquina_id, d.porcentaje]);
        }
        recetas += 1;
      }
    }

    await client.query('commit');
    return { ok: true, linea_id: lineaId, codigo: nuevoCodigo, nombre, maquinas: trama.rowCount, recetas };
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: e.code === '23505' ? 'código repetido, probá otro nombre' : e.message });
  } finally {
    client.release();
  }
});

app.post('/api/lineas', async (req, reply) => {
  const b = req.body || {};
  if (!texto(b.nombre)) {
    return reply.code(400).send({ error: 'el nombre es obligatorio' });
  }
  try {
    const code = codigo(b.codigo) || await codigoUnico('lineas', slug(b.nombre));
    const r = await q(
      `insert into lineas (codigo, nombre, descripcion, orden, especie_id, producto_id)
       values ($1, $2, $3, coalesce($4, (select coalesce(max(orden), 0) + 1 from lineas)), $5, $6)
       returning *`,
      [code, texto(b.nombre), texto(b.descripcion, 240), b.orden ?? null,
       b.especie_id ?? null, b.producto_id ?? null]);
    // cada línea nace con su tarjeta de Eventualidades (independiente de las demás)
    await q('select fn_asegurar_eventualidades($1)', [r.rows[0].id]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'ya existe una línea con ese código' : e.message });
  }
});

app.put('/api/lineas/:id', async (req, reply) => {
  const b = req.body || {};
  try {
    const r = await q(
      `update lineas set codigo = coalesce($2, codigo),
                         nombre = coalesce($3, nombre),
                         descripcion = coalesce($4, descripcion),
                         activa = coalesce($5, activa),
                         orden = coalesce($6, orden),
                         especie_id = coalesce($7, especie_id),
                         producto_id = coalesce($8, producto_id)
        where id = $1 returning *`,
      [req.params.id, codigo(b.codigo) || null, texto(b.nombre), texto(b.descripcion, 240),
       b.activa ?? null, b.orden ?? null, b.especie_id ?? null, b.producto_id ?? null]);
    if (!r.rowCount) return reply.code(404).send({ error: 'línea no existe' });
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'código de línea repetido' : e.message });
  }
});

// Las fallas típicas del equipo se guardan junto con la máquina.
async function guardarCausasMaquina(client, maquinaId, causas) {
  await client.query('delete from maquina_causas where maquina_id = $1', [maquinaId]);
  for (const id of (causas || [])) {
    await client.query(
      `insert into maquina_causas (maquina_id, codigo_causa_id) values ($1, $2)
       on conflict do nothing`, [maquinaId, id]);
  }
}

app.post('/api/areas', async (req, reply) => {
  const b = req.body || {};
  if (!texto(b.nombre)) return reply.code(400).send({ error: 'el nombre es obligatorio' });
  try {
    const code = codigo(b.codigo) || await codigoUnico('areas', slug(b.nombre));
    const r = await q(
      `insert into areas (codigo, nombre, orden)
       values ($1, $2, coalesce($3, (select coalesce(max(orden), 0) + 1 from areas)))
       returning *`,
      [code, texto(b.nombre, 80), b.orden ?? null]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'ya existe un área con ese nombre' : e.message });
  }
});

app.put('/api/areas/:id', async (req, reply) => {
  const b = req.body || {};
  try {
    const r = await q(
      `update areas set nombre = coalesce($2, nombre),
                        orden = coalesce($3, orden),
                        activa = coalesce($4, activa)
        where id = $1 returning *`,
      [req.params.id, texto(b.nombre, 80), b.orden ?? null, b.activa ?? null]);
    if (!r.rowCount) return reply.code(404).send({ error: 'área no existe' });
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'nombre de área repetido' : e.message });
  }
});

// Eliminar una línea: se borran trama y conexiones; las paradas históricas
// quedan sin línea (la máquina sigue existiendo).
app.delete('/api/lineas/:id', async (req, reply) => {
  if ((Number(req.usuario?.nivel) || 0) < 3) {
    return reply.code(403).send({ error: 'sólo el administrador puede eliminar una línea' });
  }
  const id = Number(req.params.id);
  const client = await pool.connect();
  try {
    await client.query('begin');
    // la información de esa línea se va con ella: sus paradas dejan de contar
    await client.query(`update registro_paradas set estado = 'anulada',
                               motivo_anulacion = coalesce(motivo_anulacion, 'línea eliminada')
                         where linea_id = $1 and estado <> 'anulada'`, [id]);
    await client.query('delete from lineas_archivadas where linea_id = $1', [id]);
    await client.query('delete from linea_conexiones where linea_id = $1', [id]);
    await client.query('delete from linea_maquinas where linea_id = $1', [id]);
    const r = await client.query('delete from lineas where id = $1 returning id', [id]);
    await client.query('commit');
    if (!r.rowCount) return reply.code(404).send({ error: 'línea no existe' });
    return { ok: true };
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: e.message });
  } finally {
    client.release();
  }
});

app.post('/api/maquinas', async (req, reply) => {
  const b = req.body || {};
  if (!b.area_id || !texto(b.nombre)) {
    return reply.code(400).send({ error: 'área y nombre son obligatorios' });
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    // cada equipo es único: si el nombre ya existe en el área, se numera solo
    const nombre = await nombreMaquinaUnico(client, b.area_id, texto(b.nombre));
    const corto = await cortoMaquinaUnico(client, b.area_id,
      texto(b.nombre_corto, 40) || nombre);
    const code = codigo(b.codigo) || await codigoUnico('maquinas', slug(corto));
    const r = await client.query(
      `insert into maquinas (area_id, codigo, nombre, nombre_corto, criticidad, orden, activa)
       values ($1, $2, $3, $4, coalesce($5, 2),
               coalesce($6, (select coalesce(max(orden), 0) + 1 from maquinas where area_id = $1)),
               coalesce($7, true))
       returning *`,
      [b.area_id, code, nombre, corto,
       b.criticidad ?? 2, b.orden ?? 0, b.activa ?? true]);
    await guardarCausasMaquina(client, r.rows[0].id, b.causas);
    await client.query('commit');
    return { ...r.rows[0], causas: b.causas || [] };
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: mensajeMaquina(e) });
  } finally {
    client.release();
  }
});

app.put('/api/maquinas/:id', async (req, reply) => {
  const b = req.body || {};
  const client = await pool.connect();
  try {
    await client.query('begin');
    const r = await client.query(
      `update maquinas set area_id = coalesce($2, area_id),
                           codigo = coalesce($3, codigo),
                           nombre = coalesce($4, nombre),
                           nombre_corto = coalesce($5, nombre_corto),
                           criticidad = coalesce($6, criticidad),
                           activa = coalesce($7, activa)
        where id = $1 returning *`,
      [req.params.id, b.area_id ?? null, codigo(b.codigo) || null, texto(b.nombre), texto(b.nombre_corto, 40),
       b.criticidad ?? null, b.activa ?? null]);
    if (!r.rowCount) {
      await client.query('rollback');
      return reply.code(404).send({ error: 'máquina no existe' });
    }
    if (Array.isArray(b.causas)) await guardarCausasMaquina(client, Number(req.params.id), b.causas);
    await client.query('commit');
    return r.rows[0];
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: mensajeMaquina(e) });
  } finally {
    client.release();
  }
});

// Copiar un equipo (con sus fallas asignadas) para armar líneas equivalentes.
app.post('/api/maquinas/:id/copiar', async (req, reply) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const client = await pool.connect();
  try {
    await client.query('begin');
    const o = await client.query('select * from maquinas where id = $1', [id]);
    if (!o.rowCount) {
      await client.query('rollback');
      return reply.code(404).send({ error: 'máquina no existe' });
    }
    const M = o.rows[0];
    const areaDestino = b.area_id ?? M.area_id;
    const base = texto(b.nombre, 80) || `${M.nombre} (copia)`;
    // dentro de un área el nombre es único: si ya existe, se numera solo
    const nombre = await nombreMaquinaUnico(client, areaDestino, base);
    const corto = await cortoMaquinaUnico(client, areaDestino,
      texto(b.nombre_corto, 40) || `${M.nombre_corto} (copia)`);
    const code = codigo(b.codigo) || await codigoUnico('maquinas', slug(nombre));
    const r = await client.query(
      `insert into maquinas (area_id, codigo, nombre, nombre_corto, criticidad, orden, activa)
       values ($1, $2, $3, $4, $5,
               (select coalesce(max(orden), 0) + 1 from maquinas where area_id = $1), $6)
       returning *`,
      [areaDestino, code, nombre, corto, M.criticidad, M.activa]);

    if (b.copiar_fallas !== false) {
      await client.query(
        `insert into maquina_causas (maquina_id, codigo_causa_id)
         select $1, codigo_causa_id from maquina_causas where maquina_id = $2`,
        [r.rows[0].id, id]);
    }
    await client.query('commit');
    return r.rows[0];
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: e.code === '23505' ? 'código repetido' : e.message });
  } finally {
    client.release();
  }
});

// Eliminar equipo: solo si no tiene historial. Si lo tiene, se ofrece desactivar.
app.delete('/api/maquinas/:id', async (req, reply) => {
  const id = Number(req.params.id);
  const cuenta = await q('select count(*)::int n from registro_paradas where maquina_id = $1', [id]);
  if (cuenta.rows[0].n > 0) {
    return reply.code(409).send({
      error: `tiene ${cuenta.rows[0].n} parada(s) registradas`,
      paradas: cuenta.rows[0].n
    });
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from maquina_causas where maquina_id = $1', [id]);
    await client.query('delete from receta_maquinas where maquina_id = $1', [id]);
    await client.query('delete from linea_maquinas where maquina_id = $1', [id]);
    const r = await client.query('delete from maquinas where id = $1 returning id', [id]);
    await client.query('commit');
    if (!r.rowCount) return reply.code(404).send({ error: 'máquina no existe' });
    return { ok: true };
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: e.message });
  } finally {
    client.release();
  }
});

// Editar una falla del catálogo (descripción, planificada, dirección)
app.put('/api/causas/:id', async (req, reply) => {
  const b = req.body || {};
  try {
    const r = await q(
      `update codigos_causa
          set descripcion = coalesce($2, descripcion),
              es_planificada = coalesce($3, es_planificada),
              direccion = coalesce($4, direccion),
              activo = coalesce($5, activo)
        where id = $1 returning *`,
      [req.params.id, texto(b.descripcion, 120), b.es_planificada ?? null,
       b.direccion ?? null, b.activo ?? null]);
    if (!r.rowCount) return reply.code(404).send({ error: 'falla no existe' });
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Eliminar una falla del catálogo. Si ya tiene paradas registradas no se borra:
// se desactiva para no romper el historial.
app.delete('/api/causas/:id', async (req, reply) => {
  const id = Number(req.params.id);
  const uso = await q('select count(*)::int n from registro_paradas where codigo_causa_id = $1', [id]);
  if (uso.rows[0].n > 0) {
    await q('update codigos_causa set activo = false where id = $1', [id]);
    return { ok: true, desactivada: true, paradas: uso.rows[0].n };
  }
  try {
    await q('delete from codigos_causa where id = $1', [id]);
    return { ok: true, desactivada: false };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Nueva falla del catálogo (se puede crear desde el equipo).
app.post('/api/causas', async (req, reply) => {
  const b = req.body || {};
  if (!b.categoria_id || !texto(b.descripcion)) {
    return reply.code(400).send({ error: 'categoría y descripción son obligatorias' });
  }
  try {
    const code = codigo(b.codigo) || await codigoUnico('codigos_causa', slug(b.descripcion));
    const r = await q(
      `insert into codigos_causa (codigo, categoria_id, descripcion, es_planificada)
       values ($1, $2, $3, $4) returning *`,
      [code, b.categoria_id, texto(b.descripcion, 120), !!b.es_planificada]);

    // opcional: asignarla de una vez a varios equipos (familia)
    if (Array.isArray(b.aplicar_a) && b.aplicar_a.length) {
      for (const mid of b.aplicar_a) {
        await q(`insert into maquina_causas (maquina_id, codigo_causa_id) values ($1, $2)
                 on conflict do nothing`, [mid, r.rows[0].id]);
      }
    }
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'esa falla ya existe' : e.message });
  }
});

app.post('/api/especies', async (req, reply) => {
  const b = req.body || {};
  if (!texto(b.nombre)) {
    return reply.code(400).send({ error: 'el nombre es obligatorio' });
  }
  try {
    const code = codigo(b.codigo) || await codigoUnico('especies', slug(b.nombre));
    const r = await q('insert into especies (codigo, nombre) values ($1, $2) returning *',
      [code, texto(b.nombre)]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'esa especie ya existe' : e.message });
  }
});

app.post('/api/productos', async (req, reply) => {
  const b = req.body || {};
  if (!texto(b.nombre)) {
    return reply.code(400).send({ error: 'el nombre es obligatorio' });
  }
  try {
    const code = codigo(b.codigo) || await codigoUnico('productos', slug(b.nombre));
    const r = await q('insert into productos (codigo, nombre, especie_id) values ($1, $2, $3) returning *',
      [code, texto(b.nombre), b.especie_id ?? null]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'ese producto ya existe' : e.message });
  }
});

async function guardarReceta(id, b) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    let recetaId = id;
    if (recetaId) {
      const cur = await client.query('select * from recetas where id = $1', [recetaId]);
      if (!cur.rowCount) throw new Error('receta no existe');
      const c = cur.rows[0];
      // PUT parcial: lo que no viene en el cuerpo se queda como está. El tablero
      // manda sólo el nombre del armado y no debe borrarle especie, producto,
      // línea ni toneladas, ni quedarse sin código.
      const val = (k) => (b[k] === undefined ? c[k] : b[k]);
      const r = await client.query(
        `update recetas set codigo=$2, nombre=$3, especie_id=$4, producto_id=$5, linea_id=$6,
                            toneladas_turno=$7, rendimiento_pct=$8, vigente_desde=$9,
                            vigente_hasta=$10, activa=$11, notas=$12
          where id=$1 returning id`,
        [recetaId, codigo(val('codigo')) || c.codigo, texto(val('nombre')) || c.nombre,
         val('especie_id') ?? null, val('producto_id') ?? null,
         val('linea_id') ?? null, val('toneladas_turno') ?? null, val('rendimiento_pct') ?? null,
         val('vigente_desde') || null, val('vigente_hasta') || null,
         val('activa') ?? true, texto(val('notas'), 400)]);
      if (!r.rowCount) throw new Error('receta no existe');
    } else {
      const r = await client.query(
        `insert into recetas (codigo, nombre, especie_id, producto_id, linea_id,
                              toneladas_turno, rendimiento_pct, vigente_desde, vigente_hasta, activa, notas)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [codigo(b.codigo), texto(b.nombre), b.especie_id ?? null, b.producto_id ?? null,
         b.linea_id ?? null, b.toneladas_turno ?? null, b.rendimiento_pct ?? null,
         b.vigente_desde || null, b.vigente_hasta || null, b.activa ?? true, texto(b.notas, 400)]);
      recetaId = r.rows[0].id;
    }

    // La distribución por máquina sólo se reemplaza si viene en el cuerpo: un
    // PUT que sólo cambia el nombre no puede dejar la receta sin distribución.
    if (b.distribucion !== undefined) {
      await client.query('delete from receta_maquinas where receta_id = $1', [recetaId]);
      for (const d of (b.distribucion || [])) {
        if (!d.maquina_id) continue;
        await client.query(
          `insert into receta_maquinas (receta_id, maquina_id, porcentaje)
           values ($1, $2, $3) on conflict (receta_id, maquina_id) do update set porcentaje = excluded.porcentaje`,
          [recetaId, d.maquina_id, d.porcentaje ?? 100]);
      }
    }
    await client.query('commit');
    return recetaId;
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
}

app.post('/api/recetas', async (req, reply) => {
  const b = req.body || {};
  if (!texto(b.nombre)) {
    return reply.code(400).send({ error: 'el nombre es obligatorio' });
  }
  try {
    b.codigo = codigo(b.codigo) || await codigoUnico('recetas', slug(b.nombre));
    const id = await guardarReceta(null, b);
    return { id };
  } catch (e) {
    return reply.code(400).send({ error: e.code === '23505' ? 'ya existe una receta con ese código' : e.message });
  }
});

app.put('/api/recetas/:id', async (req, reply) => {
  try {
    await guardarReceta(Number(req.params.id), req.body || {});
    return { ok: true };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// ---------------- etapas del proceso ----------------
app.put('/api/recetas/:id/etapas', async (req, reply) => {
  const id = Number(req.params.id);
  const etapas = (req.body && req.body.etapas) || [];
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from receta_etapas where receta_id = $1', [id]);
    let n = 0;
    const vistos = new Set();   // una línea o máquina no se repite en el proceso
    for (const e of etapas) {
      const tipo = e.tipo === 'linea' ? 'linea' : 'maquina';
      if (tipo === 'linea' && !e.linea_id) continue;
      if (tipo === 'maquina' && !e.maquina_id) continue;
      const clave = tipo + ':' + (tipo === 'linea' ? e.linea_id : e.maquina_id);
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      n += 1;
      await client.query(
        `insert into receta_etapas (receta_id, orden, tipo, maquina_id, linea_id, etiqueta, paralelo)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, e.orden ?? n, tipo,
         tipo === 'maquina' ? e.maquina_id : null,
         tipo === 'linea' ? e.linea_id : null,
         texto(e.etiqueta, 60) || null, Boolean(e.paralelo)]);
    }
    await client.query('commit');
    return { ok: true, etapas: n };
  } catch (err) {
    await client.query('rollback');
    return reply.code(400).send({ error: err.message });
  } finally {
    client.release();
  }
});

// Proceso resuelto: cada etapa con sus máquinas (una línea se expande a su trama).
app.get('/api/recetas/:id/proceso', async (req, reply) => {
  const id = Number(req.params.id);
  const rec = await q('select * from v_recetas where id = $1', [id]);
  if (!rec.rowCount) return reply.code(404).send({ error: 'receta no existe' });

  const [etapas, maquinas, trama] = await Promise.all([
    q('select * from v_receta_etapas where receta_id = $1 order by orden, id', [id]),
    q(`select m.id, m.codigo, m.nombre_corto, m.criticidad, m.area_id, a.nombre as area
         from maquinas m join areas a on a.id = m.area_id where m.activa`),
    q(`select lm.linea_id, lm.maquina_id, lm.posicion, lm.rama, lm.detiene_linea
         from linea_maquinas lm order by lm.linea_id, lm.posicion, lm.rama`)
  ]);

  const porId = new Map(maquinas.rows.map(m => [m.id, m]));
  const etapasResueltas = etapas.rows.map(e => {
    const lista = e.tipo === 'linea'
      ? trama.rows.filter(t => t.linea_id === e.linea_id)
          .map(t => ({ ...porId.get(t.maquina_id), detiene_linea: t.detiene_linea, posicion: t.posicion }))
          .filter(m => m.id)
      : [porId.get(e.maquina_id)].filter(Boolean);
    return { ...e, maquinas: lista };
  });

  return { receta: rec.rows[0], etapas: etapasResueltas };
});

// Monitor del turno: sólo lectura, para la pantalla de planta (sin escrituras)
app.get('/api/monitor', async () => {
  const t = await q(`select t.id, t.fecha, t.nombre, t.supervisor, t.creado_en, t.cerrado, r.nombre as proceso
                       from turnos t left join recetas r on r.id = t.proceso_id
                      where t.id = fn_turno_para(now())`);
  const turno = t.rows[0] || null;
  const ahora = new Date().toISOString();
  if (!turno) return { turno: null, paradas: [], cortes: [], tramos: [], ahora };
  const p = await q(`
    select p.id, p.maquina_id, m.nombre_corto as maquina,
           c.descripcion as causa, c.es_planificada, c.fuera_servicio, p.estado,
           p.hora_inicio, p.hora_fin,
           greatest(0, round(extract(epoch from (coalesce(p.hora_fin, now()) - p.hora_inicio)) / 60))::int as minutos
      from registro_paradas p
      join maquinas m on m.id = p.maquina_id
      join codigos_causa c on c.id = p.codigo_causa_id
     where p.turno_id = $1 and p.estado <> 'anulada'
     order by p.hora_inicio desc`, [turno.id]);
  // Cortes de proceso del turno: desde/hasta de cada configuración, con los
  // minutos que estuvo y los minutos perdidos dentro de ese período.
  const c = await q(`
    select c.id, c.desde, c.hasta, c.lineas, c.nombre,
           greatest(0, round(extract(epoch from (coalesce(c.hasta, now()) - c.desde)) / 60))::int as minutos,
           coalesce(u.perdidos, 0)::int as perdidos
      from turno_procesos c
      left join lateral (
        -- tiempo REAL perdido dentro del corte: si varias líneas estuvieron detenidas
        -- a la vez, ese tramo cuenta una sola vez (no se suma por línea)
        with i as (
          select greatest(p.hora_inicio, c.desde) ini,
                 least(coalesce(p.hora_fin, now()), coalesce(c.hasta, now())) fin
            from registro_paradas p
           where p.turno_id = c.turno_id and p.estado <> 'anulada'
             and p.hora_inicio < coalesce(c.hasta, now())
        ), i2 as (select * from i where fin > ini),
           m as (select i2.*,
                        case when ini <= max(fin) over (order by ini, fin
                                 rows between unbounded preceding and 1 preceding)
                             then 0 else 1 end nueva
                   from i2),
           g as (select m.*, sum(nueva) over (order by ini, fin) gr from m)
        select round(sum(extract(epoch from (fin - ini)) / 60)) as perdidos
          from (select gr, min(ini) ini, max(fin) fin from g group by gr) uu
      ) u on true
     where c.turno_id = $1
     order by c.desde desc`, [turno.id]);
  // Tramos por línea del turno (historial de cortes de hora: 08:00 Jibia →
  // 11:45 Cojinoba…): viajan al tablero para mostrarlos junto a la línea.
  const tr = await q(`
    select x.clave, x.linea_id, x.desde, x.hasta, x.nombre,
           e.nombre as especie, p.nombre as producto
      from turno_linea_tramos x
      left join especies e on e.id = x.especie_id
      left join productos p on p.id = x.producto_id
     where x.turno_id = $1
     order by x.clave, x.desde`, [turno.id]);
  return { turno, paradas: p.rows, cortes: c.rows, tramos: tr.rows, ahora };
});

// Archivar / desarchivar un proceso (deja de aparecer en el selector del turno)
app.post('/api/recetas/:id/archivar', async (req, reply) => {
  const id = Number(req.params.id);
  const archivada = (req.body || {}).archivada !== false;
  try {
    if (archivada) {
      const enTurno = await q(
        'select 1 from turnos where proceso_id = $1 and id = fn_turno_para(now()) and not cerrado', [id]);
      if (enTurno.rowCount) {
        return reply.code(409).send({
          error: 'ese proceso está trabajando en el turno: cerrá la línea desde su tablero'
        });
      }
    }
    const r = await q(`update recetas set archivada = $2,
                                        archivada_en = case when $2 then now() else null end
                        where id = $1 returning id, archivada, archivada_en`,
      [id, archivada]);
    if (!r.rowCount) return reply.code(404).send({ error: 'proceso no existe' });
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Archivar una línea del turno: cierra sus paradas abiertas (el proceso terminó)
// y el cliente la saca del armado. El historial queda intacto.
app.post('/api/lineas/:id/archivar', async (req, reply) => {
  const lineaId = Number(req.params.id);
  if (!Number.isInteger(lineaId)) return reply.code(400).send({ error: 'línea inválida' });
  try {
    const r = await q(`
      update registro_paradas p
         set estado = 'cerrada',
             hora_fin = greatest(p.hora_inicio + interval '1 minute', now()),
             cerrado_por = $2
       where p.estado = 'activa'
         and p.maquina_id in (select lm.maquina_id from linea_maquinas lm where lm.linea_id = $1)
      returning p.id`, [lineaId, texto((req.body || {}).usuario, 80) || 'archivo']);
    // queda anotada para poder volver a activarla más tarde
    await q(`insert into lineas_archivadas (linea_id, turno_id, proceso_id, usuario)
             select $1, t.id, t.proceso_id, $2
               from turnos t where t.id = fn_turno_para(now())`,
      [lineaId, texto((req.body || {}).usuario, 80) || 'archivo']);
    return { ok: true, cerradas: r.rowCount };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Líneas sacadas del turno que todavía se pueden volver a activar
app.get('/api/lineas/archivadas', async () =>
  (await q(`select id, linea_id, linea, proceso, archivada_en, usuario
              from v_lineas_archivadas where reactivada_en is null
             order by archivada_en desc limit 40`)).rows);

const soloAdmin = (req, reply) => {
  if ((Number(req.usuario?.nivel) || 0) < 3) {
    reply.code(403).send({ error: 'sólo el administrador puede eliminar' });
    return false;
  }
  return true;
};

// Eliminar el registro de una línea archivada (el administrador limpia sus pruebas)
app.delete('/api/lineas/archivadas/:id', async (req, reply) => {
  if (!soloAdmin(req, reply)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: 'archivo inválido' });
  const client = await pool.connect();
  try {
    await client.query('begin');
    const a = await client.query('delete from lineas_archivadas where id = $1 returning linea_id', [id]);
    if (!a.rowCount) { await client.query('rollback'); return reply.code(404).send({ error: 'ya no está' }); }
    // sus paradas dejan de contar en los análisis (se anulan, no se borran)
    const p2 = await client.query(`
      update registro_paradas set estado = 'anulada',
             motivo_anulacion = coalesce(motivo_anulacion, 'línea archivada eliminada')
       where linea_id = $1 and estado <> 'anulada'`, [a.rows[0].linea_id]);
    await client.query('commit');
    return { ok: true, paradas: p2.rowCount };
  } catch (e) {
    await client.query('rollback');
    return reply.code(400).send({ error: e.message });
  } finally {
    client.release();
  }
});

// Turnos que tienen paradas de esta línea: alimenta el selector de fecha
app.get('/api/lineas/:id/turnos', async (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return { turnos: [] };
  const r = await q(`
    select t.id, t.fecha, t.nombre, t.cerrado,
           count(p.id)::int as paradas,
           coalesce(sum(round(extract(epoch from (coalesce(p.hora_fin, now()) - p.hora_inicio)) / 60)), 0)::int as minutos
      from registro_paradas p
      join turnos t on t.id = p.turno_id
     where p.estado <> 'anulada'
       and (p.linea_id = $1
            or p.maquina_id in (select maquina_id from linea_maquinas where linea_id = $1))
     group by t.id, t.fecha, t.nombre, t.cerrado
     order by t.fecha desc, t.id desc
     limit 40`, [id]);
  const hoy = await q('select id, fecha, nombre, cerrado from turnos where id = fn_turno_para(now())');
  const lista = r.rows.slice();
  if (hoy.rowCount && !lista.some(t => t.id === hoy.rows[0].id)) {
    lista.unshift({ ...hoy.rows[0], paradas: 0, minutos: 0 });
  }
  return { turnos: lista, actual: hoy.rows[0]?.id || null };
});

// ---- rendimiento de las despieladoras Trío (sale de la base de UPM) ----
const TRIO_META = { rend: 85, restos: 10, cola: 20 };
const pct = (a, b) => (b > 0 ? (a / b) * 100 : null);
const media = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);

app.get('/api/analisis/trio', async (req) => {
  const qs = req.query || {};
  const desde = qs.desde || new Date(new Date().setDate(1)).toISOString().slice(0, 10);
  const hasta = qs.hasta || new Date().toISOString().slice(0, 10);
  if (!poolUpm) return { ok: false, motivo: 'sin base de UPM configurada', maquinas: [] };
  try {
    // la base de UPM puede estar dormida: se corta a los 6s y el informe sigue sin eso
    const consulta = poolUpm.query(`
      select fecha::text as fecha, maquina,
             con_piel::float8 as con_piel, sin_piel::float8 as sin_piel,
             f_limpios, f_resto, c_compacta, c_separada
        from muestras_trio
       where fecha between $1 and $2
       order by fecha, maquina`, [desde, hasta]);
    const r = await Promise.race([
      consulta,
      new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('la base de UPM no respondió (timeout)')), 6000))
    ]);

    const filas = r.rows;
    const deMaquina = (n) => filas.filter(f => Number(f.maquina) === n);
    const rendDe = (f) => (Number(f.con_piel) > 0 ? (Number(f.sin_piel) / Number(f.con_piel)) * 100 : null);

    const resumen = (muestras) => {
      if (!muestras.length) return { n: 0, rend: null, optimo: null, restos: null, cola: null, dia: null, ultima: null };
      const con = muestras.reduce((s, m) => s + Number(m.con_piel || 0), 0);
      const sin = muestras.reduce((s, m) => s + Number(m.sin_piel || 0), 0);
      const fl = muestras.reduce((s, m) => s + Number(m.f_limpios || 0), 0);
      const fr = muestras.reduce((s, m) => s + Number(m.f_resto || 0), 0);
      const cc = muestras.reduce((s, m) => s + Number(m.c_compacta || 0), 0);
      const cs = muestras.reduce((s, m) => s + Number(m.c_separada || 0), 0);
      // óptimo: promedio del 25% de las muestras con mejor rendimiento
      const rends = muestras.map(rendDe).filter(v => v !== null).sort((a, b) => b - a);
      const k = Math.max(1, Math.round(rends.length * 0.25));
      const ultima = muestras.reduce((mx, m) => (m.fecha > mx ? m.fecha : mx), muestras[0].fecha);
      const delDia = muestras.filter(m => m.fecha === ultima);
      const conDia = delDia.reduce((s, m) => s + Number(m.con_piel || 0), 0);
      const sinDia = delDia.reduce((s, m) => s + Number(m.sin_piel || 0), 0);
      return {
        n: muestras.length,
        rend: pct(sin, con),
        optimo: media(rends.slice(0, k)),
        restos: pct(fr, fl + fr),
        cola: pct(cs, cc + cs),
        dia: pct(sinDia, conDia),
        ultima
      };
    };

    const serieDe = (muestras) => {
      const dias = [...new Set(muestras.map(m => m.fecha))].sort();
      return dias.map(d => {
        const del = muestras.filter(m => m.fecha === d);
        const con = del.reduce((s, m) => s + Number(m.con_piel || 0), 0);
        const sin = del.reduce((s, m) => s + Number(m.sin_piel || 0), 0);
        return { fecha: d, rend: pct(sin, con) };
      });
    };
    const maquinas = [1, 2, 3, 4].map(n => {
      const ms = deMaquina(n);
      return { maquina: n, ...resumen(ms), serie: serieDe(ms) };
    });
    const porFecha = [...new Set(filas.map(f => f.fecha))].sort();
    const serie = porFecha.map(dia => {
      const delDia = filas.filter(f => f.fecha === dia);
      const con = delDia.reduce((s, m) => s + Number(m.con_piel || 0), 0);
      const sin = delDia.reduce((s, m) => s + Number(m.sin_piel || 0), 0);
      return { fecha: dia, rend: pct(sin, con) };
    });

    return {
      ok: true,
      rango: { desde, hasta },
      meta: TRIO_META,
      maquinas,
      total: resumen(filas),
      serie
    };
  } catch (e) {
    return { ok: false, motivo: e.message, maquinas: [] };
  }
});

// ---- las fallas de una línea, para la línea de tiempo del tablero ----
app.get('/api/lineas/:id/paradas', async (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return { paradas: [] };
  const qs = req.query || {};
  const turno = qs.turno ? Number(qs.turno) : null;
  const params = [id];
  let filtroTurno = 'and p.turno_id = fn_turno_para(now())';
  if (Number.isInteger(turno)) { params.push(turno); filtroTurno = `and p.turno_id = $${params.length}`; }
  const r = await q(`
    select p.id, p.maquina_id, m.nombre_corto as maquina,
           p.codigo_causa_id, c.descripcion as causa, c.es_planificada,
           p.hora_inicio, p.hora_fin, p.estado, p.comentarios_operador,
           round(extract(epoch from (coalesce(p.hora_fin, now()) - p.hora_inicio)) / 60)::int as minutos
      from registro_paradas p
      join maquinas m on m.id = p.maquina_id
      left join codigos_causa c on c.id = p.codigo_causa_id
     where p.estado <> 'anulada'
       and (p.linea_id = $1
            or p.maquina_id in (select maquina_id from linea_maquinas where linea_id = $1))
       ${filtroTurno}
     order by p.hora_inicio asc
     limit 200`, params);

  // ventana del proceso de la línea en ese turno (desde que arrancó el armado)
  const win = await q(`
    select min(tp.desde) as desde,
           max(coalesce(tp.hasta, now())) as hasta
      from turno_procesos tp
     where tp.turno_id = coalesce($2::int, fn_turno_para(now()))
       and exists (select 1 from jsonb_array_elements(tp.lineas) e
                    where (e->>'linea_id')::int = $1)`, [id, Number.isInteger(turno) ? turno : null]);
  return { paradas: r.rows, proceso: win.rows[0] || null };
});

// cargar a mano una parada que pasó y no se registró (la informa el operador)
app.post('/api/paradas/manual', async (req, reply) => {
  const b = req.body || {};
  try {
    const maquina = Number(b.maquina_id);
    if (!Number.isInteger(maquina)) return reply.code(400).send({ error: 'elegí el equipo' });
    if (!b.codigo_causa_id) return reply.code(400).send({ error: 'elegí la causa de la parada' });
    const inicio = b.hora_inicio ? new Date(b.hora_inicio) : null;
    const fin = b.hora_fin ? new Date(b.hora_fin) : null;
    if (!inicio || Number.isNaN(inicio.getTime())) return reply.code(400).send({ error: 'hora de inicio inválida' });
    if (fin && Number.isNaN(fin.getTime())) return reply.code(400).send({ error: 'hora de fin inválida' });
    if (fin && fin < inicio) return reply.code(400).send({ error: 'el fin no puede ser anterior al inicio' });
    const finOk = fin && fin <= inicio ? new Date(inicio.getTime() + 60000) : fin;

    let turnoId = b.turno_id ? Number(b.turno_id) : null;
    if (!turnoId) {
      // el turno es el del día de la parada (importa para lo que pasó días atrás)
      const t = await q('select fn_turno_para($1::timestamptz) as id', [inicio.toISOString()]);
      turnoId = t.rows[0]?.id || null;
      if (!turnoId) {
        const nuevo = await q(`insert into turnos (fecha, nombre, hora_inicio, hora_fin, cerrado, supervisor)
                               values (($1::timestamptz at time zone 'America/Santiago')::date,
                                       'Día', '08:00', '20:00', true, 'importado')
                               returning id`, [inicio.toISOString()]);
        turnoId = nuevo.rows[0]?.id || null;
      }
    }
    let linea = b.linea_id ? Number(b.linea_id) : null;
    if (!linea) {
      const l = await q('select linea_id from linea_maquinas where maquina_id = $1 order by linea_id limit 1', [maquina]);
      linea = l.rows[0]?.linea_id || null;
    }

    const r = await q(`insert into registro_paradas
        (maquina_id, codigo_causa_id, turno_id, hora_inicio, hora_fin, estado, linea_id,
         origen, impacto, alcance, comentarios_operador, creado_por)
      values ($1, $2, $3, $4, $5, $6, $7, 'web', 'Total', 'maquina', $8, $9)
      returning id`,
      [maquina, b.codigo_causa_id ? Number(b.codigo_causa_id) : null, turnoId,
       inicio.toISOString(), finOk ? finOk.toISOString() : null,
       finOk ? 'cerrada' : 'activa', linea, texto(b.comentario, 300), texto(req.usuario?.nombre, 80)]);
    return { ok: true, id: r.rows[0].id };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// corregir una parada cargada por error (hora o causa)
app.patch('/api/paradas/:id', async (req, reply) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  try {
    const act = await q('select * from registro_paradas where id = $1', [id]);
    if (!act.rowCount) return reply.code(404).send({ error: 'esa parada no existe' });
    const p = act.rows[0];
    const inicio = b.hora_inicio ? new Date(b.hora_inicio) : new Date(p.hora_inicio);
    const fin = b.hora_fin === null ? null : (b.hora_fin ? new Date(b.hora_fin) : p.hora_fin);
    if (Number.isNaN(inicio.getTime())) return reply.code(400).send({ error: 'hora de inicio inválida' });
    if (fin && Number.isNaN(new Date(fin).getTime())) return reply.code(400).send({ error: 'hora de fin inválida' });
    if (fin && new Date(fin) < inicio) return reply.code(400).send({ error: 'el fin no puede ser anterior al inicio' });
    // una parada de segundos queda con el mismo minuto: se estira a un minuto
    const finAjustado = fin && new Date(fin) <= inicio
      ? new Date(inicio.getTime() + 60000)
      : fin;
    const causa = b.codigo_causa_id ? Number(b.codigo_causa_id) : p.codigo_causa_id;
    const r = await q(`update registro_paradas
                          set hora_inicio = $2, hora_fin = $3, codigo_causa_id = $4,
                              comentarios_operador = coalesce($5, comentarios_operador)
                        where id = $1 returning id`, [id, inicio.toISOString(), finAjustado ? new Date(finAjustado).toISOString() : null, causa, texto(b.comentario, 300)]);
    return { ok: true, id: r.rows[0].id };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// anular una parada cargada por error: deja de contar en los análisis
app.post('/api/paradas/:id/anular', async (req, reply) => {
  const id = Number(req.params.id);
  try {
    const r = await q(`update registro_paradas
                          set estado = 'anulada',
                              motivo_anulacion = coalesce($2, 'cargada por error')
                        where id = $1 and estado <> 'anulada' returning id`,
      [id, texto((req.body || {}).motivo, 120)]);
    if (!r.rowCount) return reply.code(404).send({ error: 'ya estaba anulada' });
    return { ok: true };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Reactivar: se marca y el tablero la vuelve a armar (la línea mantiene su trama)
app.post('/api/lineas/archivadas/:id/reactivar', async (req, reply) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: 'archivo inválido' });
  const r = await q(`update lineas_archivadas set reactivada_en = now()
                      where id = $1 and reactivada_en is null
                      returning linea_id`, [id]);
  if (!r.rowCount) return reply.code(404).send({ error: 'esa línea ya no está archivada' });
  return { ok: true, linea_id: r.rows[0].linea_id };
});

// Lista de procesos para el operador
app.get('/api/procesos', async () => {
  const r = await q(`select v.id, v.codigo, v.nombre, v.especie, v.producto,
                            v.linea_id, v.linea_codigo,
                            (select count(*) from receta_etapas e where e.receta_id = v.id)::int as etapas
                       from v_recetas v where v.activa and not v.archivada order by v.nombre`);
  const etapas = await q(`select receta_id, tipo, linea_id from receta_etapas where tipo = 'linea'`);
  const procesos = r.rows.map(p => {
    const lineas = etapas.rows.filter(e => e.receta_id === p.id).map(e => e.linea_id);
    if (!lineas.length && p.linea_id) lineas.push(p.linea_id);
    return { ...p, lineas: [...new Set(lineas)] };
  });
  return { procesos };
});

// ---------------- operatividad por operador (base de UPM-UCO) ----------------
// Mismas cuentas que el panel de UPM: rendimiento ponderado por peso, óptimo por
// equipo (25% de muestras con mejor rendimiento) y operatividad = acumulado ÷ óptimo.
async function operadoresUpm(desde, hasta) {
  if (!UPM_URL) return [];
  const r = await poolUpm.query(`
    select m.maquina, m.operador, m.codigo, m.fecha::text as fecha,
           m.con_piel, m.sin_piel, m.f_limpios, m.f_resto, m.c_compacta, m.c_separada
      from muestras_trio m
     where m.fecha between $1::date and $2::date
     order by m.fecha, m.maquina`, [desde, hasta]);
  const filas = r.rows;
  if (!filas.length) return [];

  const num = (v) => Number(v) || 0;
  const rendDe = (m) => (num(m.con_piel) > 0 ? (num(m.sin_piel) / num(m.con_piel)) * 100 : null);
  const medio = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const agregado = (xs) => {
    if (!xs.length) return { n: 0, rend: null };
    const con = xs.reduce((a, m) => a + num(m.con_piel), 0);
    const sin = xs.reduce((a, m) => a + num(m.sin_piel), 0);
    return { n: xs.length, rend: con > 0 ? (sin / con) * 100 : null };
  };
  const optimo = (xs) => {
    const rends = xs.map(rendDe).filter((v) => v !== null).sort((a, b) => b - a);
    if (!rends.length) return null;
    const k = Math.max(1, Math.round(rends.length * 0.25));
    return medio(rends.slice(0, k));
  };

  // óptimo por equipo: es el estándar de la máquina, no del operador
  const optimos = {};
  for (const n of [1, 2, 3, 4, 5, 6]) optimos[n] = optimo(filas.filter((m) => Number(m.maquina) === n));

  // Se agrupa por NOMBRE (el maestro lo escribe siempre igual): hay muestras que
  // quedan sin código y si no, la misma persona aparece dos veces.
  const porOperador = new Map();
  for (const m of filas) {
    const nombre = String(m.operador || '').trim();
    const clave = nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    if (!clave) continue;
    if (!porOperador.has(clave)) porOperador.set(clave, { nombre, codigo: null, muestras: [] });
    const g = porOperador.get(clave);
    if (!g.codigo && m.codigo) g.codigo = m.codigo;
    g.muestras.push(m);
  }
  const dia = String(hasta).slice(0, 10);

  let lista = [...porOperador.values()].map((o) => {
    const acum = agregado(o.muestras);
    const maquinas = [...new Set(o.muestras.map((m) => Number(m.maquina)))].sort((a, b) => a - b);
    let peso = 0, suma = 0;
    for (const m of o.muestras) {
      const om = optimos[Number(m.maquina)];
      if (om !== null && om !== undefined) { suma += om; peso += 1; }
    }
    const propio = peso ? suma / peso : null;
    const delDia = agregado(o.muestras.filter((m) => m.fecha === dia));
    return {
      operador: o.nombre,
      codigo: o.codigo,
      maquinas,
      n: acum.n,
      dia: delDia.rend,
      acum: acum.rend,
      optimo: propio,
      operatividad: propio && acum.rend !== null ? (acum.rend / propio) * 100 : null
    };
  }).filter((o) => o.n > 0);

  lista.sort((a, b) => (b.acum ?? -1) - (a.acum ?? -1));
  const mejor = lista.length ? lista[0].acum : null;
  return lista.map((o) => ({
    ...o,
    brecha85: o.acum === null ? null : o.acum - 85,
    brechaMejor: o.acum === null || mejor === null ? null : o.acum - mejor
  }));
}

// ---------------- análisis de paradas ----------------
// Cambios de proceso POR LÍNEA (tramos): para un rango de días, cada línea (clave
// de la asistencia: 1, 2, 3, EMPAQUE…) con sus tramos (desde/hasta, especie y
// producto). Para días anteriores a los tramos por línea se deriva de las fotos
// de los cortes viejos (turno_procesos). Lectura, mismo permiso que el análisis.
app.get('/api/analisis/procesos', async (req) => {
  const qs = req.query || {};
  const limpiar = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const desde = limpiar(qs.desde);
  const hasta = limpiar(qs.hasta);
  const dias = new Map();   // fecha -> Map(clave -> { clave, tramos: [] })
  const addTramo = (fecha, clave, t) => {
    if (!dias.has(fecha)) dias.set(fecha, new Map());
    const m = dias.get(fecha);
    const k = String(clave || '').trim().toUpperCase() || '?';
    if (!m.has(k)) m.set(k, { clave: k, tramos: [] });
    m.get(k).tramos.push(t);
  };
  // 1) tramos por línea (modelo actual)
  const tr = await q(`
    select to_char(t.fecha, 'YYYY-MM-DD') as fecha, x.clave, x.linea_id, x.desde, x.hasta,
           x.nombre, e.nombre as especie, p.nombre as producto
      from turno_linea_tramos x
      join turnos t on t.id = x.turno_id
      left join especies e on e.id = x.especie_id
      left join productos p on p.id = x.producto_id
     where ($1::date is null or t.fecha >= $1::date)
       and ($2::date is null or t.fecha <= $2::date)
     order by t.fecha desc, x.clave, x.desde`, [desde, hasta]);
  const conTramos = new Set();
  for (const r of tr.rows) {
    conTramos.add(r.fecha);
    addTramo(r.fecha, r.clave, { linea_id: r.linea_id, desde: r.desde, hasta: r.hasta,
      nombre: r.nombre, especie: r.especie, producto: r.producto });
  }
  // 2) días anteriores (fotos de cortes viejos): se derivan por línea
  const old = await q(`
    select to_char(t.fecha, 'YYYY-MM-DD') as fecha, c.desde, c.hasta, c.lineas
      from turno_procesos c join turnos t on t.id = c.turno_id
     where ($1::date is null or t.fecha >= $1::date)
       and ($2::date is null or t.fecha <= $2::date)
     order by t.fecha desc, c.desde desc`, [desde, hasta]);
  for (const c of old.rows) {
    if (conTramos.has(c.fecha)) continue;
    for (const l of (c.lineas || [])) {
      const nombre = String(l?.nombre || '');
      const clave = nombre.split(' · ')[0] || nombre || '?';
      addTramo(c.fecha, clave, { linea_id: l.linea_id, desde: c.desde, hasta: c.hasta,
        nombre, especie: l.especie || null, producto: l.producto || null });
    }
  }
  // junta tramos seguidos con la misma especie/producto (la línea siguió igual)
  const colapsar = (tramos) => {
    const out2 = [];
    for (const t of tramos) {
      const k = `${t.especie || ''}|${t.producto || ''}`;
      const prev = out2[out2.length - 1];
      const prevK = prev ? `${prev.especie || ''}|${prev.producto || ''}` : null;
      const continuo = prev && prevK === k && prev.hasta && t.desde
        && new Date(prev.hasta).getTime() === new Date(t.desde).getTime();
      if (continuo) prev.hasta = t.hasta;
      else out2.push({ ...t });
    }
    return out2;
  };
  // el último tramo (sin hasta) se cierra con el término de la asistencia cuando
  // esa hora ya pasó; si todavía es futura queda en curso
  const finCache = new Map();
  const finDe = async (fecha) => {
    if (!finCache.has(fecha)) finCache.set(fecha, await finAsistencia(fecha));
    return finCache.get(fecha);
  };
  const ahoraMs = Date.now();
  const porDia = [];
  for (const fecha of [...dias.keys()].sort().reverse()) {
    const fin = await finDe(fecha);
    const lineasDia = [];
    for (const l of dias.get(fecha).values()) {
      const tramos = l.tramos.slice().sort((a, b) => new Date(a.desde) - new Date(b.desde));
      const ult = tramos[tramos.length - 1];
      if (ult && !ult.hasta && fin && new Date(fin).getTime() <= ahoraMs) ult.hasta = fin;
      lineasDia.push({ ...l, tramos: colapsar(tramos) });
    }
    lineasDia.sort((a, b) => String(a.clave).localeCompare(String(b.clave), 'es', { numeric: true }));
    porDia.push({ fecha, lineas: lineasDia });
  }
  return { dias: porDia };
});

// Panel de análisis: resumen, Pareto por causa, por equipo, por línea, por día,
// por turno e historial de paradas con sus acciones (reparación/cambio de equipo).
app.get('/api/analisis', async (req) => {
  const qs = req.query || {};
  const desde = qs.desde ? new Date(qs.desde) : new Date(new Date().setHours(0, 0, 0, 0));
  const hasta = qs.hasta ? new Date(qs.hasta) : new Date();
  const params = [desde.toISOString(), hasta.toISOString()];
  let filtro = '';
  if (qs.linea_id) { params.push(Number(qs.linea_id)); filtro += ` and p.linea_id = $${params.length}`; }
  if (qs.maquina_id) { params.push(Number(qs.maquina_id)); filtro += ` and p.maquina_id = $${params.length}`; }

  const base = `
    from registro_paradas p
    join maquinas m on m.id = p.maquina_id
    join areas a on a.id = m.area_id
    join codigos_causa cc on cc.id = p.codigo_causa_id
    join categorias_falla cg on cg.id = cc.categoria_id
    left join lineas l on l.id = p.linea_id
    left join turnos tu on tu.id = p.turno_id
   where p.estado <> 'anulada'
     and p.hora_inicio >= $1 and p.hora_inicio < $2 ${filtro}`;
  // El Pareto y los totales son de tiempo PERDIDO: las paradas planificadas
  // (fin de turno, lavados) se informan aparte y no ensucian las causas.
  const baseReal = `${base} and not cc.es_planificada and not cc.fuera_servicio`;
  const min = `round(extract(epoch from (coalesce(p.hora_fin, now()) - p.hora_inicio)) / 60)::int`;
  // Personas afectadas por la parada: cuando falla una Trío se detienen ABASTECIMIENTO
  // TRIO, ORDEN FILETE y RECORTE de esa línea. Desde el 09-12-2026 se usa la dotación
  // de la línea dividida por la cantidad de Tríos que tiene (dos Tríos comparten gente);
  // antes de esa fecha se mantiene el criterio viejo de 15 personas.
  const personas = `case when p.hora_inicio >= timestamptz '2026-12-09 00:00:00-03'
                          and coalesce(l.personas_afectadas, 0) > 0
                         then coalesce(l.personas_afectadas, 0)::numeric
                              / greatest(1, case
                                  -- detención de TODA la línea (desabastecimiento, agua, fin de
                                  -- proceso): se detiene la dotación completa de la línea
                                  when p.alcance = 'linea' then 1
                                  -- falla de un Trío: se detienen las 3 funciones de la línea y,
                                  -- si hay dos Tríos en la línea, la gente se reparte
                                  else (select count(*) from linea_maquinas lm2
                                          join maquinas m3 on m3.id = lm2.maquina_id
                                         where lm2.linea_id = p.linea_id
                                           and m3.nombre_corto ilike 'TRIO%')
                                end)
                         when coalesce(m.personas_afectadas, 0) > 0
                         then m.personas_afectadas::numeric
                         else 15 end`;

  // Tiempo REAL (las paradas simultáneas cuentan una vez) agrupado por una clave.
  const realPor = (clave) => q(`
    with i as (select ${clave} k,
                      greatest(p.hora_inicio, $1::timestamptz) ini,
                      least(coalesce(p.hora_fin, now()), $2::timestamptz, now()) fin
         ${baseReal}
       ), i2 as (select * from i where fin > ini),
       m as (select i2.*,
                    case when ini <= max(fin) over (partition by k order by ini, fin
                             rows between unbounded preceding and 1 preceding)
                         then 0 else 1 end nueva
               from i2),
       g as (select m.*, sum(nueva) over (partition by k order by ini, fin) gr from m)
    select k, coalesce(round(sum(extract(epoch from (fin - ini)) / 60)), 0)::int as minutos
      from (select k, gr, min(ini) ini, max(fin) fin from g group by k, gr) u
     group by k`, params);

  const [resumen, porCausa, porEquipo, porLinea, porDia, porTurno, historial, lineas, causaPorEquipo,
         tiempoReal, causaReal, diaReal, turnoReal, generales, porMes] = await Promise.all([
    q(`select count(*) filter (where not cc.es_planificada and not cc.fuera_servicio)::int as paradas,
              coalesce(sum(${min}) filter (where not cc.es_planificada and not cc.fuera_servicio), 0)::int as minutos,
              count(*)::int as paradas_total,
              coalesce(sum(${min}), 0)::int as minutos_total,
              count(*) filter (where cc.es_planificada)::int as planificadas,
              coalesce(sum(${min}) filter (where cc.es_planificada), 0)::int as minutos_planificados,
              count(*) filter (where p.estado = 'activa' and not cc.fuera_servicio)::int as abiertas,
              count(distinct p.maquina_id)::int as equipos,
              coalesce(max(${min}) filter (where not cc.es_planificada and not cc.fuera_servicio), 0)::int as peor,
              coalesce(sum((${min} / 60.0) * (${personas}))
                       filter (where not cc.es_planificada and not cc.fuera_servicio), 0)::numeric(12,1) as hh
              , count(*) filter (where cc.fuera_servicio)::int as equipos_fuera
              , coalesce(sum(${min}) filter (where cc.fuera_servicio), 0)::int as minutos_fuera
              , count(*) filter (where p.origen = 'importado'
                                 and p.comentarios_operador = 'SIMULACIÓN')::int as simuladas
         ${base}`, params),
    q(`select cc.id, cc.descripcion as causa, cg.nombre as categoria, cc.es_planificada,
              count(*)::int as paradas, coalesce(sum(${min}), 0)::int as minutos
         ${baseReal}
        group by cc.id, cc.descripcion, cg.nombre, cc.es_planificada
        order by minutos desc, paradas desc`, params),
    q(`with par as (
         -- paradas cargadas sobre el equipo
         select p.maquina_id, (${min})::numeric as minutos, p.hora_inicio
           from registro_paradas p
           join codigos_causa cc on cc.id = p.codigo_causa_id
          where p.estado <> 'anulada' and not cc.es_planificada and not cc.fuera_servicio
            and p.hora_inicio >= $1 and p.hora_inicio < $2 ${filtro}
         union all
         -- parada de TODA la línea (desabastecimiento, agua, fin de proceso): la sufren
         -- también los otros equipos de esa línea, aunque la cargada sea una sola
         select lm.maquina_id,
                (round(extract(epoch from (coalesce(p.hora_fin, now()) - p.hora_inicio)) / 60))::numeric as minutos,
                p.hora_inicio
           from registro_paradas p
           join codigos_causa cc on cc.id = p.codigo_causa_id
           join linea_maquinas lm on lm.linea_id = p.linea_id and lm.maquina_id <> p.maquina_id
          where p.estado <> 'anulada' and not cc.es_planificada and not cc.fuera_servicio
            and p.alcance = 'linea'
            and p.hora_inicio >= $1 and p.hora_inicio < $2 ${filtro}
       )
       select pr.maquina_id, m.nombre_corto as nombre, m.nombre as nombre_largo, a.nombre as area,
              (select string_agg(distinct l.nombre, ' / ')
                 from linea_maquinas lm2 join lineas l on l.id = lm2.linea_id
                where lm2.maquina_id = m.id) as lineas,
              count(*)::int as paradas, coalesce(sum(pr.minutos), 0)::int as minutos,
              max(pr.hora_inicio) as ultima
         from par pr
         join maquinas m on m.id = pr.maquina_id
         join areas a on a.id = m.area_id
        group by pr.maquina_id, m.id, m.nombre_corto, m.nombre, a.nombre
        order by minutos desc, paradas desc`, params),
    q(`select p.linea_id, coalesce(l.nombre, 'Sin línea · equipos de túnel') as nombre,
              count(*)::int as paradas, coalesce(sum(${min}), 0)::int as minutos
         ${baseReal}
        group by p.linea_id, l.nombre order by minutos desc`, params),
    q(`select to_char(p.hora_inicio at time zone 'America/Punta_Arenas', 'YYYY-MM-DD') as dia,
              count(*)::int as paradas, coalesce(sum(${min}), 0)::int as minutos
         ${baseReal}
        group by 1 order by 1`, params),
    q(`select coalesce(tu.nombre, '—') as turno, count(*)::int as paradas,
              coalesce(sum(${min}), 0)::int as minutos
         ${baseReal}
        group by 1 order by 1`, params),
    q(`select p.id, p.maquina_id, m.nombre_corto as maquina, a.nombre as area,
              p.linea_id, l.nombre as linea, cc.descripcion as causa, cg.nombre as categoria,
              cc.es_planificada, cc.fuera_servicio, p.estado, p.hora_inicio, p.hora_fin,
              ${min} as minutos, (${personas})::numeric(6,1) as personas, p.alcance,
              p.comentarios_operador as comentario,
              coalesce((
                select json_agg(json_build_object('id', x.id, 'tipo', x.tipo, 'detalle', x.detalle,
                                                  'responsable', x.responsable, 'ocurrido_en', x.ocurrido_en)
                                order by x.ocurrido_en)
                  from parada_acciones x where x.parada_id = p.id
              ), '[]'::json) as acciones
         ${base}
        order by p.hora_inicio desc
        limit 400`, params),
    q('select id, nombre from lineas order by orden, nombre'),
    // causa principal de cada equipo (la que más tiempo se llevó)
    q(`select distinct on (p.maquina_id)
              p.maquina_id, cc.descripcion as causa,
              count(*)::int as paradas, coalesce(sum(${min}), 0)::int as minutos
         ${baseReal}
        group by p.maquina_id, cc.descripcion
        order by p.maquina_id, minutos desc, paradas desc`, params),
    // Tiempo REAL con la planta detenida: si varias paradas se solapan (varias líneas
    // detenidas por el mismo evento) se cuenta UNA vez, no la suma.
    q(`with i as (
         select greatest(p.hora_inicio, $1::timestamptz) ini,
                least(coalesce(p.hora_fin, now()), $2::timestamptz, now()) fin
         ${baseReal}
       ), i2 as (select * from i where fin > ini),
       m as (select i2.*,
                    case when ini <= max(fin) over (order by ini, fin
                             rows between unbounded preceding and 1 preceding)
                         then 0 else 1 end nueva
               from i2),
       g as (select m.*, sum(nueva) over (order by ini, fin) gr from m)
       select coalesce(round(sum(extract(epoch from (fin - ini)) / 60)), 0)::int as minutos
         from (select gr, min(ini) ini, max(fin) fin from g group by gr) u`, params),
    realPor('cc.id'),
    realPor(`to_char(p.hora_inicio at time zone 'America/Punta_Arenas', 'YYYY-MM-DD')`),
    realPor(`coalesce(tu.nombre, '—')`),
    // H.H. y paradas por mes: las horas-hombre son un indicador mensual, así que el
    // informe las muestra mes a mes cuando el rango abarca más de uno.
    // detenciones generales de planta (días sin líneas armadas: procesos manuales)
    q(`select count(*)::int as n,
              coalesce(sum(extract(epoch from (coalesce(hora_fin, now()) - hora_inicio)) / 60), 0)::int as minutos,
              coalesce(sum((extract(epoch from (coalesce(hora_fin, now()) - hora_inicio)) / 3600.0) * personas), 0)::numeric(12,1) as hh,
              coalesce(max(personas), 0)::int as personas
         from detenciones_generales
        where hora_inicio >= $1 and hora_inicio < $2`, params.slice(0, 2)),
    q(`select to_char(p.hora_inicio at time zone 'America/Punta_Arenas', 'YYYY-MM') as mes,
              count(*) filter (where not cc.es_planificada and not cc.fuera_servicio)::int as paradas,
              coalesce(sum(${min}) filter (where not cc.es_planificada and not cc.fuera_servicio), 0)::int as minutos,
              coalesce(sum((${min} / 60.0) * (${personas}))
                       filter (where not cc.es_planificada and not cc.fuera_servicio), 0)::numeric(12,1) as hh
         ${base}
        group by 1 order by 1`, params)
  ]);

  const minutosPor = (filas) => new Map(filas.map(r => [String(r.k), r.minutos]));
  const mCausa = minutosPor(causaReal.rows);
  const mDia = minutosPor(diaReal.rows);
  const mTurno = minutosPor(turnoReal.rows);
  const conReal = (filas, mapa, clave) => filas.map(r =>
    mapa.has(String(r[clave])) ? { ...r, minutos: mapa.get(String(r[clave])) } : r);

  const total = tiempoReal.rows[0]?.minutos ?? resumen.rows[0].minutos ?? 0;
  let acum = 0;
  // equipo(s) por causa: los que más tiempo se llevaron en cada una (del historial,
  // que ya viene filtrado por línea/equipo)
  const equiposPorCausa = new Map();
  for (const h of historial.rows) {
    if (h.es_planificada || h.fuera_servicio) continue;
    if (!equiposPorCausa.has(h.causa)) equiposPorCausa.set(h.causa, new Map());
    const mm = equiposPorCausa.get(h.causa);
    mm.set(h.maquina, (mm.get(h.maquina) || 0) + (Number(h.minutos) || 0));
  }
  const equiposDeCausa = (causa) => {
    const mm = equiposPorCausa.get(causa);
    if (!mm) return '';
    return [...mm.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n).join(', ');
  };

  const pareto = conReal(porCausa.rows, mCausa, 'id')
    .sort((a, b) => b.minutos - a.minutos || b.paradas - a.paradas)
    .map(r => {
      const pct = total ? Math.round((r.minutos / total) * 100) : 0;
      acum += pct;
      return { ...r, pct, acum: Math.min(100, acum), equipos: equiposDeCausa(r.causa) };
    });

  let operadores = [];
  try { operadores = await operadoresUpm(desde.toISOString(), hasta.toISOString()); }
  catch { operadores = []; }

  return {
    operadores,
    rango: { desde: desde.toISOString(), hasta: hasta.toISOString(),
             linea_id: qs.linea_id ? Number(qs.linea_id) : null,
             maquina_id: qs.maquina_id ? Number(qs.maquina_id) : null },
    resumen: {
      ...resumen.rows[0],
      // minutos = tiempo real con la planta detenida (sin sumar paradas simultáneas)
      minutos_suma: resumen.rows[0].minutos,
      minutos: (tiempoReal.rows[0]?.minutos ?? resumen.rows[0].minutos)
        + (generales.rows[0]?.minutos || 0),
      // detenciones generales de planta (días sin líneas): cuentan H.H., no minutos de línea
      generales: generales.rows[0]?.n || 0,
      minutos_generales: generales.rows[0]?.minutos || 0,
      hh_generales: generales.rows[0]?.hh || 0,
      personas_generales: generales.rows[0]?.personas || 0,
      hh: Number(resumen.rows[0].hh || 0) + Number(generales.rows[0]?.hh || 0)
    },
    porCausa: pareto,
    porEquipo: porEquipo.rows,
    porLinea: porLinea.rows,
    porDia: conReal(porDia.rows, mDia, 'dia'),
    porTurno: conReal(porTurno.rows, mTurno, 'turno'),
    porMes: porMes.rows,
    causaPorEquipo: causaPorEquipo.rows,
    historial: historial.rows,
    lineas: lineas.rows
  };
});

// Borra los datos simulados (sólo los marcados como SIMULACIÓN)
app.delete('/api/simulacion', async () => {
  const r = await q(`delete from registro_paradas
                      where origen = 'importado' and comentarios_operador = 'SIMULACIÓN'`);
  return { ok: true, borradas: r.rowCount };
});

// Anotar una acción sobre una parada (reparación, cambio de equipo, ajuste…)
app.post('/api/paradas/:id/acciones', async (req, reply) => {
  const b = req.body || {};
  const paradaId = Number(req.params.id);
  const tipos = ['reparacion', 'cambio_equipo', 'ajuste', 'otro'];
  if (!Number.isInteger(paradaId)) return reply.code(400).send({ error: 'parada inválida' });
  const tipo = tipos.includes(b.tipo) ? b.tipo : 'reparacion';
  if (!texto(b.detalle)) return reply.code(400).send({ error: 'contá qué se hizo' });
  try {
    const r = await q(
      `insert into parada_acciones (parada_id, tipo, detalle, responsable)
       values ($1, $2, $3, $4) returning *`,
      [paradaId, tipo, texto(b.detalle, 500), texto(b.responsable, 80)]);
    // el equipo guarda su propio histórico, aunque después se borre la parada
    await q(`insert into equipo_acciones (maquina_id, parada_id, tipo, detalle, responsable, ocurrido_en, creado_por)
             select p.maquina_id, p.id, $2, $3, $4, now(), $5
               from registro_paradas p where p.id = $1`,
      [paradaId, tipo, texto(b.detalle, 500), texto(b.responsable, 80), texto(req.usuario?.nombre, 80)]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Lista de acciones de una parada (se usa desde el historial)
// ---- histórico individual de cada equipo ----
app.get('/api/maquinas/:id/acciones', async (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return [];
  return (await q(`select a.*, p.hora_inicio as parada_inicio
                     from equipo_acciones a
                     left join registro_paradas p on p.id = a.parada_id
                    where a.maquina_id = $1
                    order by a.ocurrido_en desc limit 100`, [id])).rows;
});

app.post('/api/maquinas/:id/acciones', async (req, reply) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const tipos = ['reparacion', 'cambio_equipo', 'ajuste', 'otro'];
  if (!Number.isInteger(id)) return reply.code(400).send({ error: 'equipo inválido' });
  if (!texto(b.detalle)) return reply.code(400).send({ error: 'contá qué se hizo' });
  try {
    const r = await q(`insert into equipo_acciones (maquina_id, parada_id, tipo, detalle, responsable, ocurrido_en, creado_por)
                       values ($1, $2, $3, $4, $5, coalesce($6, now()), $7) returning *`,
      [id, b.parada_id ? Number(b.parada_id) : null,
       tipos.includes(b.tipo) ? b.tipo : 'reparacion',
       texto(b.detalle, 500), texto(b.responsable, 80),
       b.ocurrido_en ? new Date(b.ocurrido_en).toISOString() : null,
       texto(req.usuario?.nombre, 80)]);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

app.get('/api/paradas/:id/acciones', async (req) => {
  const r = await q('select * from parada_acciones where parada_id = $1 order by ocurrido_en desc',
    [Number(req.params.id)]);
  return { acciones: r.rows };
});

// Cerrar el turno (fin de turno): detiene las líneas armadas con la causa
// «Fin de turno», cierra el corte de proceso abierto y marca el turno cerrado.
app.post('/api/turnos/cerrar', async (req, reply) => {
  const b = req.body || {};
  try {
    const r = await q('select fn_cerrar_turno(fn_turno_para(now()), $1) as r', [b.usuario ?? null]);
    return r.rows[0].r;
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Detención general: un evento (desabastecimiento, corte de agua, etc.) que para
// TODA la producción: todas las líneas armadas del turno y los equipos de túnel
// continuo, que trabajan pegados al proceso de reineta.
app.post('/api/turnos/detencion-general', async (req, reply) => {
  const b = req.body || {};
  try {
    const causaId = Number(b.codigo_causa_id) ||
      (await q(`select id from codigos_causa where lower(descripcion) = 'desabastecimiento de materia prima' limit 1`)).rows[0]?.id;
    if (!causaId) return reply.code(400).send({ error: 'elegí la causa de la detención' });
    const inicio = b.desde ? new Date(b.desde) : new Date();
    const fin = b.hasta ? new Date(b.hasta) : null;
    if (Number.isNaN(inicio.getTime())) return reply.code(400).send({ error: 'hora de inicio inválida' });
    if (fin && Number.isNaN(fin.getTime())) return reply.code(400).send({ error: 'hora de fin inválida' });
    if (fin && fin < inicio) return reply.code(400).send({ error: 'el fin no puede ser anterior al inicio' });

    const t = await q('select id from turnos where id = fn_turno_para(now())');
    const turnoId = t.rows[0]?.id || null;

    // líneas del proceso del turno: se detiene cada una sobre su cuello
    // las líneas armadas del turno (aunque el corte esté cerrado o la línea detenida)
    const lineas = await q(`
      select distinct e.linea_id
        from turnos t
        join receta_etapas e on e.receta_id = t.proceso_id
       where t.id = $1`, [turnoId]);

    // equipos de túnel continuo (por nombre), aunque no estén en una línea armada
    const tuneles = await q(`select id from maquinas
                              where nombre ilike '%tunel%' or nombre ilike '%túnel%'`);

    // Día sin líneas armadas (procesos manuales): la detención general es de planta y
    // afecta a la gente de la asistencia que tiene especie (áreas de producción).
    if (!lineas.rowCount) {
      const { personas, areas } = await personasConEspecie(diaLocal());
      const r = await q(`insert into detenciones_generales
          (turno_id, codigo_causa_id, hora_inicio, hora_fin, personas, areas, comentario, creado_por)
          values ($1, $2, $3, $4, $5, $6, $7, $8) returning id, hora_inicio, hora_fin`,
        [turnoId, causaId, inicio.toISOString(), fin ? fin.toISOString() : null, personas,
         areas.join(','), texto(b.comentario, 300), texto(req.usuario?.nombre, 80)]);
      return { ok: true, tipo: 'planta', id: r.rows[0].id, paradas: 0, personas, areas };
    }

    let creadas = 0;
    const insertar = async (maquinaId, lineaId, alcance) => {
      const ya = await q(`select 1 from registro_paradas
                           where maquina_id = $1 and estado = 'activa'
                             and codigo_causa_id = $2 limit 1`, [maquinaId, causaId]);
      if (ya.rowCount) return;                       // esa detención ya está abierta
      await q(`insert into registro_paradas
          (maquina_id, codigo_causa_id, turno_id, hora_inicio, hora_fin, estado, linea_id,
           origen, impacto, alcance, comentarios_operador, creado_por)
          values ($1, $2, $3, $4, $5, $6, $7, 'web', 'Total', $8, $9, $10)`,
        [maquinaId, causaId, turnoId, inicio.toISOString(), fin ? fin.toISOString() : null,
         fin ? 'cerrada' : 'activa', lineaId, alcance,
         texto(b.comentario, 300) || 'Detención general',
         texto(req.usuario?.nombre, 80)]);
      creadas++;
    };

    for (const l of lineas.rows) {
      const maq = await q(`select maquina_id from linea_maquinas
                            where linea_id = $1
                            order by (detiene_linea is not true), posicion, rama limit 1`, [l.linea_id]);
      if (maq.rowCount) await insertar(maq.rows[0].maquina_id, l.linea_id, 'linea');
    }
    for (const m of tuneles.rows) await insertar(m.id, null, 'maquina');

    return { ok: true, paradas: creadas, lineas: lineas.rowCount, tuneles: tuneles.rowCount };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Cerrar una detención general de planta (la que no tiene líneas asociadas).
app.patch('/api/detenciones-generales/:id', async (req, reply) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: 'detención inválida' });
  const b = req.body || {};
  const fin = b.hasta ? new Date(b.hasta) : new Date();
  if (Number.isNaN(fin.getTime())) return reply.code(400).send({ error: 'hora de fin inválida' });
  const r = await q(`update detenciones_generales set hora_fin = $2 where id = $1
                     returning id, hora_inicio, hora_fin, personas`, [id, fin.toISOString()]);
  if (!r.rowCount) return reply.code(404).send({ error: 'no encontré esa detención' });
  return { ok: true, ...r.rows[0] };
});

// Ajustar las horas del corte de proceso abierto (desde / hasta).
// Al mover el inicio, el corte anterior termina en ese mismo instante para que la
// línea de tiempo no quede con huecos ni solapes.
app.patch('/api/turnos/corte', async (req, reply) => {
  const b = req.body || {};
  try {
    const t = await q('select id from turnos where id = fn_turno_para(now())');
    if (!t.rowCount) return reply.code(400).send({ error: 'no hay turno activo' });
    const turnoId = t.rows[0].id;
    // se puede corregir el último corte aunque ya esté cerrado (el turno cierra
    // el proceso y después se ajustan las horas que informa la planta)
    const c = await q(`select * from turno_procesos
                        where turno_id = $1
                        order by (hasta is null) desc, desde desc limit 1`, [turnoId]);
    if (!c.rowCount) return reply.code(400).send({ error: 'ese turno todavía no tiene cortes de proceso' });
    const corte = c.rows[0];
    const desde = b.desde ? new Date(b.desde) : new Date(corte.desde);
    const hasta = b.hasta ? new Date(b.hasta) : null;
    if (Number.isNaN(desde.getTime())) return reply.code(400).send({ error: 'hora de inicio inválida' });
    if (hasta && Number.isNaN(hasta.getTime())) return reply.code(400).send({ error: 'hora de fin inválida' });
    if (hasta && hasta <= desde) return reply.code(400).send({ error: 'la hora de fin tiene que ser posterior al inicio' });
    if (hasta && hasta.getTime() > Date.now()) return reply.code(400).send({ error: 'la hora de fin no puede ser futura' });
    if (desde.getTime() > Date.now()) return reply.code(400).send({ error: 'la hora de inicio no puede ser futura' });

    await q(`update turno_procesos set hasta = $2
              where id = (select id from turno_procesos
                           where turno_id = $1 and id <> $3 and desde < $2
                           order by desde desc limit 1)`, [turnoId, desde, corte.id]);
    await q('update turno_procesos set desde = $2, hasta = $3 where id = $1',
      [corte.id, desde, hasta]);

    // Las horas que se cargan a mano en «Horas del corte» son tiempo DETENIDO
    // que informa el turno: se registra como parada de la línea (si viene linea_id).
    let parada = null;
    const lineaId = b.linea_id ? Number(b.linea_id) : null;
    if (hasta && Number.isInteger(lineaId)) {
      const maq = await q(`select maquina_id from linea_maquinas
                            where linea_id = $1 order by (detiene_linea is not true), posicion, rama limit 1`, [lineaId]);
      if (maq.rowCount) {
        // la causa la elige quien ajusta (antes quedaba siempre "Detención informada")
        const elegida = Number(b.codigo_causa_id) || null;
        const causa = elegida
          ? await q('select id from codigos_causa where id = $1', [elegida])
          : await q(`select id from codigos_causa where codigo = 'OPE-DET-INFO'
                      or lower(descripcion) = 'detención informada' limit 1`);
        const causaId = causa.rows[0]?.id || null;
        const ya = await q(`select id from registro_paradas
                             where linea_id = $1 and hora_inicio = $2 and hora_fin = $3
                               and estado <> 'anulada' limit 1`, [lineaId, desde.toISOString(), hasta.toISOString()]);
        if (!ya.rowCount && causaId) {
          const nueva = await q(`insert into registro_paradas
              (maquina_id, codigo_causa_id, turno_id, hora_inicio, hora_fin, estado, linea_id,
               origen, impacto, alcance, comentarios_operador, creado_por)
              values ($1, $2, $3, $4, $5, 'cerrada', $6, 'web', 'Total', 'linea', $7, $8)
              returning id`,
            [maq.rows[0].maquina_id, causaId, turnoId, desde.toISOString(), hasta.toISOString(),
             lineaId, 'Detención informada al ajustar las horas del corte',
             texto(req.usuario?.nombre, 80) || 'ajuste de horas']);
          parada = nueva.rows[0].id;
        }
      }
    }
    return { ok: true, id: corte.id, desde, hasta, parada };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// Reabrir el turno (si se cerró por error): vuelve a aceptar registros y abre
// un corte de proceso nuevo, para que el reloj no siga congelado en el cierre.
app.post('/api/turnos/reabrir', async () => {
  const r = await q('update turnos set cerrado = false where id = fn_turno_para(now()) returning id, proceso_id, cerrado');
  const t = r.rows[0];
  if (!t) return { error: 'no hay turno activo' };
  if (t.proceso_id) {
    await q('select fn_registrar_proceso_turno($1, $2, $3)', [t.id, t.proceso_id, 'reapertura']);
  }
  return t;
});

// Proceso vigente del turno
app.patch('/api/turnos/:id/proceso', async (req, reply) => {
  const b = req.body || {};
  try {
    // Regla: un equipo no puede estar en dos líneas armadas al mismo tiempo.
    if (b.proceso_id) {
      const et = await q(`select linea_id from receta_etapas where receta_id = $1 and tipo = 'linea'`,
        [b.proceso_id]);
      const rep = await equiposRepetidosEnLineas(et.rows.map(x => x.linea_id));
      if (rep.length) return reply.code(409).send({ error: mensajeTurnoConRepetidos(rep) });
    }
    const r = await q('update turnos set proceso_id = $2 where id = $1 returning id, proceso_id',
      [req.params.id, b.proceso_id ?? null]);
    if (!r.rowCount) return reply.code(404).send({ error: 'turno no existe' });
    // corte de proceso: cierra el período anterior y abre el nuevo con su foto
    await q('select fn_registrar_proceso_turno($1, $2, $3)',
      [req.params.id, b.proceso_id ?? null, b.usuario ?? null]);
    await completarCorteAbierto(req.params.id);
    return r.rows[0];
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// La foto del corte abierto con especie, producto, máquinas y su nombre
// (especie · producto). Una edición del armado (la asistencia se corrige durante
// el turno) NO es un cambio de proceso: el corte del día sigue siendo el mismo
// (08:00 → 16:00/17:00) y sólo se actualiza su foto. El cambio de proceso real lo
// registran los tramos de la asistencia o un proceso (receta) distinto.
async function completarCorteAbierto(turnoId) {
  const t = await q('select proceso_id from turnos where id = $1', [turnoId]);
  const procId = t.rows[0]?.proceso_id ?? null;
  if (!procId) return;
  const et = await q(`select linea_id from receta_etapas
                       where receta_id = $1 and tipo = 'linea' order by orden`, [procId]);
  const idsAhora = et.rows.map((r) => Number(r.linea_id)).filter(Number.isInteger);
  if (!idsAhora.length) return;
  const cr = await q(`select id from turno_procesos
                       where turno_id = $1 and hasta is null order by desde desc limit 1`, [turnoId]);
  let idCorte = cr.rowCount ? cr.rows[0].id : null;
  if (!idCorte) {
    const ins = await q(`insert into turno_procesos (turno_id, receta_id, desde, lineas, usuario)
                         values ($1, $2, now(), '[]'::jsonb, 'armado') returning id`, [turnoId, procId]);
    idCorte = ins.rows[0].id;
  }
  const r = await q(`select l.id, l.nombre,
                            (select e.nombre from especies e where e.id = l.especie_id) as especie,
                            (select p.nombre from productos p where p.id = l.producto_id) as producto,
                            (select count(*) from linea_maquinas lm where lm.linea_id = l.id)::int as maquinas
                       from lineas l where l.id = any($1::int[])
                      order by array_position($1::int[], l.id)`, [idsAhora]);
  if (!r.rowCount) return;
  const ls = r.rows.map((x) => ({ linea_id: x.id, nombre: x.nombre, especie: x.especie || null,
                                  producto: x.producto || null, maquinas: x.maquinas }));
  const combos = [];
  for (const x of ls) {
    if (!x.especie || !x.producto) continue;
    const c = `${x.especie} · ${x.producto}`;
    if (!combos.includes(c)) combos.push(c);
  }
  const soloEsp = [...new Set(ls.map((x) => x.especie).filter(Boolean))];
  const nombre = combos.join(' + ').slice(0, 140) || soloEsp.join(' + ').slice(0, 140) || null;
  await q('update turno_procesos set lineas = $2, nombre = $3 where id = $1',
    [idCorte, JSON.stringify(ls), nombre]);
}

// ---------------- datos de demostración ----------------
app.get('/api/demo', async () => {
  const r = await q('select * from v_demo_resumen');
  return r.rows[0] || { maquinas: 0, lineas: 0, recetas: 0, paradas: 0 };
});

app.post('/api/demo/eliminar', async (req, reply) => {
  if ((req.body || {}).confirmar !== true) {
    return reply.code(400).send({ error: 'falta confirmar' });
  }
  try {
    const r = await q('select * from fn_eliminar_demo()');
    return { ok: true, borrado: r.rows[0] };
  } catch (e) {
    return reply.code(400).send({ error: e.message });
  }
});

// ---------------- PWA / estáticos ----------------
// En Vercel los archivos estáticos los sirve la plataforma y esta función sólo
// atiende /api/*: el estático y el listen quedan para el arranque local.
const EN_VERCEL = Boolean(process.env.VERCEL);

if (!EN_VERCEL) {
  app.register(fastifyStatic, {
    root: path.join(__dirname, '..', 'web', 'dist'),
    prefix: '/'
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'no existe' });
    return reply.sendFile('index.html');
  });
}

export default app;

if (!EN_VERCEL) {
  app.listen({ port: PORT, host: '0.0.0.0' })
    .then(() => console.log(`API + PWA en http://localhost:${PORT}`))
    .catch(err => { console.error(err); process.exit(1); });
}
