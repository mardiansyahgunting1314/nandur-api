import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Condition } from '../contract.js';
import type { Db } from '../db/client.js';
import { inspections, investments, lands, packages, species, users, type UserRow } from '../db/schema.js';
import { conflict, invalidState, notFound, validation } from '../lib/errors.js';
import { claimUploads, notify } from './common.js';

/** Jarak antar kunjungan tim monitoring. */
export const VISIT_INTERVAL_MONTHS = 3;

/** Hari kalender WIB dari sebuah waktu. */
export const dayOf = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Menambah bulan; 30 November + 3 bulan menjadi hari terakhir Februari, bukan awal Maret. */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Semua kebun yang sedang tumbuh, yang paling dekat jadwalnya dulu. */
export async function loadSchedule(db: Db, now = new Date()) {
  const last = db
    .select({ investmentId: inspections.investmentId, day: sql<string>`max(${inspections.visitedOn})::text`.as('last_day') })
    .from(inspections)
    .groupBy(inspections.investmentId)
    .as('last_visit');
  const rows = await db
    .select({
      investmentId: investments.id,
      investmentCode: investments.code,
      packageTitle: packages.title,
      speciesName: species.name,
      treeCount: investments.treeCount,
      land: { name: lands.name, district: lands.district, regency: lands.regency, province: lands.province, access: lands.access },
      plantedAt: investments.plantedAt,
      lastVisitOn: last.day,
    })
    .from(investments)
    .innerJoin(packages, eq(packages.id, investments.packageId))
    .innerJoin(species, eq(species.id, packages.speciesId))
    .innerJoin(lands, eq(lands.id, packages.landId))
    .leftJoin(last, eq(last.investmentId, investments.id))
    .where(and(eq(investments.status, 'GROWING'), isNotNull(investments.plantedAt)));
  const today = dayOf(now);
  return rows
    .map(({ plantedAt, lastVisitOn, ...r }) => {
      const plantedOn = dayOf(plantedAt!);
      const nextVisitOn = addMonths(lastVisitOn ?? plantedOn, VISIT_INTERVAL_MONTHS);
      return { ...r, plantedOn, lastVisitOn: lastVisitOn ?? null, nextVisitOn, overdue: nextVisitOn < today };
    })
    .sort((a, b) => a.nextVisitOn.localeCompare(b.nextVisitOn) || a.investmentCode.localeCompare(b.investmentCode));
}

export interface InspectionInput {
  investmentId: string;
  visitedOn: string;
  aliveCount: number;
  avgHeightCm?: number | null | undefined;
  avgDiameterCm?: number | null | undefined;
  condition: Condition;
  notes: string;
  photoIds: string[];
}

/** Mencatat satu kunjungan. Hasilnya langsung terlihat oleh penanam dan Cultivator Online. */
export async function createInspection(db: Db, monitor: UserRow, input: InspectionInput, now = new Date()) {
  return db.transaction(async (tx) => {
    const [inv] = await tx.select().from(investments).where(eq(investments.id, input.investmentId)).limit(1);
    if (!inv) throw notFound('Investasi');
    if (inv.status !== 'GROWING' || !inv.plantedAt) {
      throw invalidState('Monitoring kondisi hanya untuk kebun yang pohonnya sedang tumbuh.');
    }
    if (input.visitedOn > dayOf(now)) throw validation('Tanggal kunjungan tidak boleh di masa depan.', { visitedOn: 'Tidak boleh di masa depan.' });
    if (input.visitedOn < dayOf(inv.plantedAt)) {
      throw validation('Tanggal kunjungan lebih awal dari tanggal tanam.', { visitedOn: 'Lebih awal dari tanggal tanam.' });
    }
    if (input.aliveCount > inv.treeCount) {
      throw validation(`Kebun ini hanya berisi ${inv.treeCount} pohon.`, { aliveCount: `Paling banyak ${inv.treeCount} pohon.` });
    }
    await claimUploads(tx, monitor, input.photoIds, 'PUBLIC');
    const [row] = await tx
      .insert(inspections)
      .values({
        ...input,
        avgHeightCm: input.avgHeightCm ?? null,
        avgDiameterCm: input.avgDiameterCm ?? null,
        monitorId: monitor.id,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw conflict('Kunjungan ke kebun ini pada tanggal itu sudah dicatat.');
    const [pkg] = await tx.select({ farmerId: packages.farmerId }).from(packages).where(eq(packages.id, inv.packageId)).limit(1);
    const text = `Tim monitoring mengunjungi ${inv.code}: ${input.aliveCount} dari ${inv.treeCount} pohon hidup.`;
    await notify(tx, inv.investorId, 'reports', 'Hasil monitoring kondisi', text, `/investments/${inv.id}`);
    if (pkg) await notify(tx, pkg.farmerId, 'reports', 'Hasil monitoring kondisi', text);
    return row;
  });
}

export async function loadInspections(
  db: Db,
  filter: { investmentId?: string | undefined },
  page: { limit: number; offset: number },
  photoUrl: (id: string) => string,
) {
  const where = filter.investmentId ? eq(inspections.investmentId, filter.investmentId) : undefined;
  const [rows, total] = await Promise.all([
    db.select().from(inspections).where(where).orderBy(desc(inspections.visitedOn), desc(inspections.createdAt)).limit(page.limit).offset(page.offset),
    db.$count(inspections, where),
  ]);
  if (!rows.length) return { items: [], total };
  const [invs, people] = await Promise.all([
    db
      .select({ id: investments.id, code: investments.code, treeCount: investments.treeCount, title: packages.title })
      .from(investments)
      .innerJoin(packages, eq(packages.id, investments.packageId))
      .where(inArray(investments.id, rows.map((r) => r.investmentId))),
    db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, rows.map((r) => r.monitorId))),
  ]);
  const inv = new Map(invs.map((i) => [i.id, i]));
  const names = new Map(people.map((p) => [p.id, p.name]));
  const items = rows.map((r) => ({
    id: r.id,
    investmentId: r.investmentId,
    investmentCode: inv.get(r.investmentId)!.code,
    packageTitle: inv.get(r.investmentId)!.title,
    monitor: { id: r.monitorId, name: names.get(r.monitorId) ?? '' },
    visitedOn: r.visitedOn,
    treeCount: inv.get(r.investmentId)!.treeCount,
    aliveCount: r.aliveCount,
    avgHeightCm: r.avgHeightCm,
    avgDiameterCm: r.avgDiameterCm,
    condition: r.condition,
    notes: r.notes,
    photos: r.photoIds.map((id) => ({ id, url: photoUrl(id) })),
    createdAt: r.createdAt.toISOString(),
  }));
  return { items, total };
}
