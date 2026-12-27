import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { passwordResetCodes, users } from '../src/db/schema.js';
import { hashPassword } from '../src/lib/crypto.js';
import type { Mailer } from '../src/lib/mailer.js';
import { PASSWORD, makeCtx, must, type TestCtx } from './helpers.js';

const NEW_PASSWORD = 'SandiBaru456!';

function fakeMailer() {
  const sent: { email: string; code: string; expiresAt: Date }[] = [];
  const mailer: Mailer = {
    async sendPasswordReset(to, code, expiresAt) {
      sent.push({ email: to.email, code, expiresAt });
    },
  };
  return { mailer, sent, last: (email: string) => sent.filter((s) => s.email === email).at(-1)!.code };
}
const wrongOf = (code: string) => (code === '000000' ? '000001' : '000000');

describe('lupa kata sandi dengan pengirim email', () => {
  let ctx: TestCtx;
  const mail = fakeMailer();
  beforeAll(async () => {
    ctx = await makeCtx({}, { mailer: mail.mailer });
  });
  afterAll(() => ctx.close());

  const forgot = (email: string) => ctx.call('POST', '/auth/forgot-password', { body: { email } });
  const reset = (email: string, code: unknown, password = NEW_PASSWORD) =>
    ctx.call('POST', '/auth/reset-password', { body: { email, code, password } });
  const login = (email: string, password: string) => ctx.call('POST', '/auth/login', { body: { email, password } });

  it('jawaban sama untuk email terdaftar dan tidak, tanpa demoCode, kode tersimpan sebagai hash', async () => {
    const s = await ctx.register('INVESTOR');
    const known = await forgot(s.email.toUpperCase());
    const unknown = await forgot('tidak-terdaftar@contoh.test');
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.body).toEqual({ data: { sent: true } });
    expect(unknown.body).toEqual(known.body);
    expect(mail.sent.filter((m) => m.email === 'tidak-terdaftar@contoh.test')).toHaveLength(0);

    const code = mail.last(s.email);
    expect(code).toMatch(/^\d{6}$/);
    const rows = await ctx.db.select().from(passwordResetCodes).where(eq(passwordResetCodes.userId, s.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(code);
    const ttl = rows[0]!.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000);
  });

  it('atur ulang berhasil: sandi berganti, semua sesi dicabut, kode sekali pakai', async () => {
    const s = await ctx.register('FARMER');
    const second = await must(login(s.email, PASSWORD));
    await must(forgot(s.email), 202);
    const code = mail.last(s.email);

    expect((await reset(s.email, code, 'pendek')).status).toBe(400);
    const ok = await reset(s.email, code);
    expect(ok.status).toBe(204);

    expect((await login(s.email, PASSWORD)).status).toBe(401);
    await must(login(s.email, NEW_PASSWORD));
    // Semua refresh token lama dicabut.
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } })).status).toBe(401);
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: second.body.data.refreshToken } })).status).toBe(401);
    // Kode tidak bisa dipakai dua kali.
    const again = await reset(s.email, code, 'SandiLain789!');
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_CODE');
    await must(login(s.email, NEW_PASSWORD));
  });

  it('kode salah, email tak dikenal, dan format aneh dijawab INVALID_CODE yang sama', async () => {
    const s = await ctx.register('BUYER');
    await must(forgot(s.email), 202);
    const code = mail.last(s.email);
    const answers = [
      await reset(s.email, wrongOf(code)),
      await reset('tidak-terdaftar2@contoh.test', code),
      await reset(s.email, 'abcdef'),
      await reset(s.email, '12345'),
    ];
    for (const a of answers) {
      expect(a.status).toBe(400);
      expect(a.body.error).toEqual(answers[0]!.body.error);
      expect(a.body.error.code).toBe('INVALID_CODE');
    }
    // Kode yang dikirim sebagai angka tetap diterima bila benar (tanpa nol di depan yang hilang).
    if (!code.startsWith('0')) expect((await reset(s.email, Number(code))).status).toBe(204);
  });

  it('lima percobaan salah menghanguskan kode, termasuk bila ditebak bersamaan', async () => {
    const s = await ctx.register('INVESTOR');
    await must(forgot(s.email), 202);
    const code = mail.last(s.email);
    const wrong = wrongOf(code);
    const tries = await Promise.all(Array.from({ length: 5 }, () => reset(s.email, wrong)));
    expect(tries.every((t) => t.status === 400 && t.body.error.code === 'INVALID_CODE')).toBe(true);
    const [row] = await ctx.db.select().from(passwordResetCodes).where(eq(passwordResetCodes.userId, s.id));
    expect(row!.attempts).toBe(5);
    // Kode yang benar pun sekarang ditolak, dan sandi lama masih berlaku.
    expect((await reset(s.email, code)).body.error.code).toBe('INVALID_CODE');
    await must(login(s.email, PASSWORD));
  });

  it('kode baru membatalkan kode lama; kode kedaluwarsa ditolak', async () => {
    const s = await ctx.register('INVESTOR');
    await must(forgot(s.email), 202);
    const first = mail.last(s.email);
    await must(forgot(s.email), 202);
    const second = mail.last(s.email);
    if (first !== second) expect((await reset(s.email, first)).body.error.code).toBe('INVALID_CODE');
    const active = (await ctx.db.select().from(passwordResetCodes).where(eq(passwordResetCodes.userId, s.id))).filter((r) => !r.usedAt);
    expect(active).toHaveLength(1);

    await ctx.db.update(passwordResetCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(passwordResetCodes.id, active[0]!.id));
    expect((await reset(s.email, second)).body.error.code).toBe('INVALID_CODE');
    await must(login(s.email, PASSWORD));
  });

  it('dua permintaan atur ulang bersamaan dengan kode benar: hanya satu yang menang', async () => {
    const s = await ctx.register('INVESTOR');
    await must(forgot(s.email), 202);
    const code = mail.last(s.email);
    const both = await Promise.all([reset(s.email, code, 'SandiSatu111!'), reset(s.email, code, 'SandiDua222!')]);
    expect(both.map((b) => b.status).sort()).toEqual([204, 400]);
  });

  it('permintaan kode dibatasi per email, sama untuk email terdaftar dan tidak', async () => {
    const s = await ctx.register('INVESTOR');
    for (const email of [s.email, 'hantu@contoh.test']) {
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) statuses.push((await forgot(email)).status);
      expect(statuses, email).toEqual([202, 202, 202, 202, 202, 429, 429]);
    }
    const limited = await forgot(s.email);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    // Email lain tidak ikut terblokir.
    const other = await ctx.register('BUYER');
    expect((await forgot(other.email)).status).toBe(202);
  });

  it('akun demo bersama ditolak 409 DEMO_ACCOUNT di lupa, atur ulang, dan ganti kata sandi', async () => {
    const email = 'demo-bersama@contoh.test';
    await ctx.db.insert(users).values({ name: 'Demo', email, phone: '0811', role: 'INVESTOR', isDemo: true, passwordHash: await hashPassword(PASSWORD, 10) });
    const f = await forgot(email);
    expect(f.status).toBe(409);
    expect(f.body.error.code).toBe('DEMO_ACCOUNT');
    const r = await reset(email, '123456');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('DEMO_ACCOUNT');
    const s = await must(login(email, PASSWORD));
    const c = await ctx.call('POST', '/auth/change-password', { token: s.body.data.accessToken, body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('DEMO_ACCOUNT');
    await must(login(email, PASSWORD));
    expect(mail.sent.some((m) => m.email === email)).toBe(false);
  });

  it('ganti kata sandi: sandi lama wajib benar, sesi lain dicabut, sesi ini bisa dipertahankan', async () => {
    const s = await ctx.register('FARMER');
    const other = await must(login(s.email, PASSWORD));
    const change = (token: string | undefined, body: unknown) => ctx.call('POST', '/auth/change-password', { ...(token ? { token } : {}), body });

    expect((await change(undefined, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(401);
    const wrong = await change(s.token, { currentPassword: 'bukan-sandi-saya', newPassword: NEW_PASSWORD });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('WRONG_PASSWORD');
    expect((await change(s.token, { currentPassword: PASSWORD, newPassword: 'pendek' })).body.error.code).toBe('VALIDATION_ERROR');

    // Ada kode atur ulang yang masih aktif: ikut hangus saat sandi diganti.
    await must(forgot(s.email), 202);
    const code = mail.last(s.email);
    expect((await change(s.token, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, refreshToken: s.refreshToken })).status).toBe(204);
    expect((await login(s.email, PASSWORD)).status).toBe(401);
    await must(login(s.email, NEW_PASSWORD));
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: other.body.data.refreshToken } })).status).toBe(401);
    await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } }));
    expect((await reset(s.email, code)).body.error.code).toBe('INVALID_CODE');

    // Tanpa refreshToken di isi: semua sesi dicabut. Refresh token milik orang lain tidak berpengaruh.
    const a = await must(login(s.email, NEW_PASSWORD));
    const stranger = await ctx.register('BUYER');
    expect((await change(a.body.data.accessToken, { currentPassword: NEW_PASSWORD, newPassword: PASSWORD, refreshToken: stranger.refreshToken })).status).toBe(204);
    expect((await ctx.call('POST', '/auth/refresh', { body: { refreshToken: a.body.data.refreshToken } })).status).toBe(401);
    await must(ctx.call('POST', '/auth/refresh', { body: { refreshToken: stranger.refreshToken } }));
  });

  it('pengirim email yang gagal tidak mengubah jawaban', async () => {
    const broken = await makeCtx({}, { mailer: { sendPasswordReset: async () => Promise.reject(new Error('SMTP mati')) } });
    try {
      const s = await broken.register('INVESTOR');
      const res = await broken.call('POST', '/auth/forgot-password', { body: { email: s.email } });
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ data: { sent: true } });
    } finally {
      await broken.close();
    }
  });
});

