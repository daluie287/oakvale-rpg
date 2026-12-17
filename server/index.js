import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || path.join(root, 'data', 'oakvale.db');
if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });

let secret = process.env.SESSION_SECRET;
if (!secret) {
  secret = crypto.randomBytes(32).toString('hex');
  console.warn('[oakvale] SESSION_SECRET not set; using a random secret (sessions reset on restart).');
}
const tickMs = Number(process.env.PQ_TICK_MS) || 1800;
const distDir = path.join(root, 'dist');

const { server, close } = createServer({
  dbPath,
  secret,
  tickMs,
  distDir: fs.existsSync(distDir) ? distDir : undefined,
});

server.listen(port, '0.0.0.0', () => {
  console.log(`[oakvale] listening on http://0.0.0.0:${port} (db: ${dbPath}${fs.existsSync(distDir) ? ', serving dist/' : ''})`);
});

let stopping = false;
const shutdown = (sig) => {
  if (stopping) return;
  stopping = true;
  console.log(`[oakvale] ${sig} received, shutting down`);
  close().then(
    () => process.exit(0),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
