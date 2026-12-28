import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_DATA_KEY, DEV_JWT_SECRET, loadConfig } from '../src/config.js';
import { users } from '../src/db/schema.js';
import { hashPassword } from '../src/lib/crypto.js';
import { memoryStorage } from '../src/lib/storage.js';
import { DEMO_EMAIL, DEMO_PASSWORD, seedDatabase, syncDemoLogin } from '../src/seed/index.js';
import { PASSWORD, PNG, makeCtx, must, type TestCtx } from './helpers.js';

describe('auth, token, dan unggahan', () => {
  let ctx: TestCtx;
  beforeAll(async () => {
    ctx = await makeCtx();
  });
  afterAll(() => ctx.close());

  it('daftar, masuk, dan validasi', async () => {
    const s = await ctx.register('INVESTOR');
    const dup = await ctx.call('POST', '/auth/register', { body: { name: 'Nama Lain', email: s.email.toUpperCase(), phone: '081234567890', password: PASSWORD, role: 'BUYER' } });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
    const short = await ctx.call('POST', '/auth/register', { body: { name: 'Nama', email: 'baru@contoh.test', phone: '081234567890', password: 'pendek', role: 'BUYER' } });
    expect(short.status).toBe(400);
    expect(short.body.error.code).toBe('VALIDATION_ERROR');
    expect(short.body.error.details.issues[0].path).toBe('password');

    const wrong = await ctx.call('POST', '/auth/login', { body: { email: s.email, password: 'salah-sandi' } });
    const unknown = await ctx.call('POST', '/auth/login', { body: { email: 'tidakada@contoh.test', password: 'salah-sandi' } });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);

    const ok = await must(ctx.call('POST', '/auth/login', { body: { email: ` ${s.email.toUpperCase()} `, password: PASSWORD } }));
    expect(ok.body.data.user).toMatchObject({ id: s.id, role: 'INVESTOR', verificationStatus: 'UNSUBMITTED' });
    expect(ok.body.data.user.demo).toBeUndefined();
    expect(JSON.stringify(ok.body)).not.toContain('passwordHash');
    const me = await must(ctx.call('PATCH', '/me', { token: ok.body.data.accessToken, body: { name: 'Nama Baru', role: 'ADMIN' } }));
    expect(me.body.data).toMatchObject({ name: 'Nama Baru', role: 'INVESTOR' });
  });

  it('refresh token berputar, dan pemakaian ulang mencabut seluruh sesi', async () => {
    const s = await ctx.register('BUYER');
    const r1 = await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } }));
    expect(r1.body.data.refreshToken).not.toBe(s.refreshToken);
    await must(ctx.call('GET', '/me', { token: r1.body.data.accessToken }));
    const r2 = await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: r1.body.data.refreshToken } }));

    // Token lama dipakai lagi: ditolak, dan token terbaru ikut dicabut.
    const reuse = await ctx.call('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } });
    expect(reuse.status).toBe(401);
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: r2.body.data.refreshToken } })).status).toBe(401);

    // Keluar mencabut token; token acak ditolak; token tidak tersimpan apa adanya.
    const login = await must(ctx.call('POST', '/auth/login', { body: { email: s.email, password: PASSWORD } }));
    expect((await ctx.call('POST', '/auth/logout', { body: { refreshToken: login.body.data.refreshToken } })).status).toBe(204);
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: login.body.data.refreshToken } })).status).toBe(401);
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: 'token-acak-yang-tidak-ada' } })).status).toBe(401);
    const { refreshTokens } = await import('../src/db/schema.js');
    const rows = await ctx.db.select().from(refreshTokens);
    expect(rows.some((r) => r.tokenHash === login.body.data.refreshToken || r.tokenHash === s.refreshToken)).toBe(false);
  });

  it('verifikasi petani: hanya petani, lalu admin menyetujui atau menolak', async () => {
    const farmer = await ctx.register('FARMER');
    const investor = await ctx.register('INVESTOR');
    const adminS = await ctx.admin();
    const ktp = await must(ctx.upload(farmer.token, PNG, 'PUBLIC'), 201);
    const body = { idNumber: '3301010101019999', bankName: 'Bank Uji', bankAccount: '9988776655', bankHolder: 'Petani', ktpUploadId: ktp.body.data.id };
    expect((await ctx.call('POST', '/me/verification', { token: investor.token, body })).status).toBe(403);
    expect((await ctx.call('POST', '/me/verification', { token: farmer.token, body: { ...body, idNumber: '123' } })).status).toBe(400);
    const sent = await must(ctx.call('POST', '/me/verification', { token: farmer.token, body }));
    expect(sent.body.data.verificationStatus).toBe('PENDING');
    // KTP dipaksa privat walau diunggah PUBLIC.
    expect((await ctx.call('GET', `/uploads/${ktp.body.data.id}`)).status).toBe(401);

    expect((await ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: false } })).status).toBe(400);
    const rejected = await must(ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: false, reason: 'Foto buram' } }));
    expect(rejected.body.data.verificationStatus).toBe('REJECTED');
    expect((await ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: true } })).status).toBe(409);
    await must(ctx.call('POST', '/me/verification', { token: farmer.token, body }));
    await must(ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: true } }));
    expect((await ctx.call('POST', '/me/verification', { token: farmer.token, body })).status).toBe(409);
  });

  it('unggahan: jenis dicek dari isi, ukuran dibatasi, header penyajian aman', async () => {
    const s = await ctx.register('FARMER');
    const html = Buffer.from('<html><script>alert(1)</script></html> isi yang cukup panjang');
    const bad = await ctx.upload(s.token, html, 'PUBLIC');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    const big = await ctx.upload(s.token, Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]), 'PUBLIC');
    expect(big.status).toBe(400);
    const pdf = await must(ctx.upload(s.token, Buffer.from('%PDF-1.4\n% berkas uji\n%%EOF\n'), 'PUBLIC'), 201);
    const ok = await must(ctx.upload(s.token, PNG, 'PUBLIC'), 201);

    const res = await ctx.app.inject({ method: 'GET', url: `/v1/uploads/${ok.body.data.id}` });
    expect(res.statusCode).toBe(200);
    // Content-Type berasal dari pemeriksaan isi, bukan dari "text/html" kiriman klien.
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.rawPayload.equals(PNG)).toBe(true);
    const pdfRes = await ctx.app.inject({ method: 'GET', url: `/v1/uploads/${pdf.body.data.id}` });
    expect(pdfRes.headers['content-disposition']).toBe('attachment');
    expect((await ctx.call('GET', '/uploads/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('CORS hanya untuk origin yang diizinkan', async () => {
    const allowed = await ctx.app.inject({ method: 'GET', url: '/v1/species', headers: { origin: 'http://localhost:3000' } });
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const denied = await ctx.app.inject({ method: 'GET', url: '/v1/species', headers: { origin: 'https://jahat.contoh' } });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('OpenAPI tersedia di /docs dan alamat tak dikenal memakai bentuk galat kontrak', async () => {
    const spec = await ctx.app.inject({ method: 'GET', url: '/docs/json' });
    const doc = JSON.parse(spec.body);
    expect(Object.keys(doc.paths).length).toBeGreaterThan(55);
    expect(doc.paths['/v1/investments/{id}/pay-simulated'].post.summary).toBeTruthy();
    const nf = await ctx.call('GET', '/tidak-ada');
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe('NOT_FOUND');
  });
});

describe('batas laju auth', () => {
  it('percobaan masuk berlebihan dijawab 429 RATE_LIMITED', async () => {
    const ctx = await makeCtx({ rateLimitAuthMax: 5 });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) {
        const res = await ctx.call('POST', '/auth/login', { body: { email: 'siapa@contoh.test', password: 'tebak-tebak' } });
        statuses.push(res.status);
        if (res.status === 429) expect(res.body.error.code).toBe('RATE_LIMITED');
      }
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
    } finally {
      await ctx.close();
    }
  });
});

