import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { investments, ledgerEntries, listings, packages, tasks, trees } from '../src/db/schema.js';
import { computeQuote, releaseAmount, splitSale } from '../src/lib/money.js';
import { investBody, makeCtx, makeWorld, must, reportBody, type TestCtx, type World } from './helpers.js';

describe('rumus uang', () => {
  it('pencairan 40/30/30 selalu berjumlah tepat subtotal', () => {
    for (const subtotal of [1, 7, 99, 333_333, 350_000, 1_000_001, 987_654_321]) {
      const sum = releaseAmount(subtotal, 'PLANTING') + releaseAmount(subtotal, 'GROWING') + releaseAmount(subtotal, 'PRE_HARVEST');
      expect(sum).toBe(subtotal);
    }
  });

  it('bagi hasil selalu berjumlah tepat penjualan kotor dan sisa masuk NANDUR', () => {
    const cases: [number, number[]][] = [
      [1, [1]],
      [999, [3, 7, 11]],
      [9_333_331, [10, 20, 33]],
      [43_700_000, [40, 60]],
      [123_456_789_012, [1, 1, 1, 7, 13, 977]],
    ];
    for (const [gross, treeCounts] of cases) {
      const s = splitSale(
        gross,
        treeCounts.map((treeCount, i) => ({ investmentId: `i${i}`, investorId: `u${i}`, treeCount, shareInvestorPct: 50, shareFarmerPct: 40 })),
      );
      const total = s.commission + s.farmer + s.platform + s.investors.reduce((a, b) => a + b.amount, 0);
      expect(total).toBe(gross);
      for (const v of [s.commission, s.farmer, s.platform, ...s.investors.map((i) => i.amount)]) {
        expect(Number.isInteger(v) && v >= 0).toBe(true);
      }
      const net = gross - s.commission;
      expect(s.platform).toBeGreaterThanOrEqual(Math.floor(net * 0.1));
    }
  });

  it('simulasi biaya memakai pengali pupuk dan perawatan, selalu bilangan bulat', () => {
    const q = computeQuote({ pricePerTree: 33_333, treeCount: 7, fertilizerPlan: 'HEMAT', carePlan: 'LENGKAP', projectionLowPerTree: 1, projectionHighPerTree: 2 });
    expect(q.unitPrice).toBe(Math.round(33_333 * 0.9 * 1.15));
    expect(q.subtotal).toBe(q.unitPrice * 7);
    expect(q.total).toBe(q.subtotal + q.managementFee);
    expect(Number.isInteger(q.managementFee)).toBe(true);
  });
});

