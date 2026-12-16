import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import EditarParada from './EditarParada';
import TrioRendimiento from './TrioRendimiento';
import VistaTrios from './VistaTrios';
import ImportarParadas from './ImportarParadas';
import InformePDF from './InformePDF';

// Panel de análisis de paradas: resumen ejecutivo, Pareto por causa, por equipo,
// por línea, por día y turno, más el historial de cada equipo con la acción
// (reparación / cambio de equipo) que se le anotó. Todo sale de registro_paradas.

const fmt = (m) => {
  const min = Math.max(0, Math.round(m || 0));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};
const hh = (v) => new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(v) || 0) + ' H.H.';
const hhmm = (iso) => new Date(iso).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
const n1 = (v) => new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v);
const dia = (iso) => new Date(iso).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' });
const fechaHora = (iso) => `${dia(iso)} ${hhmm(iso)}`;
// 'YYYY-MM-DD' -> "mar, 15 dic 2026" (mediodía local para que no se corra el día)
const diaLarga = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

const isoDia = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const hoy = isoDia(new Date());

// Meses para el filtro: el actual y los 11 anteriores ("2026-12" -> "dic 2026").
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const ymDe = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const MESES_FILTRO = (() => {
  const out = [];
  const base = new Date();
  for (let i = 0; i < 12; i += 1) {
    const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
    out.push({ ym: ymDe(d), label: `${MESES[d.getMonth()]} ${d.getFullYear()}` });
  }
  return out;
})();
const rangoDeMes = (ym) => {
  const [y, m] = String(ym).split('-').map(Number);
  const ultimo = new Date(y, m, 0).getDate();
  return { desde: `${ym}-01`, hasta: `${ym}-${String(ultimo).padStart(2, '0')}` };
};
const haceDias = (n) => {
  const x = new Date();
  x.setDate(x.getDate() - n);
  return isoDia(x);
};

const TIPOS = [
  { id: 'reparacion', texto: 'Reparación' },
  { id: 'cambio_equipo', texto: 'Cambio de equipo' },
  { id: 'ajuste', texto: 'Ajuste' },
  { id: 'otro', texto: 'Otro' }
];

