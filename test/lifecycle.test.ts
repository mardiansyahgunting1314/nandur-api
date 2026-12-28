import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { investments, ledgerEntries } from '../src/db/schema.js';
import { PNG, investBody, makeCtx, makeWorld, must, reportBody, type TestCtx, type World } from './helpers.js';

// Alur utuh: daftar > verifikasi > lahan > paket > pesan > bayar > laporan > pencairan > panen > jual > bagi hasil.
describe('alur utuh dari tanam sampai bagi hasil', () => {
  let ctx: TestCtx;
  let w: World;
  let investmentId: string;
  let listingId: string;
  let orderId: string;

  beforeAll(async () => {
    ctx = await makeCtx();
    w = await makeWorld(ctx);
  });
  afterAll(() => ctx.close());

  it('paket terbit terlihat publik dengan lahan tanpa dokumen', async () => {
    const res = await must(ctx.call('GET', '/packages?speciesSlug=sengon&zone=MENENGAH&province=jawa'));
    expect(res.body.meta.total).toBe(1);
    const pkg = res.body.data[0];
    expect(pkg.status).toBe('OPEN');
    expect(pkg.land.zone).toBe('MENENGAH');
    expect(pkg.land.documents).toBeUndefined();
    expect(pkg.farmer.name).toBe('Petani Uji');
  });

  it('simulasi biaya dihitung server', async () => {
    const res = await must(
      ctx.call('POST', '/investments/quote', {
        token: w.investor.token,
        body: { ...investBody(w.packageId, 10), fertilizerPlan: 'INTENSIF', carePlan: 'LENGKAP' },
      }),
    );
    // 35.000 x 1,2 x 1,15 = 48.300
    expect(res.body.data).toMatchObject({
      treeCount: 10,
      unitPrice: 48_300,
      subtotal: 483_000,
      managementFee: 36_225,
      total: 519_225,
      projectionLow: 600_000,
      projectionHigh: 1_100_000,
    });
    expect(res.body.data.disclaimer).toMatch(/tidak dijamin/i);
  });

  it('pesan lalu bayar: dana titipan, pohon, dan tugas dibuat', async () => {
    const noAgree = await ctx.call('POST', '/investments', { token: w.investor.token, body: { ...investBody(w.packageId), agree: false } });
    expect(noAgree.status).toBe(400);

    const created = await must(
      ctx.call('POST', '/investments', { token: w.investor.token, body: { ...investBody(w.packageId, 10), agree: true, unitPrice: 1, total: 1 } }),
      201,
    );
    investmentId = created.body.data.id;
    expect(created.body.data).toMatchObject({ status: 'PENDING_PAYMENT', unitPrice: 35_000, subtotal: 350_000, managementFee: 26_250, total: 376_250, escrowBalance: 0 });
    expect(created.body.data.code).toMatch(/^NDR-[A-Z0-9]{6}$/);
    expect(created.body.data.package.availableSlots).toBe(90);

    const paid = await must(ctx.call('POST', `/investments/${investmentId}/pay-simulated`, { token: w.investor.token }));
    expect(paid.body.data).toMatchObject({ status: 'FUNDED', escrowBalance: 350_000 });
    expect(paid.body.data.paidAt).toBeTruthy();

    const trees = await must(ctx.call('GET', `/investments/${investmentId}/trees`, { token: w.investor.token }));
    expect(trees.body.meta.total).toBe(10);
    expect(trees.body.data[0]).toMatchObject({ status: 'PLANNED', speciesName: 'Sengon' });
    expect(trees.body.data[0].code).toBe(`${created.body.data.code}-001`);

    const tasks = await must(ctx.call('GET', '/tasks?status=TODO', { token: w.farmer.token }));
    expect(tasks.body.data.map((t: any) => t.activity).sort()).toEqual(['PEMUPUKAN', 'PENANAMAN', 'PENGUKURAN']);

    const ledger = await must(ctx.call('GET', `/investments/${investmentId}/ledger`, { token: w.investor.token }));
    expect(ledger.body.data.map((e: any) => [e.type, e.amount]).sort()).toEqual([
      ['DEPOSIT', 376_250],
      ['MANAGEMENT_FEE', 26_250],
    ]);
  });

  it('laporan tanam berfoto: FUNDED > PLANTING > (disetujui) GROWING, pohon hidup', async () => {
    const trees = await must(ctx.call('GET', `/investments/${investmentId}/trees`, { token: w.farmer.token }));
    const tree = trees.body.data[0];
    await must(ctx.call('PATCH', `/trees/${tree.id}/location`, { token: w.farmer.token, body: { lat: -7.3601, lng: 109.9002 } }));

    const photo = await must(ctx.upload(w.farmer.token, PNG, 'PRIVATE'), 201);
    const body = reportBody(investmentId, 'PENANAMAN', { photoIds: [photo.body.data.id] });
    const sent = await must(ctx.call('POST', '/reports', { token: w.farmer.token, body }), 201);
    expect(sent.body.data.status).toBe('SUBMITTED');
    expect(sent.body.data.photos[0].url).toContain(`/v1/uploads/${photo.body.data.id}`);

    // Kiriman ulang dengan clientId yang sama: laporan lama, 200.
    const again = await must(ctx.call('POST', '/reports', { token: w.farmer.token, body }), 200);
    expect(again.body.data.id).toBe(sent.body.data.id);

    // Foto laporan bisa dilihat tanpa token (untuk penanam).
    const img = await ctx.app.inject({ method: 'GET', url: `/v1/uploads/${photo.body.data.id}` });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');

    let inv = await must(ctx.call('GET', `/investments/${investmentId}`, { token: w.investor.token }));
    expect(inv.body.data.status).toBe('PLANTING');

    // Minta perbaikan dulu, petani memperbaiki, lalu disetujui.
    await must(
      ctx.call('POST', `/admin/reports/${sent.body.data.id}/review`, { token: w.adminS.token, body: { status: 'NEEDS_REVISION', reviewNote: 'Foto kurang jelas' } }),
    );
    const summary = await must(ctx.call('GET', '/farmer/summary', { token: w.farmer.token }));
    expect(summary.body.data.reportsNeedingRevision).toBe(1);
    const fixed = await must(ctx.call('PATCH', `/reports/${sent.body.data.id}`, { token: w.farmer.token, body: { notes: 'Sudah difoto ulang' } }));
    expect(fixed.body.data).toMatchObject({ status: 'SUBMITTED', notes: 'Sudah difoto ulang', activity: 'PENANAMAN' });

    // Pencairan belum boleh sebelum ada laporan disetujui.
    const early = await ctx.call('POST', `/admin/investments/${investmentId}/release`, { token: w.adminS.token, body: { milestone: 'PLANTING' } });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('INVALID_STATE');

    await must(ctx.call('POST', `/admin/reports/${sent.body.data.id}/review`, { token: w.adminS.token, body: { status: 'APPROVED', recommendation: 'Lanjutkan penyiraman' } }));
    inv = await must(ctx.call('GET', `/investments/${investmentId}`, { token: w.investor.token }));
    expect(inv.body.data.status).toBe('GROWING');
    expect(inv.body.data.plantedAt).toBeTruthy();
    expect(inv.body.data.progressPct).toBeGreaterThanOrEqual(40);

    const detail = await must(ctx.call('GET', `/trees/${tree.id}`, { token: w.investor.token }));
    expect(detail.body.data).toMatchObject({ status: 'ALIVE', lat: -7.3601, lng: 109.9002 });
    expect(detail.body.data.latestPhotoUrl).toContain(photo.body.data.id);
    expect(detail.body.data.reports).toHaveLength(1);

    const notif = await must(ctx.call('GET', '/notifications', { token: w.investor.token }));
    expect(notif.body.data.some((n: any) => n.title === 'Kabar baru dari kebun')).toBe(true);
  });

  it('pencairan bertahap 40/30/30 hanya dengan laporan yang sesuai', async () => {
    const r1 = await must(ctx.call('POST', `/admin/investments/${investmentId}/release`, { token: w.adminS.token, body: { milestone: 'PLANTING' } }));
    expect(r1.body.data.escrowBalance).toBe(210_000);

    const noReport = await ctx.call('POST', `/admin/investments/${investmentId}/release`, { token: w.adminS.token, body: { milestone: 'GROWING' } });
    expect(noReport.status).toBe(409);

    const trees = await must(ctx.call('GET', `/investments/${investmentId}/trees`, { token: w.farmer.token }));
    const pupuk = await must(
      ctx.call('POST', '/reports', { token: w.farmer.token, body: reportBody(investmentId, 'PEMUPUKAN', { inputName: 'Kompos', inputDose: '5 kg per pohon' }) }),
      201,
    );
    const ukur = await must(
      ctx.call('POST', '/reports', {
        token: w.farmer.token,
        body: reportBody(investmentId, 'PENGUKURAN', { treeId: trees.body.data[1].id, heightCm: 182.5, diameterCm: 3.2, condition: 'BAIK' }),
      }),
      201,
    );
    for (const r of [pupuk, ukur]) {
      await must(ctx.call('POST', `/admin/reports/${r.body.data.id}/review`, { token: w.adminS.token, body: { status: 'APPROVED' } }));
    }
    const measured = await must(ctx.call('GET', `/trees/${trees.body.data[1].id}`, { token: w.investor.token }));
    expect(measured.body.data).toMatchObject({ latestHeightCm: 182.5, latestDiameterCm: 3.2 });

    await must(ctx.call('POST', `/admin/investments/${investmentId}/release`, { token: w.adminS.token, body: { milestone: 'GROWING' } }));
    const r3 = await must(ctx.call('POST', `/admin/investments/${investmentId}/release`, { token: w.adminS.token, body: { milestone: 'PRE_HARVEST' } }));
    expect(r3.body.data.escrowBalance).toBe(0);

    const summary = await must(ctx.call('GET', '/farmer/summary', { token: w.farmer.token }));
    expect(summary.body.data.totalReleased).toBe(350_000);
  });

  it('panen, jual di pasar, pesan, kirim, selesai, lalu bagi hasil tepat sama dengan penjualan kotor', async () => {
    const harvest = await must(
      ctx.call('POST', '/harvests', {
        token: w.farmer.token,
        body: { packageId: w.packageId, productType: 'KAYU', quantity: 7, unit: 'm3', harvestedAt: new Date().toISOString(), notes: 'Tebang habis' },
      }),
      201,
    );
    let inv = await must(ctx.call('GET', `/investments/${investmentId}`, { token: w.investor.token }));
    expect(inv.body.data.status).toBe('HARVESTED');

    const listing = await must(
      ctx.call('POST', '/listings', {
        token: w.farmer.token,
        body: { harvestId: harvest.body.data.id, title: 'Kayu sengon bulat', pricePerUnit: 1_333_333, shippingNote: 'Ambil di kebun' },
      }),
      201,
    );
    listingId = listing.body.data.id;
    expect(listing.body.data).toMatchObject({ quantity: 7, availableQuantity: 7, unit: 'm3', productType: 'KAYU', speciesName: 'Sengon', province: 'Jawa Tengah', status: 'OPEN' });
    const dup = await ctx.call('POST', '/listings', { token: w.farmer.token, body: { harvestId: harvest.body.data.id, title: 'Kayu lagi', pricePerUnit: 1 } });
    expect(dup.status).toBe(409);

    const pub = await must(ctx.call('GET', '/listings?productType=KAYU&q=sengon'));
    expect(pub.body.meta.total).toBe(1);

    const order = await must(ctx.call('POST', '/orders', { token: w.buyer.token, body: { listingId, quantity: 7, shippingAddress: 'Jl. Uji No. 1, Semarang' } }), 201);
    orderId = order.body.data.id;
    const gross = 7 * 1_333_333;
    expect(order.body.data).toMatchObject({ total: gross, status: 'PENDING' });
    expect(order.body.data.listing).toMatchObject({ availableQuantity: 0, status: 'SOLD' });

    // Belum dikirim: belum bisa diselesaikan.
    expect((await ctx.call('POST', `/orders/${orderId}/complete`, { token: w.buyer.token })).status).toBe(409);
    await must(ctx.call('POST', `/orders/${orderId}/confirm`, { token: w.farmer.token }));
    await must(ctx.call('POST', `/orders/${orderId}/ship`, { token: w.farmer.token }));
    expect((await ctx.call('POST', `/orders/${orderId}/cancel`, { token: w.buyer.token })).status).toBe(409);
    const done = await must(ctx.call('POST', `/orders/${orderId}/complete`, { token: w.buyer.token }));
    expect(done.body.data.status).toBe('COMPLETED');

    const entries = await ctx.db.select().from(ledgerEntries).where(eq(ledgerEntries.orderId, orderId));
    const by = (t: string) => entries.filter((e) => e.type === t).reduce((s, e) => s + e.amount, 0);
    const commission = Math.round(gross * 0.05);
    const net = gross - commission;
    expect(by('SALE_COMMISSION')).toBe(commission);
    expect(by('PAYOUT_INVESTOR')).toBe(Math.floor(net * 0.5));
    expect(by('PAYOUT_FARMER')).toBe(Math.floor(net * 0.4));
    // Sisa pembulatan masuk ke NANDUR dan jumlah semua bagian tepat sama dengan penjualan kotor.
    expect(by('PAYOUT_PLATFORM')).toBe(net - Math.floor(net * 0.5) - Math.floor(net * 0.4));
    expect(entries.reduce((s, e) => s + e.amount, 0)).toBe(gross);

    inv = await must(ctx.call('GET', `/investments/${investmentId}`, { token: w.investor.token }));
    expect(inv.body.data).toMatchObject({ status: 'COMPLETED', progressPct: 100 });

    const portfolio = await must(ctx.call('GET', '/me/portfolio', { token: w.investor.token }));
    expect(portfolio.body.data).toMatchObject({ totalInvested: 376_250, totalPayout: Math.floor(net * 0.5), escrowBalance: 0, activeInvestments: 0 });

    const adminSummary = await must(ctx.call('GET', '/admin/summary', { token: w.adminS.token }));
    expect(adminSummary.body.data).toMatchObject({ pendingReports: 0, escrowTotal: 0, ordersInProgress: 0, treesPlanted: 10 });
  });

  it('buku dana konsisten: saldo titipan = setoran - biaya - pencairan', async () => {
    const [row] = await ctx.db
      .select({
        balance: sql<string>`sum(case ${ledgerEntries.type} when 'DEPOSIT' then ${ledgerEntries.amount} when 'MANAGEMENT_FEE' then -${ledgerEntries.amount} when 'RELEASE_TO_FARMER' then -${ledgerEntries.amount} when 'REFUND' then -${ledgerEntries.amount} else 0 end)`,
      })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.investmentId, investmentId));
    const [inv] = await ctx.db.select().from(investments).where(eq(investments.id, investmentId));
    expect(Number(row!.balance)).toBe(inv!.escrowBalance);
    const all = await must(ctx.call('GET', '/admin/ledger?pageSize=100', { token: w.adminS.token }));
    expect(all.body.meta.total).toBe(2 + 3 + 4);
  });
});
