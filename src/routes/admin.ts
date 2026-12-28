import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIVITY_TYPES,
  INVESTMENT_STATUSES,
  InvestmentDto,
  LAND_STATUSES,
  LEDGER_TYPES,
  LandDto,
  LedgerEntryDto,
  MILESTONES,
  ORDER_STATUSES,
  OrderDto,
  PACKAGE_STATUSES,
  PackageDto,
  REPORT_STATUSES,
  ROLES,
  ReportDto,
  TaskDto,
  UserDto,
  VERIFICATION_STATUSES,
} from '../contract.js';
import type { Db } from '../db/client.js';
import {
  investments,
  lands,
  ledgerEntries,
  orders,
  packages,
  reports,
  species,
  tasks,
  trees,
  users,
  type PackageRow,
} from '../db/schema.js';
import { maskTail } from '../lib/crypto.js';
import { invalidState, notFound, validation } from '../lib/errors.js';
import { IdParams, PageQuery, listResult, pageOf, type Api } from '../lib/http.js';
import {
  ledgerDto,
  loadInvestments,
  loadLands,
  loadOrders,
  loadPackages,
  loadReports,
  loadTasks,
  userDto,
} from '../serializers.js';
import { notify } from '../services/common.js';
import { releaseMilestone } from '../services/investments.js';
import { reviewReport } from '../services/reports.js';

const ADMIN = ['ADMIN'] as const;
const Decision = z
  .object({ approve: z.boolean(), reason: z.string().trim().max(500).optional() })
  .refine((v) => v.approve || !!v.reason, { message: 'Alasan penolakan wajib diisi', path: ['reason'] });

const pct = z.number().int().min(0).max(100);
const money = z.number().int().positive().max(1_000_000_000_000);
const PackageBody = z.object({
  speciesId: z.uuid(),
  landId: z.uuid(),
  farmerId: z.uuid(),
  title: z.string().trim().min(3).max(150),
  pricePerTree: money,
  totalSlots: z.number().int().min(1).max(1_000_000),
  minTrees: z.number().int().min(1).default(1),
  durationMonths: z.number().int().min(1).max(1200),
  spacingOptions: z.array(z.string().trim().min(1).max(20)).min(1).max(10).optional(),
  shareInvestorPct: pct,
  shareFarmerPct: pct,
  sharePlatformPct: pct,
  projectionLowPerTree: z.number().int().min(0).max(1_000_000_000_000),
  projectionHighPerTree: z.number().int().min(0).max(1_000_000_000_000),
  description: z.string().trim().max(3000).default(''),
  reservedForUserId: z.uuid().nullish(),
});
const PackagePatch = PackageBody.partial().extend({ status: z.enum(['OPEN', 'CLOSED']).optional() });

/** Memeriksa keterkaitan paket: petani, lahan, dan pemilik reservasi. Mengembalikan nilai yang sudah dilengkapi. */
async function checkPackageLinks(
  db: Db,
  p: { speciesId: string; landId: string; farmerId: string; reservedForUserId?: string | null | undefined },
) {
  const [[sp], [land], [farmer]] = await Promise.all([
    db.select().from(species).where(eq(species.id, p.speciesId)).limit(1),
    db.select().from(lands).where(eq(lands.id, p.landId)).limit(1),
    db.select().from(users).where(eq(users.id, p.farmerId)).limit(1),
  ]);
  if (!sp) throw validation('Jenis pohon tidak ditemukan.');
  if (!land) throw validation('Lahan tidak ditemukan.');
  if (!farmer || farmer.role !== 'FARMER') throw validation('farmerId harus akun Cultivator Online.');
  let reservedForUserId = p.reservedForUserId ?? null;
  if (land.purpose === 'PARTNER') {
    if (land.ownerId !== farmer.id) throw validation('Lahan mitra harus milik petani yang mengerjakan paket.');
  } else {
    // Jasa budidaya: paket khusus untuk pemilik lahan.
    reservedForUserId ??= land.ownerId;
    if (reservedForUserId !== land.ownerId) {
      throw validation('Paket di lahan milik penanam hanya bisa direservasi untuk pemilik lahan itu.');
    }
  }
  if (reservedForUserId) {
    const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, reservedForUserId)).limit(1);
    if (!u || u.role !== 'INVESTOR') throw validation('reservedForUserId harus akun penanam.');
  }
  return { sp, land, farmer, reservedForUserId };
}

