import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ActivityType, Condition } from '../contract.js';
import type { Db } from '../db/client.js';
import { investments, packages, reports, trees, type ReportRow, type UserRow } from '../db/schema.js';
import { conflict, forbidden, invalidState, notFound, validation } from '../lib/errors.js';
import { claimUploads, notify } from './common.js';

export interface ReportFields {
  treeId?: string | null | undefined;
  activity: ActivityType;
  occurredAt: Date;
  notes: string;
  heightCm?: number | null | undefined;
  diameterCm?: number | null | undefined;
  condition?: Condition | null | undefined;
  leafCondition?: Condition | null | undefined;
  stemCondition?: Condition | null | undefined;
  hasFlower?: boolean | undefined;
  hasFruit?: boolean | undefined;
  inputName?: string | null | undefined;
  inputDose?: string | null | undefined;
  lat?: number | null | undefined;
  lng?: number | null | undefined;
  photoIds: string[];
}

export interface CreateReportInput extends ReportFields {
  clientId: string;
  investmentId: string;
}

const ACTIVITY_LABEL: Record<ActivityType, string> = {
  PENANAMAN: 'penanaman',
  PEMUPUKAN: 'pemupukan',
  PERAWATAN: 'perawatan',
  PENGENDALIAN_HAMA: 'pengendalian hama',
  PENGUKURAN: 'pengukuran',
  PANEN: 'panen',
};

async function assertTreeInInvestment(db: Db, treeId: string | null | undefined, investmentId: string) {
  if (!treeId) return;
  const [t] = await db
    .select({ id: trees.id })
    .from(trees)
    .where(and(eq(trees.id, treeId), eq(trees.investmentId, investmentId)))
    .limit(1);
  if (!t) throw validation('Pohon yang dipilih bukan bagian dari investasi ini.');
}

/**
 * Membuat laporan. `clientId` dibuat di perangkat: kiriman ulang dengan clientId yang sama
 * mengembalikan laporan lama (`created: false`) tanpa efek samping.
 */
export async function createReport(
  db: Db,
  farmer: UserRow,
  input: CreateReportInput,
): Promise<{ report: ReportRow; created: boolean }> {
  return db.transaction(async (tx) => {
    const findExisting = async () => {
      const [old] = await tx.select().from(reports).where(eq(reports.clientId, input.clientId)).limit(1);
      if (old && old.farmerId !== farmer.id) throw conflict('Kode laporan ini sudah dipakai. Buat laporan baru.');
      return old;
    };
    const existing = await findExisting();
    if (existing) return { report: existing, created: false };

    const [inv] = await tx.select().from(investments).where(eq(investments.id, input.investmentId)).limit(1);
    if (!inv) throw notFound('Investasi');
    const [pkg] = await tx.select().from(packages).where(eq(packages.id, inv.packageId)).limit(1);
    if (!pkg || pkg.farmerId !== farmer.id) throw forbidden('Investasi ini tidak Anda kerjakan.');
    if (!['FUNDED', 'PLANTING', 'GROWING', 'HARVESTED'].includes(inv.status)) {
      throw invalidState('Investasi ini belum dibayar atau sudah selesai, jadi belum bisa dilaporkan.');
    }
    await assertTreeInInvestment(tx, input.treeId, inv.id);
    await claimUploads(tx, farmer, input.photoIds, 'PUBLIC');

    const [row] = await tx
      .insert(reports)
      .values({
        clientId: input.clientId,
        investmentId: inv.id,
        treeId: input.treeId ?? null,
        farmerId: farmer.id,
        activity: input.activity,
        occurredAt: input.occurredAt,
        notes: input.notes,
        heightCm: input.heightCm ?? null,
        diameterCm: input.diameterCm ?? null,
        condition: input.condition ?? null,
        leafCondition: input.leafCondition ?? null,
        stemCondition: input.stemCondition ?? null,
        hasFlower: input.hasFlower ?? false,
        hasFruit: input.hasFruit ?? false,
        inputName: input.inputName ?? null,
        inputDose: input.inputDose ?? null,
        lat: input.lat ?? null,
        lng: input.lng ?? null,
        photoIds: input.photoIds,
      })
      .onConflictDoNothing({ target: reports.clientId })
      .returning();
    if (!row) {
      const raced = await findExisting();
      return { report: raced!, created: false };
    }
    if (input.activity === 'PENANAMAN') {
      await tx
        .update(investments)
        .set({ status: 'PLANTING' })
        .where(and(eq(investments.id, inv.id), eq(investments.status, 'FUNDED')));
    }
    return { report: row, created: true };
  });
}

