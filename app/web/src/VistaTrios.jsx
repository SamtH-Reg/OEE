import TrioRendimiento from './TrioRendimiento';

const fmt = (m) => {
  const min = Math.max(0, Math.round(m || 0));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};
const fechaHora = (iso) => new Date(iso).toLocaleString('es-CL',
  { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

// Pestaña exclusiva de las despieladoras Trío: rendimiento por equipo, defectos
// y el acumulado de paradas de cada máquina.
export default function VistaTrios({ desde, hasta, data, equipo, onHistorial, onRango30 }) {
  const porEquipo = data?.porEquipo || [];
  const deLaMaquina = (n) => porEquipo.find(e => new RegExp(`trio\\s*${n}\\b`, 'i').test(e.nombre)) || null;

  // siempre los cuatro tríos, aunque no tengan paradas en el rango
  const causasPorEquipo = data?.causaPorEquipo || [];
  const filas = [1, 2, 3, 4].map(n => {
    const p = deLaMaquina(n);
    const c = p ? causasPorEquipo.find(x => x.maquina_id === p.maquina_id) : null;
    return {
      n, nombre: `Trío ${n}`, paradas: p?.paradas || 0, minutos: p?.minutos || 0,
      ultima: p?.ultima || null, id: p?.maquina_id || null,
      causa: c?.causa || null, causaMin: c?.minutos || 0
    };
  });
  const conParadas = filas.filter(f => f.paradas > 0);
  const totalParadas = filas.reduce((s, f) => s + f.paradas, 0);
  const totalMin = filas.reduce((s, f) => s + f.minutos, 0);
  const maxMin = Math.max(1, ...filas.map(f => f.minutos));
  const peor = [...filas].sort((a, b) => b.minutos - a.minutos)[0];

  return (
    <>
      <section className="an-card an-resumen">
        <div className="an-resumen-h">
          <span>Tríos · paradas del período</span>
          <div className="an-kpis chico">
            <div className="an-kpi"><b>{fmt(totalMin)}</b><small>tiempo perdido</small></div>
            <div className="an-kpi"><b>{totalParadas}</b><small>paradas</small></div>
            <div className="an-kpi"><b>{conParadas.length}</b><small>equipos con paradas</small></div>
            <div className="an-kpi"><b>{peor?.minutos ? peor.nombre : '—'}</b><small>el más afectado</small></div>
          </div>
        </div>
        <p className="an-texto">
          {totalParadas
            ? `${totalParadas} parada${totalParadas === 1 ? '' : 's'} por ${fmt(totalMin)} entre las despieladoras, en el rango elegido.`
            : 'Sin paradas de las despieladoras en el rango elegido.'}
          {!totalParadas && onRango30 && (
            <> <button className="an-link" onClick={onRango30}>Ver los últimos 30 días</button></>
          )}
        </p>
      </section>

      <TrioRendimiento desde={desde} hasta={hasta} equipo={equipo?.nombre} porEquipo={porEquipo} />

      <section className="an-card">
        <span>Paradas por Trío · acumulado del período</span>
        <table className="an-tabla an-trios-tabla">
          <thead>
            <tr><th>Equipo</th><th>Paradas</th><th>Tiempo</th><th>Causa principal</th><th>Última</th><th></th></tr>
          </thead>
          <tbody>
            {filas.map(f => (
              <tr key={f.n} className={f.paradas ? '' : 'an-dim'}>
                <td>
                  <b>{f.nombre}</b>
                  <div className="an-mini"><i style={{ width: `${(f.minutos / maxMin) * 100}%` }} /></div>
                </td>
                <td>{f.paradas || '—'}</td>
                <td>{f.minutos ? fmt(f.minutos) : '—'}</td>
                <td>{f.causa ? <>{f.causa}<em className="an-dim"> · {fmt(f.causaMin)}</em></> : <span className="an-dim">—</span>}</td>
                <td className="an-dim">{f.ultima ? fechaHora(f.ultima) : '—'}</td>
                <td>
                  {f.id
                    ? <button className="an-link" onClick={() => onHistorial({ id: f.id, nombre: f.nombre })}>historial</button>
                    : <span className="an-dim">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td><b>Total acumulado</b></td>
              <td><b>{totalParadas}</b></td>
              <td><b>{fmt(totalMin)}</b></td>
              <td colSpan="3" className="an-dim">{conParadas.length} de 4 equipos con paradas</td>
            </tr>
          </tfoot>
        </table>
        <p className="an-nota">
          El rendimiento sale del muestreo de despieladoras (app UPM): filete sin piel sobre filete con piel,
          ponderado por peso. Los defectos son los restos de piel y la cola.
        </p>
      </section>
    </>
  );
}
