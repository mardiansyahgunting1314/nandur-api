// Menjalankan migrasi SQL di folder drizzle/ lalu keluar.
import { loadConfig } from '../config.js';
import { openDb } from './client.js';

const config = loadConfig();
const handle = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir });
console.info(`Migrasi selesai (${handle.driver}).`);
await handle.close();
