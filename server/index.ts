import express from 'express';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.ts';
import { apiRouter } from './api.ts';
import { seed } from './services.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 3791);
const HOST = process.env.HOST ?? '127.0.0.1';
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('DATABASE_URL is not set. Put it in .env (see .env.example); for a local database run scripts/devdb.sh start.');
  process.exit(1);
}

const db = await openDb(DATABASE_URL);
await seed(db);

const app = express();
app.disable('x-powered-by');
app.use('/api', apiRouter(db));

const dist = join(root, 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
}

const server = app.listen(PORT, HOST, () => console.log(`BOQ Generator API on http://${HOST}:${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    server.close(() => { void db.close().finally(() => process.exit(0)); });
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
