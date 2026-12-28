// Mengekspor data contoh awal untuk mode offline aplikasi mobile (nandur-mobile/assets/data/awal.json).
//   npx tsx scripts/ekspor-awal.ts <berkas.json> <folder-foto>
// Memakai PGlite di memori: data lokal yang sedang dipakai tidak dibaca dan tidak diubah.
// Kata sandi, nomor identitas, dan rekening tidak ikut diekspor.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/client.js';
import * as s from '../src/db/schema.js';
import { diskStorage } from '../src/lib/storage.js';
import { seedDatabase } from '../src/seed/index.js';

const [out, photoDir] = process.argv.slice(2);
if (!out || !photoDir) throw new Error('Pakai: npx tsx scripts/ekspor-awal.ts <berkas.json> <folder-foto>');
const tmp = mkdtempSync(path.join(tmpdir(), 'nandur-ekspor-'));
const handle = await openDb({ pgliteDir: null });
try {
  const storage = diskStorage(tmp);
  await seedDatabase({ db: handle.db, config: loadConfig(), storage });
  const { db } = handle;
  const users = (await db.select().from(s.users)).map((u) => ({
    id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, verificationStatus: u.verificationStatus,
    isDemo: u.isDemo, createdAt: u.createdAt,
  }));
  const uploads = (await db.select().from(s.uploads)).filter((u) => u.visibility === 'PUBLIC');
  mkdirSync(photoDir, { recursive: true });
  const { readFileSync } = await import('node:fs');
  const files = new Map<string, string>(); // isi sama -> satu berkas
  const photos = uploads.map((u) => {
    const data = readFileSync(path.join(tmp, u.storageKey));
    const key = data.toString('base64');
    let name = files.get(key);
    if (!name) {
      name = `foto-${files.size + 1}.png`;
      files.set(key, name);
      writeFileSync(path.join(photoDir, name), data);
    }
    return { id: u.id, ownerId: u.ownerId, visibility: u.visibility, asset: name };
  });
  const data = {
    dibuat: new Date(),
    users,
    uploads: photos,
    species: await db.select().from(s.species),
    careItems: await db.select().from(s.careItems),
    lands: (await db.select().from(s.lands)).map((l) => ({ ...l, documents: [] })),
    packages: await db.select().from(s.packages),
    investments: await db.select().from(s.investments),
    trees: await db.select().from(s.trees),
    reports: await db.select().from(s.reports),
    tasks: await db.select().from(s.tasks),
    harvests: await db.select().from(s.harvests),
    harvestInvestments: await db.select().from(s.harvestInvestments),
    listings: await db.select().from(s.listings),
    demands: await db.select().from(s.demands),
    orders: await db.select().from(s.orders),
    ledger: await db.select().from(s.ledgerEntries),
  };
  writeFileSync(out, JSON.stringify(data));
  console.info(Object.entries(data).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.length : ''}`).join(', '), `foto: ${files.size}`);
} finally {
  await handle.close();
  rmSync(tmp, { recursive: true, force: true });
}
