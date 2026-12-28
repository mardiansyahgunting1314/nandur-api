import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db/client.js';
import { diskStorage } from './lib/storage.js';

/** Membuka basis data (migrasi otomatis), mengisi data contoh bila diminta dan masih kosong, lalu menyalakan server. */
export async function start(opts: { seedIfEmpty?: boolean } = {}) {
  const config = loadConfig();
  const handle = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir });
  const storage = diskStorage(config.uploadDir);

  if (opts.seedIfEmpty) {
    const { isSeeded, seedDatabase, syncCatalog, syncDemoLogin, DEMO_EMAIL, DEMO_PASSWORD } = await import('./seed/index.js');
    if (!(await isSeeded(handle.db))) {
      console.info('Basis data kosong, mengisi data contoh...');
      const n = await seedDatabase({ db: handle.db, config, storage });
      console.info(`Data contoh siap: ${n.users} pengguna, ${n.trees} pohon, ${n.ledger} catatan dana.`);
    } else if (config.demoMode) {
      await syncDemoLogin(handle.db, config);
      await syncCatalog(handle.db);
    }
    console.info(`Akun demo: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
  }

  const app = await buildApp({ db: handle.db, config, storage });
  const stop = async (signal: string) => {
    app.log.info(`${signal} diterima, server berhenti`);
    await app.close();
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    `NANDUR API siap. Basis data: ${handle.driver}. Dokumentasi: http://localhost:${config.port}/docs. ` +
      `Emulator Android: http://10.0.2.2:${config.port}/v1. Mode demo: ${config.demoMode ? 'nyala' : 'mati'}.`,
  );
}

export function fail(err: unknown): never {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
