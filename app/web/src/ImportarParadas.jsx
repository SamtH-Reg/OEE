import { useEffect, useState } from 'react';
import { api } from './api';

const hoy = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const sinTildes = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const palabras = (t) => sinTildes(t).split(/[^a-z0-9]+/).filter(w => w.length > 3);
// elige la causa del catálogo que más palabras comparte con el texto
function mejorCausa(texto, causas) {
  const raiz = (w) => w.slice(0, 5);
  const dichas = new Set(palabras(texto).map(raiz));
  let mejor = null, puntos = 0;
  for (const c of causas) {
    const n = palabras(c.descripcion).filter(w => dichas.has(raiz(w))).length;
    if (n > puntos) { puntos = n; mejor = c; }
  }
  return puntos > 0 ? mejor : null;
}

const MESES = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12 };

// Lee las líneas del PDF (capa de texto) o del CSV/TXT que se pegue.
async function textoDeArchivo(file) {
  const nombre = (file.name || '').toLowerCase();
  if (nombre.endsWith('.pdf')) {
    const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const datos = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjs.getDocument({ data: datos }).promise;
    let out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const pagina = await doc.getPage(i);
      const contenido = await pagina.getTextContent();
      // se agrupa por renglón según la coordenada vertical
      const porY = new Map();
      for (const it of contenido.items) {
        const y = Math.round(it.transform[5]);
        if (!porY.has(y)) porY.set(y, []);
        porY.get(y).push({ x: it.transform[4], t: it.str });
      }
      const lineas = [...porY.entries()].sort((a, b) => b[0] - a[0])
        .map(([, its]) => its.sort((a, b) => a.x - b.x).map(i2 => i2.t).join(' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      out = out.concat(lineas);
    }
    return out.join('\n');
  }
  return await file.text();
}

// Interpreta renglones tipo "12-nov 10:00 TRIO 4 guías desalineadas 20 min"
function interpretar(texto, causas) {
  const filas = [];
  const lineas = String(texto).split(/\r?\n/);
  for (const linea of lineas) {
    const l = linea.trim();
    if (!l) continue;
    // fecha: 12-11 / 12/11 / 12-nov / 12 de noviembre
    let dia = null, mes = null;
    let m = /(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2,4}))?/.exec(l);
    if (m) { dia = Number(m[1]); mes = Number(m[2]); }
    if (!dia) {
      const m2 = /(\d{1,2})[\s./-]*(?:de\s*)?([a-záéíóú]{3,})/i.exec(l);
      if (m2 && MESES[m2[2].slice(0, 3).toLowerCase()]) { dia = Number(m2[1]); mes = MESES[m2[2].slice(0, 3).toLowerCase()]; }
    }
    // hora: 10:00 / 10.00 / 10 hrs
    const mh = /(\d{1,2})[:.](\d{2})/.exec(l.replace(/(\d{1,2})[-/.](\d{1,2})/, ''));
    const hora = mh ? `${String(Number(mh[1])).padStart(2, '0')}:${mh[2]}` : null;
    // equipo
    const me = /(trio|trío)\s*([1-4])/i.exec(l);
    const equipo = me ? Number(me[2]) : null;
    // minutos: "20 min" / "1 h 10" / "45m"
    let minutos = null;
    const mm = /(\d{1,3})\s*(?:min|m\b|mn)/i.exec(l);
    if (mm) minutos = Number(mm[1]);
    else {
      const mh2 = /(\d)\s*h(?:\s*(\d{1,2}))?/i.exec(l);
      if (mh2) minutos = Number(mh2[1]) * 60 + Number(mh2[2] || 0);
    }
    if (!dia || !mes) continue;
    {
      // causa: se limpia el renglón y se busca la causa del catálogo más parecida
      let resto = l
        .replace(/\d{1,2}[\s./-]*(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*/ig, ' ')
        .replace(/\d{1,2}[-/.]\d{1,2}([-/.]\d{2,4})?/g, ' ')
        .replace(/\d{1,2}[:.]\d{2}\s*(am|pm|hrs?)?/ig, ' ')
        .replace(/(trio|trío)\s*[1-4]/ig, ' ')
        .replace(/\d{1,3}\s*(min|mins|m\b|mn)\.?/ig, ' ')
        .replace(/^[^a-záéíóú]+|[^a-záéíóú]+$/ig, '')
        .replace(/\s+/g, ' ').trim();
      const causa = mejorCausa(resto, causas);
      filas.push({
        fecha: `${hoy().slice(0, 4)}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`,
        hora, equipo, minutos: minutos ?? 15,
        detalle: resto.slice(0, 60),
        causa_id: causa?.id || '', causa: causa?.descripcion || ''
      });
    }
  }
  // sólo los renglones que traen un equipo: los títulos del informe quedan afuera
  return filas.filter(f => f.equipo);
}

