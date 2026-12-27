import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LAND_BODY, PNG, SPECIES_ROW, makeCtx, must, type Session, type TestCtx } from './helpers.js';

// Fitur lanjutan versi 0.2: lahan, verifikasi petani, dan permintaan pembeli, dari awal sampai keputusan admin.
describe('alur lahan, verifikasi petani, dan permintaan pembeli', () => {
  let ctx: TestCtx;
  let adminS: Session;
  let farmer: Session;
  let investor: Session;
  let buyer: Session;

  beforeAll(async () => {
    ctx = await makeCtx();
    adminS = await ctx.admin();
    [farmer, investor, buyer] = await Promise.all([ctx.register('FARMER', 'Petani Alur'), ctx.register('INVESTOR', 'Penanam Alur'), ctx.register('BUYER', 'Pembeli Alur')]);
  });
  afterAll(() => ctx.close());

  it('verifikasi petani: ajukan > ditolak dengan alasan > ajukan ulang > disetujui', async () => {
    const adminList = (q: string) => ctx.call('GET', `/admin/users?role=FARMER&verificationStatus=${q}`, { token: adminS.token });
    expect((await ctx.call('GET', '/me', { token: farmer.token })).body.data.verificationStatus).toBe('UNSUBMITTED');
    expect((await adminList('PENDING')).body.meta.total).toBe(0);
    const before = await must(ctx.call('GET', `/admin/users/${farmer.id}`, { token: adminS.token }));
    expect(before.body.data.verification).toBeNull();

    const ktp = await must(ctx.upload(farmer.token, PNG, 'PRIVATE'), 201);
    const body = { idNumber: '3301010101012345', bankName: 'Bank Uji', bankAccount: '5544332211', bankHolder: 'Petani Alur', ktpUploadId: ktp.body.data.id };
    // KTP milik orang lain tidak bisa dipakai.
    const foreign = await must(ctx.upload(investor.token, PNG, 'PRIVATE'), 201);
    expect((await ctx.call('POST', '/me/verification', { token: farmer.token, body: { ...body, ktpUploadId: foreign.body.data.id } })).status).toBe(400);
    expect((await ctx.call('POST', '/me/verification', { token: farmer.token, body: { ...body, bankAccount: '12ab' } })).status).toBe(400);

    const sent = await must(ctx.call('POST', '/me/verification', { token: farmer.token, body }));
    expect(sent.body.data).toMatchObject({ id: farmer.id, verificationStatus: 'PENDING' });
    expect((await adminList('PENDING')).body.data.map((u: any) => u.id)).toEqual([farmer.id]);
    const detail = await must(ctx.call('GET', `/admin/users/${farmer.id}`, { token: adminS.token }));
    expect(detail.body.data.verification).toMatchObject({
      idNumberMasked: '************2345',
      bankAccountMasked: '******2211',
      bankHolder: 'Petani Alur',
      ktpUploadId: ktp.body.data.id,
      rejectionReason: null,
    });
    // Admin bisa membuka KTP privat; petani lain tidak.
    expect((await ctx.call('GET', `/uploads/${ktp.body.data.id}`, { token: adminS.token })).status).toBe(200);
    expect((await ctx.call('GET', `/uploads/${ktp.body.data.id}`, { token: investor.token })).status).toBe(403);

    const rejected = await must(ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: false, reason: 'Foto KTP buram' } }));
    expect(rejected.body.data.verificationStatus).toBe('REJECTED');
    expect((await ctx.call('GET', `/admin/users/${farmer.id}`, { token: adminS.token })).body.data.verification.rejectionReason).toBe('Foto KTP buram');
    const notif = await must(ctx.call('GET', '/notifications', { token: farmer.token }));
    expect(notif.body.data[0]).toMatchObject({ title: 'Verifikasi belum lolos' });
    expect(notif.body.data[0].body).toContain('Foto KTP buram');

    const again = await must(ctx.call('POST', '/me/verification', { token: farmer.token, body: { ...body, bankAccount: '9988776600' } }));
    expect(again.body.data.verificationStatus).toBe('PENDING');
    const detail2 = await must(ctx.call('GET', `/admin/users/${farmer.id}`, { token: adminS.token }));
    expect(detail2.body.data.verification).toMatchObject({ bankAccountMasked: '******6600', rejectionReason: null });

    const approved = await must(ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: true } }));
    expect(approved.body.data.verificationStatus).toBe('VERIFIED');
    expect((await ctx.call('GET', '/me', { token: farmer.token })).body.data.verificationStatus).toBe('VERIFIED');
    expect((await ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: false, reason: 'x' } })).status).toBe(409);
    expect((await ctx.call('POST', `/admin/users/${investor.id}/verify`, { token: adminS.token, body: { approve: true } })).status).toBe(409);
    expect((await ctx.call('POST', '/admin/users/00000000-0000-4000-8000-000000000000/verify', { token: adminS.token, body: { approve: true } })).status).toBe(404);
  });

  it('lahan petani: draf > ubah > ajukan > ditolak > perbaiki > ajukan ulang > lolos > terkunci', async () => {
    const photo = await must(ctx.upload(farmer.token, PNG), 201);
    const doc = await must(ctx.upload(farmer.token, PNG, 'PUBLIC'), 201);
    const bad = await ctx.call('POST', '/lands', { token: farmer.token, body: { ...LAND_BODY, areaHa: -1, lat: 200 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.issues.map((i: any) => i.path).sort()).toEqual(['areaHa', 'lat']);

    const created = await must(
      ctx.call('POST', '/lands', {
        token: farmer.token,
        body: { ...LAND_BODY, existingTrees: 12, photoIds: [photo.body.data.id], documents: [{ type: 'SERTIFIKAT', uploadId: doc.body.data.id }] },
      }),
      201,
    );
    const id = created.body.data.id;
    expect(created.body.data).toMatchObject({
      status: 'DRAFT', purpose: 'PARTNER', ownerId: farmer.id, ownerName: 'Petani Alur', zone: 'MENENGAH', existingTrees: '12',
      photoIds: [photo.body.data.id], documents: [{ type: 'SERTIFIKAT', uploadId: doc.body.data.id }], rejectionReason: null,
    });
    // Foto lahan jadi publik, dokumen jadi privat.
    expect((await ctx.call('GET', `/uploads/${photo.body.data.id}`)).status).toBe(200);
    expect((await ctx.call('GET', `/uploads/${doc.body.data.id}`)).status).toBe(401);

    // Draf belum masuk antrean admin, dan admin belum bisa meninjaunya.
    expect((await ctx.call('GET', '/admin/lands?status=SUBMITTED', { token: adminS.token })).body.meta.total).toBe(0);
    expect((await ctx.call('POST', `/admin/lands/${id}/review`, { token: adminS.token, body: { approve: true } })).status).toBe(409);

    const edited = await must(ctx.call('PATCH', `/lands/${id}`, { token: farmer.token, body: { name: 'Kebun Alur', soilPh: null, elevationM: 720 } }));
    expect(edited.body.data).toMatchObject({ name: 'Kebun Alur', soilPh: null, zone: 'TINGGI', photoIds: [photo.body.data.id], status: 'DRAFT' });
    expect(edited.body.data.documents).toHaveLength(1);
    expect((await must(ctx.call('PATCH', `/lands/${id}`, { token: farmer.token, body: {} }))).body.data.name).toBe('Kebun Alur');

    const submitted = await must(ctx.call('POST', `/lands/${id}/submit`, { token: farmer.token }));
    expect(submitted.body.data.status).toBe('SUBMITTED');
    expect((await ctx.call('POST', `/lands/${id}/submit`, { token: farmer.token })).status).toBe(409);
    expect((await ctx.call('PATCH', `/lands/${id}`, { token: farmer.token, body: { name: 'Ganti' } })).status).toBe(409);
    expect((await ctx.call('PATCH', `/lands/${id}`, { token: farmer.token, body: {} })).status).toBe(409);

    const queue = await must(ctx.call('GET', '/admin/lands?status=SUBMITTED', { token: adminS.token }));
    expect(queue.body.data.map((l: any) => l.id)).toEqual([id]);
    expect(queue.body.data[0].documents).toHaveLength(1);
    expect((await ctx.call('GET', `/uploads/${doc.body.data.id}`, { token: adminS.token })).status).toBe(200);

    expect((await ctx.call('POST', `/admin/lands/${id}/review`, { token: adminS.token, body: { approve: false } })).status).toBe(400);
    const rejected = await must(ctx.call('POST', `/admin/lands/${id}/review`, { token: adminS.token, body: { approve: false, reason: 'Sertifikat tidak terbaca' } }));
    expect(rejected.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Sertifikat tidak terbaca' });
    const mine = await must(ctx.call('GET', `/lands/${id}`, { token: farmer.token }));
    expect(mine.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Sertifikat tidak terbaca' });
    expect((await ctx.call('GET', '/notifications', { token: farmer.token })).body.data[0].title).toBe('Lahan belum lolos');

    const doc2 = await must(ctx.upload(farmer.token, PNG), 201);
    const fixed = await must(ctx.call('PATCH', `/lands/${id}`, { token: farmer.token, body: { documents: [{ type: 'SERTIFIKAT', uploadId: doc2.body.data.id }, { type: 'SURAT_PERNYATAAN', uploadId: doc.body.data.id }] } }));
    expect(fixed.body.data).toMatchObject({ status: 'REJECTED', name: 'Kebun Alur' });
    expect(fixed.body.data.documents).toHaveLength(2);
    const resent = await must(ctx.call('POST', `/lands/${id}/submit`, { token: farmer.token }));
    expect(resent.body.data).toMatchObject({ status: 'SUBMITTED', rejectionReason: null });

    const approved = await must(ctx.call('POST', `/admin/lands/${id}/review`, { token: adminS.token, body: { approve: true } }));
    expect(approved.body.data.status).toBe('VERIFIED');
    expect((await ctx.call('POST', `/admin/lands/${id}/review`, { token: adminS.token, body: { approve: false, reason: 'x' } })).status).toBe(409);
    expect((await ctx.call('PATCH', `/lands/${id}`, { token: farmer.token, body: { name: 'Ganti' } })).status).toBe(409);
    expect((await ctx.call('POST', `/lands/${id}/submit`, { token: farmer.token })).status).toBe(409);
    expect((await ctx.call('GET', '/lands', { token: farmer.token })).body.data.map((l: any) => [l.id, l.status])).toEqual([[id, 'VERIFIED']]);
    expect((await ctx.call('GET', '/stats/public')).body.data).toMatchObject({ farmers: 1, hectares: 1.5, provinces: 1 });
    expect((await ctx.call('GET', '/admin/summary', { token: adminS.token })).body.data).toMatchObject({ pendingFarmers: 0, pendingLands: 0 });
  });

  it('lahan milik penanam (jasa budidaya): lolos, lalu paket khusus terbit untuk pemiliknya', async () => {
    const { species } = await import('../src/db/schema.js');
    const [sp] = await ctx.db.insert(species).values(SPECIES_ROW).returning();
    const land = await must(ctx.call('POST', '/lands', { token: investor.token, body: LAND_BODY }), 201);
    expect(land.body.data).toMatchObject({ purpose: 'OWN_SERVICE', status: 'DRAFT' });
    await must(ctx.call('POST', `/lands/${land.body.data.id}/submit`, { token: investor.token }));
    await must(ctx.call('POST', `/admin/lands/${land.body.data.id}/review`, { token: adminS.token, body: { approve: true } }));

    const base = {
      speciesId: sp!.id, landId: land.body.data.id, farmerId: farmer.id, title: 'Jasa budidaya alur', pricePerTree: 30_000, totalSlots: 20,
      durationMonths: 60, shareInvestorPct: 70, shareFarmerPct: 22, sharePlatformPct: 8, projectionLowPerTree: 1, projectionHighPerTree: 2,
    };
    // Paket di lahan penanam tidak bisa direservasi untuk orang lain, dan pekerjanya harus petani.
    const other = await ctx.register('INVESTOR');
    expect((await ctx.call('POST', '/admin/packages', { token: adminS.token, body: { ...base, reservedForUserId: other.id } })).status).toBe(400);
    expect((await ctx.call('POST', '/admin/packages', { token: adminS.token, body: { ...base, farmerId: investor.id } })).status).toBe(400);
    const pkg = await must(ctx.call('POST', '/admin/packages', { token: adminS.token, body: base }), 201);
    expect(pkg.body.data.reservedForUserId).toBe(investor.id);
    await must(ctx.call('POST', `/admin/packages/${pkg.body.data.id}/publish`, { token: adminS.token }));
    const mine = await must(ctx.call('GET', '/packages', { token: investor.token }));
    expect(mine.body.data.map((p: any) => p.id)).toContain(pkg.body.data.id);
    expect((await ctx.call('GET', '/packages')).body.data.map((p: any) => p.id)).not.toContain(pkg.body.data.id);
    expect((await ctx.call('GET', '/notifications', { token: investor.token })).body.data.some((n: any) => n.link === `/packages/${pkg.body.data.id}`)).toBe(true);
  });

  it('permintaan pembeli: buat (sekali dan rutin), terlihat petani dan admin, tutup', async () => {
    const body = { type: 'REGULAR', commodity: 'Kayu sengon bulat', productType: 'KAYU', volume: 12.5, unit: 'm3', intensity: 'Setiap bulan', targetPrice: 1_100_000, specification: 'Diameter 20 cm ke atas' };
    for (const s of [farmer, investor]) expect((await ctx.call('POST', '/demands', { token: s.token, body })).status).toBe(403);
    const bad = await ctx.call('POST', '/demands', { token: buyer.token, body: { ...body, type: 'KADANG', targetPrice: 10.5, volume: 0 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.issues.map((i: any) => i.path).sort()).toEqual(['targetPrice', 'type', 'volume']);

    const regular = await must(ctx.call('POST', '/demands', { token: buyer.token, body }), 201);
    expect(regular.body.data).toMatchObject({ ...body, status: 'OPEN', buyer: { id: buyer.id, name: 'Pembeli Alur' } });
    const once = await must(
      ctx.call('POST', '/demands', { token: buyer.token, body: { type: 'ONE_TIME', commodity: 'Alpukat', productType: 'BUAH', volume: 500, unit: 'kg', targetPrice: 25_000, specification: '' } }),
      201,
    );
    expect(once.body.data).toMatchObject({ type: 'ONE_TIME', intensity: null, status: 'OPEN' });

    const own = await must(ctx.call('GET', '/demands', { token: buyer.token }));
    expect(own.body.meta.total).toBe(2);
    for (const s of [farmer, adminS]) {
      const seen = await must(ctx.call('GET', '/demands', { token: s.token }));
      expect(seen.body.data.map((d: any) => d.id).sort()).toEqual([regular.body.data.id, once.body.data.id].sort());
    }

    const closed = await must(ctx.call('POST', `/demands/${once.body.data.id}/close`, { token: buyer.token }));
    expect(closed.body.data.status).toBe('CLOSED');
    expect((await ctx.call('POST', `/demands/${once.body.data.id}/close`, { token: buyer.token })).status).toBe(409);
    expect((await ctx.call('POST', `/demands/${regular.body.data.id}/close`, { token: farmer.token })).status).toBe(403);
    // Pembeli tetap melihat yang sudah ditutup; petani hanya yang terbuka. Admin boleh menutup.
    expect((await ctx.call('GET', '/demands', { token: buyer.token })).body.data.map((d: any) => d.status).sort()).toEqual(['CLOSED', 'OPEN']);
    expect((await ctx.call('GET', '/demands', { token: farmer.token })).body.data.map((d: any) => d.id)).toEqual([regular.body.data.id]);
    await must(ctx.call('POST', `/demands/${regular.body.data.id}/close`, { token: adminS.token }));
    expect((await ctx.call('GET', '/demands', { token: farmer.token })).body.meta.total).toBe(0);
    expect((await ctx.call('POST', '/demands/00000000-0000-4000-8000-000000000000/close', { token: buyer.token })).status).toBe(404);
  });
});
