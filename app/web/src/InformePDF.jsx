// Informe imprimible (PDF): rendimiento de las despieladoras, paradas por causa,
// tendencia por día, por equipo y el listado de detenciones.
// Se dibuja con SVG y barras CSS para que salga igual en papel que en pantalla.

const n1 = (v) => (v == null ? '—' : new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v) + '%');
const hh = (v) => new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(v) || 0) + ' H.H.';
const fmtMin = (m) => {
  const min = Math.max(0, Math.round(m || 0));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};
const dia = (v) => new Date(v).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' });
const hhmm = (v) => new Date(v).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
// "AGUILAR VASQUEZ GABRIEL ANTONIO" -> "Gabriel Aguilar" (nombre + primer apellido)
const nombreCorto = (t) => {
  const p = String(t || '').trim().split(/\s+/).filter(Boolean).map(w => w.charAt(0) + w.slice(1).toLowerCase());
  if (p.length < 3) return p.join(' ');
  // el maestro viene 'APELLIDO APELLIDO NOMBRE(S)': se muestra nombre + primer apellido
  return `${p[2]} ${p[0]}`;
};
const pp = (v) => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${n1(Math.abs(v)).replace('%', '')}`);
const ddmm = (v) => new Date(`${String(v).slice(0, 10)}T12:00:00`).toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit' });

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
            {f.meta != null && <b className="pdf-barra-meta" style={{ left: `${(f.meta / (max || 1)) * 100}%` }} />}
          </div>
          <span className="pdf-barra-val">{f.texto ?? `${fmtMin(f.valor)}${sufijo}`}</span>
        </div>
      ))}
    </div>
  );
}

// Gráfico de operadores como el del panel de UPM: barra azul con el rendimiento,
// marca verde en el óptimo de cada uno y la meta como línea roja punteada.
function GraficoOperadores({ filas, meta }) {
  // El eje arranca en el múltiplo de 5 por debajo del peor operador: si se abre de más
  // (75) todas las barras parecen iguales y los números no se leen.
  const valores = filas.map(f => f.acum || 0).filter(v => v > 0);
  const menor = Math.min(meta, ...valores);
  const max = Math.max(meta + 3, ...valores);
  const min = Math.max(0, Math.floor((menor - 0.5) / 5) * 5);
  const tope = Math.ceil((max + 1) / 5) * 5;
  const pct = (v) => Math.max(0, Math.min(100, ((v - min) / (tope - min)) * 100));
  const marcas = [];
  for (let v = Math.ceil(min / 5) * 5; v <= tope; v += 5) marcas.push(v);

  return (
    <div className="pdf-op-graf">
      <div className="pdf-op-fila pdf-op-cab">
        <span />
        <span className="pdf-op-pista">
          <em className="pdf-op-meta-lbl" style={{ left: `${pct(meta)}%` }}>Meta ≥ {meta}%</em>
        </span>
        <span />
      </div>
      {filas.map(f => {
        const w = pct(f.acum || 0);
        const dentro = w > 72;   // si la barra llega al borde, el número va adentro
        return (
          <div className="pdf-op-fila" key={f.codigo || f.operador}>
            <span className="pdf-op-nombre">{nombreCorto(f.operador)}</span>
            <span className="pdf-op-pista" style={{ '--meta': `${pct(meta)}%` }}>
              <i className="pdf-op-barra" style={{ width: `${w}%` }} />
              <b className={`pdf-op-val ${dentro ? 'dentro' : ''}`} style={{ left: `${w}%` }}>{n1(f.acum)}</b>
              {/* el óptimo se une al extremo de la barra con una guía, así la fila se lee de corrido */}
              {f.optimo != null && w > 0 && pct(f.optimo) > w && (
                <s className="pdf-op-guia" style={{ left: `${w}%`, width: `${pct(f.optimo) - w}%` }} />
              )}
              {f.optimo != null && <u className="pdf-op-tick" style={{ left: `${pct(f.optimo)}%` }} />}
            </span>
            <span />
          </div>
        );
      })}
      <div className="pdf-op-fila pdf-op-eje">
        <span />
        <span className="pdf-op-pista">
          {marcas.map(v => (
            <em key={v} style={{ left: `${pct(v)}%` }}>{v}</em>
          ))}
        </span>
        <span />
      </div>
    </div>
  );
}

export default function InformePDF({ desde, hasta, equipo, data, trio }) {
  const r = data?.resumen;
  const personasAfectadas = (() => {
    const m = new Map();
    for (const p of (data?.historial || [])) {
      if (p.fuera_servicio) continue;   // fuera de servicio no es una detención con gente parada
      // la línea cuenta una vez; un equipo sin línea (túnel) cuenta con su propia dotación
      const clave = p.linea_id ? 'l' + p.linea_id : 'm' + p.maquina_id;
      m.set(clave, Math.max(m.get(clave) || 0, Number(p.personas) || 0));
    }
    return Math.round([...m.values()].reduce((a, b) => a + b, 0));
  })();
  const porCausa = (data?.porCausa || []).slice(0, 10);
  const porEquipo = data?.porEquipo || [];
  const porLinea = data?.porLinea || [];
  const porTurno = data?.porTurno || [];
  const dias = data?.porDia || [];
  const historial = data?.historial || [];
  const operadores = data?.operadores || [];
  const porMes = data?.porMes || [];
  const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const mesLargo = (ym) => `${MES[Number(String(ym).slice(5, 7)) - 1] || ''} ${String(ym).slice(0, 4)}`;
  const maxOper = Math.max(1, ...operadores.map(o => o.acum || 0));

  const peorEquipo = [...porEquipo].sort((a, b) => (b.paradas - a.paradas) || (b.minutos - a.minutos))[0] || null;
  const peorLinea = [...porLinea].sort((a, b) => b.minutos - a.minutos)[0] || null;
  const paradasDeTrio = (n) => porEquipo.find(e => new RegExp(`trio\\s*${n}\\b`, 'i').test(e.nombre)) || null;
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
          <div><b>{r ? fmtMin(r.minutos) : '—'}</b><span>hora de detención</span></div>
          <div><b>{r?.paradas ?? '—'}</b><span>cantidad de eventos</span></div>
          <div>
            <b>{r ? hh(r.hh ?? r.minutos / 60 * 15) : '—'}</b>
            <span>H.H. perdidas{porMes.length === 1 ? ` · ${mesLargo(porMes[0].mes)}` : ''}</span>
          </div>
          <div><b>{personasAfectadas || '—'}</b><span>personas afectadas</span></div>
          <div><b>{r ? fmtMin(r.peor) : '—'}</b><span>parada más larga</span></div>
          {r?.equipos_fuera > 0 && (
            <div><b>{r.equipos_fuera}</b><span>fuera de servicio · {fmtMin(r.minutos_fuera)}</span></div>
          )}
          {r?.generales > 0 && (
            <div><b>{r.generales}</b><span>detenciones generales · {fmtMin(r.minutos_generales)} · {hh(r.hh_generales)}</span></div>
          )}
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
        {porMes.length > 1 && (
          <p className="pdf-nota">
            <b>H.H. por mes:</b>{' '}
            {porMes.map(m => `${mesLargo(m.mes)} ${hh(m.hh)} · ${m.paradas} ${m.paradas === 1 ? 'evento' : 'eventos'}`).join('  ·  ')}
          </p>
        )}
      </section>

      {/* rendimiento de las despieladoras */}
      <section className="pdf-seccion">
        <h2>
          Rendimiento de las despieladoras
          <span className="pdf-h2-dato">
            meta {meta}%
            {trio?.total ? ` · acumulado ${n1(trio.total.rend)} · ${trio.total.n} muestras` : ''}
          </span>
        </h2>
        {trio?.ok ? (
          <>
            <Barras
              filas={[...(trio.maquinas || []).map(m => ({ etiqueta: `Trío ${m.maquina}`, valor: m.rend || 0, texto: n1(m.rend), marca: m.optimo, meta })),
                      ...(trio.total ? [{ etiqueta: 'Total', valor: trio.total.rend || 0, texto: n1(trio.total.rend), marca: trio.total.optimo, meta, clase: 'total' }] : [])]}
              max={Math.max(meta + 8, ...(trio.maquinas || []).map(m => m.rend || 0))} />
            <p className="pdf-nota">La línea roja punteada es la meta de {meta}%; la marca verde, el óptimo de cada máquina.</p>
            <table className="pdf-tabla">
              <thead>
                <tr>
                  <th>Equipo</th><th>Muestras</th><th>Día</th><th>Acumulado</th><th>Óptimo</th>
                  <th>Brecha día</th><th>Restos piel</th><th>Cola</th>
                </tr>
              </thead>
              <tbody>
                {[...(trio.maquinas || []), ...(trio.total ? [{ maquina: 'Total', ...trio.total }] : [])].map(f => (
                  <tr key={f.maquina}>
                    <td>{f.maquina === 'Total' ? <b>Total</b> : `Trío ${f.maquina}`}</td>
                    <td>{f.n}</td>
                    <td>{n1(f.dia)}</td>
                    <td><b>{n1(f.rend)}</b></td>
                    <td>{n1(f.optimo)}</td>
                    <td>{f.dia == null ? '—' : `${f.dia - meta >= 0 ? '+' : '−'}${n1(Math.abs(f.dia - meta)).replace('%', '')}`}</td>
                    <td>{n1(f.restos)}</td>
                    <td>{n1(f.cola)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="pdf-leyenda">
              <b>Cómo se calcula</b>
              <ul>
                <li><b>Rendimiento</b>: % de filete sin piel sobre el filete con piel del muestreo, ponderado por peso.</li>
                <li><b>Óptimo</b>: promedio del cuartil superior — el 25 % de las muestras con mejor rendimiento de esa
                  máquina en el período. Marca hasta dónde llega la máquina cuando sale bien.</li>
                <li><b>Brecha día</b>: puntos porcentuales entre el rendimiento del día y la meta de {meta}%.</li>
                <li><b>Restos de piel</b>: % de filetes que quedan con piel (la piel que no se retiró en el despielado).</li>
                <li><b>Cola</b>: % de colas divididas que salen de las Trío. Por eso el filete llega dividido en dos al túnel IQF.</li>
              </ul>
            </div>
          </>
        ) : <p className="pdf-nota">Sin datos de despieladoras en el rango.</p>}
      </section>

      {/* operatividad por operador (viene de UPM-UCO) */}
      {operadores.length > 0 && (
        <section className="pdf-seccion">
          <h2>
            Operatividad por operador
            <span className="pdf-h2-dato">rendimiento acumulado ÷ su óptimo · meta {meta}%</span>
          </h2>
          <table className="pdf-tabla">
            <thead>
              <tr>
                <th>Operador</th><th>Tríos que opera</th><th>Muestras</th><th>Día {ddmm(hasta)}</th>
                <th>Rend. acum.</th><th>Óptimo</th><th>Operatividad</th>
                <th>Brecha {meta}% (pp)</th><th>Brecha vs mejor (pp)</th>
              </tr>
            </thead>
            <tbody>
              {operadores.map((o, i) => (
                <tr key={o.codigo || o.operador} className={i === 0 ? 'pdf-top' : ''}>
                  <td><b>{nombreCorto(o.operador)}</b></td>
                  <td>{o.maquinas.map(n => `Trío ${n}`).join(', ')}</td>
                  <td>{o.n}</td>
                  <td>{n1(o.dia)}</td>
                  <td><b>{n1(o.acum)}</b></td>
                  <td>{n1(o.optimo)}</td>
                  <td>{n1(o.operatividad)}</td>
                  <td>{pp(o.brecha85)}</td>
                  <td>{pp(o.brechaMejor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <GraficoOperadores filas={operadores} meta={meta} />
          <p className="pdf-nota" style={{ marginTop: 4 }}>
            Barra: rendimiento acumulado del operador · marca verde: su óptimo (100 % de operatividad) · línea roja punteada: meta de {meta}%.
          </p>
          <div className="pdf-leyenda">
            <b>Cómo se lee</b>
            <ul>
              <li><b>Operatividad</b>: cuánto rinde el operador respecto de su propio óptimo (100 % = su mejor nivel);
                bajo 72,7 % queda fuera de límite.</li>
              <li><b>Óptimo</b>: promedio del 25 % de las muestras con mejor rendimiento de los equipos que opera.</li>
              <li><b>Brecha vs mejor</b>: puntos porcentuales contra el operador de mejor rendimiento acumulado del período.</li>
              {operadores.length > 1 && operadores[0].acum != null && operadores[operadores.length - 1].acum != null && (
                <li><b>Brecha de expertise</b>: {nombreCorto(operadores[0].operador)} rinde
                  {' '}{n1(operadores[0].acum - operadores[operadores.length - 1].acum).replace('%', '')} pp más que
                  {' '}{nombreCorto(operadores[operadores.length - 1].operador)} (acumulado).</li>
              )}
            </ul>
          </div>
        </section>
      )}

      {/* pareto */}
      <section className="pdf-seccion">
        <h2>Paradas por causa</h2>
        {porCausa.length ? (
          <>
            <Barras filas={porCausa.map(c => ({
              etiqueta: c.equipos ? `${c.causa} · ${c.equipos}` : c.causa, valor: c.minutos,
              texto: `${fmtMin(c.minutos)} · ${c.pct}%`, clase: 'causa'
            }))} max={maxCausa} />
            <table className="pdf-tabla">
              <thead><tr><th>Causa</th><th>Categoría</th><th>Paradas</th><th>Minutos</th><th>%</th><th>Acum.</th></tr></thead>
              <tbody>
                {porCausa.map(c => (
                  <tr key={c.causa}>
                    <td>{c.causa}{c.equipos ? ` · ${c.equipos}` : ''}</td><td>{c.categoria}</td><td>{c.paradas}</td>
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

      <p className="pdf-nota pie">
        Tablero de Planta · Registro y mejora operacional · generado desde el tablero de Chacabuco.
      </p>
    </div>
  );
}