export default function ImportarParadas({ onClose, onSaved }) {
  const [maquinas, setMaquinas] = useState([]);
  const [causas, setCausas] = useState([]);
  const [texto, setTexto] = useState('');
  const [filas, setFilas] = useState([]);
  const [error, setError] = useState(null);
  const [leyendo, setLeyendo] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const equipos = maquinas.filter(m => /TRIO/i.test(m.nombre_corto || ''));

  useEffect(() => {
    api.catalogo().then(c => {
      setMaquinas(c?.maquinas || []);
      setCausas(c?.causas || []);
    }).catch(e => setError(e.message));
  }, []);

  async function leer(file) {
    setError(null); setLeyendo(true);
    try {
      const t = await textoDeArchivo(file);
      setTexto(t);
      setFilas(interpretar(t, causas));
      if (!t.trim()) setError('El PDF no trae texto (parece escaneado). Pegá el listado o cargá un CSV.');
    } catch (e) { setError('No se pudo leer el archivo: ' + e.message); }
    setLeyendo(false);
  }

  async function importar() {
    setGuardando(true); setError(null);
    try {
      const buenas = filas.filter(f => f.equipo && f.causa_id);
      // si el papel trae un Trío que no existe en equipos, se crea en el área de los Trío
      const areaTrio = equipos[0]?.area_id || maquinas[0]?.area_id;
      for (const f of buenas) {
        let maquina = equipos.find(m => Number(m.nombre_corto.replace(/\D+/g, '')) === f.equipo);
        if (!maquina && areaTrio) {
          const creada = await api.crearMaquina({
            area_id: areaTrio, nombre: `TRIO ${f.equipo}`, nombre_corto: `TRIO ${f.equipo}`
          });
          if (creada?.id) {
            maquina = { ...creada, area_id: areaTrio, nombre_corto: `TRIO ${f.equipo}` };
            setMaquinas(prev => [...prev, maquina]);
          }
        }
        if (!maquina) continue;
        await api.crearParada({
          maquina_id: maquina.id,
          codigo_causa_id: f.causa_id,
          hora_inicio: new Date(`${f.fecha}T${f.hora || '08:00'}:00`).toISOString(),
          hora_fin: new Date(new Date(`${f.fecha}T${f.hora || '08:00'}:00`).getTime() + f.minutos * 60000).toISOString(),
          comentario: 'Importado de PDF/CSV'
        });
      }
      onSaved && onSaved();
      onClose();
    } catch (e) { setError(e.message); }
    setGuardando(false);
  }

  const listas = filas.filter(f => f.equipo && f.causa_id);

  return (
    <div className="confirma-capa" onClick={onClose}>
      <div className="confirma an-importar" onClick={e => e.stopPropagation()}>
        <h3>Importar paradas</h3>
        <p>Subí el PDF del informe o el CSV/Excel exportado. Si es un escaneo sin texto, pegá el listado abajo.</p>

        <label className="an-campo">Archivo (PDF, CSV, TXT)
          <input type="file" accept=".pdf,.csv,.txt" onChange={e => e.target.files[0] && leer(e.target.files[0])} />
        </label>

        <label className="an-campo">…o pegá el listado
          <textarea rows="5" value={texto}
                    placeholder={'12-nov 10:00 TRIO 4 guía y cuchilla 20 min\n18-nov 15:46 TRIO 4 recalentamiento de plato 30 min'}
                    onChange={e => { setTexto(e.target.value); setFilas(interpretar(e.target.value, causas)); }} />
        </label>

        {leyendo && <p className="an-dim">Leyendo el archivo…</p>}
        {error && <p className="err">{error}</p>}

        {filas.length > 0 && (
          <>
            <p className="an-dim">
              {filas.length} renglones leídos · {listas.length} listos para cargar
              {filas.length > listas.length ? ' (los que no tienen equipo o causa quedan fuera)' : ''}
              {filas.some(f => f.equipo && !equipos.some(m => Number(m.nombre_corto.replace(/\D+/g, '')) === f.equipo))
                ? ' · los Tríos que faltan se crean en Equipos'
                : ''}
            </p>
            <div className="an-importar-lista">
              <table className="an-tabla compacta">
                <thead><tr><th>Fecha</th><th>Hora</th><th>Equipo</th><th>Causa</th><th>Min</th></tr></thead>
                <tbody>
                  {filas.map((f, i) => (
                    <tr key={i} className={f.equipo && f.causa_id ? '' : 'an-dim'}>
                      <td>{f.fecha}</td>
                      <td>{f.hora || '—'}</td>
                      <td>{f.equipo ? `Trío ${f.equipo}` : '—'}</td>
                      <td>
                        <select value={f.causa_id} title={f.detalle || ''}
                                onChange={e => {
                                  const id = e.target.value;
                                  setFilas(prev => prev.map((x, j) => j === i
                                    ? { ...x, causa_id: id, causa: causas.find(c => String(c.id) === id)?.descripcion || '' }
                                    : x));
                                }}>
                          <option value="">{f.detalle ? `¿${f.detalle}?` : 'elegí la causa'}</option>
                          {causas.map(c => <option key={c.id} value={c.id}>{c.descripcion}</option>)}
                        </select>
                      </td>
                      <td>{f.minutos}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div className="confirma-acciones">
          <button className="ghost" onClick={onClose}>Cancelar</button>
          <button className="btn-go small" onClick={importar} disabled={!listas.length || guardando}>
            Importar {listas.length || ''}
          </button>
        </div>
      </div>
    </div>
  );
}
