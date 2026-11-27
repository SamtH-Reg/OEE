// Informe imprimible (PDF): rendimiento de las despieladoras, paradas por causa,
// tendencia por día, por equipo y el listado de detenciones.
// Se dibuja con SVG y barras CSS para que salga igual en papel que en pantalla.

const n1 = (v) => (v == null ? '—' : new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v) + '%');
const fmtMin = (m) => {
  const min = Math.max(0, Math.round(m || 0));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};
const dia = (v) => new Date(v).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' });
const hhmm = (v) => new Date(v).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });

// barras horizontales genéricas
function Barras({ filas, max, sufijo = '', anchoEtiqueta = 120, alto = 16 }) {
  return (
    <div className="pdf-barras">
      {filas.map((f, i) => (
        <div className="pdf-barra" key={i}>
          <span className="pdf-barra-lbl">{f.etiqueta}</span>
          <div className="pdf-barra-track">
            <i style={{ width: `${Math.max(1, (f.valor / (max || 1)) * 100)}%` }} className={f.clase || ''} />
            {f.marca != null && <b className="pdf-barra-marca" style={{ left: `${(f.marca / (max || 1)) * 100}%` }} />}
          </div>
          <span className="pdf-barra-val">{f.texto ?? `${fmtMin(f.valor)}${sufijo}`}</span>
        </div>
      ))}
    </div>
  );
}

