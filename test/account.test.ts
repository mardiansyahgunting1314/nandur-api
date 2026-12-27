import { eq } from 'drizzle-orm';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessions, users } from '../src/db/schema.js';
import { hashPassword } from '../src/lib/crypto.js';
import { deviceOf } from '../src/services/sessions.js';
import { PASSWORD, PNG, investBody, makeCtx, makeWorld, must, type TestCtx } from './helpers.js';

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const APP_ANDROID = 'NANDUR/0.2 (Android 14; Dart/3.5)';
const SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

describe('profil, perangkat yang masuk, dan preferensi notifikasi', () => {
  let ctx: TestCtx;
  beforeAll(async () => {
    ctx = await makeCtx({ demoMode: true });
  });
  afterAll(() => ctx.close());

  const login = (email: string, userAgent?: string, password = PASSWORD) =>
    ctx.call('POST', '/auth/login', { body: { email, password }, ...(userAgent ? { userAgent } : {}) });
  const me = (token: string) => ctx.call('GET', '/me', { token });

  it('nama perangkat diringkas dari User-Agent', () => {
    expect(deviceOf(CHROME_MAC)).toBe('Chrome di macOS');
    expect(deviceOf(APP_ANDROID)).toBe('Aplikasi NANDUR di Android');
    expect(deviceOf(SAFARI_IOS)).toBe('Safari di iOS');
    expect(deviceOf('Dart/3.5 (dart:io)')).toBe('Aplikasi NANDUR');
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Gecko/20100101 Firefox/133.0')).toBe('Firefox di Windows');
    expect(deviceOf(undefined)).toBe('Perangkat tidak dikenal');
    expect(deviceOf('x'.repeat(5000)).length).toBeLessThan(60);
  });

  it('profil: alamat dan foto profil (hanya gambar PUBLIC milik sendiri; null menghapus)', async () => {
    const s = await ctx.register('INVESTOR');
    const other = await ctx.register('FARMER');
    const first = await must(me(s.token));
    expect(first.body.data).toMatchObject({ avatarUrl: null, address: null, isDemo: false });
    expect(first.body.data.demo).toBeUndefined();

    const pub = await must(ctx.upload(s.token, PNG, 'PUBLIC'), 201);
    const priv = await must(ctx.upload(s.token, PNG, 'PRIVATE'), 201);
    const pdf = await must(ctx.upload(s.token, Buffer.from('%PDF-1.4\n% uji\n%%EOF\n'), 'PUBLIC'), 201);
    const foreign = await must(ctx.upload(other.token, PNG, 'PUBLIC'), 201);
    const patch = (body: unknown) => ctx.call('PATCH', '/me', { token: s.token, body });

    for (const id of [priv.body.data.id, pdf.body.data.id, foreign.body.data.id, '00000000-0000-4000-8000-000000000000']) {
      const res = await patch({ avatarUploadId: id });
      expect(res.status, id).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect((await patch({ avatarUploadId: 'bukan-uuid' })).status).toBe(400);

    const set = await must(patch({ address: '  Jl. Contoh No. 5, Sleman  ', avatarUploadId: pub.body.data.id, name: 'Nama Profil', isDemo: true, role: 'ADMIN', email: 'x@y.z' }));
    expect(set.body.data).toMatchObject({ name: 'Nama Profil', address: 'Jl. Contoh No. 5, Sleman', isDemo: false, role: 'INVESTOR', email: s.email });
    expect(set.body.data.avatarUrl).toContain(`/v1/uploads/${pub.body.data.id}`);
    expect((await ctx.app.inject({ method: 'GET', url: `/v1/uploads/${pub.body.data.id}` })).statusCode).toBe(200);

    // Kolom yang tidak dikirim tidak berubah; null menghapus foto; teks kosong menghapus alamat.
    const phoneOnly = await must(patch({ phone: '081299998888' }));
    expect(phoneOnly.body.data).toMatchObject({ phone: '081299998888', address: 'Jl. Contoh No. 5, Sleman' });
    expect(phoneOnly.body.data.avatarUrl).toContain(pub.body.data.id);
    const cleared = await must(patch({ avatarUploadId: null, address: '' }));
    expect(cleared.body.data).toMatchObject({ avatarUrl: null, address: null, name: 'Nama Profil' });
    // Profil ikut tampil di jawaban login dan di admin.
    await must(patch({ address: 'Alamat baru' }));
    expect((await must(login(s.email))).body.data.user.address).toBe('Alamat baru');
  });

  it('daftar perangkat: satu baris per sesi masuk, sesi ini ditandai', async () => {
    const s = await ctx.register('BUYER');
    const web = await must(login(s.email, CHROME_MAC));
    const app = await must(login(s.email, APP_ANDROID));
    const list = await must(ctx.call('GET', '/me/sessions', { token: web.body.data.accessToken }));
    expect(list.body.data).toHaveLength(3);
    expect(list.body.data[0]).toMatchObject({ device: 'Chrome di macOS', current: true });
    expect(list.body.data.map((x: any) => x.device).sort()).toEqual(['Alat pengembang', 'Aplikasi NANDUR di Android', 'Chrome di macOS']);
    expect(list.body.data.filter((x: any) => x.current)).toHaveLength(1);
    expect(Object.keys(list.body.data[0]).sort()).toEqual(['createdAt', 'current', 'device', 'id', 'lastUsedAt']);
    expect(JSON.stringify(list.body)).not.toMatch(/ip|token/i);

    // Perpanjangan token tidak menambah sesi.
    const refreshed = await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: app.body.data.refreshToken } }));
    const again = await must(ctx.call('GET', '/me/sessions', { token: refreshed.body.data.accessToken }));
    expect(again.body.data).toHaveLength(3);
    expect(again.body.data[0]).toMatchObject({ device: 'Aplikasi NANDUR di Android', current: true });
    // Orang lain tidak melihat sesi ini.
    const other = await ctx.register('BUYER');
    expect((await ctx.call('GET', '/me/sessions', { token: other.token })).body.data).toHaveLength(1);
    expect((await ctx.call('GET', '/me/sessions')).status).toBe(401);
  });

  it('mencabut satu perangkat langsung menolak aksesnya; sesi orang lain 404', async () => {
    const s = await ctx.register('INVESTOR');
    const other = await ctx.register('INVESTOR');
    const phone = await must(login(s.email, APP_ANDROID));
    const list = await must(ctx.call('GET', '/me/sessions', { token: s.token }));
    const phoneSession = list.body.data.find((x: any) => x.device === 'Aplikasi NANDUR di Android');
    const otherSession = (await ctx.call('GET', '/me/sessions', { token: other.token })).body.data[0];

    expect((await ctx.call('DELETE', `/me/sessions/${otherSession.id}`, { token: s.token })).status).toBe(404);
    await must(me(other.token));
    expect((await ctx.call('DELETE', '/me/sessions/00000000-0000-4000-8000-000000000000', { token: s.token })).status).toBe(404);

    await must(me(phone.body.data.accessToken));
    expect((await ctx.call('DELETE', `/me/sessions/${phoneSession.id}`, { token: s.token })).status).toBe(204);
    // Access token perangkat itu langsung ditolak, tidak menunggu 15 menit; refresh token-nya juga mati.
    const denied = await me(phone.body.data.accessToken);
    expect(denied.status).toBe(401);
    expect(denied.body.error.code).toBe('UNAUTHENTICATED');
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: phone.body.data.refreshToken } })).status).toBe(401);
    expect((await ctx.call('DELETE', `/me/sessions/${phoneSession.id}`, { token: s.token })).status).toBe(404);
    await must(me(s.token));
    expect((await ctx.call('GET', '/me/sessions', { token: s.token })).body.data).toHaveLength(1);
  });

  it('keluarkan perangkat lain, keluar, ganti dan atur ulang kata sandi: semuanya berlaku seketika', async () => {
    const s = await ctx.register('FARMER');
    const a = await must(login(s.email, CHROME_MAC));
    const b = await must(login(s.email, SAFARI_IOS));

    expect((await ctx.call('POST', '/me/sessions/revoke-others', { token: a.body.data.accessToken })).status).toBe(204);
    await must(me(a.body.data.accessToken));
    expect((await me(b.body.data.accessToken)).status).toBe(401);
    expect((await me(s.token)).status).toBe(401);
    await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: a.body.data.refreshToken } }));

    // Keluar: access token sesi itu langsung mati.
    const c = await must(login(s.email));
    expect((await ctx.call('POST', '/auth/logout', { body: { refreshToken: c.body.data.refreshToken } })).status).toBe(204);
    expect((await me(c.body.data.accessToken)).status).toBe(401);

    // Ganti kata sandi dengan refreshToken sesi ini: sesi ini bertahan, yang lain langsung ditolak.
    const d = await must(login(s.email));
    const e = await must(login(s.email));
    const changed = await ctx.call('POST', '/auth/change-password', {
      token: d.body.data.accessToken,
      body: { currentPassword: PASSWORD, newPassword: 'SandiBaru456!', refreshToken: d.body.data.refreshToken },
    });
    expect(changed.status).toBe(204);
    await must(me(d.body.data.accessToken));
    expect((await me(e.body.data.accessToken)).status).toBe(401);

    // Atur ulang kata sandi: semua sesi langsung ditolak.
    const f = await must(ctx.call('POST', '/auth/forgot-password', { body: { email: s.email } }), 202);
    const reset = await ctx.call('POST', '/auth/reset-password', { body: { email: s.email, code: f.body.data.demoCode, password: 'SandiKetiga789!' } });
    expect(reset.status).toBe(204);
    expect((await me(d.body.data.accessToken)).status).toBe(401);
    const g = await must(login(s.email, undefined, 'SandiKetiga789!'));
    expect((await ctx.call('GET', '/me/sessions', { token: g.body.data.accessToken })).body.data).toHaveLength(1);
  });

  it('token lama tanpa id sesi tetap diterima sampai habis masa berlakunya', async () => {
    const s = await ctx.register('INVESTOR');
    const legacy = await new SignJWT({ role: 'INVESTOR' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(s.id)
      .setIssuer('nandur-api')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode(ctx.config.jwtSecret));
    await must(me(legacy));
    const list = await must(ctx.call('GET', '/me/sessions', { token: legacy }));
    expect(list.body.data.every((x: any) => x.current === false)).toBe(true);
    // Token dengan id sesi yang tidak ada ditolak.
    const forged = await new SignJWT({ role: 'INVESTOR', sid: '00000000-0000-4000-8000-000000000000' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(s.id)
      .setIssuer('nandur-api')
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode(ctx.config.jwtSecret));
    expect((await me(forged)).status).toBe(401);
    // Id sesi milik pengguna lain juga ditolak.
    const other = await ctx.register('INVESTOR');
    const [otherSession] = await ctx.db.select().from(sessions).where(eq(sessions.userId, other.id));
    const borrowed = await new SignJWT({ role: 'INVESTOR', sid: otherSession!.id })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(s.id)
      .setIssuer('nandur-api')
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode(ctx.config.jwtSecret));
    expect((await me(borrowed)).status).toBe(401);
  });

  it('akun demo bersama: hanya melihat sesi sendiri dan tidak bisa mengeluarkan orang lain', async () => {
    const email = 'demo-sesi@contoh.test';
    await ctx.db.insert(users).values({ name: 'Demo Bersama', email, phone: '0811', role: 'INVESTOR', isDemo: true, passwordHash: await hashPassword(PASSWORD, 10) });
    const a = await must(login(email, CHROME_MAC));
    const b = await must(login(email, APP_ANDROID));
    expect(a.body.data.user).toMatchObject({ isDemo: true, demo: true });

    const mine = await must(ctx.call('GET', '/me/sessions', { token: a.body.data.accessToken }));
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ device: 'Chrome di macOS', current: true });
    const theirs = (await ctx.call('GET', '/me/sessions', { token: b.body.data.accessToken })).body.data[0];

    const kick = await ctx.call('DELETE', `/me/sessions/${theirs.id}`, { token: a.body.data.accessToken });
    expect(kick.status).toBe(409);
    expect(kick.body.error.code).toBe('DEMO_ACCOUNT');
    const all = await ctx.call('POST', '/me/sessions/revoke-others', { token: a.body.data.accessToken });
    expect(all.status).toBe(409);
    expect(all.body.error.code).toBe('DEMO_ACCOUNT');
    await must(me(b.body.data.accessToken));

    // Ganti peran hanya mencabut refresh token sesi pemanggil; pengguna demo lain tidak terganggu.
    await ctx.db.insert(users).values({ name: 'Demo Petani', email: 'demo-petani@contoh.test', phone: '0811', role: 'FARMER', isDemo: true, verificationStatus: 'VERIFIED', passwordHash: await hashPassword(PASSWORD, 10) });
    await must(ctx.call('POST', '/demo/switch-role', { token: a.body.data.accessToken, body: { role: 'FARMER' } }));
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: a.body.data.refreshToken } })).status).toBe(401);
    await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: b.body.data.refreshToken } }));
    await must(me(b.body.data.accessToken));
    // Token lama pemanggil masih bisa dipakai berganti peran lagi sampai habis.
    await must(ctx.call('POST', '/demo/switch-role', { token: a.body.data.accessToken, body: { role: 'FARMER' } }));

    // Mengeluarkan sesi sendiri tetap boleh.
    expect((await ctx.call('DELETE', `/me/sessions/${theirs.id}`, { token: b.body.data.accessToken })).status).toBe(204);
    expect((await me(b.body.data.accessToken)).status).toBe(401);
  });

  it('preferensi notifikasi: bawaan menyala, bisa dimatikan per jenis, keamanan selalu dikirim', async () => {
    const w = await makeWorld(ctx);
    const prefs = (token: string, body?: unknown) => ctx.call(body ? 'PATCH' : 'GET', '/me/preferences', { token, ...(body ? { body } : {}) });
    expect((await must(prefs(w.investor.token))).body.data).toEqual({ reports: true, funds: true, market: true });
    expect((await prefs(w.investor.token, { funds: 'tidak' })).status).toBe(400);
    expect((await ctx.call('GET', '/me/preferences')).status).toBe(401);

    expect((await must(prefs(w.investor.token, { funds: false }))).body.data).toEqual({ reports: true, funds: false, market: true });
    expect((await must(prefs(w.investor.token, {}))).body.data.funds).toBe(false);
    expect((await must(prefs(w.farmer.token, { reports: false, market: false }))).body.data).toEqual({ reports: false, funds: true, market: false });
    // Preferensi orang lain tidak ikut berubah.
    expect((await must(prefs(w.buyer.token))).body.data).toEqual({ reports: true, funds: true, market: true });

    const titles = async (token: string) => (await must(ctx.call('GET', '/notifications?pageSize=100', { token }))).body.data.map((n: any) => n.title);
    const farmerBefore = (await titles(w.farmer.token)).length;
    const inv = await must(ctx.call('POST', '/investments', { token: w.investor.token, body: { ...investBody(w.packageId), agree: true } }), 201);
    await must(ctx.call('POST', `/investments/${inv.body.data.id}/pay-simulated`, { token: w.investor.token }));
    // Penanam mematikan "dana": tidak ada kabar pembayaran. Petani mematikan "laporan": tidak ada kabar tugas.
    expect(await titles(w.investor.token)).not.toContain('Pembayaran diterima');
    expect((await titles(w.farmer.token)).length).toBe(farmerBefore);

    const rep = await must(
      ctx.call('POST', '/reports', {
        token: w.farmer.token,
        body: { clientId: crypto.randomUUID(), investmentId: inv.body.data.id, activity: 'PENANAMAN', occurredAt: new Date().toISOString(), notes: 'Tanam', photoIds: [] },
      }),
      201,
    );
    await must(ctx.call('POST', `/admin/reports/${rep.body.data.id}/review`, { token: w.adminS.token, body: { status: 'APPROVED' } }));
    await must(ctx.call('POST', `/admin/investments/${inv.body.data.id}/release`, { token: w.adminS.token, body: { milestone: 'PLANTING' } }));
    // "Laporan" penanam masih menyala; "dana" petani masih menyala.
    const investorTitles = await titles(w.investor.token);
    expect(investorTitles).toContain('Kabar baru dari kebun');
    expect(investorTitles).not.toContain('Dana titipan dicairkan ke petani');
    const farmerTitles = await titles(w.farmer.token);
    expect(farmerTitles).toContain('Dana dicairkan');
    expect(farmerTitles).not.toContain('Laporan disetujui');

    // Nyalakan lagi: kabar berikutnya masuk.
    await must(prefs(w.investor.token, { funds: true }));
    await must(prefs(w.farmer.token, { market: true }));
    const harvest = await must(
      ctx.call('POST', '/harvests', { token: w.farmer.token, body: { packageId: w.packageId, productType: 'KAYU', quantity: 2, unit: 'm3', harvestedAt: new Date().toISOString() } }),
      201,
    );
    const listing = await must(ctx.call('POST', '/listings', { token: w.farmer.token, body: { harvestId: harvest.body.data.id, title: 'Kayu uji', pricePerUnit: 500_000 } }), 201);
    const order = await must(ctx.call('POST', '/orders', { token: w.buyer.token, body: { listingId: listing.body.data.id, quantity: 2, shippingAddress: 'Alamat uji lengkap' } }), 201);
    await must(ctx.call('POST', `/orders/${order.body.data.id}/confirm`, { token: w.farmer.token }));
    await must(ctx.call('POST', `/orders/${order.body.data.id}/ship`, { token: w.farmer.token }));
    await must(ctx.call('POST', `/orders/${order.body.data.id}/complete`, { token: w.buyer.token }));
    expect(await titles(w.farmer.token)).toContain('Pesanan baru');
    expect(await titles(w.investor.token)).toContain('Bagi hasil diterima');

    // Semua dimatikan: notifikasi keamanan tetap dikirim.
    await must(prefs(w.buyer.token, { reports: false, funds: false, market: false }));
    const f = await must(ctx.call('POST', '/auth/forgot-password', { body: { email: w.buyer.email } }), 202);
    expect((await ctx.call('POST', '/auth/reset-password', { body: { email: w.buyer.email, code: f.body.data.demoCode, password: 'SandiBaru456!' } })).status).toBe(204);
    const again = await must(login(w.buyer.email, undefined, 'SandiBaru456!'));
    expect(await titles(again.body.data.accessToken)).toContain('Kata sandi diubah');
  });
});
