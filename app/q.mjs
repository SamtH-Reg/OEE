// Consulta rápida:  node q.mjs "select ..."
// Usa el DATABASE_URL de app/.env (mismo criterio que levantar.cjs).
import pg from 'pg';
import { readFileSync } from 'node:fs';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const url = (env.match(/^DATABASE_URL\s*=\s*(.+)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, '');
if (!url) { console.error('falta DATABASE_URL en app/.env'); process.exit(1); }

const pool = new pg.Pool({ connectionString: url, ssl: urtls(url), max: 2, connectionTimeoutMillis: 8000 });
function urtls(u) { return u.includes('neon.tech') ? { rejectUnauthorized: false } : undefined; }

try {
  const r = await pool.query(process.argv[2]);
  console.log(JSON.stringify(r.rows, null, 1));
} catch (e) {
  console.error('ERROR', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