describe('atomik dan idempoten', () => {
  let ctx: TestCtx;
  let w: World;
  beforeAll(async () => {
    ctx = await makeCtx();
    w = await makeWorld(ctx, { totalSlots: 30, minTrees: 5 });
  });
  afterAll(() => ctx.close());

  const ledgerCount = async (investmentId: string) => ctx.db.$count(ledgerEntries, eq(ledgerEntries.investmentId, investmentId));

  it('pemesanan bersamaan tidak menjual slot berlebih', async () => {
    const investors = await Promise.all(Array.from({ length: 6 }, () => ctx.register('INVESTOR')));
    // 6 penanam x 10 pohon berebut 30 slot.
    const results = await Promise.all(
      investors.map((s) => ctx.call('POST', '/investments', { token: s.token, body: { ...investBody(w.packageId, 10), agree: true } })),
    );
    const ok = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);
    expect(ok).toHaveLength(3);
    expect(rejected).toHaveLength(3);
    const [pkg] = await ctx.db.select().from(packages).where(eq(packages.id, w.packageId));
    expect(pkg).toMatchObject({ availableSlots: 0, status: 'FULL' });
    const [sum] = await ctx.db
      .select({ n: sql<string>`sum(${investments.treeCount})` })
      .from(investments)
      .where(eq(investments.packageId, w.packageId));
    expect(Number(sum!.n)).toBe(30);

    // Paket penuh tidak tampil lagi; batal mengembalikan slot dan membukanya kembali.
    expect((await ctx.call('GET', '/packages')).body.meta.total).toBe(0);
    const winner = investors[results.findIndex((r) => r.status === 201)]!;
    const cancelled = await must(ctx.call('POST', `/investments/${ok[0]!.body.data.id}/cancel`, { token: winner.token }));
    expect(cancelled.body.data.status).toBe('CANCELLED');
    expect((await ctx.call('POST', `/investments/${ok[0]!.body.data.id}/cancel`, { token: winner.token })).status).toBe(409);
    expect((await ctx.call('POST', `/investments/${ok[0]!.body.data.id}/pay-simulated`, { token: winner.token })).status).toBe(409);
    const [reopened] = await ctx.db.select().from(packages).where(eq(packages.id, w.packageId));
    expect(reopened).toMatchObject({ availableSlots: 10, status: 'OPEN' });
  });

  it('bayar ganda (berurutan dan bersamaan) hanya mencatat sekali', async () => {
    const inv = await must(ctx.call('POST', '/investments', { token: w.investor.token, body: { ...investBody(w.packageId, 10), agree: true } }), 201);
    const id = inv.body.data.id;
    const pays = await Promise.all(Array.from({ length: 5 }, () => ctx.call('POST', `/investments/${id}/pay-simulated`, { token: w.investor.token })));
    expect(pays.every((p) => p.status === 200 && p.body.data.status === 'FUNDED')).toBe(true);
    await must(ctx.call('POST', `/investments/${id}/pay-simulated`, { token: w.investor.token }));
    expect(await ledgerCount(id)).toBe(2);
    expect(await ctx.db.$count(trees, eq(trees.investmentId, id))).toBe(10);
    expect(await ctx.db.$count(tasks, eq(tasks.investmentId, id))).toBe(3);
    const [row] = await ctx.db.select().from(investments).where(eq(investments.id, id));
    expect(row!.escrowBalance).toBe(row!.subtotal);
    // Sudah dibayar: tidak bisa dibatalkan.
    expect((await ctx.call('POST', `/investments/${id}/cancel`, { token: w.investor.token })).status).toBe(409);
  });

  it('pencairan ganda ditolak, laporan ganda tidak menggandakan, selesai ganda tidak membagi dua kali', async () => {
    const list = await must(ctx.call('GET', '/investments?status=FUNDED', { token: w.investor.token }));
    const id = list.body.data[0].id;

    const body = reportBody(id, 'PENANAMAN');
    const sends = await Promise.all(Array.from({ length: 4 }, () => ctx.call('POST', '/reports', { token: w.farmer.token, body })));
    expect(sends.map((s) => s.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(sends.map((s) => s.body.data.id)).size).toBe(1);
    const reportId = sends[0]!.body.data.id;

    const reviews = await Promise.all(
      Array.from({ length: 3 }, () => ctx.call('POST', `/admin/reports/${reportId}/review`, { token: w.adminS.token, body: { status: 'APPROVED' } })),
    );
    expect(reviews.map((r) => r.status).sort()).toEqual([200, 409, 409]);

    const releases = await Promise.all(
      Array.from({ length: 4 }, () => ctx.call('POST', `/admin/investments/${id}/release`, { token: w.adminS.token, body: { milestone: 'PLANTING' } })),
    );
    expect(releases.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await ctx.call('POST', `/admin/investments/${id}/release`, { token: w.adminS.token, body: { milestone: 'PLANTING' } })).status).toBe(409);
    expect(await ledgerCount(id)).toBe(3);
    const [afterRelease] = await ctx.db.select().from(investments).where(eq(investments.id, id));
    expect(afterRelease!.escrowBalance).toBe(afterRelease!.subtotal - releaseAmount(afterRelease!.subtotal, 'PLANTING'));

    // Panen dan jual: 5 unit, tiga pembeli berebut 2 unit masing-masing.
    const harvest = await must(
      ctx.call('POST', '/harvests', { token: w.farmer.token, body: { packageId: w.packageId, productType: 'KAYU', quantity: 5, unit: 'm3', harvestedAt: new Date().toISOString() } }),
      201,
    );
    const listing = await must(ctx.call('POST', '/listings', { token: w.farmer.token, body: { harvestId: harvest.body.data.id, title: 'Kayu uji', pricePerUnit: 999_999 } }), 201);
    const buyers = await Promise.all(Array.from({ length: 3 }, () => ctx.register('BUYER')));
    const orders = await Promise.all(
      buyers.map((b) => ctx.call('POST', '/orders', { token: b.token, body: { listingId: listing.body.data.id, quantity: 2, shippingAddress: 'Alamat uji lengkap' } })),
    );
    expect(orders.map((o) => o.status).sort()).toEqual([201, 201, 409]);
    const [l1] = await ctx.db.select().from(listings).where(eq(listings.id, listing.body.data.id));
    expect(l1!.availableQuantity).toBe(1);

    // Batal mengembalikan stok, hanya sekali.
    const i0 = orders.findIndex((o) => o.status === 201);
    const cancels = await Promise.all([0, 1].map(() => ctx.call('POST', `/orders/${orders[i0]!.body.data.id}/cancel`, { token: buyers[i0]!.token })));
    expect(cancels.map((c) => c.status).sort()).toEqual([200, 409]);
    const [l2] = await ctx.db.select().from(listings).where(eq(listings.id, listing.body.data.id));
    expect(l2!.availableQuantity).toBe(3);

    const i1 = orders.findIndex((o, i) => o.status === 201 && i !== i0);
    const orderId = orders[i1]!.body.data.id;
    await must(ctx.call('POST', `/orders/${orderId}/confirm`, { token: w.farmer.token }));
    expect((await ctx.call('POST', `/orders/${orderId}/confirm`, { token: w.farmer.token })).status).toBe(409);
    await must(ctx.call('POST', `/orders/${orderId}/ship`, { token: w.farmer.token }));
    const completes = await Promise.all(Array.from({ length: 4 }, () => ctx.call('POST', `/orders/${orderId}/complete`, { token: buyers[i1]!.token })));
    expect(completes.every((c) => c.status === 200 && c.body.data.status === 'COMPLETED')).toBe(true);
    await must(ctx.call('POST', `/orders/${orderId}/complete`, { token: buyers[i1]!.token }));

    const entries = await ctx.db.select().from(ledgerEntries).where(eq(ledgerEntries.orderId, orderId));
    // Komisi + 1 penanam yang ikut panen + petani + NANDUR, masing-masing sekali.
    expect(entries.map((e) => e.type).sort()).toEqual(['PAYOUT_FARMER', 'PAYOUT_INVESTOR', 'PAYOUT_PLATFORM', 'SALE_COMMISSION']);
    expect(entries.reduce((s, e) => s + e.amount, 0)).toBe(2 * 999_999);

    // Stok belum habis: investasi belum selesai.
    const [still] = await ctx.db.select().from(investments).where(eq(investments.id, id));
    expect(still!.status).toBe('HARVESTED');
  });

  it('pay-simulated mati bila PAYMENTS_MODE bukan simulated', async () => {
    const off = await makeCtx({ paymentsMode: 'disabled' });
    try {
      const w2 = await makeWorld(off);
      const inv = await must(off.call('POST', '/investments', { token: w2.investor.token, body: { ...investBody(w2.packageId), agree: true } }), 201);
      const pay = await off.call('POST', `/investments/${inv.body.data.id}/pay-simulated`, { token: w2.investor.token });
      expect(pay.status).toBe(403);
      expect(await off.db.$count(ledgerEntries)).toBe(0);
    } finally {
      await off.close();
    }
  });
});