describe('mode demo dan data contoh', () => {
  let ctx: TestCtx;
  beforeAll(async () => {
    ctx = await makeCtx({ demoMode: true });
    await seedDatabase({ db: ctx.db, config: ctx.config, storage: memoryStorage() });
  });
  afterAll(() => ctx.close());

  const login = (email: string, password = DEMO_PASSWORD) => ctx.call('POST', '/auth/login', { body: { email, password } });

  it('basis data lama ikut login contoh terbaru', async () => {
    await ctx.db.update(users).set({ email: 'lama@contoh.test', passwordHash: 'lama' }).where(eq(users.email, DEMO_EMAIL));
    await syncDemoLogin(ctx.db, ctx.config);
    await must(login('demo@nandur.com', 'user123'));
    expect((await login('lama@contoh.test')).status).toBe(401);
  });

  it('akun demo masuk dan berganti peran; refresh token lama dicabut', async () => {
    const s = await must(login(DEMO_EMAIL));
    expect(s.body.data.user).toMatchObject({ email: 'demo@nandur.com', role: 'INVESTOR', demo: true });

    const sw = await must(ctx.call('POST', '/demo/switch-role', { token: s.body.data.accessToken, body: { role: 'FARMER' } }));
    expect(sw.body.data.user).toMatchObject({ email: 'petani@nandur.test', role: 'FARMER', demo: true });
    await must(ctx.call('GET', '/farmer/summary', { token: sw.body.data.accessToken }));
    // Refresh token lama dicabut, yang baru berlaku.
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: s.body.data.refreshToken } })).status).toBe(401);
    await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: sw.body.data.refreshToken } }));

    for (const role of ['ADMIN', 'BUYER', 'INVESTOR'] as const) {
      const r = await must(ctx.call('POST', '/demo/switch-role', { token: sw.body.data.accessToken, body: { role } }));
      expect(r.body.data.user).toMatchObject({ role, demo: true });
    }
    expect((await ctx.call('POST', '/demo/switch-role', { token: sw.body.data.accessToken, body: { role: 'DEWA' } })).status).toBe(400);
    expect((await ctx.call('POST', '/demo/switch-role', { body: { role: 'ADMIN' } })).status).toBe(401);
  });

  it('selain akun demo ditolak 403, walau emailnya mirip', async () => {
    const outsider = await ctx.register('INVESTOR');
    expect((await ctx.call('POST', '/demo/switch-role', { token: outsider.token, body: { role: 'ADMIN' } })).status).toBe(403);
    // Akun contoh pendukung tidak membawa tanda demo.
    const other = await must(login('penanam2@nandur.test'));
    expect(other.body.data.user.demo).toBeUndefined();
    expect((await ctx.call('POST', '/demo/switch-role', { token: other.body.data.accessToken, body: { role: 'ADMIN' } })).status).toBe(403);
    // Tanda demo berasal dari kolom basis data, bukan dari teks email.
    await ctx.db.insert(users).values({ name: 'Tiruan', email: 'demo@nandur.com.contoh.test', phone: '0811', role: 'INVESTOR', passwordHash: await hashPassword(PASSWORD, 10) });
    const fake = await must(login('demo@nandur.com.contoh.test', PASSWORD));
    expect(fake.body.data.user.demo).toBeUndefined();
    expect((await ctx.call('POST', '/demo/switch-role', { token: fake.body.data.accessToken, body: { role: 'ADMIN' } })).status).toBe(403);
  });

  it('bila mode demo mati: 404 dan tanpa tanda demo', async () => {
    const off = await makeCtx({ demoMode: false });
    try {
      await off.db.insert(users).values({ name: 'Demo', email: DEMO_EMAIL, phone: '0811', role: 'INVESTOR', isDemo: true, passwordHash: await hashPassword(DEMO_PASSWORD, 10) });
      const s = await must(off.call('POST', '/auth/login', { body: { email: DEMO_EMAIL, password: DEMO_PASSWORD } }));
      expect(s.body.data.user.demo).toBeUndefined();
      const res = await off.call('POST', '/demo/switch-role', { token: s.body.data.accessToken, body: { role: 'ADMIN' } });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    } finally {
      await off.close();
    }
  });

  it('data contoh: tiap status investasi ada, buku dana konsisten, dan tiap peran punya isi', async () => {
    const s = await must(login(DEMO_EMAIL));
    const token = s.body.data.accessToken;
    const inv = await must(ctx.call('GET', '/investments?pageSize=100', { token }));
    const statuses = new Set(inv.body.data.map((i: any) => i.status));
    for (const st of ['PENDING_PAYMENT', 'FUNDED', 'PLANTING', 'GROWING', 'HARVESTED', 'COMPLETED', 'CANCELLED']) expect(statuses.has(st), st).toBe(true);

    const { investments, ledgerEntries, reports, lands, tasks, orders } = await import('../src/db/schema.js');
    const all = await ctx.db.select().from(investments);
    const ledger = await ctx.db.select().from(ledgerEntries);
    for (const i of all) {
      const mine = ledger.filter((e) => e.investmentId === i.id);
      const sum = (t: string) => mine.filter((e) => e.type === t).reduce((a, e) => a + e.amount, 0);
      expect(sum('DEPOSIT') - sum('MANAGEMENT_FEE') - sum('RELEASE_TO_FARMER') - sum('REFUND'), i.code).toBe(i.escrowBalance);
      expect(i.total).toBe(i.subtotal + i.managementFee);
    }
    const completed = (await ctx.db.select().from(orders)).filter((o) => o.status === 'COMPLETED');
    expect(completed.length).toBeGreaterThan(0);
    for (const o of completed) {
      expect(ledger.filter((e) => e.orderId === o.id).reduce((a, e) => a + e.amount, 0)).toBe(o.total);
    }
    const reportStatuses = new Set((await ctx.db.select().from(reports)).map((r) => r.status));
    expect([...reportStatuses].sort()).toEqual(['APPROVED', 'NEEDS_REVISION', 'SUBMITTED']);
    const landStatuses = new Set((await ctx.db.select().from(lands)).map((l) => l.status));
    expect(landStatuses.size).toBe(4);
    expect((await ctx.db.select().from(tasks)).some((t) => t.status === 'TODO' && t.dueDate < new Date())).toBe(true);

    const growing = inv.body.data.find((i: any) => i.status === 'GROWING');
    const trees = await must(ctx.call('GET', `/investments/${growing.id}/trees`, { token }));
    expect(trees.body.data.every((t: any) => t.lat !== null && t.lng !== null)).toBe(true);
    // Pohon mengelompok di sekitar lahan (kurang dari ~300 m).
    const land = growing.package.land;
    expect(trees.body.data.every((t: any) => Math.abs(t.lat - land.lat) < 0.003 && Math.abs(t.lng - land.lng) < 0.003)).toBe(true);

    expect((await must(ctx.call('GET', '/species'))).body.meta.total).toBe(11);
    expect((await must(ctx.call('GET', '/care-items'))).body.data.length).toBe(26);
    expect((await must(ctx.call('GET', '/care-items?species=jati&category=PUPUK'))).body.data.length).toBeGreaterThan(0);
    expect((await must(ctx.call('GET', '/packages'))).body.meta.total).toBeGreaterThanOrEqual(4);
    expect((await must(ctx.call('GET', '/listings'))).body.meta.total).toBeGreaterThanOrEqual(2);
    const farmer = await must(login('petani@nandur.test'));
    expect((await must(ctx.call('GET', '/tasks?status=TODO', { token: farmer.body.data.accessToken }))).body.meta.total).toBeGreaterThan(0);
    const buyer = await must(login('pembeli@nandur.test'));
    expect((await must(ctx.call('GET', '/orders', { token: buyer.body.data.accessToken }))).body.meta.total).toBeGreaterThan(0);
    const adminS = await must(login('admin@nandur.test'));
    const summary = await must(ctx.call('GET', '/admin/summary', { token: adminS.body.data.accessToken }));
    expect(summary.body.data.pendingFarmers).toBeGreaterThan(0);
    expect(summary.body.data.pendingLands).toBeGreaterThan(0);
    expect(summary.body.data.pendingReports).toBeGreaterThan(0);
    // Nomor verifikasi di data contoh pun tersamar.
    const pending = await must(ctx.call('GET', '/admin/users?verificationStatus=PENDING', { token: adminS.body.data.accessToken }));
    const detail = await must(ctx.call('GET', `/admin/users/${pending.body.data[0].id}`, { token: adminS.body.data.accessToken }));
    expect(detail.body.data.verification.idNumberMasked).toMatch(/^\*+\d{4}$/);
  });

  it('data contoh ditolak di produksi dan pada basis data yang sudah berisi', async () => {
    await expect(seedDatabase({ db: ctx.db, config: { ...ctx.config, env: 'production' }, storage: memoryStorage() })).rejects.toThrow(/produksi/);
    await expect(seedDatabase({ db: ctx.db, config: ctx.config, storage: memoryStorage() })).rejects.toThrow(/sudah berisi/);
    const [u] = await ctx.db.select().from(users).where(eq(users.email, DEMO_EMAIL));
    expect(u!.isDemo).toBe(true);
  });
});