function checkNumbers(p: { minTrees: number; totalSlots: number; projectionLowPerTree: number; projectionHighPerTree: number }) {
  if (p.minTrees > p.totalSlots) throw validation('Jumlah pohon minimal tidak boleh melebihi total slot.');
  if (p.projectionLowPerTree > p.projectionHighPerTree) {
    throw validation('Proyeksi rendah tidak boleh lebih besar dari proyeksi tinggi.');
  }
}

export function adminRoutes(api: Api) {
  api.auth(
    {
      method: 'GET',
      url: '/admin/summary',
      tag: 'Admin',
      summary: 'Ringkasan antrean dan dana',
      roles: ADMIN,
      response: z.object({
        pendingFarmers: z.number(),
        pendingLands: z.number(),
        pendingReports: z.number(),
        escrowTotal: z.number(),
        fundedInvestments: z.number(),
        treesPlanted: z.number(),
        ordersInProgress: z.number(),
      }),
    },
    async ({ db }) => {
      const [pendingFarmers, pendingLands, pendingReports, [escrow], fundedInvestments, treesPlanted, ordersInProgress] =
        await Promise.all([
          db.$count(users, and(eq(users.role, 'FARMER'), eq(users.verificationStatus, 'PENDING'))),
          db.$count(lands, eq(lands.status, 'SUBMITTED')),
          db.$count(reports, eq(reports.status, 'SUBMITTED')),
          db.select({ total: sql<string>`coalesce(sum(${investments.escrowBalance}), 0)` }).from(investments),
          db.$count(investments, inArray(investments.status, ['FUNDED', 'PLANTING', 'GROWING', 'HARVESTED'])),
          db.$count(trees, inArray(trees.status, ['ALIVE', 'SICK', 'HARVESTED'])),
          db.$count(orders, inArray(orders.status, ['PENDING', 'CONFIRMED', 'SHIPPED'])),
        ]);
      return {
        data: {
          pendingFarmers,
          pendingLands,
          pendingReports,
          escrowTotal: Number(escrow?.total ?? 0),
          fundedInvestments,
          treesPlanted,
          ordersInProgress,
        },
      };
    },
  );

  // ---------- Pengguna ----------
  api.auth(
    {
      method: 'GET',
      url: '/admin/users',
      tag: 'Admin',
      summary: 'Daftar pengguna',
      roles: ADMIN,
      query: PageQuery.extend({
        role: z.enum(ROLES).optional(),
        verificationStatus: z.enum(VERIFICATION_STATUSES).optional(),
      }),
      response: UserDto,
      list: true,
    },
    async ({ db, query, config, baseUrl }) => {
      const where = and(
        query.role ? eq(users.role, query.role) : undefined,
        query.verificationStatus ? eq(users.verificationStatus, query.verificationStatus) : undefined,
      );
      const [rows, total] = await Promise.all([
        db.select().from(users).where(where).orderBy(desc(users.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(users, where),
      ]);
      return listResult(rows.map((u) => userDto(u, config.demoMode, baseUrl)), query, total);
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/admin/users/:id',
      tag: 'Admin',
      summary: 'Detail pengguna dengan data verifikasi. Nomor KTP dan rekening selalu disamarkan',
      roles: ADMIN,
      params: IdParams,
      response: UserDto.extend({
        verification: z
          .object({
            idNumberMasked: z.string().nullable(),
            bankName: z.string().nullable(),
            bankAccountMasked: z.string().nullable(),
            bankHolder: z.string().nullable(),
            ktpUploadId: z.uuid().nullable(),
            submittedAt: z.string().nullable(),
            rejectionReason: z.string().nullable(),
          })
          .nullable(),
      }),
    },
    async ({ db, params, config, baseUrl }) => {
      const [u] = await db.select().from(users).where(eq(users.id, params.id)).limit(1);
      if (!u) throw notFound('Pengguna');
      return {
        data: {
          ...userDto(u, config.demoMode, baseUrl),
          verification: u.verificationSubmittedAt
            ? {
                idNumberMasked: maskTail(u.idNumberLast4, 16),
                bankName: u.bankName,
                bankAccountMasked: maskTail(u.bankAccountLast4, 10),
                bankHolder: u.bankHolder,
                ktpUploadId: u.ktpUploadId,
                submittedAt: u.verificationSubmittedAt.toISOString(),
                rejectionReason: u.verificationReason,
              }
            : null,
        },
      };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/admin/users/:id/verify',
      tag: 'Admin',
      summary: 'Setujui atau tolak verifikasi Cultivator Online (hanya yang PENDING)',
      roles: ADMIN,
      params: IdParams,
      body: Decision,
      response: UserDto,
    },
    async ({ db, params, body, config, baseUrl }) => {
      const row = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(users)
          .set({
            verificationStatus: body.approve ? 'VERIFIED' : 'REJECTED',
            verificationReason: body.approve ? null : (body.reason ?? null),
          })
          .where(and(eq(users.id, params.id), eq(users.verificationStatus, 'PENDING')))
          .returning();
        if (!updated) {
          const [exists] = await tx.select({ id: users.id }).from(users).where(eq(users.id, params.id)).limit(1);
          if (!exists) throw notFound('Pengguna');
          throw invalidState('Pengguna ini tidak sedang menunggu verifikasi.');
        }
        await notify(
          tx,
          updated.id,
          'security',
          body.approve ? 'Akun Anda terverifikasi' : 'Verifikasi belum lolos',
          body.approve
            ? 'Selamat, data Anda sudah diperiksa. Anda bisa mengajukan lahan.'
            : `Alasan: ${body.reason}. Perbaiki data lalu ajukan lagi.`,
          '/me',
        );
        return updated;
      });
      return { data: userDto(row, config.demoMode, baseUrl) };
    },
  );

  // ---------- Lahan ----------
  api.auth(
    {
      method: 'GET',
      url: '/admin/lands',
      tag: 'Admin',
      summary: 'Daftar lahan semua pemilik, dengan dokumen',
      roles: ADMIN,
      query: PageQuery.extend({ status: z.enum(LAND_STATUSES).optional() }),
      response: LandDto,
      list: true,
    },
    async ({ db, query }) => {
      const where = query.status ? eq(lands.status, query.status) : undefined;
      const [rows, total] = await Promise.all([
        db.select().from(lands).where(where).orderBy(desc(lands.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(lands, where),
      ]);
      return listResult(await loadLands(db, rows, true), query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/admin/lands/:id/review',
      tag: 'Admin',
      summary: 'Setujui atau tolak lahan (hanya yang SUBMITTED)',
      roles: ADMIN,
      params: IdParams,
      body: Decision,
      response: LandDto,
    },
    async ({ db, params, body }) => {
      const row = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(lands)
          .set({ status: body.approve ? 'VERIFIED' : 'REJECTED', rejectionReason: body.approve ? null : (body.reason ?? null) })
          .where(and(eq(lands.id, params.id), eq(lands.status, 'SUBMITTED')))
          .returning();
        if (!updated) {
          const [exists] = await tx.select({ id: lands.id }).from(lands).where(eq(lands.id, params.id)).limit(1);
          if (!exists) throw notFound('Lahan');
          throw invalidState('Lahan ini tidak sedang menunggu tinjauan.');
        }
        await notify(
          tx,
          updated.ownerId,
          'reports',
          body.approve ? 'Lahan lolos verifikasi' : 'Lahan belum lolos',
          body.approve
            ? `Lahan "${updated.name}" sudah lolos. Admin akan menyiapkan paket tanam.`
            : `Lahan "${updated.name}" belum lolos. Alasan: ${body.reason}. Perbaiki lalu ajukan lagi.`,
          `/lands/${updated.id}`,
        );
        return updated;
      });
      const [dto] = await loadLands(db, [row], true);
      return { data: dto };
    },
  );

  // ---------- Paket ----------
  api.auth(
    {
      method: 'GET',
      url: '/admin/packages',
      tag: 'Admin',
      summary: 'Semua paket tanam, termasuk draf dan paket khusus',
      roles: ADMIN,
      query: PageQuery.extend({ status: z.enum(PACKAGE_STATUSES).optional() }),
      response: PackageDto,
      list: true,
    },
    async ({ db, query, baseUrl }) => {
      const where = query.status ? eq(packages.status, query.status) : undefined;
      const [rows, total] = await Promise.all([
        db.select().from(packages).where(where).orderBy(desc(packages.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(packages, where),
      ]);
      return listResult(await loadPackages(db, rows, baseUrl), query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/admin/packages',
      tag: 'Admin',
      summary: 'Buat paket tanam (DRAFT)',
      roles: ADMIN,
      body: PackageBody,
      response: PackageDto,
    },
    async ({ db, body, baseUrl }) => {
      checkNumbers(body);
      const links = await checkPackageLinks(db, body);
      const [row] = await db
        .insert(packages)
        .values({
          ...body,
          spacingOptions: body.spacingOptions ?? links.sp.spacingOptions,
          reservedForUserId: links.reservedForUserId,
          availableSlots: body.totalSlots,
          status: 'DRAFT',
        })
        .returning();
      const [dto] = await loadPackages(db, [row!], baseUrl);
      return { status: 201, data: dto };
    },
  );

  api.auth(
    {
      method: 'PATCH',
      url: '/admin/packages/:id',
      tag: 'Admin',
      summary: 'Ubah paket. Draf: semua kolom. Sudah terbit: hanya judul, deskripsi, dan buka/tutup',
      roles: ADMIN,
      params: IdParams,
      body: PackagePatch,
      response: PackageDto,
    },
    async ({ db, params, body, req, baseUrl }) => {
      const sent = new Set(Object.keys((req.body as Record<string, unknown> | null) ?? {}));
      const patch = Object.fromEntries(Object.entries(body).filter(([k, v]) => sent.has(k) && v !== undefined)) as Partial<
        z.output<typeof PackagePatch>
      >;
      const row = await db.transaction(async (tx) => {
        const [pkg] = await tx.select().from(packages).where(eq(packages.id, params.id)).for('update').limit(1);
        if (!pkg) throw notFound('Paket tanam');
        let set: Partial<PackageRow>;
        if (pkg.status === 'DRAFT') {
          if (patch.status) throw invalidState('Draf diterbitkan lewat tombol terbitkan, bukan dengan mengubah status.');
          const merged = { ...pkg, ...patch };
          checkNumbers(merged);
          const links = await checkPackageLinks(tx, merged);
          set = { ...patch, reservedForUserId: links.reservedForUserId, availableSlots: merged.totalSlots };
        } else {
          const { title, description, status, ...locked } = patch;
          if (Object.keys(locked).length) {
            throw invalidState(
              'Paket yang sudah terbit hanya bisa diubah judul, deskripsi, dan statusnya, karena harga dan bagi hasil sudah mengikat penanam.',
            );
          }
          set = { ...(title ? { title } : {}), ...(description !== undefined ? { description } : {}) };
          if (status === 'CLOSED') set.status = 'CLOSED';
          if (status === 'OPEN') set.status = pkg.availableSlots > 0 ? 'OPEN' : 'FULL';
        }
        if (!Object.keys(set).length) return pkg;
        const [updated] = await tx.update(packages).set(set).where(eq(packages.id, pkg.id)).returning();
        return updated!;
      });
      const [dto] = await loadPackages(db, [row], baseUrl);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/admin/packages/:id/publish',
      tag: 'Admin',
      summary: 'Terbitkan paket: lahan dan Cultivator Online harus VERIFIED, bagi hasil berjumlah 100',
      roles: ADMIN,
      params: IdParams,
      response: PackageDto,
    },
    async ({ db, params, baseUrl }) => {
      const row = await db.transaction(async (tx) => {
        const [pkg] = await tx.select().from(packages).where(eq(packages.id, params.id)).for('update').limit(1);
        if (!pkg) throw notFound('Paket tanam');
        if (pkg.status !== 'DRAFT') throw invalidState('Paket ini sudah pernah diterbitkan.');
        const [[land], [farmer]] = await Promise.all([
          tx.select().from(lands).where(eq(lands.id, pkg.landId)).limit(1),
          tx.select().from(users).where(eq(users.id, pkg.farmerId)).limit(1),
        ]);
        if (land?.status !== 'VERIFIED') throw invalidState('Lahan paket ini belum lolos verifikasi.');
        if (farmer?.verificationStatus !== 'VERIFIED') throw invalidState('Cultivator Online paket ini belum terverifikasi.');
        if (pkg.shareInvestorPct + pkg.shareFarmerPct + pkg.sharePlatformPct !== 100) {
          throw invalidState('Bagi hasil penanam, Cultivator Online, dan NANDUR harus berjumlah tepat 100%.');
        }
        const [updated] = await tx.update(packages).set({ status: 'OPEN' }).where(eq(packages.id, pkg.id)).returning();
        if (pkg.reservedForUserId) {
          await notify(
            tx,
            pkg.reservedForUserId,
            'reports',
            'Paket khusus untuk lahan Anda sudah siap',
            `"${pkg.title}" sudah bisa dipesan di menu Tanam.`,
            `/packages/${pkg.id}`,
          );
        }
        return updated!;
      });
      const [dto] = await loadPackages(db, [row], baseUrl);
      return { data: dto };
    },
  );

  // ---------- Investasi, pencairan, tugas ----------
  api.auth(
    {
      method: 'GET',
      url: '/admin/investments',
      tag: 'Admin',
      summary: 'Semua investasi',
      roles: ADMIN,
      query: PageQuery.extend({ status: z.enum(INVESTMENT_STATUSES).optional() }),
      response: InvestmentDto,
      list: true,
    },
    async ({ db, query, baseUrl }) => {
      const where = query.status ? eq(investments.status, query.status) : undefined;
      const [rows, total] = await Promise.all([
        db.select().from(investments).where(where).orderBy(desc(investments.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(investments, where),
      ]);
      return listResult(await loadInvestments(db, rows, baseUrl), query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/admin/investments/:id/release',
      tag: 'Admin',
      summary: 'Cairkan dana titipan ke Cultivator Online per tahap (40/30/30). Perlu laporan disetujui; tiap tahap sekali',
      roles: ADMIN,
      params: IdParams,
      body: z.object({ milestone: z.enum(MILESTONES) }),
      response: InvestmentDto,
    },
    async ({ db, params, body, baseUrl }) => {
      const row = await releaseMilestone(db, params.id, body.milestone);
      const [dto] = await loadInvestments(db, [row], baseUrl);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/admin/tasks',
      tag: 'Admin',
      summary: 'Beri tugas kepada Cultivator Online yang mengerjakan investasi',
      roles: ADMIN,
      body: z.object({
        investmentId: z.uuid(),
        title: z.string().trim().min(3).max(150),
        activity: z.enum(ACTIVITY_TYPES),
        instructions: z.string().trim().max(2000).default(''),
        dueDate: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
      }),
      response: TaskDto,
    },
    async ({ db, body }) => {
      const [found] = await db
        .select({ status: investments.status, farmerId: packages.farmerId })
        .from(investments)
        .innerJoin(packages, eq(packages.id, investments.packageId))
        .where(eq(investments.id, body.investmentId))
        .limit(1);
      if (!found) throw notFound('Investasi');
      if (['PENDING_PAYMENT', 'CANCELLED', 'COMPLETED'].includes(found.status)) {
        throw invalidState('Tugas hanya bisa dibuat untuk investasi yang sedang berjalan.');
      }
      const row = await db.transaction(async (tx) => {
        const [task] = await tx
          .insert(tasks)
          .values({ ...body, farmerId: found.farmerId })
          .returning();
        await notify(tx, found.farmerId, 'reports', 'Tugas baru', body.title, `/tasks/${task!.id}`);
        return task!;
      });
      const [dto] = await loadTasks(db, [row]);
      return { status: 201, data: dto };
    },
  );

  // ---------- Laporan ----------
  api.auth(
    {
      method: 'GET',
      url: '/admin/reports',
      tag: 'Admin',
      summary: 'Semua laporan Cultivator Online',
      roles: ADMIN,
      query: PageQuery.extend({ status: z.enum(REPORT_STATUSES).optional(), investmentId: z.uuid().optional() }),
      response: ReportDto,
      list: true,
    },
    async ({ db, query, baseUrl }) => {
      const where = and(
        query.status ? eq(reports.status, query.status) : undefined,
        query.investmentId ? eq(reports.investmentId, query.investmentId) : undefined,
      );
      const [rows, total] = await Promise.all([
        db.select().from(reports).where(where).orderBy(desc(reports.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(reports, where),
      ]);
      return listResult(await loadReports(db, rows, baseUrl), query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/admin/reports/:id/review',
      tag: 'Admin',
      summary: 'Tinjau laporan: setujui atau minta perbaikan. Persetujuan memperbarui investasi dan pohon',
      roles: ADMIN,
      params: IdParams,
      body: z.object({
        status: z.enum(['APPROVED', 'NEEDS_REVISION']),
        reviewNote: z.string().trim().max(1000).optional(),
        recommendation: z.string().trim().max(1000).optional(),
      }),
      response: ReportDto,
    },
    async ({ db, params, body, baseUrl }) => {
      const row = await reviewReport(db, params.id, body);
      const [dto] = await loadReports(db, [row], baseUrl);
      return { data: dto };
    },
  );

  // ---------- Buku dana dan pesanan ----------
  api.auth(
    {
      method: 'GET',
      url: '/admin/ledger',
      tag: 'Admin',
      summary: 'Buku dana: seluruh catatan uang',
      roles: ADMIN,
      query: PageQuery.extend({ type: z.enum(LEDGER_TYPES).optional(), investmentId: z.uuid().optional() }),
      response: LedgerEntryDto,
      list: true,
    },
    async ({ db, query }) => {
      const conds: (SQL | undefined)[] = [
        query.type ? eq(ledgerEntries.type, query.type) : undefined,
        query.investmentId ? eq(ledgerEntries.investmentId, query.investmentId) : undefined,
      ];
      const where = and(...conds);
      const [rows, total] = await Promise.all([
        db.select().from(ledgerEntries).where(where).orderBy(desc(ledgerEntries.createdAt), desc(ledgerEntries.id)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(ledgerEntries, where),
      ]);
      return listResult(rows.map(ledgerDto), query, total);
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/admin/orders',
      tag: 'Admin',
      summary: 'Semua pesanan pasar',
      roles: ADMIN,
      query: PageQuery.extend({ status: z.enum(ORDER_STATUSES).optional() }),
      response: OrderDto,
      list: true,
    },
    async ({ db, query, baseUrl }) => {
      const where = query.status ? eq(orders.status, query.status) : undefined;
      const [rows, total] = await Promise.all([
        db.select().from(orders).where(where).orderBy(desc(orders.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(orders, where),
      ]);
      return listResult(await loadOrders(db, rows, baseUrl), query, total);
    },
  );
}
