import { useEffect, useState } from 'react';
import { api } from './api';

const n1 = new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt = (m) => {
  const min = Math.max(0, Math.round(m || 0));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};

// mini gráfico de líneas con la meta
function SerieTrio({ serie, meta }) {
  const vals = serie.map(s => s.rend).filter(v => v != null);
  if (!vals.length) return null;
  const w = 620, h = 110, pad = 8;
  const minY = Math.min(...vals, meta) - 2;
  const maxY = Math.max(...vals, meta) + 2;
  const x = (i) => pad + (i * (w - pad * 2)) / Math.max(1, serie.length - 1);
  const y = (v) => h - pad - ((v - minY) / Math.max(0.01, maxY - minY)) * (h - pad * 2);
  const puntos = serie.map((s, i) => (s.rend == null ? null : `${x(i)},${y(s.rend)}`)).filter(Boolean).join(' ');
  return (
    <svg className="tr-serie" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Rendimiento por muestreo">
      <line x1={pad} x2={w - pad} y1={y(meta)} y2={y(meta)} className="tr-serie-meta" />
      <text x={w - pad} y={y(meta) - 4} textAnchor="end" className="tr-serie-lbl">{n1.format(meta)}%</text>
      <polyline points={puntos} className="tr-serie-linea" />
      {serie.map((s, i) => (s.rend == null ? null : (
        <circle key={s.fecha} cx={x(i)} cy={y(s.rend)} r="2.5" className="tr-serie-punto">
          <title>{s.fecha} · {n1.format(s.rend)}%</title>
        </circle>
      )))}
    </svg>
  );
}

