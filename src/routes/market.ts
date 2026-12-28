import { and, desc, eq, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DEMAND_TYPES, DemandDto, ListingDto, ORDER_STATUSES, OrderDto, PRODUCT_TYPES } from '../contract.js';
import { demands, orders } from '../db/schema.js';
import { forbidden, invalidState, notFound } from '../lib/errors.js';
import { IdParams, PageQuery, listResult, pageOf, type Api } from '../lib/http.js';
import { loadDemands, loadListings, loadOrders } from '../serializers.js';
import { cancelOrder, completeOrder, confirmOrder, createListing, createOrder, shipOrder } from '../services/market.js';

const money = z.number().int().positive().max(1_000_000_000_000);

export function marketRoutes(api: Api) {
  api.auth(
    {
      method: 'POST',
      url: '/listings',
      tag: 'Pasar',
      summary: 'Jual hasil panen di Pasar (Cultivator Online pemilik panen atau admin). Satu panen satu penawaran',
      roles: ['FARMER', 'ADMIN'],
      body: z.object({
        harvestId: z.uuid(),
        title: z.string().trim().min(3).max(120),
        pricePerUnit: money,
        shippingNote: z.string().trim().max(500).default(''),
        photoId: z.uuid().optional(),
      }),
      response: ListingDto,
    },
    async ({ db, user, body, baseUrl }) => {
      const row = await createListing(db, user, body);
      const [dto] = await loadListings(db, [row], baseUrl);
      return { status: 201, data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/orders',
      tag: 'Pasar',
      summary: 'Pesan hasil panen. Stok dikurangi secara atomik; total dihitung server',
      roles: ['BUYER'],
      body: z.object({
        listingId: z.uuid(),
        quantity: z.number().int().positive().max(100_000_000),
        shippingAddress: z.string().trim().min(5).max(500),
      }),
      response: OrderDto,
    },
    async ({ db, user, body, baseUrl }) => {
      const row = await createOrder(db, user, body);
      const [dto] = await loadOrders(db, [row], baseUrl);
      return { status: 201, data: dto };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/orders',
      tag: 'Pasar',
      summary: 'Pesanan sebagai pembeli atau penjual',
      roles: ['BUYER', 'FARMER'],
      query: PageQuery.extend({ status: z.enum(ORDER_STATUSES).optional() }),
      response: OrderDto,
      list: true,
    },
    async ({ db, user, query, baseUrl }) => {
      const where = and(
        or(eq(orders.buyerId, user.id), eq(orders.sellerId, user.id)),
        query.status ? eq(orders.status, query.status) : undefined,
      );
      const [rows, total] = await Promise.all([
        db.select().from(orders).where(where).orderBy(desc(orders.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(orders, where),
      ]);
      return listResult(await loadOrders(db, rows, baseUrl), query, total);
    },
  );

  const actions = [
    { path: 'confirm', run: confirmOrder, roles: ['FARMER', 'ADMIN'], summary: 'Penjual mengonfirmasi pesanan (PENDING -> CONFIRMED)' },
    { path: 'ship', run: shipOrder, roles: ['FARMER', 'ADMIN'], summary: 'Penjual mengirim pesanan (CONFIRMED -> SHIPPED)' },
    { path: 'complete', run: completeOrder, roles: ['BUYER'], summary: 'Pembeli menerima pesanan. Memicu bagi hasil satu kali saja' },
    { path: 'cancel', run: cancelOrder, roles: ['BUYER', 'FARMER', 'ADMIN'], summary: 'Batalkan sebelum dikirim; stok kembali' },
  ] as const;
  for (const a of actions) {
    api.auth(
      {
        method: 'POST',
        url: `/orders/:id/${a.path}`,
        tag: 'Pasar',
        summary: a.summary,
        roles: a.roles,
        params: IdParams,
        response: OrderDto,
      },
      async ({ db, user, params, baseUrl }) => {
        const row = await a.run(db, user, params.id);
        const [dto] = await loadOrders(db, [row], baseUrl);
        return { data: dto };
      },
    );
  }

  api.auth(
    {
      method: 'GET',
      url: '/demands',
      tag: 'Pasar',
      summary: 'Permintaan pembeli. Pembeli: miliknya. Cultivator Online dan admin: yang masih OPEN',
      roles: ['BUYER', 'FARMER', 'ADMIN'],
      query: PageQuery,
      response: DemandDto,
      list: true,
    },
    async ({ db, user, query }) => {
      const where: SQL = user.role === 'BUYER' ? eq(demands.buyerId, user.id) : eq(demands.status, 'OPEN');
      const [rows, total] = await Promise.all([
        db.select().from(demands).where(where).orderBy(desc(demands.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(demands, where),
      ]);
      return listResult(await loadDemands(db, rows), query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/demands',
      tag: 'Pasar',
      summary: 'Ajukan permintaan pasokan, sekali atau rutin',
      roles: ['BUYER'],
      body: z.object({
        type: z.enum(DEMAND_TYPES),
        commodity: z.string().trim().min(2).max(120),
        productType: z.enum(PRODUCT_TYPES),
        volume: z.number().positive().max(100_000_000),
        unit: z.string().trim().min(1).max(20),
        intensity: z.string().trim().max(120).nullish(),
        targetPrice: money,
        specification: z.string().trim().max(1000).default(''),
      }),
      response: DemandDto,
    },
    async ({ db, user, body }) => {
      const [row] = await db
        .insert(demands)
        .values({ ...body, intensity: body.intensity ?? null, buyerId: user.id })
        .returning();
      const [dto] = await loadDemands(db, [row!]);
      return { status: 201, data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/demands/:id/close',
      tag: 'Pasar',
      summary: 'Tutup permintaan (pemilik atau admin)',
      roles: ['BUYER', 'ADMIN'],
      params: IdParams,
      response: DemandDto,
    },
    async ({ db, user, params }) => {
      const [d] = await db.select().from(demands).where(eq(demands.id, params.id)).limit(1);
      if (!d) throw notFound('Permintaan');
      if (user.role !== 'ADMIN' && d.buyerId !== user.id) throw forbidden();
      if (d.status === 'CLOSED') throw invalidState('Permintaan ini sudah ditutup.');
      const [row] = await db.update(demands).set({ status: 'CLOSED' }).where(eq(demands.id, d.id)).returning();
      const [dto] = await loadDemands(db, [row!]);
      return { data: dto };
    },
  );
}
