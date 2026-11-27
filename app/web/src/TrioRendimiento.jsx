import { useEffect, useState } from 'react';
import { api } from './api';

const n1 = new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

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
export default function TrioRendimiento({ desde, hasta, equipo }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let vivo = true;
    api.trioRendimiento(desde, hasta)
      .then(d => { if (vivo) setData(d); })
      .catch(e => { if (vivo) setError(e.message); });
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
  // si el informe está filtrado por un equipo, se muestran sólo sus lecturas
  const nEquipo = /TRIO\s*(\d)/i.exec(String(equipo || ''))?.[1];
  const solo = nEquipo ? Number(nEquipo) : null;
  const todas = [...(data.maquinas || [])];
  const filas = solo
    ? todas.filter(f => Number(f.maquina) === solo)
    : [...todas, ...(data.total ? [{ maquina: 'Total', ...data.total }] : [])];
  const maquina = solo ? todas.find(f => Number(f.maquina) === solo) : null;
  // cuando está filtrado, la nota y el conteo hablan de ese equipo
  const ref = solo ? maquina : data.total;
  const max = Math.max(meta + 5, ...filas.map(f => f.rend || 0), ...filas.map(f => f.optimo || 0));

  const pct = (v) => (v == null ? '—' : `${n1.format(v)}%`);
  const brecha = (v) => (v == null ? '—' : `${v - meta >= 0 ? '+' : '−'}${n1.format(Math.abs(v - meta))}`);

  return (
    <section className="an-card an-trio">
      <span>Rendimiento de los Trio · despieladoras</span>
      <small className="an-dim">
        {data.rango?.desde} a {data.rango?.hasta} · {ref?.n || 0} muestras · meta {meta}%
        {solo ? ` · sólo ${/TRIO\s*\d/i.exec(String(equipo))?.[0]?.toUpperCase() || ''}` : ''}
      </small>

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
          </tr>
        </thead>
        <tbody>
          {filas.map(f => (
            <tr key={f.maquina}>
              <td>{f.maquina === 'Total' ? <b>Total</b> : `Trío ${f.maquina}`}</td>
              <td>{f.n}</td>
              <td>{pct(f.dia)}</td>
              <td><b>{pct(f.rend)}</b></td>
              <td className="an-dim">{pct(f.optimo)}</td>
              <td className={f.dia != null && f.dia >= meta ? 'tr-ok' : 'tr-mal'}>{brecha(f.dia)}</td>
              <td className={f.restos != null && f.restos > (data.meta?.restos ?? 10) ? 'tr-mal' : 'tr-ok'}>{pct(f.restos)}</td>
              <td className={f.cola != null && f.cola > (data.meta?.cola ?? 20) ? 'tr-mal' : 'tr-ok'}>{pct(f.cola)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="an-nota">
        <b>Nota:</b> la barra es el rendimiento acumulado, la línea roja la meta ({meta}%) y el punto el óptimo
        (promedio del 25% de las mejores muestras). Los defectos son los <b>restos de piel</b> y la <b>cola</b>
        (corte compacto vs. separado): van en {pct(ref?.restos)} y {pct(ref?.cola)}, por encima
        de la meta de ≤{data.meta?.restos ?? 10}% y ≤{data.meta?.cola ?? 20}%.
      </p>
    </section>
  );
}
