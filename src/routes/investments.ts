import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  CARE_PLANS,
  FERTILIZER_PLANS,
  HARVEST_METHODS,
  INVESTMENT_STATUSES,
  InvestmentDto,
  LedgerEntryDto,
  QuoteDto,
  ReportDto,
  TreeDetailDto,
  TreeDto,
} from '../contract.js';
import type { Db } from '../db/client.js';
import {
  investments,
  ledgerEntries,
  packages,
  reports,
  species,
  trees,
  type InvestmentRow,
  type PackageRow,
  type UserRow,
} from '../db/schema.js';
import { forbidden, notFound, validation } from '../lib/errors.js';
import { BigPageQuery, IdParams, PageQuery, listResult, pageOf, type Api } from '../lib/http.js';
import { ledgerDto, loadInvestments, loadReports, treeDto } from '../serializers.js';
import { cancelInvestment, createInvestment, paySimulated, quoteInvestment } from '../services/investments.js';

const InvestBody = z.object({
  packageId: z.uuid(),
  treeCount: z.number().int().min(1).max(100_000),
  spacing: z.string().trim().min(1).max(20),
  fertilizerPlan: z.enum(FERTILIZER_PLANS),
  carePlan: z.enum(CARE_PLANS),
  harvestMethod: z.enum(HARVEST_METHODS),
});

/** Investasi boleh dibuka oleh penanam pemiliknya, petani yang mengerjakan paketnya, dan admin. */
export async function accessInvestment(
  db: Db,
  user: UserRow,
  id: string,
): Promise<{ inv: InvestmentRow; pkg: PackageRow; as: 'INVESTOR' | 'FARMER' | 'ADMIN' }> {
  const [inv] = await db.select().from(investments).where(eq(investments.id, id)).limit(1);
  if (!inv) throw notFound('Investasi');
  const [pkg] = await db.select().from(packages).where(eq(packages.id, inv.packageId)).limit(1);
  if (!pkg) throw notFound('Investasi');
  if (user.role === 'ADMIN') return { inv, pkg, as: 'ADMIN' };
  if (inv.investorId === user.id) return { inv, pkg, as: 'INVESTOR' };
  if (pkg.farmerId === user.id && inv.status !== 'PENDING_PAYMENT' && inv.status !== 'CANCELLED') {
    return { inv, pkg, as: 'FARMER' };
  }
  throw forbidden();
}

async function speciesNameOf(db: Db, pkg: PackageRow): Promise<string> {
  const [sp] = await db.select({ name: species.name }).from(species).where(eq(species.id, pkg.speciesId)).limit(1);
  return sp?.name ?? '';
}

