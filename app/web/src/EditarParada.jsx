import { useEffect, useState } from 'react';
import { api } from './api';

const aInput = (iso) => {
  const d = new Date(iso);
  const dos = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}T${dos(d.getHours())}:${dos(d.getMinutes())}`;
};

// Corregir o eliminar una parada ya cargada (hora, causa, equipo)
export default function EditarParada({ parada, causas = [], onClose, onSaved }) {
  const [listaCausas, setListaCausas] = useState(causas);
  const [form, setForm] = useState(() => ({
    causa: parada.codigo_causa_id || '',
    desde: aInput(parada.hora_inicio),
    hasta: parada.hora_fin ? aInput(parada.hora_fin) : '',
    comentario: parada.comentarios_operador || ''
  }));
  const [error, setError] = useState(null);

  useEffect(() => {
    if (causas.length) { setListaCausas(causas); return; }
    api.catalogo().then(c => setListaCausas(c?.causas || [])).catch(() => {});
  }, []);
  const [guardando, setGuardando] = useState(false);

  async function guardar() {
    setGuardando(true); setError(null);
    try {
      await api.editarParada(parada.id, {
        hora_inicio: form.desde !== aInput(parada.hora_inicio) ? new Date(form.desde).toISOString() : parada.hora_inicio,
        hora_fin: !form.hasta
          ? null
          : (form.hasta !== aInput(parada.hora_fin) ? new Date(form.hasta).toISOString() : parada.hora_fin),
        codigo_causa_id: form.causa ? Number(form.causa) : null,
        comentario: form.comentario
      });
      onSaved && onSaved();
      onClose();
    } catch (e) { setError(e.message); }
    setGuardando(false);
  }

  async function eliminar() {
    setGuardando(true); setError(null);
    try {
      await api.anularParada(parada.id, 'cargada por error');
      onSaved && onSaved();
      onClose();
    } catch (e) { setError(e.message); }
    setGuardando(false);
  }

  return (
    <div className="confirma-capa" onClick={onClose}>
      <div className="confirma" onClick={e => e.stopPropagation()}>
        <h3>Corregir la parada · {parada.maquina}</h3>
        <p>Cambiá la hora o la causa. Si estaba mal cargada, eliminála: deja de contar en los informes.</p>
        <label className="an-campo">Causa
          <select value={form.causa} onChange={e => setForm({ ...form, causa: e.target.value })}>
            <option value="">Sin causa</option>
            {listaCausas.map(c => <option key={c.id} value={c.id}>{c.descripcion}</option>)}
          </select>
        </label>
        <label className="an-campo">Desde
          <input type="datetime-local" value={form.desde}
                 onChange={e => setForm({ ...form, desde: e.target.value })} />
        </label>
        <label className="an-campo">Hasta <em>(vacío = sigue parada)</em>
          <input type="datetime-local" value={form.hasta}
                 onChange={e => setForm({ ...form, hasta: e.target.value })} />
        </label>
        <label className="an-campo">Comentario <em>(opcional)</em>
          <input value={form.comentario} onChange={e => setForm({ ...form, comentario: e.target.value })} />
        </label>
        {error && <p className="err">{error}</p>}
        <div className="confirma-acciones">
          <button className="ghost" onClick={onClose}>Cancelar</button>
          <button className="ghost peligro" onClick={eliminar} disabled={guardando}>Eliminar</button>
          <button className="btn-go small" onClick={guardar} disabled={guardando}>Guardar</button>
        </div>
      </div>
    </div>
  );
}
