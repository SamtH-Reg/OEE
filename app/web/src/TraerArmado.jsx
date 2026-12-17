import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';

// Armado del día: se trae solo desde la asistencia (base de UCO) y se muestra lo que
// va a quedar. Recién cuando se confirma se graban las personas y las funciones.

const norm = (t) => String(t ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().trim();

// La letra o el número con que la línea del tablero se reconoce: "LÍNEA A · …" -> A.
function claveDeLinea(nombre) {
  const n = norm(nombre);
  if (/^EMPAQUE\b/.test(n)) return 'EMPAQUE';        // línea de empaque / túnel
  const m = /LINEA\s*[-_ ]?\s*([A-Z0-9]{1,2})\b/.exec(n);
  return m ? m[1] : null;
}

const FUNCIONES = [
  ['ABASTECIMIENTO', /ABASTEC/], ['FILETEO', /FILET/], ['RECORTE', /RECORT/],
  ['EMPAQUE', /EMPAQU/], ['ORDEN FILETE', /ORDEN/], ['PICADO', /PICAD/],
  ['ENVASADO', /ENVASAD/], ['PROCESO', /PROCESO/]
];
const hora = (iso) => (iso ? new Date(iso).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) : '');

const funcionDe = (texto) => {
  const s = norm(texto);
  const f = FUNCIONES.find(([, re]) => re.test(s));
  return f ? f[0] : null;
};

// Respaldo: listado pegado a mano (una fila por persona, con la línea y la función).
function leerPegado(txt, letras) {
  const filas = String(txt || '').replace(/\r/g, '').split('\n').map(f => f.trim()).filter(Boolean);
  const muestra = filas.slice(0, 30).join('\n');
  const tabs = (muestra.match(/\t/g) || []).length;
  const pyc = (muestra.match(/;/g) || []).length;
  const sep = tabs >= pyc && tabs > 0 ? '\t' : (pyc > 0 ? ';' : null);
  const acc = new Map();
  let sinLinea = 0;
  for (const fila of filas) {
    const celdas = (sep ? fila.split(sep) : fila.split(',')).map(c => c.replace(/^"|"$/g, '').trim());
    let clave = null;
    for (const c of celdas) {
      const s = norm(c);
      const m = /LINEA\s*[-_ ]?\s*([A-Z0-9]{1,2})\b/.exec(s);
      if (m && letras.has(m[1])) { clave = m[1]; break; }
      const limpio = s.replace(/[^A-Z0-9]/g, '');
      if (letras.has(limpio) && s.length <= 4) { clave = limpio; break; }
    }
    if (!clave) { if (!/NOMBRE|FICHA|RUT|LINEA/.test(norm(fila))) sinLinea += 1; continue; }
    if (!acc.has(clave)) acc.set(clave, { personas: 0, funciones: new Map() });
    const a = acc.get(clave);
    a.personas += 1;
    const f = celdas.map(funcionDe).find(Boolean);
    if (f) a.funciones.set(f, (a.funciones.get(f) || 0) + 1);
  }
  return {
    filas: [...acc.entries()].map(([clave, a]) => ({
      clave,
      personas: a.personas,
      funciones: [...a.funciones.entries()].map(([nombre, personas]) => ({ nombre, personas }))
    })),
    sinLinea
  };
}

