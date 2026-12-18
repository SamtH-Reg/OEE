import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import WizardLinea from './WizardLinea';
import Usuarios from './Usuarios';

const normalizar = (t) =>
  (t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const vacio = {
  linea: { codigo: '', nombre: '', descripcion: '', activa: true, especie_id: '', producto_id: '' , funciones: [] },
  maquina: { area_id: '', codigo: '', nombre: '', nombre_corto: '', criticidad: 2, activa: true, causas: [] },
  receta: {
    codigo: '', nombre: '', especie_id: '', producto_id: '', linea_id: '',
    toneladas_turno: '', rendimiento_pct: '', vigente_desde: '', vigente_hasta: '',
    activa: true, notas: '', etapas: []
  }
};

export default function Settings({ onClose, onTrama, onSaved, tabInicial, soloArchivados, onReactivar, esAdmin }) {
  const [tab, setTab] = useState(soloArchivados ? 'archivados' : (tabInicial || 'lineas'));
  const [data, setData] = useState(null);
  const procesoEnTurno = data?.turno?.proceso_id ? Number(data.turno.proceso_id) : null;
  const [form, setForm] = useState(null);      // {tipo, item, valores, error}
  const [error, setError] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [nuevo, setNuevo] = useState(null);    // {tipo:'especie'|'producto', codigo, nombre}
  const [wizard, setWizard] = useState(false);
  const [demo, setDemo] = useState(null);
  const [confirmando, setConfirmando] = useState(false);
  const [borrando, setBorrando] = useState(false);
  const [nuevaFalla, setNuevaFalla] = useState(null);
  const [causaEdit, setCausaEdit] = useState(null);
  const [areasEdit, setAreasEdit] = useState(null);
  const [borrar, setBorrar] = useState(null);
  const [borrarLinea, setBorrarLinea] = useState(null);
  const [buscaEquipo, setBuscaEquipo] = useState('');   // buscador de la pestaña Equipos
  const [copiar, setCopiar] = useState(null);
  const [copiarMaq, setCopiarMaq] = useState(null);
  const [aviso, setAviso] = useState(null);
  const [pegado, setPegado] = useState('');      // listado de funciones pegado (nombre + personas)
  const [previa, setPrevia] = useState(null);    // lo que se va a cargar del listado

  async function cargar() {
    try {
      setData(await api.settings());
      setDemo(await api.demo());
      setError(null);
    } catch (e) {
      setError('No se pudieron cargar los ajustes: ' + e.message);
    }
  }

  useEffect(() => { cargar(); }, []);

  // Auto-foco SOLO al abrir el formulario. Con [form] como dependencia el efecto
  // se re-ejecutaba en cada tecla y devolvía el cursor al primer campo.
  useEffect(() => {
    if (!form) return;
    const t = setTimeout(() => document.getElementById('form-first')?.focus(), 30);
    return () => clearTimeout(t);
  }, [form?.tipo, form?.item?.id]);

  function abrir(tipo, item) {
    const base = item
      ? {
          ...item,
          causas: tipo === 'maquina'
            ? (data.maquina_causas || []).filter(x => x.maquina_id === item.id).map(x => x.codigo_causa_id)
            : [],
          vigente_desde: item.vigente_desde ? String(item.vigente_desde).slice(0, 10) : '',
          vigente_hasta: item.vigente_hasta ? String(item.vigente_hasta).slice(0, 10) : '',
          etapas: (data.etapas || [])
            .filter(e => e.receta_id === item.id)
            .map(e => ({ key: 'e' + e.id, tipo: e.tipo, maquina_id: e.maquina_id,
                         linea_id: e.linea_id, paralelo: e.paralelo })),
          funciones: tipo === 'linea'
            ? (data.funciones || []).filter(f => f.linea_id === item.id)
                .map(f => ({ nombre: f.nombre, personas: f.personas }))
            : []
        }
      : JSON.parse(JSON.stringify(vacio[tipo]));
    setForm({ tipo, item: item || null, valores: base, error: null });
  }

  const set = (campo, valor) =>
    setForm(prev => ({ ...prev, valores: { ...prev.valores, [campo]: valor } }));

  // ---- funciones de la línea (puesto + personas) ----
  const funcionesForm = () => form?.valores?.funciones || [];
  function setFunciones(lista) {
    setForm(prev => ({ ...prev, valores: { ...prev.valores, funciones: lista } }));
  }
  const agregarFuncion = () => setFunciones([...funcionesForm(), { nombre: '', personas: 0 }]);
  const quitarFuncion = (i) => setFunciones(funcionesForm().filter((_, k) => k !== i));
  const setFuncion = (i, campo, valor) =>
    setFunciones(funcionesForm().map((f, k) => (k === i ? { ...f, [campo]: valor } : f)));

  // Listado pegado: una función por línea, con las personas al lado separadas por
  // tabulación, punto y coma o coma. Primero se muestra lo que se va a cargar.
  function leerListado(texto) {
    return String(texto || '').split(/\r?\n/)
      .map(t => t.trim()).filter(Boolean)
      .map(t => {
        const m = t.match(/^(.*?)[\s;,\t]+(\d{1,3})\s*$/) || t.match(/^(.*)$/);
        return { nombre: (m[1] || '').trim().slice(0, 60), personas: Number(m[2]) || 0 };
      })
      .filter(f => f.nombre && !/^func/i.test(f.nombre));
  }

  async function guardar() {
    const { tipo, item, valores } = form;
    setGuardando(true);
    try {
      let r;
      if (tipo === 'linea') {
        r = item ? await api.editarLinea(item.id, valores) : await api.crearLinea(valores);
        // las funciones (puesto + personas) se guardan aparte, después de la línea
        const lineaId = item ? item.id : r.id;
        await api.guardarFunciones(lineaId, (valores.funciones || [])
          .filter(f => String(f.nombre || '').trim())
          .map(f => ({ nombre: String(f.nombre).trim(), personas: Number(f.personas) || 0 })));
      } else if (tipo === 'maquina') {
        // Si cambió el nombre y no tocó el nombre corto, se sincroniza: el corto
        // es el que se ve en la tarjeta de la trama, si no parece que no se guardó.
        const v = { ...valores };
        if (item && (v.nombre_corto ?? '') === (item.nombre_corto ?? '')
            && v.nombre !== item.nombre) {
          v.nombre_corto = String(v.nombre || '').slice(0, 40);
        }
        r = item ? await api.editarMaquina(item.id, v) : await api.crearMaquina(v);
      } else {
        r = item ? await api.editarReceta(item.id, valores) : await api.crearReceta(valores);
        const recetaId = item ? item.id : r.id;
        await api.guardarEtapas(recetaId, (valores.etapas || []).map((e, i) => ({
          orden: i + 1, tipo: e.tipo,
          maquina_id: e.tipo === 'maquina' ? e.maquina_id : null,
          linea_id: e.tipo === 'linea' ? e.linea_id : null,
          paralelo: !!e.paralelo
        })));
      }
      setForm(null);
      await cargar();
      onSaved && onSaved();
      return r;
    } catch (e) {
      setForm(prev => ({ ...prev, error: e.message }));
    } finally {
      setGuardando(false);
    }
  }

  function abrirAreas() {
    setAreasEdit(data.areas.map(a => ({ ...a })));
  }

  function setArea(i, campo, valor) {
    setAreasEdit(prev => prev.map((a, k) => (k === i ? { ...a, [campo]: valor } : a)));
  }

  async function guardarArea(i) {
    const a = areasEdit[i];
    if (!a.nombre.trim()) return;
    try {
      if (a.id) await api.editarArea(a.id, { nombre: a.nombre, orden: a.orden });
      else await api.crearArea({ nombre: a.nombre, orden: a.orden });
      const fresca = await api.settings();
      data.areas = fresca.areas;
      data.maquinas = fresca.maquinas;
      setAreasEdit(fresca.areas.map(x => ({ ...x })));
      await cargar();
      onSaved && onSaved();
    } catch (e) {
      setError(e.message);
    }
  }

  function abrirCopiar(l) {
    setCopiar({
      linea: l,
      nombre: `${l.nombre} · copia`,
      sufijo: ' (copia)',
      duplicar: true,
      recetas: true,
      guardando: false
    });
  }

  async function copiarLinea() {
    setCopiar(prev => ({ ...prev, guardando: true }));
    try {
      const r = await api.copiarLinea(copiar.linea.id, {
        nombre: copiar.nombre,
        sufijo: copiar.sufijo,
        duplicar_equipos: copiar.duplicar,
        copiar_recetas: copiar.recetas
      });
      setCopiar(null);
      setAviso(`Línea copiada: ${r.nombre} · ${r.maquinas} equipos${r.recetas ? ` y ${r.recetas} receta(s)` : ''}.`);
      await cargar();
      onSaved && onSaved();
    } catch (e) {
      setCopiar(prev => ({ ...prev, guardando: false, error: e.message }));
    }
  }

  function abrirCopiarMaquina(m) {
    setCopiarMaq({
      maquina: m,
      nombre: `${m.nombre} (copia)`,
      nombre_corto: `${m.nombre_corto} (copia)`,
      area_id: m.area_id,
      fallas: true,
      guardando: false
    });
  }

  async function copiarEquipo() {
    setCopiarMaq(prev => ({ ...prev, guardando: true }));
    try {
      const r = await api.copiarMaquina(copiarMaq.maquina.id, {
        nombre: copiarMaq.nombre,
        nombre_corto: copiarMaq.nombre_corto,
        area_id: Number(copiarMaq.area_id),
        copiar_fallas: copiarMaq.fallas
      });
      setCopiarMaq(null);
      setAviso(`Equipo copiado: ${r.nombre} (${r.codigo}).`);
      await cargar();
      onSaved && onSaved();
    } catch (e) {
      setCopiarMaq(prev => ({ ...prev, guardando: false, error: e.message }));
    }
  }

  async function eliminarLinea() {
    try {
      await api.eliminarLinea(borrarLinea.linea_id || borrarLinea.id);
      setBorrarLinea(null);
      await cargar();
      onSaved && onSaved();
      setAviso('Línea eliminada. Las paradas históricas se conservan.');
    } catch (e) {
      setError(e.message);
    }
  }

  async function eliminarEquipo() {
    try {
      await api.eliminarMaquina(borrar.id);
      setBorrar(null);
      await cargar();
      onSaved && onSaved();
    } catch (e) {
      setError(e.message);
      setBorrar(null);
    }
  }

  async function desactivarEnLugar() {
    try {
      await api.editarMaquina(borrar.id, { activa: false });
      setBorrar(null);
      await cargar();
      onSaved && onSaved();
    } catch (e) {
      setError(e.message);
    }
  }

  function agregarEtapa() {
    set('etapas', [...(form.valores.etapas || []), { key: 'n' + Date.now(), tipo: 'linea', linea_id: null, maquina_id: null, paralelo: false }]);
  }
  function setEtapa(i, campo, valor) {
    const lista = [...(form.valores.etapas || [])];
    lista[i] = { ...lista[i], [campo]: valor };
    if (campo === 'tipo') { lista[i].linea_id = null; lista[i].maquina_id = null; }
    set('etapas', lista);
  }
  function moverEtapa(i, dir) {
    const lista = [...(form.valores.etapas || [])];
    const j = i + dir;
    if (j < 0 || j >= lista.length) return;
    [lista[i], lista[j]] = [lista[j], lista[i]];
    set('etapas', lista);
  }
  function quitarEtapa(i) {
    set('etapas', (form.valores.etapas || []).filter((_, k) => k !== i));
  }

  function toggleCausa(id) {
    const actuales = form.valores.causas || [];
    set('causas', actuales.includes(id) ? actuales.filter(x => x !== id) : [...actuales, id]);
  }

  async function crearFalla() {
    if (!nuevaFalla || !nuevaFalla.descripcion.trim()) return;
    try {
      const c = await api.crearCausa({
        categoria_id: nuevaFalla.categoria_id,
        descripcion: nuevaFalla.descripcion,
        aplicar_a: nuevaFalla.todas && familia.equipos.length
          ? familia.equipos.map(m => m.id)
          : undefined
      });
      await cargar();
      set('causas', [...(form.valores.causas || []), c.id]);
      setNuevaFalla(null);
    } catch (e) {
      setForm(prev => ({ ...prev, error: e.message }));
    }
  }

  async function borrarDemo() {
    setBorrando(true);
    try {
      await api.eliminarDemo();
      setConfirmando(false);
      await cargar();
      onSaved && onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBorrando(false);
    }
  }

  async function crearCatalogo() {
    if (!nuevo || !nuevo.codigo || !nuevo.nombre) return;
    try {
      const creado = nuevo.tipo === 'especie'
        ? await api.crearEspecie({ nombre: nuevo.nombre })
        : await api.crearProducto({ nombre: nuevo.nombre });
      await cargar();
      setNuevo(null);
      if (form && (form.tipo === 'receta' || form.tipo === 'linea')) {
        set(nuevo.tipo === 'especie' ? 'especie_id' : 'producto_id', creado.id);
      }
    } catch (e) {
      setForm(prev => (prev ? { ...prev, error: e.message } : prev));
    }
  }

  // Familia: equipos con el mismo nombre base (TRIO FDS 1..4 -> "TRIO FDS")
  const familia = useMemo(() => {
    if (!data || !form || form.tipo !== 'maquina' || !form.item) return { base: '', equipos: [] };
    const base = form.item.nombre.replace(/\s+\d+$/, '').trim();
    if (!base || base === form.item.nombre) return { base, equipos: [] };
    const equipos = data.maquinas.filter(
      m => m.nombre.replace(/\s+\d+$/, '').trim().toLowerCase() === base.toLowerCase());
    return { base, equipos: equipos.length > 1 ? equipos : [] };
  }, [form, data]);

  const maquinasDeLinea = useMemo(() => {
    if (!data || !form || form.tipo !== 'receta' || !form.valores.linea_id) return [];
    return (data.trama || [])
      .filter(t => t.linea_id === Number(form.valores.linea_id))
      .sort((a, b) => a.posicion - b.posicion)
      .map(t => {
        const m = data.maquinas.find(x => x.id === t.maquina_id);
        const actual = (form.valores.distribucion || []).find(d => d.maquina_id === t.maquina_id);
        return { ...t, maquina: m, porcentaje: actual ? actual.porcentaje : 100, incluida: Boolean(actual) };
      });
  }, [data, form]);

  function toggleMaquinaReceta(maquinaId, incluida) {
    const dist = [...(form.valores.distribucion || [])];
    if (incluida) {
      if (!dist.some(d => d.maquina_id === maquinaId)) dist.push({ maquina_id: maquinaId, porcentaje: 100 });
    } else {
      const i = dist.findIndex(d => d.maquina_id === maquinaId);
      if (i >= 0) dist.splice(i, 1);
    }
    set('distribucion', dist);
  }

  function setPorcentaje(maquinaId, valor) {
    const dist = [...(form.valores.distribucion || [])];
    const i = dist.findIndex(d => d.maquina_id === maquinaId);
    const pct = Math.max(1, Math.min(100, Number(valor) || 0));
    if (i >= 0) dist[i] = { ...dist[i], porcentaje: pct };
    else dist.push({ maquina_id: maquinaId, porcentaje: pct });
    set('distribucion', dist);
  }

  if (!data) {
    return (
      <div className="settings">
        <div className="set-head">
          <h2>Ajustes</h2>
          <button className="x" onClick={onClose}>✕</button>
        </div>
        <div className="set-body"><p>{error || 'Cargando…'}</p></div>
      </div>
    );
  }

  return (
    <div className="settings">
      <div className="set-head">
        <div className="set-title">
          <h2>{soloArchivados ? 'Archivados' : 'Ajustes de planta'}</h2>
          <span>{soloArchivados ? 'Líneas y procesos que se cerraron' : 'Catálogos, procesos y usuarios de la planta'}</span>
        </div>
        <button className="x" onClick={onClose} aria-label="Cerrar">✕</button>
        <div className="tabs">
          {!soloArchivados && (<>

          <button className={tab === 'lineas' ? 'on' : ''} onClick={() => setTab('lineas')}>Líneas</button>
          <button className={tab === 'equipos' ? 'on' : ''} onClick={() => setTab('equipos')}>Equipos</button>
          <button className={tab === 'recetas' ? 'on' : ''} onClick={() => setTab('recetas')}>Recetas</button>
          <button className={tab === 'archivados' ? 'on' : ''} onClick={() => setTab('archivados')}>Archivados</button>
          <button className={tab === 'fallas' ? 'on' : ''} onClick={() => setTab('fallas')}>Fallas</button>
          <button className={tab === 'usuarios' ? 'on' : ''} onClick={() => setTab('usuarios')}>Usuarios</button>
          <button className={tab === 'datos' ? 'on' : ''} onClick={() => setTab('datos')}>Datos</button>
          </>)}
        </div>
      </div>

      <div className="set-body">
        {error && <div className="aviso error">{error}</div>}
        {aviso && <div className="aviso">{aviso}</div>}

        {/* -------- líneas -------- */}
        {tab === 'lineas' && (
          <>
            <div className="set-bar">
              <span className="set-count">{data.lineas.length} líneas</span>
              <button className="btn-add" onClick={() => setWizard(true)}>＋ Armar línea</button>
            </div>
            <p className="set-hint">
              «Armar línea» crea la línea, sus equipos y la receta en un solo recorrido de 3 pasos.
            </p>
            <div className="set-list">
              {data.lineas.map(l => {
                const n = data.trama.filter(t => t.linea_id === l.id).length;
                const fs = (data.funciones || []).filter(f => f.linea_id === l.id);
                const gente = fs.reduce((a, f) => a + (Number(f.personas) || 0), 0);
                return (
                  <div className={`set-row ${l.activa ? '' : 'off'}`} key={l.id}>
                    <div className="grow">
                      <b>{l.nombre}</b>
                      <small>
                        {[l.especie, l.producto].filter(Boolean).join(' · ') || 'sin especie/producto'}
                        {' · '}{n} equipos
                        {fs.length ? ` · ${fs.length} funciones · ${gente} personas` : ''}
                        {l.activa ? '' : ' · inactiva'}
                      </small>
                    </div>
                    <button className="btn-ghost" onClick={() => onTrama(l)}>Trama</button>
                    <button className="btn-ghost" onClick={() => abrir('linea', l)}>Editar</button>
                    <button className="btn-ghost" onClick={() => abrirCopiar(l)}>Copiar</button>
                    <button className="btn-ghost danger" onClick={() => setBorrarLinea(l)}>Eliminar</button>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* -------- equipos -------- */}
        {tab === 'equipos' && (
          <>
            <div className="set-bar">
              <span className="set-count">{data.maquinas.length} equipos en {data.areas.length} áreas</span>
              <input className="set-busca" placeholder="Buscar equipo…" value={buscaEquipo}
                     aria-label="Buscar equipo"
                     onChange={e => setBuscaEquipo(e.target.value)} />
              {buscaEquipo && (
                <button className="btn-ghost" onClick={() => setBuscaEquipo('')}>Limpiar</button>
              )}
              <button className="btn-ghost" onClick={abrirAreas}>Áreas</button>
              <button className="btn-add" onClick={() => abrir('maquina')}>＋ Nuevo equipo</button>
            </div>
            {(() => {
              const q = normalizar(buscaEquipo);
              const filtradas = q
                ? data.maquinas.filter(m => normalizar(`${m.nombre} ${m.nombre_corto}`).includes(q))
                : data.maquinas;
              if (q) {
                return (
                  <>
                    <p className="set-hint">
                      {filtradas.length} de {data.maquinas.length} equipos coinciden con «{buscaEquipo}».
                    </p>
                    {filtradas.length === 0 && (
                      <div className="set-empty">Ningún equipo con ese nombre.</div>
                    )}
                    <div className="set-list">
                      {filtradas.map(m => {
                        const area = data.areas.find(a => a.id === m.area_id);
                        return (
                          <div className={`set-row ${m.activa ? '' : 'off'}`} key={m.id}>
                            <div className="grow">
                              <b>{m.nombre}</b>
                              <small>
                                {area ? `${area.nombre} · ` : ''}{m.nombre_corto} · criticidad {m.criticidad}
                                {m.activa ? '' : ' · inactiva'}
                              </small>
                            </div>
                            <button className="btn-ghost" onClick={() => abrir('maquina', m)}>Editar</button>
                            <button className="btn-ghost" onClick={() => abrirCopiarMaquina(m)}>Copiar</button>
                            <button className="btn-ghost danger"
                                    onClick={() => setBorrar({ ...m, paradas: m.paradas || 0 })}>Eliminar</button>
                          </div>
                        );
                      })}
                    </div>
                  </>
                );
              }
              return data.areas.map(a => {
                const ms = data.maquinas.filter(m => m.area_id === a.id);
                if (!ms.length) return null;
                return (
                  <div key={a.id} className="set-group">
                    <div className="group-h">{a.nombre} <em>{ms.length}</em></div>
                    <div className="set-list">
                      {ms.map(m => (
                        <div className={`set-row ${m.activa ? '' : 'off'}`} key={m.id}>
                          <div className="grow">
                            <b>{m.nombre}</b>
                            <small>{m.nombre_corto} · criticidad {m.criticidad}{m.activa ? '' : ' · inactiva'}</small>
                          </div>
                          <button className="btn-ghost" onClick={() => abrir('maquina', m)}>Editar</button>
                          <button className="btn-ghost" onClick={() => abrirCopiarMaquina(m)}>Copiar</button>
                          <button className="btn-ghost danger"
                                  onClick={() => setBorrar({ ...m, paradas: m.paradas || 0 })}>Eliminar</button>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              });
            })()}
          </>
        )}

        {/* -------- recetas -------- */}
        {tab === 'recetas' && (
          <>
            <div className="set-bar">
              <span className="set-count">
                {data.recetas.filter(r => !r.archivada).length} recetas
                {data.recetas.some(r => r.archivada) && (
                  <button className="an-link" style={{ marginLeft: 12 }}
                          onClick={() => setTab('archivados')}>
                    {data.recetas.filter(r => r.archivada).length} archivados
                  </button>
                )}
              </span>
              <button className="btn-add" onClick={() => abrir('receta')}>＋ Nueva receta</button>
            </div>
            <div className="set-list">
              {data.recetas.filter(r => !r.archivada).map(r => (
                <div className={`set-row ${r.activa ? '' : 'off'} ${procesoEnTurno === Number(r.id) ? 'en-turno' : ''}`} key={r.id}>
                  <span className="badge sm">{r.codigo}</span>
                  <div className="grow">
                    <b>{r.nombre}</b>
                    <small>
                      {[r.especie, r.producto].filter(Boolean).join(' · ') || 'sin especie/producto'}
                      {' · '}{r.linea_codigo || 'sin línea'}
                      {r.toneladas_turno ? ` · ${Number(r.toneladas_turno)} t/turno` : ''}
                      {` · ${r.maquinas} máq.`}
                      {r.activa ? '' : ' · inactiva'}
                      {procesoEnTurno === Number(r.id) ? ' · EN EL TURNO' : ''}
                    </small>
                  </div>
                  <button className="btn-ghost" onClick={() => abrir('receta', r)}>Editar</button>
                  <button className={`btn-ghost ${procesoEnTurno === Number(r.id) ? 'bloqueado' : ''}`}
                          title={procesoEnTurno === Number(r.id)
                            ? 'Está trabajando: se cierra desde el tablero de la línea (＋ → Archivar)'
                            : 'Sacarlo del selector del turno'}
                          onClick={async () => {
                            if (procesoEnTurno === Number(r.id)) {
                              setError(`${r.nombre} está trabajando en el turno: cerralo desde el tablero de la línea (＋ → Archivar).`);
                              return;
                            }
                            try {
                              await api.archivarReceta(r.id, true);
                              await cargar();
                              onSaved && onSaved();
                            } catch (e) { setError(e.message); }
                          }}>
                    Archivar
                  </button>
                </div>
              ))}
            </div>
            <p className="set-hint">
              La receta define especie, producto, línea, toneladas planificadas y cómo se reparte el
              flujo entre las máquinas de esa línea.
            </p>
          </>
        )}

        {/* -------- archivados -------- */}
        {tab === 'archivados' && (
          <>
            <div className="set-bar">
              <span className="set-count">
                {(data.lineas_archivadas || []).length} línea
                {(data.lineas_archivadas || []).length === 1 ? '' : 's'} archivada
                {(data.lineas_archivadas || []).length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="set-list">
              {(data.lineas_archivadas || []).map(a => (
                <div className="set-row arch" key={`la${a.id}`}>
                  <span className="arch-tag">ARCHIVADA</span>
                  <div className="grow">
                    <b>{a.linea}</b>
                    <small>
                      {new Date(a.archivada_en).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })}
                      {' a las '}
                      {new Date(a.archivada_en).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}
                      {a.proceso ? ` · ${a.proceso}` : ''}
                    </small>
                  </div>
                  <button className="btn-go small"
                          onClick={async () => {
                            try {
                              await api.reactivarLinea(a.id);
                              await cargar();
                              onReactivar && onReactivar(a.linea_id);
                            } catch (e) { setError(e.message); }
                          }}>
                    Reactivar
                  </button>
                  {esAdmin && (
                    <button className="btn-ghost peligro"
                            title="Borra este registro del archivo (queda la línea)"
                            onClick={async () => {
                              try {
                                await api.borrarArchivo(a.id);
                                await cargar();
                              } catch (e) { setError(e.message); }
                            }}>
                      Eliminar
                    </button>
                  )}
                </div>
              ))}
              {!(data.lineas_archivadas || []).length && (
                <p className="set-hint">
                  Ninguna línea archivada. Cuando archivás una línea desde su tablero aparece acá
                  para volver a activarla con su mismo armado.
                </p>
              )}
            </div>

            <div className="set-bar" style={{ marginTop: 18 }}>
              <span className="set-count">
                {data.recetas.filter(r => r.archivada).length} proceso
                {data.recetas.filter(r => r.archivada).length === 1 ? '' : 's'} archivado
                {data.recetas.filter(r => r.archivada).length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="set-list">
              {data.recetas.filter(r => r.archivada).map(r => (
                <div className="set-row arch" key={r.id}>
                  <span className="arch-tag">ARCHIVADO</span>
                  <span className="badge sm">{r.codigo}</span>
                  <div className="grow">
                    <b>{r.nombre}</b>
                    <small>
                      {r.etapas ? `${r.etapas} ${r.etapas === 1 ? 'línea' : 'líneas'}` : 'sin etapas'}
                      {r.archivada_en
                        ? ` · archivado el ${new Date(r.archivada_en).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })} a las ${new Date(r.archivada_en).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                    </small>
                  </div>
                  <button className="btn-ghost"
                          onClick={async () => {
                            try {
                              await api.archivarReceta(r.id, false);
                              await cargar();
                              onSaved && onSaved();
                            } catch (e) { setError(e.message); }
                          }}>
                    Restaurar
                  </button>
                </div>
              ))}
              {!data.recetas.some(r => r.archivada) && (
                <p className="set-hint">
                  No hay procesos archivados. Los armados que archivás desde la pestaña Recetas aparecen
                  acá para revisarlos o restaurarlos.
                </p>
              )}
            </div>
            <p className="set-hint">
              No salen en el selector del turno. Las líneas que sacás del tablero siguen en «Cambiar líneas del turno».
            </p>
          </>
        )}

        {/* -------- catálogo de fallas -------- */}
        {tab === 'fallas' && (
          <>
            <div className="set-bar">
              <span className="set-count">{data.causas.length} fallas en el catálogo</span>
            </div>
            <p className="set-hint">
              «Aguas abajo» detiene lo que sigue en el flujo. «Aguas arriba» también detiene lo que
              alimenta a ese bloque (por ejemplo una limpieza por acumulación). «Ambas» detiene la rama completa.
            </p>

            {data.categorias.map(cat => {
              const lista = data.causas.filter(c => c.categoria_id === cat.id);
              if (!lista.length) return null;
              return (
                <div className="set-group" key={cat.id}>
                  <div className="group-h">{cat.nombre} <em>{lista.length}</em></div>
                  <div className="set-list">
                    {lista.map(c => (
                      <div className="set-row" key={c.id}>
                        <div className="grow">
                          <b>{c.descripcion}</b>
                          <small>{c.es_planificada ? 'planificada' : 'no planificada'}</small>
                        </div>
                        <select className="dir-sel" value={c.direccion || 'abajo'}
                                onChange={async e => {
                                  await api.editarCausa(c.id, { direccion: e.target.value });
                                  await cargar();
                                }}>
                          <option value="abajo">↓ aguas abajo</option>
                          <option value="arriba">↑ aguas arriba</option>
                          <option value="ambas">↕ ambas</option>
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </>
        )}

        {/* -------- datos de demostración -------- */}
        {tab === 'usuarios' && <Usuarios />}

        {tab === 'datos' && demo && (
          <div className="demo-card">
            <h3>Datos de demostración</h3>
            <p>
              Son los datos de ejemplo cargados para probar el tablero:
              <b> {demo.maquinas} equipos</b>, <b>{demo.lineas} líneas</b>,
              <b> {demo.recetas} recetas</b> y <b>{demo.paradas} paradas</b>.
            </p>
            <p className="set-hint">
              Se conservan las áreas, las especies y los productos, y todo lo que hayas creado vos.
              No se puede deshacer.
            </p>

            {!confirmando ? (
              <button className="btn-danger"
                      disabled={demo.maquinas + demo.lineas + demo.recetas + demo.paradas === 0}
                      onClick={() => setConfirmando(true)}>
                {demo.maquinas + demo.lineas + demo.recetas + demo.paradas === 0
                  ? 'No quedan datos de demostración'
                  : 'Eliminar datos de demostración'}
              </button>
            ) : (
              <div className="confirm">
                <b>
                  ¿Eliminar {demo.maquinas} equipos, {demo.lineas} líneas, {demo.recetas} recetas
                  y {demo.paradas} paradas?
                </b>
                <span>La planta queda vacía para que cargues tus líneas reales.</span>
                <div className="confirm-actions">
                  <button className="ghost" onClick={() => setConfirmando(false)}>Cancelar</button>
                  <button className="btn-danger" onClick={borrarDemo} disabled={borrando}>
                    {borrando ? 'Eliminando…' : 'Sí, eliminar'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* -------- formularios -------- */}
      {wizard && (
        <WizardLinea
          data={data}
          onClose={() => setWizard(false)}
          onSaved={async () => { await cargar(); onSaved && onSaved(); }}
        />
      )}

      {form && (
        <div className="form-layer">
          <div className="form-card"
               onKeyDown={(e) => {
                 if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
                   e.preventDefault();
                   guardar();
                 }
               }}>
            <div className="form-head">
              <h3>
                {form.tipo === 'linea' ? 'Línea' : form.tipo === 'maquina' ? 'Equipo' : 'Receta'}
                {form.item ? ' · editar' : ' · nueva'}
              </h3>
              <button className="x" onClick={() => setForm(null)}>✕</button>
            </div>

            <div className="form-grid">
              {form.tipo === 'linea' && (
                <>
                  <label className="wide">Nombre<input id="form-first" value={form.valores.nombre}
                    onChange={e => set('nombre', e.target.value)} placeholder="Línea 4 · Jibia" /></label>
                  <label>Especie
                    <div className="inline">
                      <select value={form.valores.especie_id || ''}
                        onChange={e => set('especie_id', e.target.value ? Number(e.target.value) : null)}>
                        <option value="">—</option>
                        {data.especies.map(e => <option key={e.id} value={e.id}>{e.nombre}</option>)}
                      </select>
                      <button type="button" className="mini"
                              onClick={() => setNuevo({ tipo: 'especie', nombre: '' })}>＋</button>
                    </div>
                  </label>
                  <label>Producto
                    <div className="inline">
                      <select value={form.valores.producto_id || ''}
                        onChange={e => set('producto_id', e.target.value ? Number(e.target.value) : null)}>
                        <option value="">—</option>
                        {data.productos.map(pr => <option key={pr.id} value={pr.id}>{pr.nombre}</option>)}
                      </select>
                      <button type="button" className="mini"
                              onClick={() => setNuevo({ tipo: 'producto', nombre: '' })}>＋</button>
                    </div>
                  </label>
                  <label className="wide">Descripción<input value={form.valores.descripcion || ''}
                    onChange={e => set('descripcion', e.target.value)} placeholder="Recepción → cocido → empaque" /></label>
                  <label className="check"><input type="checkbox" checked={!!form.valores.activa}
                    onChange={e => set('activa', e.target.checked)} /> Activa</label>

                  <div className="wide funciones-form">
                    <div className="fallas-h">
                      Funciones de la línea y personas
                      <em>es lo que aparece detrás de la cabecera cuando la línea se detiene</em>
                    </div>

                    {funcionesForm().map((f, i) => (
                      <div className="funcion-row" key={i}>
                        <input value={f.nombre} placeholder="abastecimiento, fileteo, recorte…"
                          onChange={e => setFuncion(i, 'nombre', e.target.value)} />
                        <input type="number" min="0" max="999" value={f.personas}
                          onChange={e => setFuncion(i, 'personas', e.target.value)} />
                        <button type="button" className="mini" title="Quitar esta función"
                          onClick={() => quitarFuncion(i)}>✕</button>
                      </div>
                    ))}

                    {!funcionesForm().length && (
                      <p className="set-hint">Sin funciones cargadas: la cabecera de la línea no muestra el bloque.</p>
                    )}

                    <div className="funciones-pie">
                      <b>{funcionesForm().reduce((a, f) => a + (Number(f.personas) || 0), 0)} personas</b>
                      <button type="button" className="mini" onClick={agregarFuncion}>＋ agregar función</button>
                    </div>

                    <details className="funciones-pegar">
                      <summary>Pegar un listado</summary>
                      <textarea rows={4} value={pegado} onChange={e => { setPegado(e.target.value); setPrevia(null); }}
                        placeholder={'ABASTECIMIENTO\t11\nFILETEO\t11\nRECORTE\t11'} />
                      <div className="funciones-pegar-pie">
                        <button type="button" className="mini"
                          onClick={() => setPrevia(leerListado(pegado))}>Ver lo que se carga</button>
                        {previa && (
                          <button type="button" className="mini"
                            onClick={() => { setFunciones(previa); setPrevia(null); setPegado(''); }}>
                            Cargar {previa.length}
                          </button>
                        )}
                      </div>
                      {previa && (
                        <div className="funciones-previa">
                          {previa.map((f, i) => (
                            <span key={i}>{f.nombre} · <b>{f.personas}</b></span>
                          ))}
                        </div>
                      )}
                    </details>
                  </div>
                </>
              )}

              {form.tipo === 'maquina' && (
                <>
                  <label>Área<select id="form-first" value={form.valores.area_id}
                    onChange={e => set('area_id', Number(e.target.value))}>
                    <option value="">Elegir…</option>
                    {data.areas.map(a => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                  </select></label>
                  <label>Nombre<input value={form.valores.nombre}
                    onChange={e => set('nombre', e.target.value)} placeholder="Cinta Transportadora 3" /></label>
                  <label>Nombre corto <span className="opt">el de la tarjeta</span>
                    <input value={form.valores.nombre_corto || ''}
                      onChange={e => set('nombre_corto', e.target.value)} placeholder="Cinta 3" /></label>
                  <label>Criticidad<select value={form.valores.criticidad}
                    onChange={e => set('criticidad', Number(e.target.value))}>
                    <option value={1}>1 · alta</option><option value={2}>2 · media</option><option value={3}>3 · baja</option>
                  </select></label>

                  <label className="check"><input type="checkbox" checked={!!form.valores.activa}
                    onChange={e => set('activa', e.target.checked)} /> Activa</label>

                  <div className="wide fallas">
                    <div className="fallas-h">
                      Fallas posibles de este equipo
                      <em>opcional · si no marcás ninguna, el operador ve todo el catálogo</em>
                    </div>
                    <div className="asignadas">
                      <div className="asignadas-h">
                        Asignadas a este equipo: {(form.valores.causas || []).length}
                        <em>lo que ve el operador al detenerla</em>
                      </div>
                      {(form.valores.causas || []).length === 0 && (
                        <p className="set-hint">Todavía no marcaste ninguna: el operador verá el catálogo completo.</p>
                      )}
                      {(form.valores.causas || []).map(id => {
                        const c = data.causas.find(x => x.id === id);
                        if (!c) return null;
                        return (
                          <div className="asignada-row" key={id}>
                            <span>{c.descripcion}</span>
                            <button type="button" className="mini" title="Editar esta falla"
                                    onClick={() => setCausaEdit({ ...c })}>✎</button>
                            <button type="button" className="mini" title="Quitarla de este equipo"
                                    onClick={() => toggleCausa(id)}>✕</button>
                          </div>
                        );
                      })}
                    </div>

                    {data.categorias.map(cat => {
                      const propias = form.valores.causas || [];
                      const causas = data.causas
                        .filter(c => c.categoria_id === cat.id && c.activo)
                        .sort((a, b) => (propias.includes(b.id) - propias.includes(a.id)) ||
                                        a.descripcion.localeCompare(b.descripcion));
                      if (!causas.length) return null;
                      return (
                        <div className="fallas-grupo" key={cat.id}>
                          <div className="fallas-cat">{cat.nombre}</div>
                          <div className="fallas-items">
                            {causas.map(c => {
                              const on = (form.valores.causas || []).includes(c.id);
                              return (
                                <label key={c.id} className={`falla ${on ? 'on' : ''}`}>
                                  <input type="checkbox" checked={on} onChange={() => toggleCausa(c.id)} />
                                  {c.descripcion}
                                  {c.es_planificada && <em>plan.</em>}
                                </label>
                              );
                            })}
                            <button type="button" className="falla-add"
                                    onClick={() => setNuevaFalla({
                                      categoria_id: cat.id, descripcion: '',
                                      todas: familia.equipos.length > 0
                                    })}>
                              ＋ Nueva
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {form.tipo === 'receta' && (
                <>
                  <label>Nombre<input id="form-first" value={form.valores.nombre}
                    onChange={e => set('nombre', e.target.value)} placeholder="Jibia aleta · L4" /></label>

                  <label>Especie
                    <div className="inline">
                      <select value={form.valores.especie_id || ''}
                        onChange={e => set('especie_id', e.target.value ? Number(e.target.value) : null)}>
                        <option value="">—</option>
                        {data.especies.map(e => <option key={e.id} value={e.id}>{e.nombre}</option>)}
                      </select>
                      <button className="mini" onClick={() => setNuevo({ tipo: 'especie', codigo: '', nombre: '' })}>＋</button>
                    </div>
                  </label>
                  <label>Producto
                    <div className="inline">
                      <select value={form.valores.producto_id || ''}
                        onChange={e => set('producto_id', e.target.value ? Number(e.target.value) : null)}>
                        <option value="">—</option>
                        {data.productos.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                      </select>
                      <button className="mini" onClick={() => setNuevo({ tipo: 'producto', codigo: '', nombre: '' })}>＋</button>
                    </div>
                  </label>

                  <label>Línea principal <span className="opt">opcional · el proceso se arma abajo</span>
                    <select value={form.valores.linea_id || ''}
                      onChange={e => set('linea_id', e.target.value ? Number(e.target.value) : null)}>
                      <option value="">—</option>
                      {data.lineas.map(l => <option key={l.id} value={l.id}>{l.codigo} · {l.nombre}</option>)}
                    </select>
                  </label>
                  <label>Toneladas / turno<input type="number" step="0.1" value={form.valores.toneladas_turno || ''}
                    onChange={e => set('toneladas_turno', e.target.value)} /></label>
                  <label>Rendimiento %<input type="number" step="0.1" value={form.valores.rendimiento_pct || ''}
                    onChange={e => set('rendimiento_pct', e.target.value)} /></label>
                  <label>Vigente desde<input type="date" value={form.valores.vigente_desde || ''}
                    onChange={e => set('vigente_desde', e.target.value)} /></label>
                  <label>Vigente hasta<input type="date" value={form.valores.vigente_hasta || ''}
                    onChange={e => set('vigente_hasta', e.target.value)} /></label>
                  <label className="check"><input type="checkbox" checked={!!form.valores.activa}
                    onChange={e => set('activa', e.target.checked)} /> Activa</label>
                  <label className="wide">Notas<input value={form.valores.notas || ''}
                    onChange={e => set('notas', e.target.value)} /></label>

                  <div className="wide etapas">
                    <div className="etapas-h">
                      Etapas del proceso
                      <em>en orden · una línea completa o una máquina suelta · «en paralelo» para etapas simultáneas</em>
                    </div>

                    {(form.valores.etapas || []).length === 0 && (
                      <p className="set-hint">Agregá la primera etapa: una línea entera o una máquina.</p>
                    )}

                    {(form.valores.etapas || []).map((e, i) => (
                      <div className="etapa-row" key={e.key || i}>
                        <span className="pos">{i + 1}</span>

                        <select className="tipo" value={e.tipo}
                                onChange={ev => setEtapa(i, 'tipo', ev.target.value)}>
                          <option value="linea">Línea</option>
                          <option value="maquina">Máquina</option>
                        </select>

                        <select className="destino"
                                value={e.tipo === 'linea' ? (e.linea_id || '') : (e.maquina_id || '')}
                                onChange={ev => setEtapa(i, e.tipo === 'linea' ? 'linea_id' : 'maquina_id',
                                                          ev.target.value ? Number(ev.target.value) : null)}>
                          <option value="">Elegir…</option>
                          {e.tipo === 'linea'
                            ? data.lineas.map(l => <option key={l.id} value={l.id}>{l.codigo} · {l.nombre}</option>)
                            : data.maquinas.map(m => <option key={m.id} value={m.id}>{m.nombre_corto} · {m.nombre}</option>)}
                        </select>

                        {i > 0 && (
                          <label className="paralelo">
                            <input type="checkbox" checked={!!e.paralelo}
                                   onChange={ev => setEtapa(i, 'paralelo', ev.target.checked)} />
                            en paralelo
                          </label>
                        )}

                        <div className="acciones">
                          <button onClick={() => moverEtapa(i, -1)} disabled={i === 0}>↑</button>
                          <button onClick={() => moverEtapa(i, 1)} disabled={i === form.valores.etapas.length - 1}>↓</button>
                          <button onClick={() => quitarEtapa(i)}>✕</button>
                        </div>
                      </div>
                    ))}

                    <button className="wz-add" onClick={agregarEtapa}>＋ Agregar etapa</button>
                  </div>
                </>
              )}
            </div>

            {form.error && <div className="form-error">{form.error}</div>}

            <div className="form-foot">
              <button className="ghost" onClick={() => setForm(null)}>Cancelar</button>
              <button className="btn-go small" onClick={guardar} disabled={guardando}>
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>

      {causaEdit && (
        <div className="form-layer">
          <div className="form-card mini-card">
            <div className="form-head">
              <h3>Editar falla</h3>
              <button className="x" onClick={() => setCausaEdit(null)}>✕</button>
            </div>
            <p className="set-hint">
              El cambio vale para todos los equipos que usan esta falla y para el historial nuevo.
            </p>
            <div className="form-grid">
              <label className="wide">Descripción
                <input autoFocus value={causaEdit.descripcion}
                       onChange={e => setCausaEdit({ ...causaEdit, descripcion: e.target.value })} />
              </label>
              <label>Propaga
                <select value={causaEdit.direccion || 'abajo'}
                        onChange={e => setCausaEdit({ ...causaEdit, direccion: e.target.value })}>
                  <option value="abajo">↓ aguas abajo</option>
                  <option value="arriba">↑ aguas arriba</option>
                  <option value="ambas">↕ ambas</option>
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={!!causaEdit.es_planificada}
                       onChange={e => setCausaEdit({ ...causaEdit, es_planificada: e.target.checked })} />
                Planificada
              </label>
            </div>
            <div className="form-foot">
              <button className="ghost" onClick={() => setCausaEdit(null)}>Cancelar</button>
              <button className="btn-danger" onClick={async () => {
                const r = await api.eliminarCausa(causaEdit.id);
                setCausaEdit(null);
                await cargar();
                onSaved && onSaved();
                setAviso(r.desactivada
                  ? 'La falla tiene paradas registradas: se desactivó en vez de borrarse.'
                  : 'Falla eliminada del catálogo.');
              }}>Eliminar</button>
              <button className="btn-go small" onClick={async () => {
                await api.editarCausa(causaEdit.id, {
                  descripcion: causaEdit.descripcion,
                  direccion: causaEdit.direccion,
                  es_planificada: !!causaEdit.es_planificada
                });
                setCausaEdit(null);
                await cargar();
                onSaved && onSaved();
              }}>Guardar</button>
            </div>
          </div>
        </div>
      )}

      {nuevaFalla && (
            <div className="form-card mini-card">
              <div className="form-head">
                <h3>Nueva falla</h3>
                <button className="x" onClick={() => setNuevaFalla(null)}>✕</button>
              </div>
              <div className="form-grid">
                <label>Categoría
                  <select value={nuevaFalla.categoria_id}
                          onChange={e => setNuevaFalla({ ...nuevaFalla, categoria_id: Number(e.target.value) })}>
                    {data.categorias.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                  </select>
                </label>
                <label>Descripción
                  <input autoFocus value={nuevaFalla.descripcion}
                         onChange={e => setNuevaFalla({ ...nuevaFalla, descripcion: e.target.value })}
                         placeholder="Cinta trabada" />
                </label>
              </div>

              {familia.equipos.length > 0 && (
                <label className="wz-check" style={{ marginTop: 12 }}>
                  <input type="checkbox" checked={!!nuevaFalla.todas}
                         onChange={e => setNuevaFalla({ ...nuevaFalla, todas: e.target.checked })} />
                  Aplicar también a los {familia.equipos.length} equipos «{familia.base}»
                  <span style={{ color: 'var(--dim)', fontWeight: 400, fontSize: 12.5 }}>
                    ({familia.equipos.map(m => m.nombre_corto).join(', ')})
                  </span>
                </label>
              )}
              <div className="form-foot">
                <button className="ghost" onClick={() => setNuevaFalla(null)}>Cancelar</button>
                <button className="btn-go small" onClick={crearFalla}>Crear y asignar</button>
              </div>
            </div>
          )}

          {nuevo && (
            <div className="form-card mini-card">
              <div className="form-head">
                <h3>{nuevo.tipo === 'especie' ? 'Nueva especie' : 'Nuevo producto'}</h3>
                <button className="x" onClick={() => setNuevo(null)}>✕</button>
              </div>
              <div className="form-grid">
                <label className="wide">Nombre
                  <input autoFocus value={nuevo.nombre}
                         onChange={e => setNuevo({ ...nuevo, nombre: e.target.value })}
                         placeholder="Reineta" />
                </label>
              </div>
              <div className="form-foot">
                <button className="ghost" onClick={() => setNuevo(null)}>Cancelar</button>
                <button className="btn-go small" onClick={crearCatalogo}>Crear</button>
              </div>
            </div>
          )}
        </div>
      )}

      {copiarMaq && (
        <div className="form-layer">
          <div className="form-card mini-card">
            <div className="form-head">
              <h3>Copiar equipo</h3>
              <button className="x" onClick={() => setCopiarMaq(null)}>✕</button>
            </div>
            <div className="form-grid">
              <label className="wide">Nombre
                <input autoFocus value={copiarMaq.nombre}
                       onChange={e => setCopiarMaq({ ...copiarMaq, nombre: e.target.value })} />
              </label>
              <label>Nombre corto
                <input value={copiarMaq.nombre_corto}
                       onChange={e => setCopiarMaq({ ...copiarMaq, nombre_corto: e.target.value })} />
              </label>
              <label>Área
                <select value={copiarMaq.area_id}
                        onChange={e => setCopiarMaq({ ...copiarMaq, area_id: Number(e.target.value) })}>
                  {data.areas.map(a => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                </select>
              </label>
            </div>

            <label className="wz-check" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={copiarMaq.fallas}
                     onChange={e => setCopiarMaq({ ...copiarMaq, fallas: e.target.checked })} />
              Copiar sus fallas posibles
            </label>

            {copiarMaq.error && <div className="form-error">{copiarMaq.error}</div>}

            <div className="form-foot">
              <button className="ghost" onClick={() => setCopiarMaq(null)}>Cancelar</button>
              <button className="btn-go small" onClick={copiarEquipo}
                      disabled={copiarMaq.guardando || !copiarMaq.nombre.trim()}>
                {copiarMaq.guardando ? 'Copiando…' : 'Copiar equipo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {copiar && (
        <div className="form-layer">
          <div className="form-card mini-card">
            <div className="form-head">
              <h3>Copiar línea</h3>
              <button className="x" onClick={() => setCopiar(null)}>✕</button>
            </div>

            <pre className="copy-preview">
              {copiar.linea.nombre}
              {'\n'}└ trama: {data.trama.filter(t => t.linea_id === copiar.linea.id).length} equipos en el mismo orden
              {'\n'}└ cuello: {data.trama.find(t => t.linea_id === copiar.linea.id && t.detiene_linea)?.maquina_id
                ? (data.maquinas.find(m => m.id === data.trama.find(t => t.linea_id === copiar.linea.id && t.detiene_linea).maquina_id)?.nombre_corto || '—')
                : 'sin cuello marcado'}
            </pre>

            <div className="form-grid">
              <label className="wide">Nombre de la copia
                <input autoFocus value={copiar.nombre}
                       onChange={e => setCopiar({ ...copiar, nombre: e.target.value })} />
              </label>
            </div>

            <label className="wz-check" style={{ marginTop: 10 }}>
              <input type="checkbox" checked={copiar.duplicar}
                     onChange={e => setCopiar({ ...copiar, duplicar: e.target.checked })} />
              Crear equipos nuevos (no comparte las máquinas con la original)
            </label>

            {copiar.duplicar && (
              <label className="wz-field" style={{ marginTop: 10 }}>
                <span className="lbl">Sufijo para los equipos nuevos</span>
                <input value={copiar.sufijo}
                       onChange={e => setCopiar({ ...copiar, sufijo: e.target.value })} />
              </label>
            )}

            <label className="wz-check" style={{ marginTop: 10 }}>
              <input type="checkbox" checked={copiar.recetas}
                     onChange={e => setCopiar({ ...copiar, recetas: e.target.checked })} />
              Copiar también las recetas de la línea
            </label>

            <p className="set-hint">
              {copiar.duplicar
                ? `Los equipos se crean como «nombre${copiar.sufijo}» y después podés renombrarlos en Equipos.`
                : 'La copia usará los mismos equipos que la línea original.'}
            </p>

            {copiar.error && <div className="form-error">{copiar.error}</div>}

            <div className="form-foot">
              <button className="ghost" onClick={() => setCopiar(null)}>Cancelar</button>
              <button className="btn-go small" onClick={copiarLinea}
                      disabled={copiar.guardando || !copiar.nombre.trim()}>
                {copiar.guardando ? 'Copiando…' : 'Copiar línea'}
              </button>
            </div>
          </div>
        </div>
      )}

      {borrarLinea && (
        <div className="form-layer">
          <div className="form-card mini-card">
            <div className="form-head">
              <h3>Eliminar línea</h3>
              <button className="x" onClick={() => setBorrarLinea(null)}>✕</button>
            </div>
            <p className="set-hint">
              ¿Eliminar <b>{borrarLinea.nombre}</b>?<br /><br />
              Se borran su trama y sus conexiones. <b>Los equipos no se eliminan</b> y las paradas
              históricas se conservan, pero dejan de figurar en esa línea.
            </p>
            <div className="form-foot">
              <button className="ghost" onClick={() => setBorrarLinea(null)}>Cancelar</button>
              <button className="btn-danger" onClick={eliminarLinea}>Sí, eliminar</button>
            </div>
          </div>
        </div>
      )}

      {borrar && (
        <div className="form-layer">
          <div className="form-card mini-card">
            <div className="form-head">
              <h3>{borrar.paradas > 0 ? 'No se puede eliminar' : 'Eliminar equipo'}</h3>
              <button className="x" onClick={() => setBorrar(null)}>✕</button>
            </div>
            {borrar.paradas > 0 ? (
              <p className="set-hint">
                <b>{borrar.nombre}</b> tiene <b>{borrar.paradas} parada(s)</b> registradas. Si se elimina,
                se pierde ese historial y los indicadores dejan de cuadrar.
                <br /><br />
                Conviene <b>desactivarlo</b>: deja de aparecer en el tablero y conserva todas sus paradas.
              </p>
            ) : (
              <p className="set-hint">
                ¿Eliminar <b>{borrar.nombre}</b>?<br /><br />
                Se quita de su línea y de las recetas. Esta acción no se puede deshacer.
              </p>
            )}
            <div className="form-foot">
              <button className="ghost" onClick={() => setBorrar(null)}>Cancelar</button>
              {borrar.paradas > 0
                ? <button className="btn-danger" onClick={desactivarEnLugar}>Desactivar equipo</button>
                : <button className="btn-danger" onClick={eliminarEquipo}>Sí, eliminar</button>}
            </div>
          </div>
        </div>
      )}

          {areasEdit && (
        <div className="form-layer">
          <div className="form-card">
            <div className="form-head">
              <h3>Áreas de la planta</h3>
              <button className="x" onClick={() => setAreasEdit(null)}>✕</button>
            </div>

            <div className="areas-list">
              {areasEdit.map((a, i) => (
                <div className="area-row" key={a.id || 'nueva' + i}>
                  <input value={a.nombre} placeholder="Nombre del área"
                         onChange={e => setArea(i, 'nombre', e.target.value)} />
                  <input className="ord" type="number" min="0" value={a.orden ?? 0}
                         onChange={e => setArea(i, 'orden', Number(e.target.value))} />
                  <button className="btn-ghost" onClick={() => guardarArea(i)} disabled={!a.nombre.trim()}>
                    {a.id ? 'Guardar' : 'Crear'}
                  </button>
                </div>
              ))}
            </div>

            <button className="wz-add" style={{ marginTop: 12 }}
                    onClick={() => setAreasEdit([...areasEdit, { nombre: '', orden: (areasEdit.at(-1)?.orden ?? 0) + 1 }])}>
              ＋ Nueva área
            </button>
            <p className="set-hint">
              El número es el orden en que aparecen las áreas en el tablero. Un área con equipos no se puede
              borrar: primero mové sus equipos a otra.
            </p>
          </div>
        </div>
      )}

    </div>
  );
}
