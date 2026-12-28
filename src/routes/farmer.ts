import { and, asc, desc, eq, inArray, lt, notInArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIVITY_TYPES,
  CONDITIONS,
  HarvestDto,
  PRODUCT_TYPES,
  REPORT_STATUSES,
  ReportDto,
  TASK_STATUSES,
  TaskDto,
  TreeDto,
} from '../contract.js';
import {
  harvestInvestments,
  harvests,
  investments,
  ledgerEntries,
  packages,
  reports,
  species,
  tasks,
  trees,
} from '../db/schema.js';
import { forbidden, notFound, validation } from '../lib/errors.js';
import { IdParams, PageQuery, listResult, pageOf, type Api } from '../lib/http.js';
import { loadHarvests, loadReports, loadTasks, treeDto } from '../serializers.js';
import { createHarvest } from '../services/market.js';
import { createReport, reviseReport } from '../services/reports.js';

const when = z.iso
  .datetime({ offset: true })
  .transform((v) => new Date(v))
  .refine((d) => d.getTime() <= Date.now() + 24 * 3600 * 1000, 'Tanggal tidak boleh di masa depan');
const optText = (max: number) => z.string().trim().max(max).nullish();

const ReportFields = z.object({
  treeId: z.uuid().nullish(),
  activity: z.enum(ACTIVITY_TYPES),
  occurredAt: when,
  notes: z.string().trim().max(2000).default(''),
  heightCm: z.number().positive().max(10_000).nullish(),
  diameterCm: z.number().positive().max(1_000).nullish(),
  condition: z.enum(CONDITIONS).nullish(),
  leafCondition: z.enum(CONDITIONS).nullish(),
  stemCondition: z.enum(CONDITIONS).nullish(),
  hasFlower: z.boolean().optional(),
  hasFruit: z.boolean().optional(),
  inputName: optText(120),
  inputDose: optText(120),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  photoIds: z.array(z.uuid()).max(6).default([]),
});
const ReportBody = ReportFields.extend({ clientId: z.uuid(), investmentId: z.uuid() });
const ReportPatch = z.object({
  treeId: z.uuid().nullish(),
  activity: z.enum(ACTIVITY_TYPES).optional(),
  occurredAt: when.optional(),
  notes: z.string().trim().max(2000).optional(),
  heightCm: z.number().positive().max(10_000).nullish(),
  diameterCm: z.number().positive().max(1_000).nullish(),
  condition: z.enum(CONDITIONS).nullish(),
  leafCondition: z.enum(CONDITIONS).nullish(),
  stemCondition: z.enum(CONDITIONS).nullish(),
  hasFlower: z.boolean().optional(),
  hasFruit: z.boolean().optional(),
  inputName: optText(120),
  inputDose: optText(120),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  photoIds: z.array(z.uuid()).max(6).optional(),
});

