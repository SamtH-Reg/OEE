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
export default function VistaTrios({ desde, hasta, data, equipo, onHistorial }) {
  const trios = (data?.porEquipo || []).filter(e => /TRIO/i.test(e.nombre));
  const totalParadas = trios.reduce((s, e) => s + e.paradas, 0);
  const totalMin = trios.reduce((s, e) => s + e.minutos, 0);
  const maxMin = Math.max(1, ...trios.map(e => e.minutos));

  return (
    <>
      <section className="an-card an-resumen">
        <span>Tríos · paradas del período</span>
        <p className="an-texto">
          {trios.length
            ? `${totalParadas} parada${totalParadas === 1 ? '' : 's'} por ${fmt(totalMin)} entre las despieladoras, en el rango elegido.`
            : 'Sin paradas registradas de las despieladoras en el rango elegido.'}
        </p>
        <div className="an-kpis">
          <div className="an-kpi"><b>{fmt(totalMin)}</b><small>tiempo perdido</small></div>
          <div className="an-kpi"><b>{totalParadas}</b><small>paradas</small></div>
          <div className="an-kpi"><b>{trios.length}</b><small>equipos con paradas</small></div>
          <div className="an-kpi">
            <b>{trios[0] ? trios[0].nombre.replace(/^trio\s*/i, 'Trío ') : '—'}</b>
            <small>el más afectado</small>
          </div>
        </div>
      </section>

      <TrioRendimiento desde={desde} hasta={hasta} equipo={equipo?.nombre} porEquipo={data?.porEquipo || []} />

      <section className="an-card">
        <span>Paradas por Trío</span>
        <table className="an-tabla">
          <thead>
            <tr><th>Equipo</th><th>Paradas</th><th>Tiempo</th><th>Última</th><th></th></tr>
          </thead>
          <tbody>
            {trios.map(e => (
              <tr key={e.maquina_id}>
                <td>
                  <b>{e.nombre}</b>
                  <div className="an-mini"><i style={{ width: `${(e.minutos / maxMin) * 100}%` }} /></div>
                </td>
                <td>{e.paradas}</td>
                <td>{fmt(e.minutos)}</td>
                <td className="an-dim">{e.ultima ? fechaHora(e.ultima) : '—'}</td>
                <td>
                  <button className="an-link" onClick={() => onHistorial({ id: e.maquina_id, nombre: e.nombre })}>
                    historial
                  </button>
                </td>
              </tr>
            ))}
            {!trios.length && <tr><td colSpan="5" className="an-dim">Sin paradas de tríos en el rango.</td></tr>}
          </tbody>
        </table>
        <p className="an-nota">
          El rendimiento sale del muestreo de despieladoras (app UPM): filete sin piel sobre filete con piel,
          ponderado por peso. Los defectos son los restos de piel y la cola.
        </p>
      </section>
    </>
  );
}