describe('konfigurasi produksi', () => {
  const good = {
    NODE_ENV: 'production',
    JWT_SECRET: 'a'.repeat(40),
    DATA_ENCRYPTION_KEY: 'b'.repeat(40),
    DATABASE_URL: 'postgres://u:p@localhost:5432/nandur',
    CORS_ORIGINS: 'https://nandur.contoh',
    PAYMENTS_MODE: 'disabled',
  };
  it('menolak berjalan dengan rahasia bawaan, mode demo, atau pembayaran simulasi', () => {
    expect(loadConfig(good).env).toBe('production');
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...good, JWT_SECRET: DEV_JWT_SECRET })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...good, DATA_ENCRYPTION_KEY: DEV_DATA_KEY })).toThrow(/DATA_ENCRYPTION_KEY/);
    expect(() => loadConfig({ ...good, JWT_SECRET: 'pendek' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...good, CORS_ORIGINS: '*' })).toThrow(/CORS/);
    expect(() => loadConfig({ ...good, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...good, DEMO_MODE: 'true' })).toThrow(/DEMO_MODE/);
    expect(() => loadConfig({ ...good, PAYMENTS_MODE: 'simulated' })).toThrow(/PAYMENTS_MODE/);
    expect(loadConfig({ ...good, PAYMENTS_MODE: 'simulated', ALLOW_SIMULATED_PAYMENTS_IN_PRODUCTION: 'true' }).paymentsMode).toBe('simulated');
    expect(() => loadConfig({ ...good, PAYMENTS_MODE: 'midtrans' })).toThrow();
  });
});
