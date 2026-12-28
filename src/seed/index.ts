// Data contoh untuk pengembangan dan demo. SEMUA FIKTIF: nama, nomor, alamat, harga, dan angka agronomi.
// Uang dan status dibuat lewat layanan yang sama dengan API, sehingga buku dana pasti konsisten.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Config } from '../config.js';
import {
  CareItemSeed,
  SpeciesSeed,
  type ActivityType,
  type LandPurpose,
  type LandStatus,
  type Milestone,
  type Role,
  type VerificationStatus,
  type Condition,
} from '../contract.js';
import type { Db } from '../db/client.js';
import {
  inspections,
  careItems,
  demands,
  investments,
  lands,
  ledgerEntries,
  orders,
  packages,
  reports,
  species,
  tasks,
  trees,
  uploads,
  users,
  type InvestmentRow,
  type LandRow,
  type PackageRow,
  type UserRow,
} from '../db/schema.js';
import { encryptField, hashPassword } from '../lib/crypto.js';
import { illustration, type Scene } from '../lib/png.js';
import type { Storage } from '../lib/storage.js';
import { zoneOf } from '../routes/lands.js';
import {
  cancelInvestment,
  createInvestment,
  paySimulated,
  releaseMilestone,
  type InvestInput,
} from '../services/investments.js';
import { completeOrder, confirmOrder, createHarvest, createListing, createOrder, shipOrder } from '../services/market.js';
import { dayOf } from '../services/monitoring.js';
import { createReport, reviewReport, type ReportFields } from '../services/reports.js';

export const DEMO_EMAIL = 'demo@nandur.com';
export const DEMO_PASSWORD = 'user123';
const REQUIRED_SLUGS = ['jati', 'sengon', 'balsa', 'akasia', 'eukaliptus', 'durian', 'kelengkeng', 'alpukat', 'sawit', 'karet'];

const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