/** Perbaikan laporan: hanya saat NEEDS_REVISION, lalu kembali SUBMITTED. */
export async function reviseReport(
  db: Db,
  farmer: UserRow,
  reportId: string,
  patch: Partial<ReportFields>,
): Promise<ReportRow> {
  return db.transaction(async (tx) => {
    const [rep] = await tx.select().from(reports).where(eq(reports.id, reportId)).limit(1);
    if (!rep) throw notFound('Laporan');
    if (rep.farmerId !== farmer.id) throw forbidden();
    if (rep.status !== 'NEEDS_REVISION') {
      throw invalidState('Laporan hanya bisa diubah bila admin meminta perbaikan.');
    }
    if (patch.treeId !== undefined) await assertTreeInInvestment(tx, patch.treeId, rep.investmentId);
    if (patch.photoIds) await claimUploads(tx, farmer, patch.photoIds, 'PUBLIC');
    const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const [row] = await tx
      .update(reports)
      .set({ ...defined, status: 'SUBMITTED' })
      .where(and(eq(reports.id, rep.id), eq(reports.status, 'NEEDS_REVISION')))
      .returning();
    if (!row) throw invalidState('Laporan baru saja berubah. Muat ulang lalu coba lagi.');
    return row;
  });
}

/** Tinjauan admin. Hanya laporan SUBMITTED; efek ke investasi dan pohon terjadi dalam transaksi yang sama. */
export async function reviewReport(
  db: Db,
  reportId: string,
  input: { status: 'APPROVED' | 'NEEDS_REVISION'; reviewNote?: string | undefined; recommendation?: string | undefined },
): Promise<ReportRow> {
  return db.transaction(async (tx) => {
    const [rep] = await tx
      .update(reports)
      .set({
        status: input.status,
        reviewNote: input.reviewNote ?? null,
        recommendation: input.recommendation ?? null,
      })
      .where(and(eq(reports.id, reportId), eq(reports.status, 'SUBMITTED')))
      .returning();
    if (!rep) {
      const [exists] = await tx.select({ id: reports.id }).from(reports).where(eq(reports.id, reportId)).limit(1);
      if (!exists) throw notFound('Laporan');
      throw invalidState('Laporan ini sudah ditinjau atau sedang menunggu perbaikan Cultivator Online.');
    }
    const [inv] = await tx.select().from(investments).where(eq(investments.id, rep.investmentId)).limit(1);
    const label = ACTIVITY_LABEL[rep.activity];

    if (input.status === 'NEEDS_REVISION') {
      await notify(
        tx,
        rep.farmerId,
        'reports',
        'Laporan perlu diperbaiki',
        input.reviewNote ?? `Laporan ${label} Anda perlu diperbaiki. Buka laporan untuk melihat catatannya.`,
        `/reports/${rep.id}`,
      );
      return rep;
    }

    const treeScope = rep.treeId
      ? eq(trees.id, rep.treeId)
      : eq(trees.investmentId, rep.investmentId);

    if (rep.activity === 'PENANAMAN') {
      await tx
        .update(investments)
        .set({ status: 'GROWING', plantedAt: inv!.plantedAt ?? rep.occurredAt })
        .where(and(eq(investments.id, rep.investmentId), inArray(investments.status, ['FUNDED', 'PLANTING'])));
      await tx
        .update(trees)
        .set({ status: 'ALIVE', plantedAt: rep.occurredAt })
        .where(and(treeScope, eq(trees.status, 'PLANNED')));
    }
    if (rep.activity === 'PENGUKURAN') {
      const size = {
        ...(rep.heightCm !== null ? { latestHeightCm: rep.heightCm } : {}),
        ...(rep.diameterCm !== null ? { latestDiameterCm: rep.diameterCm } : {}),
      };
      if (Object.keys(size).length) await tx.update(trees).set(size).where(treeScope);
    }
    const photo = rep.photoIds[0];
    if (photo) await tx.update(trees).set({ latestPhotoUploadId: photo }).where(treeScope);
    if (rep.treeId && rep.lat !== null && rep.lng !== null) {
      await tx
        .update(trees)
        .set({ lat: rep.lat, lng: rep.lng })
        .where(and(eq(trees.id, rep.treeId), isNull(trees.lat)));
    }

    await notify(tx, rep.farmerId, 'reports', 'Laporan disetujui', `Laporan ${label} Anda sudah disetujui.`, `/reports/${rep.id}`);
    await notify(
      tx,
      inv!.investorId,
      'reports',
      'Kabar baru dari kebun',
      `Laporan ${label} untuk ${inv!.code} sudah diperiksa dan disetujui.`,
      `/investments/${inv!.id}`,
    );
    return rep;
  });
}
