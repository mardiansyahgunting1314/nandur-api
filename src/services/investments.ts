import { randomInt } from 'node:crypto';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import type { CarePlan, FertilizerPlan, HarvestMethod, Milestone } from '../contract.js';
import type { Db } from '../db/client.js';
import {
  investments,
  ledgerEntries,
  packages,
  reports,
  species,
  tasks,
  trees,
  type InvestmentRow,
  type PackageRow,
  type UserRow,
} from '../db/schema.js';
import { conflict, forbidden, invalidState, notFound, validation } from '../lib/errors.js';
import { computeQuote, releaseAmount, type Quote } from '../lib/money.js';
import { notify, rupiah } from './common.js';

export interface InvestInput {
  packageId: string;
  treeCount: number;
  spacing: string;
  fertilizerPlan: FertilizerPlan;
  carePlan: CarePlan;
  harvestMethod: HarvestMethod;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode(): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `NDR-${s}`;
}

const DAY = 24 * 3600 * 1000;

async function getPackage(db: Db, id: string): Promise<PackageRow> {
  const [pkg] = await db.select().from(packages).where(eq(packages.id, id)).limit(1);
  if (!pkg) throw notFound('Paket tanam');
  return pkg;
}

function checkOrderable(pkg: PackageRow, userId: string | null, input: InvestInput) {
  if (pkg.status === 'DRAFT') throw notFound('Paket tanam');
  if (pkg.reservedForUserId && pkg.reservedForUserId !== userId) throw notFound('Paket tanam');
  if (pkg.status === 'FULL') throw conflict('Paket ini sudah penuh. Pilih paket lain.');
  if (pkg.status !== 'OPEN') throw invalidState('Paket ini sudah ditutup. Pilih paket lain.');
  if (input.treeCount < pkg.minTrees) {
    throw validation(`Jumlah pohon paling sedikit ${pkg.minTrees} untuk paket ini.`);
  }
  if (!pkg.spacingOptions.includes(input.spacing)) {
    throw validation(`Jarak tanam harus salah satu dari: ${pkg.spacingOptions.join(', ')}.`);
  }
  if (input.treeCount > pkg.availableSlots) {
    throw conflict(`Slot tersisa hanya ${pkg.availableSlots} pohon. Kurangi jumlah pohon lalu coba lagi.`);
  }
}

function quoteFor(pkg: PackageRow, input: InvestInput): Quote {
  return computeQuote({
    pricePerTree: pkg.pricePerTree,
    treeCount: input.treeCount,
    fertilizerPlan: input.fertilizerPlan,
    carePlan: input.carePlan,
    projectionLowPerTree: pkg.projectionLowPerTree,
    projectionHighPerTree: pkg.projectionHighPerTree,
  });
}

export async function quoteInvestment(db: Db, userId: string | null, input: InvestInput): Promise<Quote> {
  const pkg = await getPackage(db, input.packageId);
  checkOrderable(pkg, userId, input);
  return quoteFor(pkg, input);
}

/** Membuat investasi PENDING_PAYMENT dan memesan slot secara atomik (tidak bisa terjual berlebih). */
export async function createInvestment(db: Db, user: UserRow, input: InvestInput): Promise<InvestmentRow> {
  return db.transaction(async (tx) => {
    const pkg = await getPackage(tx, input.packageId);
    checkOrderable(pkg, user.id, input);
    // Pengurangan bersyarat: hanya berhasil bila slot masih cukup pada saat UPDATE dijalankan.
    const reserved = await tx
      .update(packages)
      .set({
        availableSlots: sql`${packages.availableSlots} - ${input.treeCount}`,
        status: sql`CASE WHEN ${packages.availableSlots} - ${input.treeCount} = 0 THEN 'FULL' ELSE ${packages.status} END`,
      })
      .where(and(eq(packages.id, pkg.id), eq(packages.status, 'OPEN'), gte(packages.availableSlots, input.treeCount)))
      .returning({ id: packages.id });
    if (!reserved.length) {
      throw conflict('Slot baru saja diambil penanam lain. Muat ulang paket lalu coba lagi.');
    }
    const q = quoteFor(pkg, input);
    let code = newCode();
    for (let i = 0; i < 5; i++) {
      const [dup] = await tx.select({ id: investments.id }).from(investments).where(eq(investments.code, code)).limit(1);
      if (!dup) break;
      code = newCode();
    }
    const [row] = await tx
      .insert(investments)
      .values({
        code,
        investorId: user.id,
        packageId: pkg.id,
        treeCount: input.treeCount,
        spacing: input.spacing,
        fertilizerPlan: input.fertilizerPlan,
        carePlan: input.carePlan,
        harvestMethod: input.harvestMethod,
        unitPrice: q.unitPrice,
        subtotal: q.subtotal,
        managementFee: q.managementFee,
        total: q.total,
        status: 'PENDING_PAYMENT',
        // Bagi hasil dikunci saat pemesanan.
        shareInvestorPct: pkg.shareInvestorPct,
        shareFarmerPct: pkg.shareFarmerPct,
        sharePlatformPct: pkg.sharePlatformPct,
        agreedAt: new Date(),
      })
      .returning();
    return row!;
  });
}