export default function Analisis({ onClose }) {
  const [desde, setDesde] = useState(hoy);   // el informe arranca en el día de hoy
  const [hasta, setHasta] = useState(hoy);
  const [mes, setMes] = useState('');              // 'YYYY-MM' o '' si el rango es libre
  const [linea, setLinea] = useState('');
  const [equipo, setEquipo] = useState(null);      // { id, nombre }
  const [vista, setVista] = useState('paradas');   // 'paradas' | 'trios'
  const [importando, setImportando] = useState(false);
  const [trio, setTrio] = useState(null);   // rendimiento, para el PDF
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState(null);
  const [anotando, setAnotando] = useState(null);  // parada donde se anota
  const [editando, setEditando] = useState(null);  // parada a corregir o eliminar
  const [accionesEq, setAccionesEq] = useState([]);       // histórico propio del equipo
  const [nuevaAccion, setNuevaAccion] = useState(null);   // form para anotar una intervención
  const [form, setForm] = useState({ tipo: 'reparacion', detalle: '', responsable: '' });
  const [guardando, setGuardando] = useState(false);
  const [nuevaParada, setNuevaParada] = useState(null);   // alta de una parada de hoy o de días anteriores
  const [catParada, setCatParada] = useState(null);       // causas + líneas/trama para el alta
  const [guardandoNueva, setGuardandoNueva] = useState(false);
  const [avisoSim, setAvisoSim] = useState(null);
  const [todosEquipos, setTodosEquipos] = useState(false);
  const [todasCausas, setTodasCausas] = useState(false);
  const [cambios, setCambios] = useState(null);    // cortes de proceso del rango
  const [cargandoCambios, setCargandoCambios] = useState(false);

  async function cargar() {
    setCargando(true);
    setError(null);
    try {
      const d = await api.analisis({
        desde: `${desde}T00:00:00`,
        hasta: `${hasta}T23:59:59`,
        linea_id: linea || null,
        maquina_id: equipo?.id || null
      });
      setData(d);
    } catch (e) {
      setError(e.message);
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => { cargar(); }, [desde, hasta, linea, equipo]);
  // Cambios de proceso (cortes de armado) de los días del rango: se piden cuando
  // se abre la pestaña, no en cada carga del análisis.
  useEffect(() => {
    if (vista !== 'procesos') return undefined;
    let vivo = true;
    setCargandoCambios(true);
    api.cambiosProceso(desde, hasta)
      .then(d => { if (vivo) setCambios(d?.cortes || []); })
      .catch(e => { if (vivo) { setError(e.message); setCambios([]); } })
      .finally(() => { if (vivo) setCargandoCambios(false); });
    return () => { vivo = false; };
  }, [vista, desde, hasta]);
  useEffect(() => {
    if (!equipo) { setAccionesEq([]); return; }
    let vivo = true;
    api.accionesEquipo(equipo.id).then(a => { if (vivo) setAccionesEq(a || []); }).catch(() => {});
    return () => { vivo = false; };
  }, [equipo]);

  async function guardarAccionEquipo() {
    if (!equipo || !nuevaAccion?.detalle.trim()) return;
    try {
      await api.crearAccionEquipo(equipo.id, nuevaAccion);
      setNuevaAccion(null);
      const a = await api.accionesEquipo(equipo.id);
      setAccionesEq(a || []);
      await cargar();
    } catch (e) { setError(e.message); }
  }
  useEffect(() => {
    let vivo = true;
    let cache = null;
    try { cache = JSON.parse(localStorage.getItem('trio_cache') || 'null'); } catch { /* nada */ }
    if (cache?.ok) setTrio(cache);
    api.trioRendimiento(desde, hasta)
      .then(d => {
        if (!vivo) return;
        if (d?.ok) { setTrio(d); try { localStorage.setItem('trio_cache', JSON.stringify(d)); } catch { /* nada */ } }
        else if (!cache?.ok) setTrio(d);
      })
      .catch(() => {});
    return () => { vivo = false; };
  }, [desde, hasta]);

  const resumenTexto = useMemo(() => {
    if (!data) return '';
    const r = data.resumen;
    if (!r.paradas && !r.planificadas) return 'No hay paradas registradas en el rango elegido.';
    const causas = data.porCausa.slice(0, 3);
    const top = causas[0];
    const dosPrimeras = causas.slice(0, 2).reduce((s, c) => s + c.pct, 0);
    const equipos = data.porEquipo.slice(0, 3);
    const partes = [];
    const mismoDia = dia(data.rango.desde) === dia(data.rango.hasta);
    if (r.paradas) {
      partes.push(mismoDia
        ? `El ${dia(data.rango.desde)} se registraron ${r.paradas} parada${r.paradas === 1 ? '' : 's'} por ${fmt(r.minutos)} en ${r.equipos} equipo${r.equipos === 1 ? '' : 's'}.`
        : `Entre el ${dia(data.rango.desde)} y el ${dia(data.rango.hasta)} se registraron ${r.paradas} paradas por ${fmt(r.minutos)} en ${r.equipos} equipos.`);
    } else {
      partes.push(mismoDia
        ? `El ${dia(data.rango.desde)} no hubo paradas que cuenten como pérdida.`
        : `Entre el ${dia(data.rango.desde)} y el ${dia(data.rango.hasta)} no hubo paradas que cuenten como pérdida.`);
    }
    if (top) partes.push(`La causa principal fue «${top.causa}» con ${fmt(top.minutos)} (${top.pct}% del tiempo)${dosPrimeras > 0 ? `, y entre las dos primeras causas se explica el ${dosPrimeras}%` : ''}.`);
    if (equipos.length) partes.push(`Los equipos más afectados: ${equipos.map(e => `${e.nombre} (${fmt(e.minutos)})`).join(', ')}.`);
    if (r.planificadas) {
      partes.push(`Se registraron además ${r.planificadas} parada${r.planificadas === 1 ? ' planificada' : 's planificadas'} (${fmt(r.minutos_planificados)}), que no ${r.planificadas === 1 ? 'cuenta' : 'cuentan'} como tiempo perdido.`);
    if (r.equipos_fuera) partes.push(`${r.equipos_fuera} equipo${r.equipos_fuera === 1 ? ' quedó' : 's quedaron'} fuera de servicio (${fmt(r.minutos_fuera)}), que tampoco suman como detención.`);
    }
    if (r.abiertas) partes.push(`${r.abiertas} ${r.abiertas === 1 ? 'sigue abierta' : 'siguen abiertas'} al momento del informe.`);
    return partes.join(' ');
  }, [data]);

  function rangoRapido(dias) {
    setDesde(haceDias(dias - 1));
    setHasta(hoy);
    setMes('');
    setEquipo(null);
  }

  function elegirMes(ym) {
    setMes(ym);
    if (!ym) return;
    const r = rangoDeMes(ym);
    setDesde(r.desde);
    setHasta(r.hasta);
    setEquipo(null);
  }

  function exportarCSV() {
    if (!data) return;
    const filas = [];
    filas.push(['Rango', `${desde} a ${hasta}`]);
    if (linea) filas.push(['Línea', data.lineas.find(l => String(l.id) === String(linea))?.nombre || linea]);
    if (equipo) filas.push(['Equipo', equipo.nombre]);
    filas.push([]);
    filas.push(['Resumen', 'valor']);
    filas.push(['Paradas', data.resumen.paradas]);
    filas.push(['Minutos perdidos', data.resumen.minutos]);
    filas.push(['Equipos afectados', data.resumen.equipos]);
    filas.push(['Parada más larga (min)', data.resumen.peor]);
    filas.push(['Paradas abiertas', data.resumen.abiertas]);
    filas.push(['Paradas planificadas', data.resumen.planificadas]);
    filas.push(['Minutos planificados (fuera del Pareto)', data.resumen.minutos_planificados]);
    filas.push(['Detenciones generales de planta', data.resumen.generales || 0]);
    filas.push(['Minutos de detenciones generales', data.resumen.minutos_generales || 0]);
    filas.push(['H.H. de detenciones generales', data.resumen.hh_generales || 0]);
    filas.push(['Equipos fuera de servicio', data.resumen.equipos_fuera || 0]);
    filas.push(['Minutos fuera de servicio (fuera del Pareto)', data.resumen.minutos_fuera || 0]);
    filas.push([]);
    filas.push(['Por causa', 'Categoría', 'Paradas', 'Minutos', '% del total', '% acumulado']);
    for (const c of data.porCausa) filas.push([c.causa, c.categoria, c.paradas, c.minutos, c.pct, c.acum]);
    filas.push([]);
    filas.push(['Por equipo', 'Área', 'Líneas', 'Paradas', 'Minutos', 'Última parada']);
    for (const e of data.porEquipo) {
      filas.push([e.nombre, e.area, e.lineas || '', e.paradas, e.minutos, e.ultima ? fechaHora(e.ultima) : '']);
    }
    filas.push([]);
    filas.push(['Por línea', 'Paradas', 'Minutos']);
    for (const l of data.porLinea) filas.push([l.nombre, l.paradas, l.minutos]);
    filas.push([]);
    filas.push(['Historial', 'Equipo', 'Área', 'Línea', 'Causa', 'Categoría', 'Inicio', 'Fin', 'Minutos', 'Acción', 'Resp.']);
    for (const p of data.historial) {
      const acc = (p.acciones || []).map(a => `${a.tipo}: ${a.detalle || ''}`).join(' | ');
      const resp = (p.acciones || []).map(a => a.responsable || '').filter(Boolean).join(' | ');
      filas.push([p.id, p.maquina, p.area, p.linea || '', p.causa, p.categoria,
                  fechaHora(p.hora_inicio), p.hora_fin ? fechaHora(p.hora_fin) : 'abierta',
                  p.minutos, acc, resp]);
    }
    const csv = filas.map(f => f.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `analisis-paradas-${desde}_${hasta}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function quitarSimulacion() {
    if (!window.confirm('¿Borrar las paradas de la simulación? Los registros reales no se tocan.')) return;
    try {
      const r = await api.quitarSimulacion();
      setEquipo(null);
      await cargar();
      setAvisoSim(`Se borraron ${r.borradas} paradas simuladas.`);
    } catch (e) {
      setError(e.message);
    }
  }

  async function guardarAccion() {
    if (!anotando || !form.detalle.trim()) return;
    setGuardando(true);
    try {
      await api.accionParada(anotando.id, form);
      setAnotando(null);
      setForm({ tipo: 'reparacion', detalle: '', responsable: '' });
      await cargar();
    } catch (e) {
      setError(e.message);
    } finally {
      setGuardando(false);
    }
  }

  // Alta manual de una parada que avisaron después: sirve para hoy o para días
  // anteriores. El turno lo resuelve el servidor con la hora de inicio.
  async function abrirNuevaParada() {
    setError(null);
    setNuevaParada({
      linea_id: '', maquina_id: '', codigo_causa_id: '',
      desde: `${hasta}T08:00`, hasta: `${hasta}T08:30`, comentario: ''
    });
    try {
      const [c, l] = await Promise.all([api.catalogo(), api.lineas()]);
      setCatParada({ causas: c.causas || [], lineas: l.lineas || [], trama: l.trama || [] });
    } catch (e) { setError(e.message); }
  }

  async function guardarNuevaParada() {
    const n = nuevaParada;
    if (!n || !n.linea_id || !n.maquina_id || !n.codigo_causa_id || !n.desde) return;
    setGuardandoNueva(true);
    try {
      await api.crearParada({
        maquina_id: Number(n.maquina_id),
        codigo_causa_id: Number(n.codigo_causa_id),
        hora_inicio: new Date(n.desde).toISOString(),
        hora_fin: n.hasta ? new Date(n.hasta).toISOString() : null,
        linea_id: Number(n.linea_id),
        comentario: n.comentario || ''
      });
      setNuevaParada(null);
      await cargar();
    } catch (e) {
      setError(e.message);
    } finally {
      setGuardandoNueva(false);
    }
  }

  const r = data?.resumen;
  // Personas afectadas: por línea se cuenta una vez (la dotación afectada), no por parada.
  const personasAfectadas = (() => {
    const porLinea = new Map();
    for (const p of (data?.historial || [])) {
      if (p.fuera_servicio) continue;   // fuera de servicio no es una detención con gente parada
      // la línea cuenta una vez; un equipo sin línea (túnel) cuenta con su propia dotación
      const clave = p.linea_id ? 'l' + p.linea_id : 'm' + p.maquina_id;
      porLinea.set(clave, Math.max(porLinea.get(clave) || 0, Number(p.personas) || 0));
    }
    return Math.round([...porLinea.values()].reduce((a, b) => a + b, 0));
  })();
  const maxCausa = Math.max(1, ...(data?.porCausa || []).map(c => c.minutos));
  const maxEquipo = Math.max(1, ...(data?.porEquipo || []).map(e => e.minutos));
  const dias = data?.porDia || [];
  const maxDia = Math.max(1, ...dias.map(d => d.minutos));

  // Cambios de proceso agrupados por día (el más reciente arriba) y en orden del
  // reloj dentro del día. Cada corte se compara con el anterior de su turno
  // (por línea armada) para decir qué entró y qué salió.
  const diasProceso = useMemo(() => {
    const porTurno = new Map();
    for (const c of (cambios || [])) {
      const k = `${c.fecha}|${c.turno_id}`;
      if (!porTurno.has(k)) porTurno.set(k, []);
      porTurno.get(k).push(c);
    }
    const conDiff = [];
    for (const lista of porTurno.values()) {
      lista.sort((a, b) => new Date(a.desde) - new Date(b.desde));
      lista.forEach((c, i) => {
        const prev = i ? lista[i - 1] : null;
        const idsAntes = new Set((prev?.lineas || []).map(l => String(l.linea_id)));
        const idsAhora = new Set((c.lineas || []).map(l => String(l.linea_id)));
        const entran = prev ? (c.lineas || []).filter(l => !idsAntes.has(String(l.linea_id))) : [];
        const salen = prev ? (prev.lineas || []).filter(l => !idsAhora.has(String(l.linea_id))) : [];
        conDiff.push({ ...c, entran, salen });
      });
    }
    const porDia = new Map();
    for (const c of conDiff) {
      if (linea && !(c.lineas || []).some(l => String(l.linea_id) === String(linea))) continue;
      if (!porDia.has(c.fecha)) porDia.set(c.fecha, []);
      porDia.get(c.fecha).push(c);
    }
    return [...porDia.keys()].sort().reverse().map(fecha => ({
      fecha,
      cortes: porDia.get(fecha).sort((a, b) => new Date(a.desde) - new Date(b.desde))
    }));
  }, [cambios, linea]);

  return (
    <div className="analisis">
      <div className="an-top">
        <div>
          <div className="an-kicker">Registro y mejora operacional</div>
          <h1>Análisis de paras</h1>
          <p>
            {data ? `${dia(data.rango.desde)} – ${dia(data.rango.hasta)}` : 'cargando…'}
            {linea && data ? ` · ${data.lineas.find(l => String(l.id) === String(linea))?.nombre || ''}` : ''}
            {equipo ? ` · ${equipo.nombre}` : ''}
          </p>
        </div>
        <div className="an-acciones">
          {data?.resumen?.simuladas > 0 && (
            <button className="ghost"
                    onClick={quitarSimulacion}
                    title="Borra las paradas marcadas como SIMULACIÓN">
              Quitar simulación ({data.resumen.simuladas})
            </button>
          )}
          <button className="ghost" onClick={abrirNuevaParada}>＋ Agregar parada</button>
          <button className="ghost" onClick={() => setImportando(true)}>Importar PDF / CSV</button>
          <button className="ghost" onClick={exportarCSV} disabled={!data}>Exportar CSV</button>
          <button className="ghost" onClick={() => window.print()} disabled={!data}>Imprimir / PDF</button>
          <button className="x" onClick={onClose} aria-label="Cerrar">✕</button>
        </div>
      </div>

      <div className="an-filtros">
        <label className="an-mes">Mes
          <select value={mes} onChange={e => elegirMes(e.target.value)}>
            <option value="">Rango libre</option>
            {MESES_FILTRO.map(m => <option key={m.ym} value={m.ym}>{m.label}</option>)}
          </select>
        </label>
        <label>Desde<input type="date" value={desde} max={hasta}
          onChange={e => { setDesde(e.target.value); setMes(''); }} /></label>
        <label>Hasta<input type="date" value={hasta} min={desde}
          onChange={e => { setHasta(e.target.value); setMes(''); }} /></label>
        <label>Línea
          <select value={linea} onChange={e => { setLinea(e.target.value); setEquipo(null); }}>
            <option value="">Todas</option>
            {(data?.lineas || []).map(l => <option key={l.id} value={l.id}>{l.nombre}</option>)}
          </select>
        </label>
        <div className="an-rapidos">
          <button className="chip" onClick={() => rangoRapido(1)}>Hoy</button>
          <button className="chip" onClick={() => rangoRapido(7)}>7 días</button>
          <button className="chip" onClick={() => rangoRapido(30)}>30 días</button>
          {equipo && (
            <button className="chip on" onClick={() => setEquipo(null)}>Equipo: {equipo.nombre} ✕</button>
          )}
        </div>
      </div>

      <div className="an-tabs">
        <button className={vista === 'paradas' ? 'on' : ''} onClick={() => setVista('paradas')}>Paradas</button>
        <button className={vista === 'procesos' ? 'on' : ''}
                onClick={() => {
                  setVista('procesos');
                  // al abrir la pestaña con el rango en el día de hoy (sin cortes
                  // todavía), mostrar la última semana para caer en días con datos
                  if (desde === hoy && hasta === hoy) rangoRapido(7);
                }}>Cambios de proceso</button>
        <button className={vista === 'trios' ? 'on' : ''} onClick={() => setVista('trios')}>Tríos · despieladoras</button>
      </div>

      {error && <div className="aviso error">{error}</div>}
      {avisoSim && <div className="aviso">{avisoSim}</div>}
      {cargando && !data && <div className="an-cargando">Cargando análisis…</div>}

      {vista === 'trios' && (
        <VistaTrios desde={desde} hasta={hasta} data={data} equipo={equipo}
                    onHistorial={e => { setEquipo(e); setVista('paradas'); }}
                    onRango30={() => rangoRapido(30)} />
      )}

      {vista === 'procesos' && (
        <section className="an-card an-procesos">
          {cargandoCambios && !cambios && <div className="an-cargando">Cargando cambios de proceso…</div>}
          {cambios && !diasProceso.length && (
            <p className="an-vacio">Sin cambios de proceso en el rango elegido.</p>
          )}
          {diasProceso.map(d => (
            <div className="pro-dia" key={d.fecha}>
              <div className="pro-dia-h">
                <b>{diaLarga(d.fecha)}</b>
                <small>{d.cortes.length} {d.cortes.length === 1 ? 'cambio' : 'cambios'}</small>
              </div>
              {d.cortes.map(c => {
                const sinCierre = !c.hasta && c.fecha !== hoy;
                const mins = c.minutos != null ? c.minutos
                  : (!c.hasta && !sinCierre ? Math.max(0, Math.round((Date.now() - new Date(c.desde)) / 60000)) : null);
                return (
                <div className={`pro-corte ${sinCierre ? 'abierto' : ''}`} key={c.id}>
                  <div className="pro-corte-h">
                    <b>{hhmm(c.desde)} – {c.hasta ? hhmm(c.hasta) : (sinCierre ? 'sin cierre' : 'en curso')}</b>
                    <span className="pro-turno">{c.turno}</span>
                    <small>
                      {mins != null ? fmt(mins) : ''}
                      {mins != null && c.perdidos > 0 ? ' · ' : ''}
                      {c.perdidos > 0 ? `${fmt(c.perdidos)} perdidos` : ''}
                    </small>
                  </div>
                  {(c.entran.length > 0 || c.salen.length > 0) && (
                    <div className="pro-diff">
                      {c.entran.length > 0 && <span className="entra">entra {c.entran.map(l => l.nombre).join(', ')}</span>}
                      {c.salen.length > 0 && <span className="sale">sale {c.salen.map(l => l.nombre).join(', ')}</span>}
                    </div>
                  )}
                  <div className="pro-lineas">
                    {(c.lineas || []).map(l => {
                      const esp = [l.especie, l.producto].filter(Boolean).join(' · ');
                      return (
                        <div className="pro-linea" key={String(l.linea_id)}>
                          <b>{l.nombre}</b>
                          <small>{l.maquinas} máquinas{esp ? ` · ${esp}` : ''}</small>
                        </div>
                      );
                    })}
                    {!(c.lineas || []).length && <span className="an-dim">sin líneas armadas</span>}
                  </div>
                </div>
                );
              })}
            </div>
          ))}
        </section>
      )}

      {data && vista === 'paradas' && (
        <>
          <section className="an-card an-resumen">
            <span>Resumen ejecutivo</span>
            <p className="an-texto">{resumenTexto}</p>
            <div className="an-kpis">
              <div className="an-kpi"><b>{fmt(r.minutos)}</b><small>hora de detención</small></div>
              <div className="an-kpi"><b>{r.paradas}</b><small>cantidad de eventos</small></div>
              <div className="an-kpi"><b>{hh(r.hh ?? r.minutos / 60 * 15)}</b><small>cantidad H.H. perdidas</small></div>
              <div className="an-kpi"><b>{personasAfectadas}</b><small>personas afectadas</small></div>
              <div className="an-kpi"><b>{fmt(r.peor)}</b><small>parada más larga</small></div>
              <div className="an-kpi"><b>{r.abiertas}</b><small>abiertas ahora</small></div>
              <div className="an-kpi">
                <b>{r.planificadas}</b>
                <small>planificadas · {fmt(r.minutos_planificados)} fuera del Pareto</small>
              </div>
              {r.equipos_fuera > 0 && (
                <div className="an-kpi">
                  <b>{r.equipos_fuera}</b>
                  <small>fuera de servicio · {fmt(r.minutos_fuera)} sin contar como pérdida</small>
                </div>
              )}
              {r.generales > 0 && (
                <div className="an-kpi">
                  <b>{r.generales}</b>
                  <small>detenciones generales · {fmt(r.minutos_generales)} · {hh(r.hh_generales)} (sin líneas armadas)</small>
                </div>
              )}
            </div>
          </section>

          <div className="an-grid">
            <section className="an-card">
              <span>Pareto por causa</span>
              {data.porCausa.length === 0 && <p className="an-vacio">Sin paradas en el rango.</p>}
              <div className="an-barras">
                {data.porCausa.slice(0, 10).map(c => (
                  <div className="an-barra" key={c.causa + c.categoria}>
                    <div className="an-barra-txt">
                      <b>{c.causa}</b>
                      <small>
                        {c.categoria}{c.es_planificada ? ' · planificada' : ''}
                        {c.equipos ? ` · ${c.equipos}` : ''}
                      </small>
                    </div>
                    <div className="an-pista">
                      <i style={{ width: `${Math.max(3, (c.minutos / maxCausa) * 100)}%` }}
                         className={c.es_planificada ? 'plan' : ''} />
                    </div>
                    <div className="an-cifras"><b>{fmt(c.minutos)}</b><small>{c.pct}%</small></div>
                  </div>
                ))}
              </div>
              {data.porCausa.length > 0 && (
                <table className="an-tabla compacta">
                  <thead><tr><th>Causa</th><th>Paradas</th><th>Min</th><th>%</th><th>Acum.</th></tr></thead>
                  <tbody>
                    {(todasCausas ? data.porCausa : data.porCausa.slice(0, 10)).map(c => (
                      <tr key={'t' + c.causa + c.categoria}>
                        <td>{c.causa}{c.equipos ? ` · ${c.equipos}` : ''}</td><td>{c.paradas}</td><td>{c.minutos}</td>
                        <td>{c.pct}%</td><td>{c.acum}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {data.porCausa.length > 10 && (
                <button className="an-link" onClick={() => setTodasCausas(v => !v)}>
                  {todasCausas ? 'ver menos' : `ver las ${data.porCausa.length} causas`}
                </button>
              )}
            </section>

            <section className="an-card">
              <span>Por equipo</span>
              {equipo && data.porEquipo[0] && (
                <p className="an-nota">
                  <b>Acumulado de {data.porEquipo[0].nombre}:</b> {data.porEquipo[0].paradas} parada
                  {data.porEquipo[0].paradas === 1 ? '' : 's'} · {fmt(data.porEquipo[0].minutos)}
                  {data.porCausa[0] ? ` · ${Math.round(data.porCausa[0].pct)}% del tiempo por «${data.porCausa[0].causa}»` : ''}
                  {data.porEquipo[0].ultima ? ` · última ${fechaHora(data.porEquipo[0].ultima)}` : ''}
                  {' · el historial completo queda abajo.'}
                </p>
              )}
              {data.porEquipo.length === 0 && <p className="an-vacio">Sin paradas en el rango.</p>}
              <table className="an-tabla">
                <thead>
                  <tr><th>Equipo</th><th>Área</th><th>Paradas</th><th>Tiempo</th><th>Última</th><th></th></tr>
                </thead>
                <tbody>
                  {(todosEquipos ? data.porEquipo : data.porEquipo.slice(0, 12)).map(e => (
                    <tr key={e.maquina_id}>
                      <td>
                        <b>{e.nombre}</b>
                        <div className="an-mini"><i style={{ width: `${(e.minutos / maxEquipo) * 100}%` }} /></div>
                      </td>
                      <td className="an-dim">{e.area}</td>
                      <td>{e.paradas}</td>
                      <td>{fmt(e.minutos)}</td>
                      <td className="an-dim">{e.ultima ? fechaHora(e.ultima) : '—'}</td>
                      <td>
                        <button className="an-link"
                                onClick={() => setEquipo({ id: e.maquina_id, nombre: e.nombre })}>
                          historial
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.porEquipo.length > 12 && (
                <button className="an-link" onClick={() => setTodosEquipos(v => !v)}>
                  {todosEquipos ? 'ver menos' : `ver los ${data.porEquipo.length}`}
                </button>
              )}
            </section>

            {equipo && (
              <section className="an-card">
                <span>Historial de {equipo.nombre} · intervenciones</span>
                <div className="eq-hist">
                  {accionesEq.map(a => (
                    <div className="eq-accion" key={a.id}>
                      <b>{TIPOS.find(t => t.id === a.tipo)?.texto || a.tipo}</b>
                      <small>{fechaHora(a.ocurrido_en)}{a.responsable ? ` · ${a.responsable}` : ''}</small>
                      <span>{a.detalle}</span>
                    </div>
                  ))}
                  {!accionesEq.length && <p className="an-vacio">Todavía no hay intervenciones anotadas a este equipo.</p>}
                </div>
                {nuevaAccion ? (
                  <div className="eq-form">
                    <label className="an-campo">Qué se hizo
                      <select value={nuevaAccion.tipo} onChange={e => setNuevaAccion({ ...nuevaAccion, tipo: e.target.value })}>
                        {TIPOS.map(t => <option key={t.id} value={t.id}>{t.texto}</option>)}
                      </select>
                    </label>
                    <label className="an-campo">Detalle
                      <input value={nuevaAccion.detalle} autoFocus placeholder="Ej: cambio de cuchilla y ajuste"
                             onChange={e => setNuevaAccion({ ...nuevaAccion, detalle: e.target.value })} />
                    </label>
                    <label className="an-campo">Responsable
                      <input value={nuevaAccion.responsable} placeholder="Quién lo hizo"
                             onChange={e => setNuevaAccion({ ...nuevaAccion, responsable: e.target.value })} />
                    </label>
                    <div className="confirma-acciones">
                      <button className="ghost" onClick={() => setNuevaAccion(null)}>Cancelar</button>
                      <button className="btn-go small" onClick={guardarAccionEquipo}
                              disabled={!nuevaAccion.detalle.trim()}>Guardar</button>
                    </div>
                  </div>
                ) : (
                  <button className="an-btn" onClick={() => setNuevaAccion({ tipo: 'reparacion', detalle: '', responsable: '' })}>
                    ＋ anotar intervención
                  </button>
                )}
              </section>
            )}

            <section className="an-card">
              <span>Por línea</span>
              <table className="an-tabla compacta">
                <thead><tr><th>Línea</th><th>Paradas</th><th>Tiempo</th></tr></thead>
                <tbody>
                  {data.porLinea.map(l => (
                    <tr key={String(l.linea_id)}>
                      <td>{l.nombre}</td><td>{l.paradas}</td><td>{fmt(l.minutos)}</td>
                    </tr>
                  ))}
                  {!data.porLinea.length && <tr><td colSpan="3" className="an-dim">sin datos</td></tr>}
                </tbody>
              </table>

              <span className="an-sub">Por turno</span>
              <table className="an-tabla compacta">
                <thead><tr><th>Turno</th><th>Paradas</th><th>Tiempo</th></tr></thead>
                <tbody>
                  {data.porTurno.map(t => (
                    <tr key={t.turno}><td>{t.turno}</td><td>{t.paradas}</td><td>{fmt(t.minutos)}</td></tr>
                  ))}
                  {!data.porTurno.length && <tr><td colSpan="3" className="an-dim">sin datos</td></tr>}
                </tbody>
              </table>
            </section>

            <section className="an-card an-dias">
              <span>Tendencia por día</span>
              {dias.length === 0 && <p className="an-vacio">Sin paradas en el rango.</p>}
              {dias.length > 0 && (
                <div className={`an-serie ${dias.length > 15 ? 'densa' : ''}`}>
                  {dias.map((d, i) => (
                    <div className="an-dia" key={d.dia} title={`${d.dia}: ${fmt(d.minutos)} · ${d.paradas} paradas`}>
                      <div className="an-dia-barra">
                        <i style={{ height: `${Math.max(4, (d.minutos / maxDia) * 100)}%` }} />
                      </div>
                      <small>{dias.length <= 15 || i % 5 === 0 ? `${d.dia.slice(8, 10)}/${d.dia.slice(5, 7)}` : ''}</small>
                      {dias.length <= 15 && <em>{d.minutos}</em>}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <section className="an-card">
            <div className="an-hist-h">
              <span>{equipo ? `Historial de ${equipo.nombre}` : 'Historial de paradas'}</span>
              <small>{data.historial.length} registro{data.historial.length === 1 ? '' : 's'}</small>
              {equipo && <button className="an-link" onClick={() => setEquipo(null)}>ver todos</button>}
            </div>
            <table className="an-tabla an-hist">
              <thead>
                <tr>
                  <th>Inicio</th><th>Fin</th><th>Equipo</th><th>Línea</th>
                  <th>Causa</th><th>Min</th><th>Reparación / cambio</th><th></th>
                </tr>
              </thead>
              <tbody>
                {data.historial.map(p => (
                  <tr key={p.id}>
                    <td>{fechaHora(p.hora_inicio)}</td>
                    <td>{p.hora_fin ? hhmm(p.hora_fin) : <b className="an-abierta">abierta</b>}</td>
                    <td>
                      <button className="an-link" onClick={() => setEquipo({ id: p.maquina_id, nombre: p.maquina })}>
                        {p.maquina}
                      </button>
                    </td>
                    <td className="an-dim">{p.linea || '—'}</td>
                    <td>
                      {p.causa}
                      {p.es_planificada && <em className="an-tag">planificada</em>}
                      {p.comentario && <small className="an-dim an-comentario">{p.comentario}</small>}
                    </td>
                    <td>{p.minutos}</td>
                    <td>
                      {(p.acciones || []).length === 0
                        ? <span className="an-dim">—</span>
                        : (p.acciones || []).map(a => (
                          <div key={a.id} className={`an-accion ${a.tipo}`}>
                            <b>{TIPOS.find(t => t.id === a.tipo)?.texto || a.tipo}</b>
                            {a.detalle && <span>{a.detalle}</span>}
                            {a.responsable && <small>{a.responsable}</small>}
                          </div>
                        ))}
                    </td>
                    <td className="an-acciones-celda">
                      <button className="an-btn" onClick={() => { setAnotando(p); setForm({ tipo: 'reparacion', detalle: '', responsable: '' }); }}>
                        ＋ anotar
                      </button>
                      <button className="an-btn icono" title="Corregir hora o causa"
                              onClick={() => setEditando(p)}>✎</button>
                      <button className="an-btn icono peligro" title="Eliminar (deja de contar en los informes)"
                              onClick={() => setEditando(p)}>✕</button>
                    </td>
                  </tr>
                ))}
                {!data.historial.length && (
                  <tr><td colSpan="8" className="an-dim">Sin paradas en el rango elegido.</td></tr>
                )}
              </tbody>
              {data.historial.length > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan="5"><b>Acumulado</b> · {data.historial.length} registro{data.historial.length === 1 ? '' : 's'}</td>
                    <td><b>{data.historial.reduce((s, p) => s + Number(p.minutos || 0), 0)}</b></td>
                    <td colSpan="2" className="an-dim">min en total</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </section>
        </>
      )}

      {/* --- esto es lo que sale en Imprimir / PDF --- */}
      <InformePDF desde={desde} hasta={hasta} equipo={equipo} data={data} trio={trio} />

      {importando && (
        <ImportarParadas onClose={() => setImportando(false)} onSaved={cargar} />
      )}

      {editando && (
        <EditarParada parada={editando}
                      onClose={() => setEditando(null)}
                      onSaved={cargar} />
      )}

      {anotando && (
        <div className="confirma-capa" onClick={() => setAnotando(null)}>
          <div className="confirma" onClick={e => e.stopPropagation()}>
            <h3>Anotar en la parada</h3>
            <p>{anotando.maquina} · {anotando.causa} · {fechaHora(anotando.hora_inicio)}</p>
            <label className="an-campo">Qué se hizo
              <select value={form.tipo} onChange={e => setForm({ ...form, tipo: e.target.value })}>
                {TIPOS.map(t => <option key={t.id} value={t.id}>{t.texto}</option>)}
              </select>
            </label>
            <label className="an-campo">Detalle
              <input value={form.detalle} autoFocus placeholder="Ej: se cambió la cinta y se ajustó el tensor"
                     onChange={e => setForm({ ...form, detalle: e.target.value })} />
            </label>
            <label className="an-campo">Responsable
              <input value={form.responsable} placeholder="Quién lo hizo"
                     onChange={e => setForm({ ...form, responsable: e.target.value })} />
            </label>
            <div className="confirma-acciones">
              <button className="ghost" onClick={() => setAnotando(null)}>Cancelar</button>
              <button className="btn-go small" onClick={guardarAccion}
                      disabled={!form.detalle.trim() || guardando}>
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {nuevaParada && (
        <div className="confirma-capa" onClick={() => setNuevaParada(null)}>
          <div className="confirma" onClick={e => e.stopPropagation()}>
            <h3>Agregar parada</h3>
            <p>Para una detención que avisaron después: hoy o días anteriores.</p>
            <label className="an-campo">Línea
              <select value={nuevaParada.linea_id}
                      onChange={e => setNuevaParada({ ...nuevaParada, linea_id: e.target.value, maquina_id: '' })}>
                <option value="">Elegí la línea</option>
                {(catParada?.lineas || []).map(l => (
                  <option key={l.linea_id} value={l.linea_id}>{l.nombre}</option>
                ))}
              </select>
            </label>
            <label className="an-campo">Equipo
              <select value={nuevaParada.maquina_id} disabled={!nuevaParada.linea_id}
                      onChange={e => setNuevaParada({ ...nuevaParada, maquina_id: e.target.value })}>
                <option value="">{nuevaParada.linea_id ? 'Elegí el equipo' : 'Elegí primero la línea'}</option>
                {(catParada?.trama || []).filter(t => String(t.linea_id) === String(nuevaParada.linea_id))
                  .map(t => (
                    <option key={t.maquina_id} value={t.maquina_id}>
                      {t.nombre_corto || t.nombre}{t.detiene_linea ? ' · cuello' : ''}
                    </option>
                  ))}
              </select>
            </label>
            <label className="an-campo">Causa
              <select value={nuevaParada.codigo_causa_id}
                      onChange={e => setNuevaParada({ ...nuevaParada, codigo_causa_id: e.target.value })}>
                <option value="">Elegí la causa</option>
                {(catParada?.causas || []).map(c => (
                  <option key={c.id} value={c.id}>{c.descripcion}</option>
                ))}
              </select>
            </label>
            <label className="an-campo">Desde
              <input type="datetime-local" value={nuevaParada.desde}
                     onChange={e => setNuevaParada({ ...nuevaParada, desde: e.target.value })} />
            </label>
            <label className="an-campo">Hasta <em>(vacío = sigue parada)</em>
              <input type="datetime-local" value={nuevaParada.hasta}
                     onChange={e => setNuevaParada({ ...nuevaParada, hasta: e.target.value })} />
            </label>
            <label className="an-campo">Comentario <em>(opcional)</em>
              <input value={nuevaParada.comentario}
                     onChange={e => setNuevaParada({ ...nuevaParada, comentario: e.target.value })} />
            </label>
            <div className="confirma-acciones">
              <button className="ghost" onClick={() => setNuevaParada(null)}>Cancelar</button>
              <button className="btn-go small" onClick={guardarNuevaParada}
                      disabled={guardandoNueva || !nuevaParada.linea_id || !nuevaParada.maquina_id || !nuevaParada.codigo_causa_id || !nuevaParada.desde}>
                {guardandoNueva ? 'Guardando…' : 'Agregar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
