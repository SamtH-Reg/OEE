import { useMemo, useRef, useState } from 'react';
import { api } from './api.js';

// Trae el armado del día desde la asistencia.
// Se pega el listado (Ctrl+V) o se abre el CSV/TXT: se leen las líneas y las
// personas de cada una, se muestran las coincidencias y recién ahí se carga.

const norm = (t) => String(t ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().trim();

// Palabras de función/puesto que se reconocen en el listado (para la gente por función).
const FUNCIONES = [
  ['ABASTECIMIENTO', /ABASTEC/],
  ['FILETEO', /FILET/],
  ['RECORTE', /RECORT/],
  ['EMPAQUE', /EMPAQU/],
  ['ORDEN FILETE', /ORDEN/],
  ['PICADO', /PICAD/],
  ['ENVASADO', /ENVASAD/],
  ['PROCESO', /PROCESO/]
];

// La letra de línea que declara el nombre de la línea en el sistema ("LÍNEA A · …").
function letraDeSistema(nombre) {
  const m = /LINEA\s*[-_ ]?\s*([A-Z0-9]{1,2})\b/.exec(norm(nombre));
  return m ? m[1] : null;
}

function separarFila(fila, sep) {
  if (sep) return fila.split(sep);
  if (fila.includes('\t')) return fila.split('\t');
  if (fila.includes(';')) return fila.split(';');
  return fila.split(',');
}

function funcionDe(texto) {
  const s = norm(texto);
  const f = FUNCIONES.find(([, re]) => re.test(s));
  return f ? f[0] : null;
}

export default function TraerArmado({ lineas = [], funciones = [], onClose, onCargar }) {
  const [texto, setTexto] = useState('');
  const [previa, setPrevia] = useState(null);
  const [error, setError] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const archivo = useRef(null);

  // letra (A, B, C…) -> línea del sistema
  const porLetra = useMemo(() => {
    const m = new Map();
    for (const l of lineas) {
      const k = letraDeSistema(l.nombre);
      if (k && !m.has(k)) m.set(k, l);
    }
    return m;
  }, [lineas]);

  function leer(txt) {
    const crudo = String(txt || '').replace(/\r/g, '');
    const filas = crudo.split('\n').map(f => f.trim()).filter(Boolean);
    if (!filas.length) return null;

    // separador: el que más aparezca en las primeras 30 filas
    const muestra = filas.slice(0, 30).join('\n');
    const tabs = (muestra.match(/\t/g) || []).length;
    const puntoYComa = (muestra.match(/;/g) || []).length;
    const sep = tabs >= puntoYComa && tabs > 0 ? '\t' : (puntoYComa > 0 ? ';' : null);

    const letras = new Set(porLetra.keys());
    const acumulado = new Map();   // letra -> { personas, funciones: Map }
    let leidas = 0;
    let sinLinea = 0;

    for (const fila of filas) {
      const celdas = separarFila(fila, sep).map(c => String(c).replace(/^"|"$/g, '').trim());
      if (!celdas.length) continue;
      // la línea: la primera celda que declare una letra conocida
      let letra = null;
      for (const c of celdas) {
        const s = norm(c);
        const m = /LINEA\s*[-_ ]?\s*([A-Z0-9]{1,2})\b/.exec(s);
        if (m && letras.has(m[1])) { letra = m[1]; break; }
        if (letras.has(s.replace(/[^A-Z0-9]/g, '')) && s.length <= 4) {
          letra = s.replace(/[^A-Z0-9]/g, ''); break;
        }
      }
      if (!letra) {
        // fila de encabezado o de otra cosa: no cuenta, salvo que parezca una persona
        if (/NOMBRE|FICHA|RUT|LINEA/.test(norm(fila))) continue;
        sinLinea += 1;
        continue;
      }
      leidas += 1;
      if (!acumulado.has(letra)) acumulado.set(letra, { personas: 0, funciones: new Map() });
      const a = acumulado.get(letra);
      a.personas += 1;
      const f = celdas.map(funcionDe).find(Boolean);
      if (f) a.funciones.set(f, (a.funciones.get(f) || 0) + 1);
    }

    if (!leidas) return { filas: [], leidas: 0, sinLinea, vacio: true };

    // reparte la gente entre las funciones que ya tenga la línea si el listado no las trae
    const repartir = (linea, personas) => {
      const propias = funciones.filter(f => f.linea_id === linea.linea_id);
      if (!propias.length) return null;
      const base = Math.floor(personas / propias.length);
      let resto = personas - base * propias.length;
      return propias.map(f => ({
        nombre: f.nombre,
        personas: base + (resto-- > 0 ? 1 : 0)
      }));
    };

    const resultado = [...acumulado.entries()].map(([letra, a]) => {
      const linea = porLetra.get(letra) || null;
      const detectadas = [...a.funciones.entries()].map(([nombre, personas]) => ({ nombre, personas }));
      return {
        letra,
        linea_id: linea ? linea.linea_id : null,
        nombre: linea ? linea.nombre : `Línea ${letra}`,
        personas: a.personas,
        funciones: detectadas.length ? detectadas : (linea ? repartir(linea, a.personas) : null),
        enSistema: !!linea
      };
    }).sort((x, y) => x.letra.localeCompare(y.letra));

    return { filas: resultado, leidas, sinLinea, vacio: false };
  }

  function ver() {
    setError(null);
    const r = leer(texto);
    if (!r) return setError('Pegá la asistencia primero.');
    if (r.vacio) return setError('No encontré ninguna línea en el listado. Tiene que venir la columna de línea (A, B, C…).');
    setPrevia(r);
  }

  function abrirArchivo(e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const lector = new FileReader();
    lector.onload = () => { setTexto(String(lector.result || '')); setPrevia(null); setError(null); };
    lector.onerror = () => setError('No pude leer el archivo.');
    lector.readAsText(f);
  }

  async function cargar() {
    if (!previa) return;
    const validas = previa.filas.filter(f => f.linea_id);
    if (!validas.length) return setError('Ninguna de las líneas del listado existe en el tablero.');
    setGuardando(true);
    setError(null);
    try {
      await api.cargarArmado(validas.map(f => ({
        linea_id: f.linea_id,
        personas: f.personas,
        funciones: f.funciones || null
      })));
      await onCargar(validas.map(f => f.linea_id));
    } catch (e) {
      setError(e.message);
    } finally {
      setGuardando(false);
    }
  }

  const total = previa ? previa.filas.reduce((a, f) => a + f.personas, 0) : 0;

  return (
    <div className="confirma-capa" onClick={onClose}>
      <div className="armado-sheet" onClick={e => e.stopPropagation()}>
        <div className="armado-head">
          <div>
            <h3>Armado del día desde la asistencia</h3>
            <p>
              Pegá el listado de la asistencia (Ctrl+V) o abrí el archivo. Se leen la línea y
              las personas de cada una; después confirmás.
            </p>
          </div>
          <button className="x" onClick={onClose}>✕</button>
        </div>

        {!previa && (
          <>
            <textarea
              className="armado-texto"
              value={texto}
              onChange={e => setTexto(e.target.value)}
              placeholder={'Ficha\tNombre\tLínea\tFunción\nM5133\t…\tA\tAbastecimiento\nM6308\t…\tA\tFileteo'}
              rows={9}
            />
            <div className="armado-acciones">
              <label className="armado-archivo">
                Abrir archivo
                <input ref={archivo} type="file" accept=".csv,.txt,.tsv" onChange={abrirArchivo} />
              </label>
              <button className="btn-go small" onClick={ver} disabled={!texto.trim()}>
                Ver coincidencias
              </button>
            </div>
          </>
        )}

        {previa && (
          <>
            <div className="armado-resumen">
              <b>{previa.leidas} personas leídas</b>
              <span>{previa.filas.length} líneas · {total} personas</span>
              {previa.sinLinea > 0 && <span className="dim">{previa.sinLinea} renglones sin línea</span>}
            </div>

            <div className="armado-tabla">
              <table className="an-tabla compacta">
                <thead>
                  <tr>
                    <th>Línea en la asistencia</th>
                    <th>Línea del tablero</th>
                    <th>Personas</th>
                    <th>Funciones</th>
                  </tr>
                </thead>
                <tbody>
                  {previa.filas.map(f => (
                    <tr key={f.letra} className={f.enSistema ? '' : 'an-dim'}>
                      <td><b>{f.letra}</b></td>
                      <td>{f.enSistema ? f.nombre : <em>no existe en el tablero</em>}</td>
                      <td>{f.personas}</td>
                      <td>
                        {(f.funciones || []).length
                          ? f.funciones.map(x => `${x.nombre} ${x.personas}`).join(' · ')
                          : <span className="dim">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="armado-acciones">
              <button className="ghost" onClick={() => setPrevia(null)}>Volver</button>
              <button className="btn-go small" onClick={cargar} disabled={guardando}>
                {guardando ? 'Cargando…' : 'Cargar armado'}
              </button>
            </div>
          </>
        )}

        {error && <div className="aviso error">{error}</div>}
      </div>
    </div>
  );
}