export function farmerRoutes(api: Api) {
  api.auth(
    {
      method: 'GET',
      url: '/farmer/summary',
      tag: 'Cultivator Online',
      summary: 'Ringkasan Cultivator Online',
      roles: ['FARMER'],
      response: z.object({
        activeInvestments: z.number(),
        openTasks: z.number(),
        overdueTasks: z.number(),
        reportsNeedingRevision: z.number(),
        totalReleased: z.number(),
      }),
    },
    async ({ db, user }) => {
      const myPackages = db.select({ id: packages.id }).from(packages).where(eq(packages.farmerId, user.id));
      const open = and(eq(tasks.farmerId, user.id), eq(tasks.status, 'TODO'));
      const [activeInvestments, openTasks, overdueTasks, reportsNeedingRevision, [released]] = await Promise.all([
        db.$count(
          investments,
          and(inArray(investments.packageId, myPackages), inArray(investments.status, ['FUNDED', 'PLANTING', 'GROWING', 'HARVESTED'])),
        ),
        db.$count(tasks, open),
        db.$count(tasks, and(open, lt(tasks.dueDate, new Date()))),
        db.$count(reports, and(eq(reports.farmerId, user.id), eq(reports.status, 'NEEDS_REVISION'))),
        db
          .select({ total: sql<string>`coalesce(sum(${ledgerEntries.amount}), 0)` })
          .from(ledgerEntries)
          .where(and(eq(ledgerEntries.type, 'RELEASE_TO_FARMER'), eq(ledgerEntries.userId, user.id))),
      ]);
      return {
        data: { activeInvestments, openTasks, overdueTasks, reportsNeedingRevision, totalReleased: Number(released?.total ?? 0) },
      };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/tasks',
      tag: 'Cultivator Online',
      summary: 'Cultivator Online: tugasnya. Penanam: tugas di investasinya. Tenggat terdekat dulu',
      roles: ['FARMER', 'INVESTOR'],
      query: PageQuery.extend({ status: z.enum(TASK_STATUSES).optional() }),
      response: TaskDto,
      list: true,
    },
    async ({ db, user, query }) => {
      const milik =
        user.role === 'INVESTOR'
          ? inArray(tasks.investmentId, db.select({ id: investments.id }).from(investments).where(eq(investments.investorId, user.id)))
          : eq(tasks.farmerId, user.id);
      const where = and(milik, query.status ? eq(tasks.status, query.status) : undefined);
      const [rows, total] = await Promise.all([
        db.select().from(tasks).where(where).orderBy(desc(tasks.status), asc(tasks.dueDate)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(tasks, where),
      ]);
      return listResult(await loadTasks(db, rows), query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/tasks/:id/done',
      tag: 'Cultivator Online',
      summary: 'Tandai tugas selesai (aman dipanggil ulang)',
      roles: ['FARMER'],
      params: IdParams,
      response: TaskDto,
    },
    async ({ db, user, params }) => {
      const [task] = await db.select().from(tasks).where(eq(tasks.id, params.id)).limit(1);
      if (!task) throw notFound('Tugas');
      if (task.farmerId !== user.id) throw forbidden();
      const [row] =
        task.status === 'DONE'
          ? [task]
          : await db.update(tasks).set({ status: 'DONE', doneAt: new Date() }).where(eq(tasks.id, task.id)).returning();
      const [dto] = await loadTasks(db, [row!]);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'PATCH',
      url: '/trees/:id/location',
      tag: 'Cultivator Online',
      summary: 'Catat koordinat pohon',
      roles: ['FARMER'],
      params: IdParams,
      body: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
      response: TreeDto,
    },
    async ({ db, user, params, body, baseUrl }) => {
      const [found] = await db
        .select({ tree: trees, farmerId: packages.farmerId, speciesName: species.name })
        .from(trees)
        .innerJoin(investments, eq(investments.id, trees.investmentId))
        .innerJoin(packages, eq(packages.id, investments.packageId))
        .innerJoin(species, eq(species.id, packages.speciesId))
        .where(eq(trees.id, params.id))
        .limit(1);
      if (!found) throw notFound('Pohon');
      if (found.farmerId !== user.id) throw forbidden('Pohon ini tidak Anda kerjakan.');
      const [row] = await db.update(trees).set({ lat: body.lat, lng: body.lng }).where(eq(trees.id, params.id)).returning();
      return { data: treeDto(row!, found.speciesName, baseUrl) };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/reports',
      tag: 'Cultivator Online',
      summary: 'Kirim laporan. clientId yang sama mengembalikan laporan lama dengan 200 (baru: 201)',
      roles: ['FARMER'],
      body: ReportBody,
      response: ReportDto,
    },
    async ({ db, user, body, baseUrl }) => {
      if ((body.lat ?? null) === null !== ((body.lng ?? null) === null)) throw validation('lat dan lng harus diisi bersamaan.');
      const { report, created } = await createReport(db, user, body);
      const [dto] = await loadReports(db, [report], baseUrl);
      return { status: created ? 201 : 200, data: dto };
    },
  );

  api.auth(
    {
      method: 'PATCH',
      url: '/reports/:id',
      tag: 'Cultivator Online',
      summary: 'Perbaiki laporan (hanya NEEDS_REVISION); kembali SUBMITTED',
      roles: ['FARMER'],
      params: IdParams,
      body: ReportPatch,
      response: ReportDto,
    },
    async ({ db, user, params, body, baseUrl }) => {
      const row = await reviseReport(db, user, params.id, body);
      const [dto] = await loadReports(db, [row], baseUrl);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/reports',
      tag: 'Cultivator Online',
      summary: 'Laporan milik sendiri',
      roles: ['FARMER'],
      query: PageQuery.extend({ status: z.enum(REPORT_STATUSES).optional(), investmentId: z.uuid().optional() }),
      response: ReportDto,
      list: true,
    },
    async ({ db, user, query, baseUrl }) => {
      const where = and(
        eq(reports.farmerId, user.id),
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
      url: '/harvests',
      tag: 'Cultivator Online',
      summary: 'Catat panen. Investasi GROWING pada paket itu menjadi HARVESTED',
      roles: ['FARMER'],
      body: z.object({
        packageId: z.uuid(),
        productType: z.enum(PRODUCT_TYPES),
        quantity: z.number().int().positive().max(100_000_000),
        unit: z.string().trim().min(1).max(20),
        harvestedAt: when,
        notes: z.string().trim().max(1000).default(''),
      }),
      response: HarvestDto,
    },
    async ({ db, user, body }) => {
      const row = await createHarvest(db, user, body);
      const [dto] = await loadHarvests(db, [row]);
      return { status: 201, data: dto };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/harvests',
      tag: 'Cultivator Online',
      summary: 'Cultivator Online: panen miliknya. Penanam: panen dari investasinya. Admin: semua',
      roles: ['FARMER', 'INVESTOR', 'ADMIN'],
      query: PageQuery.extend({ packageId: z.uuid().optional() }),
      response: HarvestDto,
      list: true,
    },
    async ({ db, user, query }) => {
      const conds: (SQL | undefined)[] = [query.packageId ? eq(harvests.packageId, query.packageId) : undefined];
      if (user.role === 'FARMER') conds.push(eq(harvests.farmerId, user.id));
      if (user.role === 'INVESTOR') {
        conds.push(
          inArray(
            harvests.id,
            db
              .select({ id: harvestInvestments.harvestId })
              .from(harvestInvestments)
              .innerJoin(investments, eq(investments.id, harvestInvestments.investmentId))
              .where(and(eq(investments.investorId, user.id), notInArray(investments.status, ['CANCELLED']))),
          ),
        );
      }
      const where = and(...conds);
      const [rows, total] = await Promise.all([
        db.select().from(harvests).where(where).orderBy(desc(harvests.harvestedAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(harvests, where),
      ]);
      return listResult(await loadHarvests(db, rows), query, total);
    },
  );
}
