import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LAND_BODY, PNG, investBody, makeCtx, makeWorld, must, reportBody, type Session, type TestCtx, type World } from './helpers.js';

// Pengguna tidak boleh membaca atau mengubah milik pengguna lain.
describe('hak akses per objek', () => {
  let ctx: TestCtx;
  let w: World;
  let investor2: Session;
  let farmer2: Session;
  let buyer2: Session;
  let investmentId: string;
  let treeId: string;
  let reportId: string;
  let orderId: string;

  beforeAll(async () => {
    ctx = await makeCtx();
    w = await makeWorld(ctx);
    [investor2, farmer2, buyer2] = await Promise.all([ctx.register('INVESTOR'), ctx.register('FARMER'), ctx.register('BUYER')]);
    const inv = await must(ctx.call('POST', '/investments', { token: w.investor.token, body: { ...investBody(w.packageId), agree: true } }), 201);
    investmentId = inv.body.data.id;
    await must(ctx.call('POST', `/investments/${investmentId}/pay-simulated`, { token: w.investor.token }));
    const trees = await must(ctx.call('GET', `/investments/${investmentId}/trees`, { token: w.investor.token }));
    treeId = trees.body.data[0].id;
    const rep = await must(ctx.call('POST', '/reports', { token: w.farmer.token, body: reportBody(investmentId, 'PENANAMAN') }), 201);
    reportId = rep.body.data.id;
    await must(ctx.call('POST', `/admin/reports/${reportId}/review`, { token: w.adminS.token, body: { status: 'NEEDS_REVISION', reviewNote: 'Perbaiki' } }));
    await must(ctx.call('PATCH', `/reports/${reportId}`, { token: w.farmer.token, body: { notes: 'ok' } }));
    await must(ctx.call('POST', `/admin/reports/${reportId}/review`, { token: w.adminS.token, body: { status: 'APPROVED' } }));
    const harvest = await must(
      ctx.call('POST', '/harvests', { token: w.farmer.token, body: { packageId: w.packageId, productType: 'KAYU', quantity: 10, unit: 'm3', harvestedAt: new Date().toISOString() } }),
      201,
    );
    const listing = await must(ctx.call('POST', '/listings', { token: w.farmer.token, body: { harvestId: harvest.body.data.id, title: 'Kayu uji', pricePerUnit: 1000 } }), 201);
    const order = await must(ctx.call('POST', '/orders', { token: w.buyer.token, body: { listingId: listing.body.data.id, quantity: 2, shippingAddress: 'Alamat uji lengkap' } }), 201);
    orderId = order.body.data.id;
  });
  afterAll(() => ctx.close());

  it('tanpa token ditolak 401 dengan bentuk galat kontrak', async () => {
    for (const [m, url] of [['GET', '/me'], ['GET', '/investments'], ['GET', '/lands'], ['GET', '/admin/summary'], ['POST', '/orders'], ['GET', '/notifications']] as const) {
      const res = await ctx.call(m, url);
      expect(res.status, url).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
      expect(typeof res.body.error.message).toBe('string');
    }
    expect((await ctx.call('GET', '/me', { token: 'bukan.token.sah' })).status).toBe(401);
  });

  it('admin tidak bisa mendaftar sendiri dan bukan admin tidak bisa memakai /admin', async () => {
    const reg = await ctx.call('POST', '/auth/register', { body: { name: 'Calon Admin', email: 'calon@contoh.test', phone: '081234567890', password: 'RahasiaUji123!', role: 'ADMIN' } });
    expect(reg.status).toBe(400);
    for (const s of [w.investor, w.farmer, w.buyer]) {
      for (const [m, url, body] of [
        ['GET', '/admin/summary'],
        ['GET', '/admin/users'],
        ['GET', '/admin/ledger'],
        ['POST', `/admin/users/${w.farmer.id}/verify`, { approve: true }],
        ['POST', `/admin/investments/${investmentId}/release`, { milestone: 'PLANTING' }],
        ['POST', `/admin/reports/${reportId}/review`, { status: 'APPROVED' }],
        ['POST', '/admin/packages', {}],
      ] as const) {
        const res = await ctx.call(m, url, { token: s.token, body });
        expect(res.status, `${url}`).toBe(403);
      }
    }
  });

  it('investasi, pohon, laporan, dan dana orang lain tidak bisa dibuka atau diubah', async () => {
    for (const s of [investor2, farmer2, w.buyer]) {
      for (const url of [`/investments/${investmentId}`, `/investments/${investmentId}/trees`, `/investments/${investmentId}/reports`, `/investments/${investmentId}/ledger`, `/trees/${treeId}`]) {
        expect((await ctx.call('GET', url, { token: s.token })).status, url).toBe(403);
      }
    }
    expect((await ctx.call('POST', `/investments/${investmentId}/pay-simulated`, { token: investor2.token })).status).toBe(403);
    expect((await ctx.call('POST', `/investments/${investmentId}/cancel`, { token: investor2.token })).status).toBe(403);
    expect((await ctx.call('GET', '/investments', { token: investor2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/investments', { token: farmer2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/me/portfolio', { token: investor2.token })).body.data.totalInvested).toBe(0);

    // Petani lain tidak bisa melapor, mengubah laporan, memindahkan pohon, atau mencatat panen.
    expect((await ctx.call('POST', '/reports', { token: farmer2.token, body: reportBody(investmentId, 'PERAWATAN') })).status).toBe(403);
    expect((await ctx.call('PATCH', `/reports/${reportId}`, { token: farmer2.token, body: { notes: 'x' } })).status).toBe(403);
    expect((await ctx.call('PATCH', `/trees/${treeId}/location`, { token: farmer2.token, body: { lat: 1, lng: 1 } })).status).toBe(403);
    expect((await ctx.call('POST', '/harvests', { token: farmer2.token, body: { packageId: w.packageId, productType: 'KAYU', quantity: 1, unit: 'm3', harvestedAt: new Date().toISOString() } })).status).toBe(403);
    expect((await ctx.call('GET', '/reports', { token: farmer2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/tasks', { token: farmer2.token })).body.meta.total).toBe(0);
    // Penanam melihat jadwal investasinya sendiri saja, dan tidak bisa menandainya selesai.
    expect((await ctx.call('GET', '/tasks', { token: investor2.token })).body.meta.total).toBe(0);
    const jadwal = await must(ctx.call('GET', '/tasks', { token: w.investor.token }));
    expect(jadwal.body.data.length).toBeGreaterThan(0);
    expect(jadwal.body.data.every((t: any) => t.investmentId === investmentId)).toBe(true);
    expect((await ctx.call('POST', `/tasks/${jadwal.body.data[0].id}/done`, { token: w.investor.token })).status).toBe(403);
    // Penanam tidak bisa memakai fitur petani.
    expect((await ctx.call('POST', '/reports', { token: w.investor.token, body: reportBody(investmentId, 'PERAWATAN') })).status).toBe(403);

    // Petani yang mengerjakan boleh membuka, tetapi hanya melihat baris dana miliknya.
    await must(ctx.call('POST', `/admin/investments/${investmentId}/release`, { token: w.adminS.token, body: { milestone: 'PLANTING' } }));
    const farmerLedger = await must(ctx.call('GET', `/investments/${investmentId}/ledger`, { token: w.farmer.token }));
    expect(farmerLedger.body.data.map((e: any) => e.type)).toEqual(['RELEASE_TO_FARMER']);
    const ownerLedger = await must(ctx.call('GET', `/investments/${investmentId}/ledger`, { token: w.investor.token }));
    expect(ownerLedger.body.meta.total).toBe(3);

    // Tugas milik petani lain.
    const tasks = await must(ctx.call('GET', '/tasks', { token: w.farmer.token }));
    expect((await ctx.call('POST', `/tasks/${tasks.body.data[0].id}/done`, { token: farmer2.token })).status).toBe(403);
    const done = await must(ctx.call('POST', `/tasks/${tasks.body.data[0].id}/done`, { token: w.farmer.token }));
    expect(done.body.data.status).toBe('DONE');
  });

  it('lahan dan dokumennya hanya untuk pemilik dan admin', async () => {
    expect((await ctx.call('GET', `/lands/${w.landId}`, { token: farmer2.token })).status).toBe(403);
    expect((await ctx.call('GET', `/lands/${w.landId}`, { token: investor2.token })).status).toBe(403);
    expect((await ctx.call('PATCH', `/lands/${w.landId}`, { token: farmer2.token, body: { name: 'Rebut' } })).status).toBe(403);
    expect((await ctx.call('POST', `/lands/${w.landId}/submit`, { token: farmer2.token })).status).toBe(403);
    expect((await ctx.call('GET', '/lands', { token: farmer2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/lands', { token: w.buyer.token })).status).toBe(403);
    // Lahan yang sudah lolos tidak bisa diubah pemiliknya.
    expect((await ctx.call('PATCH', `/lands/${w.landId}`, { token: w.farmer.token, body: { name: 'Ganti' } })).status).toBe(409);

    // Tujuan lahan ditentukan server; dokumen orang lain tidak bisa dipakai.
    const doc = await must(ctx.upload(w.farmer.token, PNG, 'PUBLIC'), 201);
    const stolen = await ctx.call('POST', '/lands', { token: investor2.token, body: { ...LAND_BODY, documents: [{ type: 'SERTIFIKAT', uploadId: doc.body.data.id }] } });
    expect(stolen.status).toBe(400);
    const own = await must(ctx.call('POST', '/lands', { token: investor2.token, body: { ...LAND_BODY, purpose: 'PARTNER', status: 'VERIFIED', ownerId: w.farmer.id, elevationM: 1200 } }), 201);
    expect(own.body.data).toMatchObject({ purpose: 'OWN_SERVICE', status: 'DRAFT', ownerId: investor2.id, zone: 'TINGGI' });
    const patched = await must(ctx.call('PATCH', `/lands/${own.body.data.id}`, { token: investor2.token, body: { elevationM: 399 } }));
    expect(patched.body.data).toMatchObject({ zone: 'RENDAH', name: LAND_BODY.name, infrastructure: LAND_BODY.infrastructure });
    const farmerLand = await must(ctx.call('POST', '/lands', { token: farmer2.token, body: { ...LAND_BODY, documents: [] } }), 201);
    expect(farmerLand.body.data.purpose).toBe('PARTNER');
  });

  it('berkas privat hanya untuk pemilik dan admin; dokumen lahan dan KTP dipaksa privat', async () => {
    const priv = await must(ctx.upload(w.farmer.token, PNG, 'PRIVATE'), 201);
    const url = `/uploads/${priv.body.data.id}`;
    expect((await ctx.call('GET', url)).status).toBe(401);
    expect((await ctx.call('GET', url, { token: farmer2.token })).status).toBe(403);
    expect((await ctx.call('GET', url, { token: w.investor.token })).status).toBe(403);
    expect((await ctx.call('GET', url, { token: w.farmer.token })).status).toBe(200);
    expect((await ctx.call('GET', url, { token: w.adminS.token })).status).toBe(200);
    // Bawaan tanpa visibility adalah privat.
    const def = await must(ctx.upload(w.farmer.token, PNG), 201);
    expect((await ctx.call('GET', `/uploads/${def.body.data.id}`)).status).toBe(401);

    // Diunggah PUBLIC lalu dipakai sebagai dokumen lahan: menjadi privat.
    const doc = await must(ctx.upload(farmer2.token, PNG, 'PUBLIC'), 201);
    expect((await ctx.call('GET', `/uploads/${doc.body.data.id}`)).status).toBe(200);
    await must(ctx.call('POST', '/lands', { token: farmer2.token, body: { ...LAND_BODY, documents: [{ type: 'KTP', uploadId: doc.body.data.id }] } }), 201);
    expect((await ctx.call('GET', `/uploads/${doc.body.data.id}`)).status).toBe(401);

    // Foto orang lain tidak bisa ditempel ke laporan sendiri.
    const res = await ctx.call('POST', '/reports', { token: w.farmer.token, body: reportBody(investmentId, 'PERAWATAN', { photoIds: [doc.body.data.id] }) });
    expect(res.status).toBe(400);
  });

  it('pesanan hanya untuk pembeli dan penjualnya', async () => {
    expect((await ctx.call('GET', '/orders', { token: buyer2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/orders', { token: farmer2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/orders', { token: w.farmer.token })).body.meta.total).toBe(1);
    expect((await ctx.call('POST', `/orders/${orderId}/confirm`, { token: farmer2.token })).status).toBe(403);
    expect((await ctx.call('POST', `/orders/${orderId}/confirm`, { token: w.buyer.token })).status).toBe(403);
    expect((await ctx.call('POST', `/orders/${orderId}/cancel`, { token: buyer2.token })).status).toBe(403);
    expect((await ctx.call('POST', `/orders/${orderId}/cancel`, { token: farmer2.token })).status).toBe(403);
    await must(ctx.call('POST', `/orders/${orderId}/confirm`, { token: w.farmer.token }));
    expect((await ctx.call('POST', `/orders/${orderId}/ship`, { token: farmer2.token })).status).toBe(403);
    await must(ctx.call('POST', `/orders/${orderId}/ship`, { token: w.farmer.token }));
    expect((await ctx.call('POST', `/orders/${orderId}/complete`, { token: buyer2.token })).status).toBe(403);
    expect((await ctx.call('POST', `/orders/${orderId}/complete`, { token: w.farmer.token })).status).toBe(403);
    // Petani lain tidak bisa menjual panen orang.
    const harvests = await must(ctx.call('GET', '/harvests', { token: w.farmer.token }));
    expect((await ctx.call('POST', '/listings', { token: farmer2.token, body: { harvestId: harvests.body.data[0].id, title: 'Curian', pricePerUnit: 1 } })).status).toBe(403);
    expect((await ctx.call('GET', '/harvests', { token: farmer2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/harvests', { token: investor2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/harvests', { token: w.investor.token })).body.meta.total).toBe(1);
  });

  it('permintaan dan notifikasi milik orang lain tidak bisa disentuh', async () => {
    const demand = await must(
      ctx.call('POST', '/demands', { token: w.buyer.token, body: { type: 'REGULAR', commodity: 'Kayu sengon', productType: 'KAYU', volume: 10, unit: 'm3', intensity: 'Bulanan', targetPrice: 1_000_000, specification: 'Diameter 20 cm' } }),
      201,
    );
    expect((await ctx.call('GET', '/demands', { token: buyer2.token })).body.meta.total).toBe(0);
    expect((await ctx.call('GET', '/demands', { token: w.farmer.token })).body.meta.total).toBe(1);
    expect((await ctx.call('GET', '/demands', { token: w.investor.token })).status).toBe(403);
    expect((await ctx.call('POST', `/demands/${demand.body.data.id}/close`, { token: buyer2.token })).status).toBe(403);
    await must(ctx.call('POST', `/demands/${demand.body.data.id}/close`, { token: w.buyer.token }));
    expect((await ctx.call('GET', '/demands', { token: w.farmer.token })).body.meta.total).toBe(0);

    const mine = await must(ctx.call('GET', '/notifications', { token: w.investor.token }));
    expect(mine.body.meta.total).toBeGreaterThan(0);
    const nid = mine.body.data[0].id;
    expect((await ctx.call('POST', `/notifications/${nid}/read`, { token: investor2.token })).status).toBe(403);
    const read = await must(ctx.call('POST', `/notifications/${nid}/read`, { token: w.investor.token }));
    expect(read.body.data.readAt).toBeTruthy();
  });

  it('paket khusus dan draf tidak terlihat orang lain', async () => {
    const land = await must(ctx.call('POST', '/lands', { token: w.investor.token, body: LAND_BODY }), 201);
    await must(ctx.call('POST', `/lands/${land.body.data.id}/submit`, { token: w.investor.token }));
    const body = {
      speciesId: w.speciesId, landId: land.body.data.id, farmerId: w.farmer.id, title: 'Jasa budidaya uji', pricePerTree: 20_000, totalSlots: 10,
      durationMonths: 60, shareInvestorPct: 70, shareFarmerPct: 20, sharePlatformPct: 10, projectionLowPerTree: 1, projectionHighPerTree: 2,
    };
    const draft = await must(ctx.call('POST', '/admin/packages', { token: w.adminS.token, body }), 201);
    const id = draft.body.data.id;
    expect(draft.body.data).toMatchObject({ status: 'DRAFT', reservedForUserId: w.investor.id, spacingOptions: ['3x3', '4x4'] });
    expect((await ctx.call('GET', `/packages/${id}`)).status).toBe(404);
    expect((await ctx.call('GET', `/packages/${id}`, { token: w.investor.token })).status).toBe(200);

    // Terbit ditolak sampai lahan lolos dan bagi hasil berjumlah 100.
    expect((await ctx.call('POST', `/admin/packages/${id}/publish`, { token: w.adminS.token })).status).toBe(409);
    await must(ctx.call('POST', `/admin/lands/${land.body.data.id}/review`, { token: w.adminS.token, body: { approve: true } }));
    await must(ctx.call('PATCH', `/admin/packages/${id}`, { token: w.adminS.token, body: { sharePlatformPct: 11 } }));
    expect((await ctx.call('POST', `/admin/packages/${id}/publish`, { token: w.adminS.token })).status).toBe(409);
    await must(ctx.call('PATCH', `/admin/packages/${id}`, { token: w.adminS.token, body: { sharePlatformPct: 10 } }));
    await must(ctx.call('POST', `/admin/packages/${id}/publish`, { token: w.adminS.token }));
    // Setelah terbit, harga dan bagi hasil terkunci.
    expect((await ctx.call('PATCH', `/admin/packages/${id}`, { token: w.adminS.token, body: { pricePerTree: 1 } })).status).toBe(409);

    const anon = await must(ctx.call('GET', '/packages'));
    expect(anon.body.data.some((p: any) => p.id === id)).toBe(false);
    const other = await must(ctx.call('GET', '/packages', { token: investor2.token }));
    expect(other.body.data.some((p: any) => p.id === id)).toBe(false);
    const owner = await must(ctx.call('GET', '/packages', { token: w.investor.token }));
    expect(owner.body.data.some((p: any) => p.id === id)).toBe(true);
    expect((await ctx.call('GET', `/packages/${id}`, { token: investor2.token })).status).toBe(404);
    expect((await ctx.call('POST', '/investments/quote', { token: investor2.token, body: investBody(id, 5) })).status).toBe(404);
    expect((await ctx.call('POST', '/investments', { token: investor2.token, body: { ...investBody(id, 5), agree: true } })).status).toBe(404);
    await must(ctx.call('POST', '/investments', { token: w.investor.token, body: { ...investBody(id, 5), agree: true } }), 201);
  });

  it('nomor KTP dan rekening tidak pernah keluar utuh', async () => {
    const detail = await must(ctx.call('GET', `/admin/users/${w.farmer.id}`, { token: w.adminS.token }));
    const text = JSON.stringify(detail.body);
    expect(text).not.toContain('3301010101010001');
    expect(text).not.toContain('1234567890');
    expect(detail.body.data.verification).toMatchObject({ idNumberMasked: '************0001', bankAccountMasked: '******7890', bankName: 'Bank Uji' });
    const me = await must(ctx.call('GET', '/me', { token: w.farmer.token }));
    expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|idNumber|bankAccount/);
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const [row] = await ctx.db.select().from(users).where(eq(users.id, w.farmer.id));
    // Tersimpan terenkripsi, bukan teks asli.
    expect(row!.idNumberEnc).toMatch(/^v1\./);
    expect(row!.idNumberEnc).not.toContain('3301010101010001');
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    const list = await must(ctx.call('GET', '/admin/users?role=FARMER&verificationStatus=VERIFIED', { token: w.adminS.token }));
    expect(JSON.stringify(list.body)).not.toMatch(/passwordHash|idNumber|Enc/);
    expect(list.body.meta.total).toBe(1);
  });
});