export function investmentRoutes(api: Api) {
  api.open(
    {
      method: 'POST',
      url: '/investments/quote',
      tag: 'Penanam',
      summary: 'Simulasi biaya. Semua angka dihitung server',
      body: InvestBody,
      response: QuoteDto,
    },
    async ({ db, user, body }) => ({ data: await quoteInvestment(db, user?.id ?? null, body) }),
  );

  api.auth(
    {
      method: 'POST',
      url: '/investments',
      tag: 'Penanam',
      summary: 'Pesan paket tanam. Slot dipesan secara atomik; status PENDING_PAYMENT',
      roles: ['INVESTOR'],
      body: InvestBody.extend({ agree: z.boolean() }),
      response: InvestmentDto,
    },
    async ({ db, user, body, baseUrl }) => {
      if (body.agree !== true) {
        throw validation('Anda perlu menyetujui perjanjian tanam sebelum memesan.');
      }
      const row = await createInvestment(db, user, body);
      const [dto] = await loadInvestments(db, [row], baseUrl);
      return { status: 201, data: dto };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/investments',
      tag: 'Penanam',
      summary: 'Penanam: investasi miliknya. Cultivator Online: investasi yang dikerjakan',
      roles: ['INVESTOR', 'FARMER', 'ADMIN'],
      query: PageQuery.extend({ status: z.enum(INVESTMENT_STATUSES).optional() }),
      response: InvestmentDto,
      list: true,
    },
    async ({ db, user, query, baseUrl }) => {
      const conds: (SQL | undefined)[] = [];
      if (user.role === 'INVESTOR') conds.push(eq(investments.investorId, user.id));
      if (user.role === 'FARMER') {
        conds.push(
          inArray(investments.packageId, db.select({ id: packages.id }).from(packages).where(eq(packages.farmerId, user.id))),
          notInArray(investments.status, ['PENDING_PAYMENT', 'CANCELLED']),
        );
      }
      if (query.status) conds.push(eq(investments.status, query.status));
      const where = and(...conds);
      const [rows, total] = await Promise.all([
        db.select().from(investments).where(where).orderBy(desc(investments.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(investments, where),
      ]);
      return listResult(await loadInvestments(db, rows, baseUrl), query, total);
    },
  );

  api.auth(
    { method: 'GET', url: '/investments/:id', tag: 'Penanam', summary: 'Detail investasi', params: IdParams, response: InvestmentDto },
    async ({ db, user, params, baseUrl }) => {
      const { inv } = await accessInvestment(db, user, params.id);
      const [dto] = await loadInvestments(db, [inv], baseUrl);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/investments/:id/pay-simulated',
      tag: 'Penanam',
      summary: 'Bayar (simulasi): dana titipan dicatat, pohon dan tugas dibuat. Aman dipanggil ulang',
      roles: ['INVESTOR'],
      params: IdParams,
      response: InvestmentDto,
    },
    async ({ db, user, params, config, baseUrl }) => {
      if (config.paymentsMode !== 'simulated') {
        throw forbidden('Pembayaran simulasi dimatikan di server ini.');
      }
      const row = await paySimulated(db, user, params.id);
      const [dto] = await loadInvestments(db, [row], baseUrl);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/investments/:id/cancel',
      tag: 'Penanam',
      summary: 'Batalkan investasi yang belum dibayar; slot kembali',
      roles: ['INVESTOR'],
      params: IdParams,
      response: InvestmentDto,
    },
    async ({ db, user, params, baseUrl }) => {
      const row = await cancelInvestment(db, user, params.id);
      const [dto] = await loadInvestments(db, [row], baseUrl);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/investments/:id/trees',
      tag: 'Penanam',
      summary: 'Pohon dalam investasi (ID dan koordinat)',
      params: IdParams,
      query: BigPageQuery,
      response: TreeDto,
      list: true,
    },
    async ({ db, user, params, query, baseUrl }) => {
      const { inv, pkg } = await accessInvestment(db, user, params.id);
      const where = eq(trees.investmentId, inv.id);
      const [rows, total, name] = await Promise.all([
        db.select().from(trees).where(where).orderBy(asc(trees.seq)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(trees, where),
        speciesNameOf(db, pkg),
      ]);
      return listResult(rows.map((t) => treeDto(t, name, baseUrl)), query, total);
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/investments/:id/reports',
      tag: 'Penanam',
      summary: 'Laporan Cultivator Online untuk investasi ini',
      params: IdParams,
      query: PageQuery,
      response: ReportDto,
      list: true,
    },
    async ({ db, user, params, query, baseUrl }) => {
      const { inv } = await accessInvestment(db, user, params.id);
      const where = eq(reports.investmentId, inv.id);
      const [rows, total] = await Promise.all([
        db.select().from(reports).where(where).orderBy(desc(reports.occurredAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(reports, where),
      ]);
      return listResult(await loadReports(db, rows, baseUrl), query, total);
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/investments/:id/ledger',
      tag: 'Penanam',
      summary: 'Catatan dana titipan investasi ini. Cultivator Online hanya melihat baris miliknya',
      params: IdParams,
      query: PageQuery,
      response: LedgerEntryDto,
      list: true,
    },
    async ({ db, user, params, query }) => {
      const { inv, as } = await accessInvestment(db, user, params.id);
      const where = and(
        eq(ledgerEntries.investmentId, inv.id),
        as === 'FARMER' ? eq(ledgerEntries.userId, user.id) : undefined,
      );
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
      url: '/trees/:id',
      tag: 'Penanam',
      summary: 'Detail pohon beserta laporannya',
      params: IdParams,
      response: TreeDetailDto,
    },
    async ({ db, user, params, baseUrl }) => {
      const [tree] = await db.select().from(trees).where(eq(trees.id, params.id)).limit(1);
      if (!tree) throw notFound('Pohon');
      const { pkg } = await accessInvestment(db, user, tree.investmentId);
      // Laporan untuk pohon ini, ditambah laporan yang berlaku untuk seluruh pohon di investasinya.
      const rows = await db
        .select()
        .from(reports)
        .where(and(eq(reports.investmentId, tree.investmentId), or(eq(reports.treeId, tree.id), isNull(reports.treeId))))
        .orderBy(desc(reports.occurredAt))
        .limit(100);
      return {
        data: { ...treeDto(tree, await speciesNameOf(db, pkg), baseUrl), reports: await loadReports(db, rows, baseUrl) },
      };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/me/portfolio',
      tag: 'Penanam',
      summary: 'Ringkasan penanam',
      roles: ['INVESTOR'],
      response: z.object({
        totalInvested: z.number(),
        activeTrees: z.number(),
        activeInvestments: z.number(),
        totalPayout: z.number(),
        escrowBalance: z.number(),
      }),
    },
    async ({ db, user }) => {
      const mine = eq(investments.investorId, user.id);
      const active = ['FUNDED', 'PLANTING', 'GROWING', 'HARVESTED'] as const;
      const [[agg], activeTrees, [payout]] = await Promise.all([
        db
          .select({
            totalInvested: sql<string>`coalesce(sum(${investments.total}) filter (where ${investments.status} not in ('PENDING_PAYMENT','CANCELLED')), 0)`,
            activeInvestments: sql<string>`count(*) filter (where ${inArray(investments.status, [...active])})`,
            escrowBalance: sql<string>`coalesce(sum(${investments.escrowBalance}), 0)`,
          })
          .from(investments)
          .where(mine),
        db.$count(
          trees,
          and(
            inArray(trees.status, ['ALIVE', 'SICK']),
            inArray(trees.investmentId, db.select({ id: investments.id }).from(investments).where(mine)),
          ),
        ),
        db
          .select({ total: sql<string>`coalesce(sum(${ledgerEntries.amount}), 0)` })
          .from(ledgerEntries)
          .where(and(eq(ledgerEntries.type, 'PAYOUT_INVESTOR'), eq(ledgerEntries.userId, user.id))),
      ]);
      return {
        data: {
          totalInvested: Number(agg?.totalInvested ?? 0),
          activeTrees,
          activeInvestments: Number(agg?.activeInvestments ?? 0),
          totalPayout: Number(payout?.total ?? 0),
          escrowBalance: Number(agg?.escrowBalance ?? 0),
        },
      };
    },
  );
}