describe('lupa kata sandi tanpa pengirim email', () => {
  it('tanpa DEMO_MODE: 503 EMAIL_NOT_CONFIGURED untuk semua email', async () => {
    const ctx = await makeCtx({ demoMode: false });
    try {
      const s = await ctx.register('INVESTOR');
      for (const email of [s.email, 'tidak-ada@contoh.test']) {
        const res = await ctx.call('POST', '/auth/forgot-password', { body: { email } });
        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe('EMAIL_NOT_CONFIGURED');
      }
      expect(await ctx.db.$count(passwordResetCodes)).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  it('dengan DEMO_MODE: demoCode hanya untuk email terdaftar, dan bisa dipakai', async () => {
    const ctx = await makeCtx({ demoMode: true });
    try {
      const s = await ctx.register('INVESTOR');
      const known = await must(ctx.call('POST', '/auth/forgot-password', { body: { email: s.email } }), 202);
      expect(known.body.data.sent).toBe(true);
      expect(known.body.data.demoCode).toMatch(/^\d{6}$/);
      const unknown = await must(ctx.call('POST', '/auth/forgot-password', { body: { email: 'tidak-ada@contoh.test' } }), 202);
      expect(unknown.body).toEqual({ data: { sent: true } });
      const res = await ctx.call('POST', '/auth/reset-password', { body: { email: s.email, code: known.body.data.demoCode, password: NEW_PASSWORD } });
      expect(res.status).toBe(204);
      const fresh = await must(ctx.call('POST', '/auth/login', { body: { email: s.email, password: NEW_PASSWORD } }));
      // Sesi lama langsung ditolak setelah atur ulang.
      expect((await ctx.call('GET', '/notifications', { token: s.token })).status).toBe(401);
      const notif = await must(ctx.call('GET', '/notifications', { token: fresh.body.data.accessToken }));
      expect(notif.body.data.some((n: any) => n.title === 'Kata sandi diubah')).toBe(true);
    } finally {
      await ctx.close();
    }
  });
});