/**
 * Pembayaran simulasi. Idempoten: panggilan kedua (atau bersamaan) tidak membuat catatan dana,
 * pohon, atau tugas baru dan mengembalikan investasi yang sama.
 */
export async function paySimulated(db: Db, user: UserRow, investmentId: string): Promise<InvestmentRow> {
  return db.transaction(async (tx) => {
    const [inv] = await tx.select().from(investments).where(eq(investments.id, investmentId)).limit(1);
    if (!inv) throw notFound('Investasi');
    if (inv.investorId !== user.id) throw forbidden();
    if (inv.status === 'CANCELLED') throw invalidState('Investasi ini sudah dibatalkan dan tidak bisa dibayar.');

    const now = new Date();
    const [paid] = await tx
      .update(investments)
      .set({ status: 'FUNDED', paidAt: now, escrowBalance: inv.subtotal })
      .where(and(eq(investments.id, inv.id), eq(investments.status, 'PENDING_PAYMENT')))
      .returning();
    if (!paid) {
      const [current] = await tx.select().from(investments).where(eq(investments.id, inv.id)).limit(1);
      return current!;
    }

    const pkg = await getPackage(tx, inv.packageId);
    const [sp] = await tx.select({ name: species.name }).from(species).where(eq(species.id, pkg.speciesId)).limit(1);
    const speciesName = sp?.name ?? 'pohon';

    await tx.insert(ledgerEntries).values([
      {
        type: 'DEPOSIT',
        amount: inv.total,
        investmentId: inv.id,
        userId: inv.investorId,
        note: `Setoran dana titipan ${inv.code} (simulasi)`,
        idempotencyKey: `deposit:${inv.id}`,
      },
      {
        type: 'MANAGEMENT_FEE',
        amount: inv.managementFee,
        investmentId: inv.id,
        userId: null,
        note: `Biaya pengelolaan 7,5% untuk ${inv.code}`,
        idempotencyKey: `fee:${inv.id}`,
      },
    ]);

    await tx.insert(trees).values(
      Array.from({ length: inv.treeCount }, (_, i) => ({
        code: `${inv.code}-${String(i + 1).padStart(3, '0')}`,
        investmentId: inv.id,
        seq: i + 1,
        status: 'PLANNED' as const,
      })),
    );

    await tx.insert(tasks).values([
      {
        investmentId: inv.id,
        farmerId: pkg.farmerId,
        title: `Tanam ${inv.treeCount} pohon ${speciesName}`,
        activity: 'PENANAMAN',
        instructions: `Siapkan lubang tanam dengan jarak ${inv.spacing} meter, tanam bibit, lalu kirim laporan dengan foto. Catat lokasi tiap pohon bila memungkinkan.`,
        dueDate: new Date(now.getTime() + 14 * DAY),
      },
      {
        investmentId: inv.id,
        farmerId: pkg.farmerId,
        title: `Pupuk pertama ${speciesName}`,
        activity: 'PEMUPUKAN',
        instructions: `Beri pupuk sesuai paket ${inv.fertilizerPlan.toLowerCase()}. Tulis nama pupuk dan takarannya di laporan.`,
        dueDate: new Date(now.getTime() + 45 * DAY),
      },
      {
        investmentId: inv.id,
        farmerId: pkg.farmerId,
        title: `Ukur tinggi dan diameter ${speciesName}`,
        activity: 'PENGUKURAN',
        instructions: 'Ukur tinggi pohon dan diameter batang setinggi dada, lalu foto pohonnya.',
        dueDate: new Date(now.getTime() + 90 * DAY),
      },
    ]);

    await notify(
      tx,
      inv.investorId,
      'funds',
      'Pembayaran diterima',
      `Dana ${rupiah(inv.total)} untuk ${inv.code} sudah masuk dana titipan. Cultivator Online akan mulai menanam.`,
      `/investments/${inv.id}`,
    );
    await notify(
      tx,
      pkg.farmerId,
      'reports',
      'Ada tugas tanam baru',
      `${inv.treeCount} pohon ${speciesName} siap ditanam untuk ${inv.code}.`,
      `/investments/${inv.id}`,
    );
    return paid;
  });
}

