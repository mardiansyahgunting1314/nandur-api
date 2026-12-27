// `npm run seed`: mengisi data contoh. `--reset`: hapus dulu folder data lokal aplikasi ini (hanya PGlite).
import { rmSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { diskStorage } from '../lib/storage.js';
import { fail } from '../start.js';
import { DEMO_EMAIL, DEMO_PASSWORD, isSeeded, seedDatabase } from './index.js';

async function main() {
  const config = loadConfig();
  if (config.env === 'production') throw new Error('Data contoh tidak boleh diisi di produksi.');
  const reset = process.argv.includes('--reset');

  if (reset) {
    if (config.databaseUrl) {
      throw new Error('--reset hanya untuk basis data lokal PGlite. Untuk Postgres, kosongkan basis datanya sendiri.');
    }
    // Hanya folder data milik aplikasi ini: harus berada di dalam folder proyek dan bukan folder proyek itu sendiri.
    const root = process.cwd();
    const dataDir = path.resolve(root, path.dirname(config.uploadDir));
    if (!dataDir.startsWith(root + path.sep)) {
      throw new Error(`Menolak menghapus ${dataDir}: berada di luar folder proyek.`);
    }
    rmSync(dataDir, { recursive: true, force: true });
    console.info(`Folder data lokal dihapus: ${dataDir}`);
  }

  const handle = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir });
  try {
    if (await isSeeded(handle.db)) {
      console.info('Basis data sudah berisi data. Tidak ada yang diubah. Pakai `npm run demo:reset` untuk mengulang dari awal.');
      return;
    }
    const started = Date.now();
    const n = await seedDatabase({ db: handle.db, config, storage: diskStorage(config.uploadDir) });
    console.info(
      `Data contoh siap dalam ${((Date.now() - started) / 1000).toFixed(1)} detik: ${n.users} pengguna, ${n.trees} pohon, ${n.ledger} catatan dana.`,
    );
    console.info(`Akun demo: ${DEMO_EMAIL} / ${DEMO_PASSWORD} (akun contoh lain memakai sandi yang sama).`);
  } finally {
    await handle.close();
  }
}

main().catch(fail);