// Rendimiento de las despieladoras Trío (sale del muestreo de la app UPM):
// rendimiento = filete sin piel / filete con piel, ponderado por peso.
export default function TrioRendimiento({ desde, hasta, equipo, porEquipo = [] }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let vivo = true;
    // si la base de UPM no contesta, se muestra el último dato bueno guardado
    let cache = null;
    try { cache = JSON.parse(localStorage.getItem('trio_cache') || 'null'); } catch { /* nada */ }
    if (cache?.ok) setData(cache);
    api.trioRendimiento(desde, hasta)
      .then(d => {
        if (!vivo) return;
        if (d?.ok) {
          setData(d);
          try { localStorage.setItem('trio_cache', JSON.stringify(d)); } catch { /* nada */ }
        } else if (!cache?.ok) {
          setData(d);
        }
      })
      .catch(() => { if (vivo && !cache?.ok) setData({ ok: false, motivo: 'la base de UPM no respondió', maquinas: [] }); });
    return () => { vivo = false; };
  }, [desde, hasta]);

  if (error) return (<section className="an-card"><span>Rendimiento de los Trio</span><p className="an-vacio">{error}</p></section>);
  if (!data) return (<section className="an-card"><span>Rendimiento de los Trio</span><p className="an-vacio">Cargando…</p></section>);
  if (!data.ok) {
    return (
      <section className="an-card">
        <span>Rendimiento de los Trio</span>
        <p className="an-vacio">Sin datos de despieladoras ({data.motivo || 'sin conexión'}).</p>
      </section>
    );
  }

  const meta = data.meta?.rend ?? 85;
  const todas = [...(data.maquinas || [])];
  // si el informe está filtrado por un equipo, se muestran sólo sus lecturas
  const nEquipo = /TRIO\s*(\d)/i.exec(String(equipo || ''))?.[1];
  const solo = nEquipo ? Number(nEquipo) : null;
  const maquina = solo ? todas.find(f => Number(f.maquina) === solo) : null;
  const ref = solo ? maquina : data.total;
  const filas = solo ? (maquina ? [maquina] : []) : [...todas, ...(data.total ? [{ maquina: 'Total', ...data.total }] : [])];

  // paradas acumuladas por equipo (vienen del informe de paradas)
  const paradasDe = (n) => porEquipo.find(e => new RegExp(`TRIO\\s*${n}\\b`, 'i').test(e.nombre)) || null;

  const valores = todas.map(f => f.rend).filter(v => v != null);
  const promedio = valores.length ? valores.reduce((s, v) => s + v, 0) / valores.length : null;
  const mejor = todas.reduce((a, b) => ((b.rend ?? -1) > (a.rend ?? -1) ? b : a), todas[0] || {});
  const dif = (a, b) => (a == null || b == null ? '—' : `${a - b >= 0 ? '+' : '−'}${n1.format(Math.abs(a - b))} pp`);

  const pct = (v) => (v == null ? '—' : `${n1.format(v)}%`);
  const brecha = (v) => (v == null ? '—' : `${v - meta >= 0 ? '+' : '−'}${n1.format(Math.abs(v - meta))}`);
  const max = Math.max(meta + 5, ...filas.map(f => f.rend || 0), ...filas.map(f => f.optimo || 0));

  return (
    <section className="an-card an-trio">
      <span>Rendimiento de los Trio · despieladoras</span>
      <small className="an-dim">
        {data.rango?.desde} a {data.rango?.hasta} · {ref?.n || 0} muestras · meta {meta}%
        {solo ? ` · sólo ${/TRIO\s*\d/i.exec(String(equipo))?.[0]?.toUpperCase() || ''}` : ''}
      </small>

      {/* cuando se mira un equipo: cómo está respecto de los otros */}
      {solo && maquina && (
        <div className="tr-comp">
          <div className="tr-comp-linea">
            <b>{`Trío ${solo}`}</b> va en <b className={maquina.rend >= meta ? 'tr-ok' : 'tr-mal'}>{pct(maquina.rend)}</b> acumulado
            {mejor?.maquina && Number(mejor.maquina) !== solo ? ` · ${dif(maquina.rend, mejor.rend)} vs el mejor (Trío ${mejor.maquina}, ${pct(mejor.rend)})` : ' · es el mejor de los cuatro'}
            {promedio != null ? ` · ${dif(maquina.rend, promedio)} vs el promedio (${pct(promedio)})` : ''}.
          </div>
          <div className="tr-comp-barras">
            {todas.map(f => {
              const esEsta = Number(f.maquina) === solo;
              const ancho = f.rend == null ? 0 : Math.max(0, Math.min(100, (f.rend / Math.max(meta + 5, ...valores)) * 100));
              return (
                <div className={`tr-comp-fila ${esEsta ? 'sel' : ''}`} key={f.maquina}>
                  <span>Trío {f.maquina}</span>
                  <div className="tr-track">
                    <div className={`tr-barra ${f.rend >= meta ? 'ok' : 'baja'}`} style={{ width: `${ancho}%` }} />
                    <i className="tr-meta" style={{ left: `${(meta / Math.max(meta + 5, ...valores)) * 100}%` }} />
                  </div>
                  <b>{pct(f.rend)}</b>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {maquina && (maquina.serie || []).length > 1 && (
        <div className="tr-serie-caja">
          <span className="an-dim">Lecturas de rendimiento (cada muestreo del período)</span>
          <SerieTrio serie={maquina.serie} meta={meta} />
        </div>
      )}

      <div className="tr-barras">
        {filas.map(f => {
          const nombre = f.maquina === 'Total' ? 'Total' : `Trío ${f.maquina}`;
          const valor = f.rend;
          const ancho = valor == null ? 0 : Math.max(0, Math.min(100, (valor / max) * 100));
          const marcaMeta = (meta / max) * 100;
          const marcaOpt = f.optimo == null ? null : Math.max(0, Math.min(100, (f.optimo / max) * 100));
          return (
            <div className={`tr-fila ${f.maquina === 'Total' ? 'total' : ''}`} key={nombre}>
              <span className="tr-nombre">{nombre}</span>
              <div className="tr-track">
                <div className={`tr-barra ${valor != null && valor >= meta ? 'ok' : 'baja'}`} style={{ width: `${ancho}%` }} />
                <i className="tr-meta" style={{ left: `${marcaMeta}%` }} title={`Meta ${meta}%`} />
                {marcaOpt != null && <i className="tr-opt" style={{ left: `${marcaOpt}%` }} title={`Óptimo ${pct(f.optimo)}`} />}
              </div>
              <span className={`tr-valor ${valor != null && valor >= meta ? 'ok' : 'baja'}`}>{pct(valor)}</span>
            </div>
          );
        })}
      </div>

      <table className="an-tabla compacta tr-tabla">
        <thead>
          <tr>
            <th>Equipo</th><th>Muestras</th><th>Día</th><th>Acumulado</th>
            <th>Óptimo</th><th>Brecha día</th><th>Restos piel</th><th>Cola</th>
            <th>Paradas</th><th>Tiempo</th>
          </tr>
        </thead>
        <tbody>
          {filas.map(f => {
            const p = f.maquina === 'Total' ? null : paradasDe(f.maquina);
            const todasP = f.maquina === 'Total'
              ? porEquipo.filter(e => /TRIO/i.test(e.nombre))
              : null;
            const nParadas = f.maquina === 'Total'
              ? todasP.reduce((s, e) => s + e.paradas, 0)
              : (p?.paradas ?? 0);
            const minParadas = f.maquina === 'Total'
              ? todasP.reduce((s, e) => s + e.minutos, 0)
              : (p?.minutos ?? 0);
            return (
              <tr key={f.maquina}>
                <td>{f.maquina === 'Total' ? <b>Total</b> : `Trío ${f.maquina}`}</td>
                <td>{f.n}</td>
                <td>{pct(f.dia)}</td>
                <td><b>{pct(f.rend)}</b></td>
                <td className="an-dim">{pct(f.optimo)}</td>
                <td className={f.dia != null && f.dia >= meta ? 'tr-ok' : 'tr-mal'}>{brecha(f.dia)}</td>
                <td className={f.restos != null && f.restos > (data.meta?.restos ?? 10) ? 'tr-mal' : 'tr-ok'}>{pct(f.restos)}</td>
                <td className={f.cola != null && f.cola > (data.meta?.cola ?? 20) ? 'tr-mal' : 'tr-ok'}>{pct(f.cola)}</td>
                <td>{nParadas}</td>
                <td className="an-dim">{minParadas ? fmt(minParadas) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {solo && maquina && (
        <p className="an-nota">
          <b>Acumulado de {`Trío ${solo}`}:</b> {pct(maquina.rend)} de rendimiento en {maquina.n} muestras
          {paradasDe(solo) ? ` · ${paradasDe(solo).paradas} parada${paradasDe(solo).paradas === 1 ? '' : 's'} por ${fmt(paradasDe(solo).minutos)} en el período` : ''}.
        </p>
      )}

      <p className="an-nota">
        <b>Nota:</b> la barra es el rendimiento acumulado, la línea roja la meta ({meta}%) y el punto el óptimo
        (promedio del 25% de las mejores muestras). Los defectos son los <b>restos de piel</b> y la <b>cola</b>
        (corte compacto vs. separado): van en {pct(ref?.restos)} y {pct(ref?.cola)}, por encima de la meta
        de ≤{data.meta?.restos ?? 10}% y ≤{data.meta?.cola ?? 20}%.
      </p>
    </section>
  );
}