function readJson<T extends z.ZodType>(file: string, schema: T): z.output<T> {
  const raw: unknown = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`${file} tidak sesuai kontrak:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export interface SeedDeps {
  db: Db;
  config: Config;
  storage: Storage;
}

export async function isSeeded(db: Db): Promise<boolean> {
  return (await db.$count(users)) > 0;
}

const MONITOR_EMAIL = 'monitoring@nandur.test';
const MONITOR_NAME = 'Mbak Tari Monitoring';

/** Jenis pohon yang baru ditambahkan ke katalog menyusul ke basis data demo yang sudah terisi, beserta panduannya. */
export async function syncCatalog(db: Db): Promise<void> {
  const ada = new Set((await db.select({ slug: species.slug }).from(species)).map((s) => s.slug));
  const baru = readJson('./species.json', z.array(SpeciesSeed)).filter((s) => !ada.has(s.slug));
  if (!baru.length) return;
  const slugBaru = new Set(baru.map((s) => s.slug));
  const panduan = readJson('./care-items.json', z.array(CareItemSeed));
  await db.transaction(async (tx) => {
    await tx.insert(species).values(baru);
    for (const row of await tx.select({ id: careItems.id, name: careItems.name, speciesSlugs: careItems.speciesSlugs }).from(careItems)) {
      const tambah = (panduan.find((c) => c.name === row.name)?.speciesSlugs ?? []).filter((s) => slugBaru.has(s) && !row.speciesSlugs.includes(s));
      if (tambah.length) await tx.update(careItems).set({ speciesSlugs: [...row.speciesSlugs, ...tambah] }).where(eq(careItems.id, row.id));
    }
  });
}

/** Basis data demo yang sudah terisi mengikuti login contoh terbaru. Hanya akun isDemo yang berubah. */
export async function syncDemoLogin(db: Db, config: Config): Promise<void> {
  const passwordHash = await hashPassword(DEMO_PASSWORD, config.passwordCostLog2);
  await db.update(users).set({ passwordHash }).where(eq(users.isDemo, true));
  const [monitor] = await db.select({ id: users.id }).from(users).where(and(eq(users.isDemo, true), eq(users.role, 'MONITOR')));
  if (!monitor) {
    await db.insert(users).values({ email: MONITOR_EMAIL, name: MONITOR_NAME, role: 'MONITOR', verificationStatus: 'VERIFIED', isDemo: true, passwordHash, phone: '081200000099' }).onConflictDoNothing();
  }
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, DEMO_EMAIL));
  if (!taken) await db.update(users).set({ email: DEMO_EMAIL }).where(and(eq(users.isDemo, true), eq(users.role, 'INVESTOR')));
}

export async function seedDatabase({ db, config, storage }: SeedDeps): Promise<{ users: number; trees: number; ledger: number }> {
  if (config.env === 'production') throw new Error('Data contoh tidak boleh diisi di produksi.');
  if (await isSeeded(db)) throw new Error('Basis data sudah berisi pengguna. Kosongkan dulu (npm run demo:reset).');

  // ---------- Katalog ----------
  const speciesData = readJson('./species.json', z.array(SpeciesSeed));
  const careData = readJson('./care-items.json', z.array(CareItemSeed));
  const missing = REQUIRED_SLUGS.filter((s) => !speciesData.some((d) => d.slug === s));
  if (missing.length) throw new Error(`species.json belum memuat: ${missing.join(', ')}`);
  const unknown = careData.flatMap((c) => c.speciesSlugs).filter((s) => !speciesData.some((d) => d.slug === s));
  if (unknown.length) throw new Error(`care-items.json merujuk slug yang tidak ada: ${[...new Set(unknown)].join(', ')}`);

  // ---------- Pengguna ----------
  const passwordHash = await hashPassword(DEMO_PASSWORD, config.passwordCostLog2);
  let userSeq = 0;
  const mkUser = async (
    email: string,
    name: string,
    role: Role,
    verificationStatus: VerificationStatus,
    isDemo = false,
  ): Promise<UserRow> => {
    userSeq++;
    const [u] = await db
      .insert(users)
      .values({
        email,
        name,
        role,
        verificationStatus,
        isDemo,
        passwordHash,
        phone: `0812000000${String(userSeq).padStart(2, '0')}`,
        createdAt: ago(420 - userSeq * 7),
      })
      .returning();
    return u!;
  };
  const admin = await mkUser('admin@nandur.test', 'Admin NANDUR', 'ADMIN', 'VERIFIED', true);
  const demo = await mkUser(DEMO_EMAIL, 'Dewi Penanam', 'INVESTOR', 'UNSUBMITTED', true);
  const petani = await mkUser('petani@nandur.test', 'Pak Slamet Tani', 'FARMER', 'UNSUBMITTED', true);
  const pembeli = await mkUser('pembeli@nandur.test', 'Bu Rina Pembeli', 'BUYER', 'UNSUBMITTED', true);
  const petani2 = await mkUser('petani2@nandur.test', 'Pak Wayan Kebun', 'FARMER', 'UNSUBMITTED');
  const petani3 = await mkUser('petani3@nandur.test', 'Kang Ujang Rimba', 'FARMER', 'UNSUBMITTED');
  const petani4 = await mkUser('petani4@nandur.test', 'Bang Tigor Ladang', 'FARMER', 'UNSUBMITTED');
  await mkUser('petani5@nandur.test', 'Mbak Sari Tegalan', 'FARMER', 'UNSUBMITTED');
  const penanam2 = await mkUser('penanam2@nandur.test', 'Mas Agus Hijau', 'INVESTOR', 'UNSUBMITTED');
  const pembeli2 = await mkUser('pembeli2@nandur.test', 'Koh Hendra Niaga', 'BUYER', 'UNSUBMITTED');
  const monitor = await mkUser(MONITOR_EMAIL, MONITOR_NAME, 'MONITOR', 'VERIFIED', true);

  // ---------- Berkas ----------
  let imageSeq = 0;
  const image = async (owner: UserRow, scene: Scene, visibility: 'PUBLIC' | 'PRIVATE'): Promise<string> => {
    const id = randomUUID();
    const data = illustration(scene, ++imageSeq);
    await storage.put(id, data);
    await db.insert(uploads).values({ id, ownerId: owner.id, visibility, mime: 'image/png', size: data.length, storageKey: id });
    return id;
  };

  const speciesRows = new Map<string, typeof species.$inferSelect>();
  for (const [i, s] of speciesData.entries()) {
    const imageUploadId = await image(admin, s.productTypes.includes('BUAH') ? 'buah' : 'pohon', 'PUBLIC');
    const [row] = await db
      .insert(species)
      .values({ ...s, imageUploadId, createdAt: ago(500 - i) })
      .returning();
    speciesRows.set(s.slug, row!);
  }
  await db.insert(careItems).values(careData.map((c, i) => ({ ...c, sortOrder: i })));

  // ---------- Verifikasi petani (nomor palsu, tetap dienkripsi seperti data asli) ----------
  const verify = async (u: UserRow, status: VerificationStatus, n: number, reason: string | null = null) => {
    const idNumber = `99010101010${String(n).padStart(5, '0')}`;
    const bankAccount = `00001234${String(n).padStart(2, '0')}`;
    await db
      .update(users)
      .set({
        verificationStatus: status,
        idNumberEnc: encryptField(config.dataEncryptionKey, idNumber),
        idNumberLast4: idNumber.slice(-4),
        bankName: 'Bank Contoh',
        bankAccountEnc: encryptField(config.dataEncryptionKey, bankAccount),
        bankAccountLast4: bankAccount.slice(-4),
        bankHolder: u.name.replace(/^(Pak|Bu|Kang|Bang|Mbak|Mas|Koh) /, ''),
        ktpUploadId: await image(u, 'dokumen', 'PRIVATE'),
        verificationSubmittedAt: ago(30 + n),
        verificationReason: reason,
      })
      .where(eq(users.id, u.id));
    u.verificationStatus = status;
  };
  await verify(petani, 'VERIFIED', 1);
  await verify(petani2, 'VERIFIED', 2);
  await verify(petani3, 'PENDING', 3);
  await verify(petani4, 'REJECTED', 4, 'Foto KTP buram dan nama rekening berbeda dengan nama di KTP.');

  // ---------- Lahan ----------
  const mkLand = async (
    owner: UserRow,
    status: LandStatus,
    v: {
      name: string;
      province: string;
      regency: string;
      district: string;
      areaHa: number;
      elevationM: number;
      soilType: string;
      soilPh: number | null;
      lat: number;
      lng: number;
      existingTrees?: string;
      rejectionReason?: string;
    },
    createdDaysAgo: number,
  ): Promise<LandRow> => {
    const purpose: LandPurpose = owner.role === 'FARMER' ? 'PARTNER' : 'OWN_SERVICE';
    const withFiles = status !== 'DRAFT';
    const [row] = await db
      .insert(lands)
      .values({
        ...v,
        ownerId: owner.id,
        purpose,
        status,
        address: `Dusun Contoh RT 0${(createdDaysAgo % 8) + 1} RW 02, Kec. ${v.district}`,
        zone: zoneOf(v.elevationM),
        access: 'Jalan desa beraspal sampai tepi lahan, bisa dilalui truk kecil.',
        infrastructure: ['Sumber air', 'Gubuk jaga', 'Jalan kebun'],
        existingTrees: v.existingTrees ?? 'Beberapa pohon kelapa dan pisang di tepi lahan',
        photoIds: withFiles ? [await image(owner, 'kebun', 'PUBLIC'), await image(owner, 'kebun', 'PUBLIC')] : [],
        documents: withFiles
          ? [
              { type: 'SERTIFIKAT', uploadId: await image(owner, 'dokumen', 'PRIVATE') },
              { type: 'SURAT_PERNYATAAN', uploadId: await image(owner, 'dokumen', 'PRIVATE') },
            ]
          : [],
        rejectionReason: v.rejectionReason ?? null,
        createdAt: ago(createdDaysAgo),
      })
      .returning();
    return row!;
  };

  const landSengon = await mkLand(petani, 'VERIFIED', { name: 'Kebun Sengon Mojotengah', province: 'Jawa Tengah', regency: 'Wonosobo', district: 'Mojotengah', areaHa: 2.5, elevationM: 620, soilType: 'Latosol, gembur', soilPh: 5.8, lat: -7.3312, lng: 109.9087 }, 400);
  const landJati = await mkLand(petani, 'VERIFIED', { name: 'Ladang Jati Playen', province: 'DI Yogyakarta', regency: 'Gunungkidul', district: 'Playen', areaHa: 3, elevationM: 190, soilType: 'Tanah kapur (mediteran)', soilPh: 7.2, lat: -7.9408, lng: 110.5521 }, 380);
  const landAlpukat = await mkLand(petani, 'VERIFIED', { name: 'Kebun Alpukat Kejajar', province: 'Jawa Tengah', regency: 'Wonosobo', district: 'Kejajar', areaHa: 1.2, elevationM: 1250, soilType: 'Andosol', soilPh: 6.0, lat: -7.2655, lng: 109.9412 }, 360);
  await mkLand(petani, 'SUBMITTED', { name: 'Lahan Baru Kaliwiro', province: 'Jawa Tengah', regency: 'Wonosobo', district: 'Kaliwiro', areaHa: 0.8, elevationM: 430, soilType: 'Latosol', soilPh: null, lat: -7.4571, lng: 109.8433 }, 4);
  await mkLand(petani, 'DRAFT', { name: 'Tegalan Belakang Rumah', province: 'Jawa Tengah', regency: 'Wonosobo', district: 'Mojotengah', areaHa: 0.3, elevationM: 640, soilType: 'Latosol', soilPh: null, lat: -7.3329, lng: 109.9101 }, 1);
  const landDurian = await mkLand(petani2, 'VERIFIED', { name: 'Kebun Durian Leuwiliang', province: 'Jawa Barat', regency: 'Bogor', district: 'Leuwiliang', areaHa: 2, elevationM: 350, soilType: 'Latosol merah', soilPh: 5.6, lat: -6.6032, lng: 106.6318 }, 350);
  const landKelengkeng = await mkLand(petani2, 'VERIFIED', { name: 'Kebun Kelengkeng Poncokusumo', province: 'Jawa Timur', regency: 'Malang', district: 'Poncokusumo', areaHa: 1.5, elevationM: 600, soilType: 'Regosol berpasir', soilPh: 6.3, lat: -8.0421, lng: 112.7719 }, 340);
  await mkLand(petani2, 'REJECTED', { name: 'Lereng Atas Poncokusumo', province: 'Jawa Timur', regency: 'Malang', district: 'Poncokusumo', areaHa: 0.6, elevationM: 980, soilType: 'Regosol', soilPh: null, lat: -8.0502, lng: 112.8033, rejectionReason: 'Lereng terlalu curam dan surat pernyataan belum ditandatangani kepala desa.' }, 20);
  const landSleman = await mkLand(demo, 'VERIFIED', { name: 'Pekarangan Keluarga di Pakem', province: 'DI Yogyakarta', regency: 'Sleman', district: 'Pakem', areaHa: 0.4, elevationM: 480, soilType: 'Regosol vulkanik', soilPh: 6.4, lat: -7.6641, lng: 110.4192, existingTrees: '3 pohon mangga tua' }, 90);
  await mkLand(penanam2, 'SUBMITTED', { name: 'Tanah Warisan di Cisarua', province: 'Jawa Barat', regency: 'Bogor', district: 'Cisarua', areaHa: 0.7, elevationM: 910, soilType: 'Andosol', soilPh: null, lat: -6.6903, lng: 106.9415 }, 3);
  await mkLand(petani3, 'SUBMITTED', { name: 'Kebun Campur Cikalong', province: 'Jawa Barat', regency: 'Tasikmalaya', district: 'Cikalong', areaHa: 1.1, elevationM: 120, soilType: 'Aluvial', soilPh: 6.1, lat: -7.7482, lng: 108.2251 }, 6);

  // ---------- Paket ----------
  const mkPackage = async (
    slug: string,
    land: LandRow,
    farmer: UserRow,
    v: {
      title: string;
      pricePerTree: number;
      totalSlots: number;
      minTrees: number;
      durationMonths: number;
      shares: [number, number, number];
      projection: [number, number];
      description: string;
      status?: 'DRAFT' | 'OPEN';
      reservedForUserId?: string;
    },
    createdDaysAgo: number,
  ): Promise<PackageRow> => {
    const sp = speciesRows.get(slug)!;
    const [row] = await db
      .insert(packages)
      .values({
        title: v.title,
        status: v.status ?? 'OPEN',
        speciesId: sp.id,
        landId: land.id,
        farmerId: farmer.id,
        pricePerTree: v.pricePerTree,
        totalSlots: v.totalSlots,
        availableSlots: v.totalSlots,
        minTrees: v.minTrees,
        durationMonths: v.durationMonths,
        spacingOptions: sp.spacingOptions,
        shareInvestorPct: v.shares[0],
        shareFarmerPct: v.shares[1],
        sharePlatformPct: v.shares[2],
        projectionLowPerTree: v.projection[0],
        projectionHighPerTree: v.projection[1],
        description: v.description,
        reservedForUserId: v.reservedForUserId ?? null,
        createdAt: ago(createdDaysAgo),
      })
      .returning();
    return row!;
  };

  const note = ' Angka proyeksi adalah perkiraan dan belum diperiksa agronom.';
  const pSengon1 = await mkPackage('sengon', landSengon, petani, { title: 'Sengon Wonosobo Angkatan 1', pricePerTree: 38_000, totalSlots: 100, minTrees: 10, durationMonths: 60, shares: [50, 40, 10], projection: [110_000, 230_000], description: 'Angkatan pertama di Kebun Sengon Mojotengah. Sudah ditebang dan dijual seluruhnya.' + note }, 1950);
  const pAlpukatPanen = await mkPackage('alpukat', landAlpukat, petani, { title: 'Alpukat Kejajar Angkatan 1', pricePerTree: 140_000, totalSlots: 20, minTrees: 2, durationMonths: 60, shares: [50, 40, 10], projection: [300_000, 900_000], description: 'Alpukat mentega di dataran tinggi Dieng. Sudah mulai berbuah, panen bertahap.' + note }, 1250);
  const pSengon3 = await mkPackage('sengon', landSengon, petani, { title: 'Sengon Wonosobo Angkatan 3', pricePerTree: 45_000, totalSlots: 500, minTrees: 10, durationMonths: 60, shares: [50, 40, 10], projection: [120_000, 250_000], description: 'Sengon ditanam tumpang sari dengan kopi dan kapulaga. Cultivator Online berpengalaman, lahan dekat jalan desa.' + note }, 460);
  const pJati = await mkPackage('jati', landJati, petani, { title: 'Jati Unggul Gunungkidul', pricePerTree: 85_000, totalSlots: 300, minTrees: 5, durationMonths: 180, shares: [55, 35, 10], projection: [600_000, 1_800_000], description: 'Jati di tanah kapur Gunungkidul. Untuk penanam yang sabar: panen paling cepat 15 tahun.' + note }, 60);
  const pAlpukat = await mkPackage('alpukat', landAlpukat, petani, { title: 'Alpukat Kejajar Angkatan 2', pricePerTree: 150_000, totalSlots: 120, minTrees: 2, durationMonths: 60, shares: [50, 40, 10], projection: [300_000, 900_000], description: 'Bibit sambung pucuk, mulai berbuah sekitar tahun ketiga. Panen bertahap tiap musim.' + note }, 30);
  const pDurian = await mkPackage('durian', landDurian, petani2, { title: 'Durian Leuwiliang', pricePerTree: 350_000, totalSlots: 80, minTrees: 1, durationMonths: 96, shares: [50, 40, 10], projection: [1_500_000, 6_000_000], description: 'Durian lokal unggul di kaki Gunung Salak. Risiko tinggi di tahun-tahun awal, hasil besar bila berhasil.' + note }, 200);
  await mkPackage('kelengkeng', landKelengkeng, petani2, { title: 'Kelengkeng Poncokusumo', pricePerTree: 180_000, totalSlots: 100, minTrees: 2, durationMonths: 48, shares: [50, 40, 10], projection: [400_000, 1_200_000], description: 'Kelengkeng yang bisa dirangsang berbuah di luar musim. Jarak tanam lebar, cocok tumpang sari.' + note }, 45);
  const pKelengkengPanen = await mkPackage('kelengkeng', landKelengkeng, petani2, { title: 'Kelengkeng Poncokusumo Angkatan 1', pricePerTree: 170_000, totalSlots: 15, minTrees: 2, durationMonths: 48, shares: [50, 40, 10], projection: [400_000, 1_200_000], description: 'Angkatan pertama, sudah panen perdana.' + note }, 1150);
  const pJasa = await mkPackage('kelengkeng', landSleman, petani, { title: 'Jasa Budidaya Kelengkeng: Pekarangan Pakem', pricePerTree: 120_000, totalSlots: 30, minTrees: 5, durationMonths: 48, shares: [70, 22, 8], projection: [400_000, 1_200_000], description: 'Paket khusus untuk lahan milik penanam. Cultivator Online menanam dan merawat, penanam mendapat bagian lebih besar.' + note, reservedForUserId: demo.id }, 20);
  const pMini = await mkPackage('sengon', landSengon, petani, { title: 'Sengon Tepi Sungai (kecil)', pricePerTree: 42_000, totalSlots: 20, minTrees: 5, durationMonths: 60, shares: [50, 40, 10], projection: [110_000, 230_000], description: 'Petak kecil di tepi sungai. Slot terbatas.' + note }, 12);
  await mkPackage('balsa', landJati, petani, { title: 'Balsa Gunungkidul (draf)', pricePerTree: 40_000, totalSlots: 200, minTrees: 10, durationMonths: 48, shares: [50, 40, 10], projection: [90_000, 200_000], description: 'Masih disiapkan admin. Menunggu pemeriksaan agronom tentang kecocokan lahan.' + note, status: 'DRAFT' }, 2);

  // ---------- Alat bantu alur ----------
  const order: InvestInput = { packageId: '', treeCount: 0, spacing: '', fertilizerPlan: 'STANDAR', carePlan: 'DASAR', harvestMethod: 'SEKALIGUS' };
  const invest = async (investor: UserRow, pkg: PackageRow, treeCount: number, extra: Partial<InvestInput> = {}) =>
    createInvestment(db, investor, { ...order, packageId: pkg.id, treeCount, spacing: pkg.spacingOptions[1] ?? pkg.spacingOptions[0]!, ...extra });

  /** Menggeser tanggal investasi, setoran, dan tugasnya ke masa lalu. */
  const backdate = async (inv: InvestmentRow, paidDaysAgo: number) => {
    const paidAt = ago(paidDaysAgo);
    await db
      .update(investments)
      .set({ createdAt: ago(paidDaysAgo + 1), agreedAt: ago(paidDaysAgo + 1), paidAt })
      .where(eq(investments.id, inv.id));
    await db
      .update(ledgerEntries)
      .set({ createdAt: paidAt })
      .where(and(eq(ledgerEntries.investmentId, inv.id), inArray(ledgerEntries.type, ['DEPOSIT', 'MANAGEMENT_FEE'])));
    await db
      .update(tasks)
      .set({ createdAt: paidAt, dueDate: sql`${tasks.dueDate} - make_interval(days => ${paidDaysAgo})` })
      .where(eq(tasks.investmentId, inv.id));
  };

  const report = async (
    farmer: UserRow,
    inv: InvestmentRow,
    activity: ActivityType,
    daysAgo: number,
    extra: Partial<ReportFields> & { scene?: Scene } = {},
    review: 'APPROVED' | 'NEEDS_REVISION' | 'SUBMITTED' = 'APPROVED',
    reviewText: { reviewNote?: string; recommendation?: string } = {},
  ) => {
    const { scene, ...fields } = extra;
    const photoIds = [await image(farmer, scene ?? (activity === 'PENANAMAN' ? 'bibit' : 'pohon'), 'PUBLIC')];
    const { report: row } = await createReport(db, farmer, {
      clientId: randomUUID(),
      investmentId: inv.id,
      activity,
      occurredAt: ago(daysAgo),
      notes: '',
      photoIds,
      ...fields,
    });
    if (review !== 'SUBMITTED') await reviewReport(db, row.id, { status: review, ...reviewText });
    await db.update(reports).set({ createdAt: ago(daysAgo) }).where(eq(reports.id, row.id));
    if (review === 'APPROVED') {
      await db
        .update(tasks)
        .set({ status: 'DONE', doneAt: ago(daysAgo) })
        .where(and(eq(tasks.investmentId, inv.id), eq(tasks.activity, activity), eq(tasks.status, 'TODO')));
    }
    return row;
  };

  const release = async (inv: InvestmentRow, milestone: Milestone, daysAgo: number) => {
    await releaseMilestone(db, inv.id, milestone);
    await db
      .update(ledgerEntries)
      .set({ createdAt: ago(daysAgo) })
      .where(and(eq(ledgerEntries.investmentId, inv.id), eq(ledgerEntries.milestone, milestone)));
  };

  /** Menata pohon dalam barisan sesuai jarak tanam di sekitar titik lahan, dengan sedikit simpangan. */
  const placeTrees = async (inv: InvestmentRow, land: LandRow, block: number, sizeFor?: (i: number) => [number, number]) => {
    const [a, b] = inv.spacing.split('x').map(Number) as [number, number];
    const rows = await db.select().from(trees).where(eq(trees.investmentId, inv.id)).orderBy(trees.seq);
    const cols = Math.ceil(Math.sqrt(rows.length));
    const mLat = 1 / 111_320;
    const mLng = 1 / (111_320 * Math.cos((land.lat * Math.PI) / 180));
    for (const [i, t] of rows.entries()) {
      const jitter = (n: number) => (((i * 7919 + n * 104_729) % 100) / 100 - 0.5) * 0.6;
      const north = Math.floor(i / cols) * a + jitter(1) + block * 45;
      const east = (i % cols) * b + jitter(2) + block * 20;
      const size = sizeFor?.(i);
      await db
        .update(trees)
        .set({
          lat: Number((land.lat + north * mLat).toFixed(7)),
          lng: Number((land.lng + east * mLng).toFixed(7)),
          ...(size ? { latestHeightCm: size[0], latestDiameterCm: size[1] } : {}),
        })
        .where(eq(trees.id, t.id));
    }
    return db.select().from(trees).where(eq(trees.investmentId, inv.id)).orderBy(trees.seq);
  };

  const backdateOrder = async (orderId: string, createdDaysAgo: number, completedDaysAgo?: number) => {
    await db
      .update(orders)
      .set({ createdAt: ago(createdDaysAgo), ...(completedDaysAgo !== undefined ? { completedAt: ago(completedDaysAgo) } : {}) })
      .where(eq(orders.id, orderId));
    if (completedDaysAgo !== undefined) {
      await db.update(ledgerEntries).set({ createdAt: ago(completedDaysAgo) }).where(eq(ledgerEntries.orderId, orderId));
    }
  };

  /** Dari bayar sampai tumbuh, dengan laporan dan pencairan yang lengkap. */
  const grow = async (inv: InvestmentRow, farmer: UserRow, land: LandRow, block: number, plantedDaysAgo: number, size: [number, number]) => {
    await paySimulated(db, { id: inv.investorId } as UserRow, inv.id);
    await backdate(inv, plantedDaysAgo + 12);
    await report(farmer, inv, 'PENANAMAN', plantedDaysAgo, { notes: `Semua ${inv.treeCount} bibit sudah ditanam. Lubang tanam diberi kompos.`, condition: 'BAIK', lat: land.lat, lng: land.lng }, 'APPROVED', { recommendation: 'Siram tiap sore selama dua minggu pertama bila tidak hujan.' });
    await release(inv, 'PLANTING', plantedDaysAgo - 2);
    await report(farmer, inv, 'PEMUPUKAN', plantedDaysAgo - 35, { notes: 'Pupuk susulan pertama, ditabur melingkar lalu ditutup tanah.', inputName: 'NPK 16-16-16', inputDose: '50 gram per pohon', scene: 'kebun' });
    await release(inv, 'GROWING', plantedDaysAgo - 38);
    return placeTrees(inv, land, block, (i) => [Math.round(size[0] * (0.85 + ((i * 37) % 30) / 100)), Math.round(size[1] * (0.85 + ((i * 53) % 30) / 100) * 10) / 10]);
  };

  // ---------- 1. SELESAI: Sengon Angkatan 1 (dua penanam, sudah dijual dan dibagi) ----------
  const doneDemo = await invest(demo, pSengon1, 40);
  const doneOther = await invest(penanam2, pSengon1, 60);
  for (const [i, inv] of [doneDemo, doneOther].entries()) {
    await grow(inv, petani, landSengon, 3 + i, 1900, [1650, 24]);
    await report(petani, inv, 'PENGUKURAN', 120, { notes: 'Pengukuran akhir sebelum tebang.', heightCm: 1680, diameterCm: 24.5, condition: 'BAIK', stemCondition: 'BAIK' });
    await release(inv, 'PRE_HARVEST', 110);
  }
  const hSengon = await createHarvest(db, petani, { packageId: pSengon1.id, productType: 'KAYU', quantity: 38, unit: 'm3', harvestedAt: ago(75), notes: 'Tebang habis 100 pohon, kayu bulat diameter 20 sampai 28 cm.' });
  const lSengon = await createListing(db, petani, { harvestId: hSengon.id, title: 'Kayu sengon bulat diameter 20 cm ke atas', pricePerUnit: 1_150_000, shippingNote: 'Muat di tepi jalan desa Mojotengah. Ongkos angkut ditanggung pembeli.', photoId: await image(petani, 'kayu', 'PUBLIC') });
  const oSengon = await createOrder(db, pembeli, { listingId: lSengon.id, quantity: 38, shippingAddress: 'Gudang kayu lapis, Jl. Raya Contoh Km 5, Temanggung, Jawa Tengah' });
  await confirmOrder(db, petani, oSengon.id);
  await shipOrder(db, petani, oSengon.id);
  await completeOrder(db, pembeli, oSengon.id);
  await backdateOrder(oSengon.id, 70, 62);
  await db.update(trees).set({ status: 'HARVESTED' }).where(inArray(trees.investmentId, [doneDemo.id, doneOther.id]));
  await db.update(packages).set({ status: 'CLOSED' }).where(eq(packages.id, pSengon1.id));

  // ---------- 2. PANEN: Alpukat Angkatan 1 (panen bertahap, sebagian terjual) ----------
  const harvested = await invest(demo, pAlpukatPanen, 8, { harvestMethod: 'BERTAHAP', carePlan: 'LENGKAP' });
  const harvestedOther = await invest(penanam2, pAlpukatPanen, 12, { harvestMethod: 'BERTAHAP' });
  for (const [i, inv] of [harvested, harvestedOther].entries()) {
    await grow(inv, petani, landAlpukat, i, 1200, [420, 14]);
    await report(petani, inv, 'PENGUKURAN', 60, { notes: 'Tajuk rimbun, buah mulai membesar.', heightCm: 430, diameterCm: 14.2, condition: 'BAIK', leafCondition: 'BAIK', hasFruit: true, scene: 'buah' });
    await release(inv, 'PRE_HARVEST', 55);
  }
  const hAlpukat1 = await createHarvest(db, petani, { packageId: pAlpukatPanen.id, productType: 'BUAH', quantity: 240, unit: 'kg', harvestedAt: ago(16), notes: 'Panen pertama, buah grade A, rata-rata 350 gram per buah.' });
  const lAlpukat1 = await createListing(db, petani, { harvestId: hAlpukat1.id, title: 'Alpukat mentega Dieng grade A', pricePerUnit: 28_000, shippingNote: 'Dikirim dari Wonosobo dengan peti kayu. Matang 4 sampai 6 hari setelah petik.', photoId: await image(petani, 'buah', 'PUBLIC') });
  const hAlpukat2 = await createHarvest(db, petani, { packageId: pAlpukatPanen.id, productType: 'BUAH', quantity: 180, unit: 'kg', harvestedAt: ago(5), notes: 'Panen kedua, ukuran campur.' });
  await createListing(db, petani, { harvestId: hAlpukat2.id, title: 'Alpukat Dieng ukuran campur', pricePerUnit: 18_000, shippingNote: 'Cocok untuk jus dan olahan. Minimal 10 kg.', photoId: await image(petani, 'buah', 'PUBLIC') });
  await db.update(packages).set({ status: 'CLOSED' }).where(eq(packages.id, pAlpukatPanen.id));
  const oShipped = await createOrder(db, pembeli2, { listingId: lAlpukat1.id, quantity: 40, shippingAddress: 'Kios buah Pasar Contoh Blok B No. 7, Semarang' });
  await confirmOrder(db, petani, oShipped.id);
  await shipOrder(db, petani, oShipped.id);
  await backdateOrder(oShipped.id, 6);
  const oConfirmed = await createOrder(db, pembeli, { listingId: lAlpukat1.id, quantity: 30, shippingAddress: 'Dapur katering, Jl. Contoh Indah No. 12, Yogyakarta' });
  await confirmOrder(db, petani, oConfirmed.id);
  await backdateOrder(oConfirmed.id, 3);
  await createOrder(db, pembeli, { listingId: lAlpukat1.id, quantity: 50, shippingAddress: 'Dapur katering, Jl. Contoh Indah No. 12, Yogyakarta' });

  // Kelengkeng milik petani lain, supaya Pasar tidak hanya berisi satu penjual.
  const kel = await invest(penanam2, pKelengkengPanen, 15, { harvestMethod: 'BERTAHAP' });
  await grow(kel, petani2, landKelengkeng, 0, 1100, [380, 12]);
  const hKel = await createHarvest(db, petani2, { packageId: pKelengkengPanen.id, productType: 'BUAH', quantity: 300, unit: 'kg', harvestedAt: ago(9), notes: 'Panen perdana, buah manis dan besar.' });
  await createListing(db, petani2, { harvestId: hKel.id, title: 'Kelengkeng segar Poncokusumo', pricePerUnit: 32_000, shippingNote: 'Dikemas keranjang 10 kg. Kirim dari Malang.', photoId: await image(petani2, 'buah', 'PUBLIC') });
  await db.update(packages).set({ status: 'CLOSED' }).where(eq(packages.id, pKelengkengPanen.id));

  // ---------- 3. TUMBUH: Sengon Angkatan 3 (investasi utama akun demo) ----------
  const growing = await invest(demo, pSengon3, 60, { fertilizerPlan: 'INTENSIF', carePlan: 'LENGKAP' });
  const growingTrees = await grow(growing, petani, landSengon, 0, 430, [520, 7.5]);
  await report(petani, growing, 'PERAWATAN', 300, { notes: 'Penyiangan gulma dan pangkas cabang bawah.', condition: 'BAIK', scene: 'kebun' });
  for (const [i, t] of growingTrees.slice(0, 3).entries()) {
    await report(petani, growing, 'PENGUKURAN', 95 - i, { treeId: t.id, notes: 'Pengukuran rutin tiga bulanan.', heightCm: 545 + i * 22, diameterCm: 7.8 + i * 0.4, condition: 'BAIK', leafCondition: 'BAIK', stemCondition: 'BAIK', lat: t.lat, lng: t.lng });
  }
  await report(petani, growing, 'PENGENDALIAN_HAMA', 18, { treeId: growingTrees[7]!.id, notes: 'Ada benjolan di batang, diduga karat tumor.', condition: 'BURUK', stemCondition: 'BURUK', inputName: 'Belum ada' }, 'NEEDS_REVISION', { reviewNote: 'Foto benjolan kurang dekat. Tolong foto ulang dari jarak sekitar 30 cm dan tulis tindakan yang sudah dilakukan.' });
  await report(petani, growing, 'PENGUKURAN', 2, { treeId: growingTrees[3]!.id, notes: 'Pengukuran bulan ini.', heightCm: 610, diameterCm: 9.1, condition: 'BAIK', leafCondition: 'CUKUP', stemCondition: 'BAIK' }, 'SUBMITTED');
  await db.update(trees).set({ status: 'SICK' }).where(inArray(trees.id, [growingTrees[7]!.id, growingTrees[21]!.id]));
  await db.update(trees).set({ status: 'DEAD' }).where(eq(trees.id, growingTrees[44]!.id));
  const day = (n: number) => new Date(Date.now() + n * DAY);
  await db.insert(tasks).values([
    { investmentId: growing.id, farmerId: petani.id, title: 'Foto ulang pohon yang sakit', activity: 'PENGENDALIAN_HAMA', instructions: 'Foto benjolan dari dekat, potong bagian yang sakit, lalu bakar di luar kebun. Tulis tindakannya di laporan.', dueDate: day(-3) },
    { investmentId: growing.id, farmerId: petani.id, title: 'Siangi gulma dan pangkas cabang bawah', activity: 'PERAWATAN', instructions: 'Bersihkan gulma melingkar 1 meter dari batang. Pangkas cabang sampai sepertiga tinggi pohon.', dueDate: day(2) },
    { investmentId: growing.id, farmerId: petani.id, title: 'Ukur 10 pohon contoh', activity: 'PENGUKURAN', instructions: 'Ukur tinggi dan diameter batang setinggi dada pada 10 pohon, lalu foto tiap pohon.', dueDate: day(9) },
    { investmentId: harvested.id, farmerId: petani.id, title: 'Panen alpukat tahap ketiga', activity: 'PANEN', instructions: 'Petik buah yang sudah tua, timbang, lalu catat panen di aplikasi.', dueDate: day(14) },
  ]);
  const growingOther = await invest(penanam2, pSengon3, 100);
  await grow(growingOther, petani, landSengon, 1, 400, [480, 7]);
  await report(petani, growingOther, 'PENGUKURAN', 100, { notes: 'Pengukuran rutin, pertumbuhan merata.', heightCm: 470, diameterCm: 6.9, condition: 'BAIK' });
  const durian = await invest(penanam2, pDurian, 3);
  await grow(durian, petani2, landDurian, 0, 150, [140, 2.2]);

  // Monitoring kondisi: kunjungan tim monitoring tiap 3 bulan. Durian belum pernah dikunjungi.
  const visit = async (inv: InvestmentRow, daysAgo: number, aliveCount: number, avgHeightCm: number, avgDiameterCm: number, condition: Condition, notes: string) => {
    await db.insert(inspections).values({
      investmentId: inv.id, monitorId: monitor.id, visitedOn: dayOf(ago(daysAgo)), aliveCount, avgHeightCm, avgDiameterCm, condition, notes,
      photoIds: [await image(monitor, 'kebun', 'PUBLIC')], createdAt: ago(daysAgo),
    });
  };
  await visit(growing, 280, 60, 230, 3.1, 'BAIK', 'Semua pohon hidup, batang lurus, dan gulma terkendali.');
  await visit(growing, 187, 59, 390, 5.4, 'BAIK', 'Satu pohon mati di sisi utara. Pohon lain tumbuh merata.');
  await visit(growing, 95, 59, 535, 7.7, 'CUKUP', 'Dua pohon menunjukkan gejala karat tumor. Cultivator Online diminta memangkas bagian yang sakit.');
  await visit(growingOther, 40, 98, 520, 7.6, 'BAIK', 'Pertumbuhan merata. Drainase di sisi bawah perlu dibersihkan.');

  // ---------- 4. SEDANG DITANAM: paket khusus lahan sendiri (laporan menunggu tinjauan admin) ----------
  const planting = await invest(demo, pJasa, 12);
  await paySimulated(db, demo, planting.id);
  await backdate(planting, 6);
  await report(petani, planting, 'PENANAMAN', 1, { notes: 'Bibit kelengkeng 12 batang sudah ditanam di pekarangan, diberi ajir bambu.', condition: 'BAIK', lat: landSleman.lat, lng: landSleman.lng }, 'SUBMITTED');
  await placeTrees(planting, landSleman, 0);

  // ---------- 5. SUDAH DIBAYAR: menunggu petani menanam ----------
  const funded = await invest(demo, pAlpukat, 6, { harvestMethod: 'BERTAHAP' });
  await paySimulated(db, demo, funded.id);
  await backdate(funded, 2);

  // ---------- 6. BELUM DIBAYAR dan 7. DIBATALKAN ----------
  const pending = await invest(demo, pJati, 10, { carePlan: 'LENGKAP' });
  await db.update(investments).set({ createdAt: ago(1), agreedAt: ago(1) }).where(eq(investments.id, pending.id));
  const cancelled = await invest(demo, pDurian, 2);
  await cancelInvestment(db, demo, cancelled.id);
  await db.update(investments).set({ createdAt: ago(40), agreedAt: ago(40) }).where(eq(investments.id, cancelled.id));

  // Paket kecil yang habis dipesan (status FULL).
  const full = await invest(penanam2, pMini, 20);
  await paySimulated(db, penanam2, full.id);
  await backdate(full, 5);

  // ---------- Permintaan pembeli ----------
  await db.insert(demands).values([
    { buyerId: pembeli.id, type: 'REGULAR', commodity: 'Kayu sengon bulat', productType: 'KAYU', volume: 50, unit: 'm3', intensity: 'Setiap bulan', targetPrice: 1_100_000, specification: 'Diameter minimal 20 cm, panjang 130 cm atau 260 cm, lurus, tidak busuk hati.', status: 'OPEN', createdAt: ago(21) },
    { buyerId: pembeli.id, type: 'ONE_TIME', commodity: 'Alpukat mentega', productType: 'BUAH', volume: 500, unit: 'kg', intensity: null, targetPrice: 25_000, specification: 'Berat 300 gram ke atas per buah, kulit mulus, untuk acara akhir bulan.', status: 'OPEN', createdAt: ago(4) },
    { buyerId: pembeli.id, type: 'ONE_TIME', commodity: 'Kayu jati untuk mebel', productType: 'KAYU', volume: 8, unit: 'm3', intensity: null, targetPrice: 6_500_000, specification: 'Diameter 30 cm ke atas. Sudah terpenuhi dari pemasok lain.', status: 'CLOSED', createdAt: ago(80) },
    { buyerId: pembeli2.id, type: 'REGULAR', commodity: 'Durian lokal', productType: 'BUAH', volume: 200, unit: 'kg', intensity: 'Setiap minggu saat musim', targetPrice: 45_000, specification: 'Matang pohon, daging tebal, dikirim ke Semarang.', status: 'OPEN', createdAt: ago(10) },
    { buyerId: pembeli2.id, type: 'REGULAR', commodity: 'Getah karet', productType: 'LAIN', volume: 2, unit: 'ton', intensity: 'Setiap dua minggu', targetPrice: 11_000_000, specification: 'Lump mangkok bersih, kadar karet kering sekitar 50%.', status: 'OPEN', createdAt: ago(15) },
  ]);

  // Sebagian notifikasi lama dianggap sudah dibaca, sisanya menyebar beberapa hari terakhir.
  await db.execute(sql`
    update notifications set
      created_at = now() - make_interval(hours => (n.rn * 7)::int),
      read_at = case when n.rn > 4 then now() - make_interval(hours => (n.rn * 6)::int) else null end
    from (select id, row_number() over (partition by user_id order by created_at desc, id) as rn from notifications) n
    where n.id = notifications.id`);

  return { users: await db.$count(users), trees: await db.$count(trees), ledger: await db.$count(ledgerEntries) };
}