export default function InformePDF({ desde, hasta, equipo, data, trio }) {
  const r = data?.resumen;
  const porCausa = (data?.porCausa || []).slice(0, 10);
  const porEquipo = data?.porEquipo || [];
  const porLinea = data?.porLinea || [];
  const porTurno = data?.porTurno || [];
  const dias = data?.porDia || [];
  const historial = data?.historial || [];

  const peorEquipo = [...porEquipo].sort((a, b) => (b.paradas - a.paradas) || (b.minutos - a.minutos))[0] || null;
  const peorLinea = [...porLinea].sort((a, b) => b.minutos - a.minutos)[0] || null;
  const peorTurno = [...porTurno].sort((a, b) => b.minutos - a.minutos)[0] || null;
  const maxCausa = Math.max(1, ...porCausa.map(c => c.minutos));
  const maxEquipo = Math.max(1, ...porEquipo.map(e => e.minutos));
  const maxDia = Math.max(1, ...dias.map(d => d.minutos));
  const meta = trio?.meta?.rend ?? 85;

  return (
    <div className="an-print">
      <header className="pdf-head">
        <div className="pdf-logo">Tablero de Planta</div>
        <h1>Rendimiento Trio y detenciones de equipo</h1>
        <p className="pdf-sub">
          {dia(new Date(`${desde}T12:00:00`))} – {dia(new Date(`${hasta}T12:00:00`))}
          {equipo ? ` · ${equipo.nombre}` : ' · todos los equipos'}
          {' · '}emitido el {new Date().toLocaleDateString('es-CL')}
        </p>
      </header>

      {/* resumen */}
      <section className="pdf-seccion">
        <h2>Resumen</h2>
        <div className="pdf-kpis">
          <div><b>{r ? fmtMin(r.minutos) : '—'}</b><span>tiempo perdido</span></div>
          <div><b>{r?.paradas ?? '—'}</b><span>paradas</span></div>
          <div><b>{r?.equipos ?? '—'}</b><span>equipos afectados</span></div>
          <div><b>{r ? fmtMin(r.peor) : '—'}</b><span>parada más larga</span></div>
          <div className="k-ancho">
            <b>{peorEquipo ? peorEquipo.nombre : '—'}</b>
            <span>el que más problemas dio{peorEquipo ? ` · ${peorEquipo.paradas} paradas · ${fmtMin(peorEquipo.minutos)}` : ''}</span>
          </div>
          <div><b>{trio?.total ? n1(trio.total.rend) : '—'}</b><span>rendimiento acumulado (meta {meta}%)</span></div>
        </div>
        <p className="pdf-texto">
          {porCausa[0]
            ? `La causa principal fue «${porCausa[0].causa}» con ${fmtMin(porCausa[0].minutos)} (${porCausa[0].pct}% del tiempo perdido).`
            : 'Sin paradas registradas en el período.'}
          {porEquipo[0] ? ` El equipo más afectado fue ${porEquipo[0].nombre} con ${fmtMin(porEquipo[0].minutos)} en ${porEquipo[0].paradas} parada(s).` : ''}
          {trio?.total ? ` El rendimiento acumulado de las despieladoras fue ${n1(trio.total.rend)} contra una meta de ${meta}%.` : ''}
        </p>
      </section>

      {/* rendimiento de las despieladoras */}
      <section className="pdf-seccion">
        <h2>Rendimiento de las despieladoras</h2>
        {trio?.ok ? (
          <>
            <Barras
              filas={[...(trio.maquinas || []).map(m => ({ etiqueta: `Trío ${m.maquina}`, valor: m.rend || 0, texto: n1(m.rend), marca: meta })),
                      ...(trio.total ? [{ etiqueta: 'Total', valor: trio.total.rend || 0, texto: n1(trio.total.rend), marca: meta, clase: 'total' }] : [])]}
              max={Math.max(meta + 8, ...(trio.maquinas || []).map(m => m.rend || 0))} />
            <p className="pdf-nota">La línea vertical marca la meta de {meta}%. Rendimiento = filete sin piel / filete con piel, ponderado por peso.</p>
            <table className="pdf-tabla">
              <thead>
                <tr><th>Equipo</th><th>Muestras</th><th>Día</th><th>Acumulado</th><th>Óptimo</th><th>Restos piel</th><th>Cola</th></tr>
              </thead>
              <tbody>
                {[...(trio.maquinas || []), ...(trio.total ? [{ maquina: 'Total', ...trio.total }] : [])].map(f => (
                  <tr key={f.maquina}>
                    <td>{f.maquina === 'Total' ? <b>Total</b> : `Trío ${f.maquina}`}</td>
                    <td>{f.n}</td>
                    <td>{n1(f.dia)}</td>
                    <td><b>{n1(f.rend)}</b></td>
                    <td>{n1(f.optimo)}</td>
                    <td>{n1(f.restos)}</td>
                    <td>{n1(f.cola)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : <p className="pdf-nota">Sin datos de despieladoras en el rango.</p>}
      </section>

      {/* pareto */}
      <section className="pdf-seccion">
        <h2>Paradas por causa</h2>
        {porCausa.length ? (
          <>
            <Barras filas={porCausa.map(c => ({
              etiqueta: c.causa, valor: c.minutos,
              texto: `${fmtMin(c.minutos)} · ${c.pct}%`, clase: 'causa'
            }))} max={maxCausa} />
            <table className="pdf-tabla">
              <thead><tr><th>Causa</th><th>Categoría</th><th>Paradas</th><th>Minutos</th><th>%</th><th>Acum.</th></tr></thead>
              <tbody>
                {porCausa.map(c => (
                  <tr key={c.causa}>
                    <td>{c.causa}</td><td>{c.categoria}</td><td>{c.paradas}</td>
                    <td>{c.minutos}</td><td>{c.pct}%</td><td>{c.acum}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : <p className="pdf-nota">Sin paradas en el período.</p>}
      </section>

      {/* por equipo y por línea */}
      <section className="pdf-seccion dos">
        <div>
          <h2>Por equipo</h2>
          {peorEquipo && (
            <p className="pdf-destacado">
              Más afectado: <b>{peorEquipo.nombre}</b> · {peorEquipo.paradas} paradas · {fmtMin(peorEquipo.minutos)}
            </p>
          )}
          {porEquipo.length ? (
            <table className="pdf-tabla">
              <thead><tr><th>Equipo</th><th>Paradas</th><th>Tiempo</th><th>Causa principal</th></tr></thead>
              <tbody>
                {porEquipo.slice(0, 12).map(e => {
                  const causa = (data?.causaPorEquipo || []).find(c => c.maquina_id === e.maquina_id);
                  return (
                    <tr key={e.maquina_id} className={peorEquipo && e.maquina_id === peorEquipo.maquina_id ? 'pdf-top' : ''}>
                      <td>{e.nombre}</td><td>{e.paradas}</td>
                      <td>{fmtMin(e.minutos)}</td>
                      <td>{causa ? `${causa.causa} (${fmtMin(causa.minutos)})` : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : <p className="pdf-nota">Sin datos.</p>}
        </div>
        <div>
          <h2>Por línea y turno</h2>
          {peorLinea && (
            <p className="pdf-destacado">
              Línea más afectada: <b>{peorLinea.nombre}</b> · {peorLinea.paradas} paradas · {fmtMin(peorLinea.minutos)}
            </p>
          )}
          <table className="pdf-tabla">
            <thead><tr><th>Línea</th><th>Paradas</th><th>Tiempo</th></tr></thead>
            <tbody>
              {porLinea.map(l => (
                <tr key={String(l.linea_id)} className={peorLinea && l.linea_id === peorLinea.linea_id ? 'pdf-top' : ''}>
                  <td>{l.nombre}</td><td>{l.paradas}</td><td>{fmtMin(l.minutos)}</td>
                </tr>
              ))}
              {!porLinea.length && <tr><td colSpan="3">—</td></tr>}
            </tbody>
          </table>
          <table className="pdf-tabla" style={{ marginTop: 6 }}>
            <thead><tr><th>Turno</th><th>Paradas</th><th>Tiempo</th></tr></thead>
            <tbody>
              {porTurno.map(t => (
                <tr key={t.turno} className={peorTurno && t.turno === peorTurno.turno ? 'pdf-top' : ''}>
                  <td>{t.turno}</td><td>{t.paradas}</td><td>{fmtMin(t.minutos)}</td>
                </tr>
              ))}
              {!porTurno.length && <tr><td colSpan="3">—</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {/* tendencia por día */}
      <section className="pdf-seccion">
        <h2>Tendencia por día</h2>
        {dias.length ? (
          <div className="pdf-dias">
            {dias.map(d => (
              <div className="pdf-dia" key={d.dia} title={`${d.dia} · ${fmtMin(d.minutos)}`}>
                <div className="pdf-dia-track">
                  <i style={{ height: `${Math.max(2, (d.minutos / maxDia) * 100)}%` }} />
                </div>
                <b>{d.minutos}m</b>
                <span>{d.dia.slice(8)}</span>
              </div>
            ))}
          </div>
        ) : <p className="pdf-nota">Sin paradas en el período.</p>}
      </section>

      {/* detenciones */}
      <section className="pdf-seccion">
        <h2>Detenciones de equipo</h2>
        <table className="pdf-tabla">
          <thead><tr><th>Inicio</th><th>Fin</th><th>Equipo</th><th>Causa</th><th>Min</th></tr></thead>
          <tbody>
            {historial.map(p => (
              <tr key={p.id}>
                <td>{dia(p.hora_inicio)} {hhmm(p.hora_inicio)}</td>
                <td>{p.hora_fin ? hhmm(p.hora_fin) : 'abierta'}</td>
                <td>{p.maquina}</td>
                <td>{p.causa}</td>
                <td>{p.minutos}</td>
              </tr>
            ))}
            {!historial.length && <tr><td colSpan="5">Sin detenciones en el rango.</td></tr>}
          </tbody>
          {historial.length > 0 && (
            <tfoot>
              <tr>
                <td colSpan="4"><b>Total</b> · {historial.length} detenciones</td>
                <td><b>{historial.reduce((s, p) => s + Number(p.minutos || 0), 0)}</b></td>
              </tr>
            </tfoot>
          )}
        </table>
        <p className="pdf-nota pie">
          Tablero de Planta · Registro y mejora operacional · generado desde el tablero de Chacabuco.
        </p>
      </section>
    </div>
  );
}