export async function cancelInvestment(db: Db, user: UserRow, investmentId: string): Promise<InvestmentRow> {
  return db.transaction(async (tx) => {
    const [inv] = await tx.select().from(investments).where(eq(investments.id, investmentId)).limit(1);
    if (!inv) throw notFound('Investasi');
    if (inv.investorId !== user.id) throw forbidden();
    const [cancelled] = await tx
      .update(investments)
      .set({ status: 'CANCELLED' })
      .where(and(eq(investments.id, inv.id), eq(investments.status, 'PENDING_PAYMENT')))
      .returning();
    if (!cancelled) {
      throw invalidState('Hanya investasi yang belum dibayar yang bisa dibatalkan.');
    }
    await tx
      .update(packages)
      .set({
        availableSlots: sql`${packages.availableSlots} + ${inv.treeCount}`,
        status: sql`CASE WHEN ${packages.status} = 'FULL' THEN 'OPEN' ELSE ${packages.status} END`,
      })
      .where(eq(packages.id, inv.packageId));
    return cancelled;
  });
}

const MILESTONE_LABEL: Record<Milestone, string> = {
  PLANTING: 'tahap tanam (40%)',
  GROWING: 'tahap tumbuh (30%)',
  PRE_HARVEST: 'tahap menjelang panen (30%)',
};

/**
 * Pencairan dana titipan ke petani. Tiap tahap hanya sekali: dijaga oleh kunci baris investasi
 * dan kunci unik buku dana `release:<investasi>:<tahap>`.
 */
export async function releaseMilestone(db: Db, investmentId: string, milestone: Milestone): Promise<InvestmentRow> {
  return db.transaction(async (tx) => {
    const [inv] = await tx.select().from(investments).where(eq(investments.id, investmentId)).for('update').limit(1);
    if (!inv) throw notFound('Investasi');
    if (inv.status === 'PENDING_PAYMENT' || inv.status === 'CANCELLED') {
      throw invalidState('Investasi ini belum dibayar atau sudah dibatalkan.');
    }
    if (milestone === 'PRE_HARVEST' && inv.status !== 'GROWING' && inv.status !== 'HARVESTED') {
      throw invalidState('Tahap menjelang panen hanya bisa dicairkan saat pohon sedang tumbuh atau sudah panen.');
    }
    const needed =
      milestone === 'PLANTING'
        ? (['PENANAMAN'] as const)
        : milestone === 'GROWING'
          ? (['PEMUPUKAN', 'PERAWATAN'] as const)
          : (['PENGUKURAN'] as const);
    const [approved] = await tx
      .select({ id: reports.id })
      .from(reports)
      .where(
        and(eq(reports.investmentId, inv.id), eq(reports.status, 'APPROVED'), inArray(reports.activity, [...needed])),
      )
      .limit(1);
    if (!approved) {
      throw invalidState(
        `Belum ada laporan ${needed.join(' atau ').toLowerCase()} yang disetujui. Tinjau laporan Cultivator Online dulu.`,
      );
    }
    const [pkg] = await tx.select().from(packages).where(eq(packages.id, inv.packageId)).limit(1);
    const amount = releaseAmount(inv.subtotal, milestone);
    const inserted = await tx
      .insert(ledgerEntries)
      .values({
        type: 'RELEASE_TO_FARMER',
        amount,
        investmentId: inv.id,
        userId: pkg!.farmerId,
        milestone,
        note: `Pencairan ${MILESTONE_LABEL[milestone]} untuk ${inv.code}`,
        idempotencyKey: `release:${inv.id}:${milestone}`,
      })
      .onConflictDoNothing({ target: ledgerEntries.idempotencyKey })
      .returning({ id: ledgerEntries.id });
    if (!inserted.length) throw conflict('Tahap ini sudah pernah dicairkan.');
    const [updated] = await tx
      .update(investments)
      .set({ escrowBalance: sql`${investments.escrowBalance} - ${amount}` })
      .where(and(eq(investments.id, inv.id), gte(investments.escrowBalance, amount)))
      .returning();
    if (!updated) throw invalidState('Dana titipan tidak cukup untuk pencairan ini.');
    await notify(
      tx,
      pkg!.farmerId,
      'funds',
      'Dana dicairkan',
      `${rupiah(amount)} untuk ${MILESTONE_LABEL[milestone]} ${inv.code} sudah dicairkan.`,
      `/investments/${inv.id}`,
    );
    await notify(
      tx,
      inv.investorId,
      'funds',
      'Dana titipan dicairkan ke Cultivator Online',
      `${rupiah(amount)} dicairkan untuk ${MILESTONE_LABEL[milestone]} ${inv.code}.`,
      `/investments/${inv.id}`,
    );
    return updated;
  });
}