export default function TraerArmado({ lineas = [], maquinas = [], armadas = [], onClose, onCargar }) {
  const [cargando, setCargando] = useState(true);
  const [datos, setDatos] = useState(null);      // lo que trajo la asistencia
  const [filas, setFilas] = useState([]);        // cruce con las líneas del tablero
  const [error, setError] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [pegar, setPegar] = useState(false);     // respaldo: pegar a mano
  const [texto, setTexto] = useState('');
  const [aviso, setAviso] = useState(null);

  // letra/número -> línea del tablero (sólo para el listado pegado a mano)
  const porClave = useMemo(() => {
    const m = new Map();
    for (const l of lineas) {
      const k = claveDeLinea(l.nombre);
      if (k && !m.has(k)) m.set(k, l);
    }
    return m;
  }, [lineas]);

  const slug = (t) => norm(t).replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const opCorta = (op) => (/MECANIZAD/i.test(norm(op)) ? 'MECANIZADA' : 'MANUAL');

  // arma la tabla que se muestra: cada línea de la asistencia del día da una línea
  // NUEVA del tablero con su clave, especie y operación (LÍNEA A · MERLUZA DE COLA ·
  // MANUAL). No se buscan líneas de armados anteriores ni se calzan por
  // especie/producto: manda la asistencia del día. EMPAQUE también sale de la
  // asistencia: línea "EMPAQUE" con sus secciones (EMPAQUE 1, EMPAQUE 2…), sin
  // equipos de días anteriores (túnel, loteadoras).
  function cruzar(filasAsis) {
    return filasAsis.map(f => {
      const clave = String(f.clave || f.linea || '').trim().toUpperCase();
      const esp = String(f.especie || '').trim().toUpperCase();
      const prod = String(f.producto || '').trim().toUpperCase();
      const op = opCorta(f.operacion);
      const crear = (esp && prod)
        ? {
            codigo: `L${clave}-${slug(esp)}-${slug(op)}`.slice(0, 60),
            nombre: `LÍNEA ${clave} · ${esp} · ${op}`.slice(0, 90),
            especie: esp,
            producto: prod
          }
        : ((clave === 'EMPAQUE' || clave === 'SUBPRODUCTO')
            ? { codigo: clave, nombre: clave, especie: null, producto: null }
            : null);
      return {
        ...f,
        clave,
        nombre: crear ? crear.nombre : `Línea ${clave}`,
        linea_id: null,
        crear,
        maquina_id: null,
        enSistema: !!crear
      };
    });
  }

  async function traer(fecha) {
    setCargando(true);
    setError(null);
    setAviso(null);
    try {
      const d = await api.asistencia(fecha);
      // Nunca se usa la asistencia de otro día: si la de hoy no está cargada se
      // avisa y se deja reintentar (o pegar el listado a mano). Cargar la de ayer
      // armaba el turno de hoy con las líneas y la gente de la fecha anterior.
      setDatos(d);
      if (!d.lineas.length) { setFilas([]); return; }
      // las líneas sin especie son servicios (MPRIMA, SERVICIOS, SUBPRODUCTO): no entran
      const cruzadas = cruzar(d.lineas);
      // fuera los servicios (servicios, materia prima): no son producción
      const SERVICIOS = new Set(['MPRIMA', 'SERVICIOS']);
      const deLineas = cruzadas.filter(f => f.enSistema && !SERVICIOS.has(f.clave));
      // las máquinas de empaque vienen mapeadas a funciones de la asistencia
      setFilas([...deLineas, ...(d.equipos || []).map(e => ({
        equipo: true,
        clave: 'EQ',
        nombre: e.nombre,
        personas: e.personas,
        funciones: e.funciones || [],
        linea_id: null,
        maquina_id: e.maquina_id,
        enSistema: true
      }))]);
    } catch (e) {
      setError(e.message);
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => { traer(); /* eslint-disable-next-line */ }, []);

  function usarPegado() {
    const r = leerPegado(texto, new Set(porClave.keys()));
    if (!r.filas.length) return setError('No encontré ninguna línea en el listado.');
    setError(null);
    setAviso(null);
    setDatos({ fecha: null, manual: true });
    setFilas(cruzar(r.filas));
    setPegar(false);
  }

  async function cargar() {
    const lineasOk = filas.filter(f => f.linea_id || f.crear);
    const maqsOk = filas.filter(f => f.maquina_id);
    if (!lineasOk.length && !maqsOk.length) {
      return setError('Ninguna de las líneas de la asistencia se puede armar.');
    }
    setGuardando(true);
    setError(null);
    try {
      // Cada tramo lleva SUS líneas, con la especie/producto/operación de esa hora:
      // un cambio de producto a media jornada usa (o crea) la línea de ese producto.
      // conjunto de líneas activas por tramo: lo que marca cada tramo reemplaza a la
      // línea anterior de esa misma clave (cambio de producto a media jornada)
      const activas = new Map();
      const codigosConocidos = new Set([
        ...(lineas || []).map(l => l.codigo),
        ...lineasOk.map(x => x.crear?.codigo).filter(Boolean)
      ]);
      const iniciosEnvio = (datos?.inicios || []).map(i => {
        const nuevos = [];
        for (const c of (i.lineas || [])) {
          const clave = String(c).toUpperCase();
          const dia = lineasOk.find(x => x.clave === clave);
          const d = (i.detalle || []).find(x => String(x.linea).toUpperCase() === clave) || null;
          // sin detalle en este tramo: sigue la línea que ya estaba activa (o la del día)
          if (!d) {
            if (!activas.has(clave) && dia?.crear) activas.set(clave, dia.crear.codigo);
            continue;
          }
          if (clave === 'EMPAQUE' || clave === 'SUBPRODUCTO') {
            if (dia?.crear) activas.set(clave, dia.crear.codigo);
            continue;
          }
          const esp = d.especie || null;
          if (!esp) {
            if (!activas.has(clave) && dia?.crear) activas.set(clave, dia.crear.codigo);
            continue;
          }
          // la línea del tramo sale de SU especie y operación (cambia a media jornada)
          const op = opCorta(d.operacion);
          const codigo = `L${clave}-${slug(norm(esp))}-${slug(op)}`.slice(0, 60);
          activas.set(clave, codigo);
          if (!codigosConocidos.has(codigo) && !nuevos.some(n => n.codigo === codigo)) {
            nuevos.push({ codigo, nombre: `LÍNEA ${clave} · ${String(esp).toUpperCase()} · ${op}`.slice(0, 90),
                          especie: esp, producto: d.producto || null });
          }
        }
        return { iso: i.iso, especie: i.especie || null, lineas: [...activas.values()], nuevos };
      });
      const r = await api.cargarArmado(
        lineasOk.map(f => ({ linea_id: f.linea_id, crear: f.crear || null, personas: f.personas,
                             funciones: f.funciones, detalle: f.detalle || null })),
        maqsOk.map(f => ({ maquina_id: f.maquina_id, personas: f.personas })),
        true,         // las funciones quedan como equipos (secciones) de la línea
        iniciosEnvio,
        datos?.especie || null
      );
      const ids = [...new Set((r?.lineas || []).map(x => x.linea_id).filter(Boolean))];
      // si la asistencia trae varios tramos, el servidor ya dejó los cortes en su hora:
      // no se pisa el último con la hora del primer tramo
      const variosTramos = (datos?.inicios || []).length > 1;
      await onCargar(ids.length ? ids : lineasOk.map(f => f.linea_id).filter(Boolean),
        variosTramos ? null : (datos?.inicio || null), novedades, datos?.fin || null);
    } catch (e) {
      setError(e.message);
    } finally {
      setGuardando(false);
    }
  }

  // Línea del tablero que corresponde a la fila (por id o por código): sirve para
  // saber si ya existe, cuánta gente tiene hoy y si ya está armada en el turno.
  const lineaDe = (f) => {
    if (f.linea_id) return lineas.find(l => l.linea_id === f.linea_id) || null;
    if (f.crear?.codigo) return lineas.find(l => l.codigo === f.crear.codigo) || null;
    return null;
  };
  const enTablero = filas.filter(f => f.enSistema);
  const lineasOk = enTablero.filter(f => f.linea_id || f.crear);
  // gente que se aplica a la línea: la del detalle del tramo vigente (lo que graba
  // el servidor); el total del día mezcla tramos/gente que ya no está en la línea.
  const personasDe = (f) => (Array.isArray(f.detalle) && f.detalle.length
    ? f.detalle.reduce((a, x) => a + (Number(x.personas) || 0), 0)
    : (Number(f.personas) || 0));
  const nuevas = lineasOk.filter(f => {
    const l = lineaDe(f);
    return !l || !armadas.includes(l.linea_id);
  });
  const total = lineasOk.reduce((a, f) => a + personasDe(f), 0);
  const fuera = filas.filter(f => !f.enSistema);
  // La asistencia se actualiza durante el turno: gente que entra (o sale) después.
  const novedades = lineasOk.map(f => {
    const l = lineaDe(f);
    if (!l) return null;
    const delta = personasDe(f) - (Number(l.personas_afectadas) || 0);
    return delta ? { clave: f.clave, nombre: f.nombre, delta } : null;
  }).filter(Boolean);
  // Líneas armadas en el turno que ya no vienen en la asistencia de hoy.
  for (const lid of (armadas || [])) {
    const enAsis = lineasOk.some(f => { const l = lineaDe(f); return l && l.linea_id === lid; });
    if (enAsis) continue;
    const l = lineas.find(x => x.linea_id === lid);
    if (l) novedades.push({ clave: 'sale-' + lid, nombre: l.nombre, delta: -(Number(l.personas_afectadas) || 0), sale: true });
  }
  const textoNovedad = (n) => {
    const abs = Math.abs(n.delta);
    if (n.sale) return `sale ${n.nombre} (−${abs} ${abs === 1 ? 'persona' : 'personas'})`;
    return `${String(n.nombre || '').split(' · ')[0]} ${n.delta > 0 ? '+' : '−'}${abs} ${abs === 1 ? 'persona' : 'personas'}`;
  };

  return (
    <div className="confirma-capa" onClick={onClose}>
      <div className="armado-sheet" onClick={e => e.stopPropagation()}>
        <div className="armado-head">
          <div>
            <h3>Armado del día desde la asistencia</h3>
            <p>Se lee sola de la asistencia. Revisá las líneas y confirmá.</p>
          </div>
          <button className="x" onClick={onClose}>✕</button>
        </div>

        {cargando && <div className="armado-estado">Leyendo la asistencia…</div>}
        {!cargando && aviso && <div className="aviso">{aviso}</div>}
        {!cargando && datos && !filas.length && (
          <div className="aviso">
            La asistencia de hoy todavía no está cargada{datos.fecha ? ` (${datos.fecha})` : ''}.
          </div>
        )}

        {!cargando && datos && (
          <>
            <div className="armado-resumen">
              <b>{total} personas</b>
              <span>{lineasOk.length} {lineasOk.length === 1 ? 'línea' : 'líneas'}</span>
              {datos.fecha && <span className="dim">asistencia del {datos.fecha}</span>}
              {datos.manual && <span className="dim">listado pegado a mano</span>}
              {datos.ultima && datos.fecha && datos.ultima !== datos.fecha &&
                <span className="dim">última disponible {datos.ultima}</span>}
              {datos.inicio && <span className="dim">el proceso empieza {hora(datos.inicio)}</span>}
              {datos.fin && <span className="dim">· termina {hora(datos.fin)}</span>}
              {datos.inicios && datos.inicios.length > 1 && (
                <span className="dim">· tramos {datos.inicios.map(i => i.hora).join(' · ')}</span>
              )}
              {datos.exacto === false &&
                <span className="dim">el total suma puestos: quien hace dos se cuenta dos veces</span>}
            </div>

            <div className="armado-tabla">
              <table className="an-tabla compacta">
                <thead>
                  <tr>
                    <th>Línea</th>
                    <th>Línea del tablero</th>
                    <th>Personas</th>
                    <th>Secciones</th>
                  </tr>
                </thead>
                <tbody>
                  {filas.map(f => (
                    <tr key={f.clave + (f.maquina_id || '') + (f.nombre || '')} className={f.enSistema ? '' : 'an-dim'}>
                      <td><b>{f.equipo ? 'EQ' : f.clave}</b></td>
                      <td>
                        {f.crear
                          ? <>{f.nombre}{!lineaDe(f) && <> <em>· nueva</em></>}</>
                          : (f.enSistema ? f.nombre : <em>no existe en el tablero</em>)}
                      </td>
                      <td>
                        {personasDe(f)}
                        {(() => {
                          const n = novedades.find(x => x.clave === f.clave);
                          return n ? <> <em className={n.delta > 0 ? 'nov-mas' : 'nov-menos'}>{n.delta > 0 ? '+' : '−'}{Math.abs(n.delta)}</em></> : null;
                        })()}
                      </td>
                      <td title={(f.funciones || []).map(x => `${x.nombre} ${x.personas}`).join(' · ')}>
                        {(f.funciones || []).length
                          ? `${f.funciones.length} ${f.funciones.length === 1 ? 'sección' : 'secciones'}`
                          : <span className="dim">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {novedades.length > 0 && (
              <div className="armado-nota armado-novedades">
                Cambios en la asistencia: {novedades.map(textoNovedad).join(' · ')}
              </div>
            )}

            {nuevas.length > 0 && (
              <div className="armado-nota">
                Se suman al turno: {nuevas.map(f => f.nombre).join(' · ')}
              </div>
            )}

            <div className="armado-nota">
              Las funciones se cargan como secciones de cada línea (FILETEO, RECORTE…), con su gente.
            </div>

            <div className="armado-acciones">
              <button className="armado-archivo" onClick={() => setPegar(v => !v)}>Pegar a mano</button>
              <span className="armado-sep" />
              <button className="ghost" onClick={() => traer(datos.fecha)} disabled={guardando}>Actualizar</button>
              <button className="btn-go small" onClick={cargar} disabled={guardando || !filas.length}>
                {guardando ? 'Cargando…' : 'Cargar armado'}
              </button>
            </div>
          </>
        )}

        {pegar && (
          <div className="armado-manual">
            <textarea
              className="armado-texto"
              value={texto}
              onChange={e => setTexto(e.target.value)}
              rows={7}
              placeholder={'Ficha\tNombre\tLínea\tFunción\nM5133\t…\tA\tAbastecimiento'}
            />
            <div className="armado-acciones">
              <span className="dim">Sólo si la asistencia no está disponible.</span>
              <button className="btn-go small" onClick={usarPegado} disabled={!texto.trim()}>
                Usar este listado
              </button>
            </div>
          </div>
        )}

        {error && <div className="aviso error">{error}</div>}
      </div>
    </div>
  );
}
