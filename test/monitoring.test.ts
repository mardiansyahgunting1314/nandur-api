import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { investments, users } from '../src/db/schema.js';
import { hashPassword } from '../src/lib/crypto.js';
import { addMonths, dayOf } from '../src/services/monitoring.js';
import { PASSWORD, PNG, investBody, makeCtx, makeWorld, must, type TestCtx, type World } from './helpers.js';

describe('monitoring kondisi', () => {
  let ctx: TestCtx;
  let w: World;
  let monitor: string;
  let inv: string;
  const ago = (n: number) => new Date(Date.now() - n * 86_400_000);
  const photo = async () => (await must(ctx.upload(monitor, PNG), 201)).body.data.id as string;
  const body = async (extra: Record<string, unknown> = {}) => ({
    investmentId: inv, visitedOn: dayOf(new Date()), aliveCount: 9, avgHeightCm: 120, avgDiameterCm: 1.8, condition: 'BAIK', notes: 'Satu pohon mati.', photoIds: [await photo()], ...extra,
  });

  beforeAll(async () => {
    ctx = await makeCtx();
    w = await makeWorld(ctx);
    const email = `monitor-${randomUUID()}@contoh.test`;
    await ctx.db.insert(users).values({ name: 'Tim Uji', email, phone: '0811', role: 'MONITOR', verificationStatus: 'VERIFIED', passwordHash: await hashPassword(PASSWORD, ctx.config.passwordCostLog2) });
    monitor = (await must(ctx.call('POST', '/auth/login', { body: { email, password: PASSWORD } }))).body.data.accessToken;
    inv = (await must(ctx.call('POST', '/investments', { token: w.investor.token, body: { ...investBody(w.packageId, 10), agree: true } }), 201)).body.data.id;
    await must(ctx.call('POST', `/investments/${inv}/pay-simulated`, { token: w.investor.token }));
  });
  afterAll(() => ctx.close());

  it('akhir bulan tidak meloncat', () => {
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
    expect(addMonths('2026-01-15', 3)).toBe('2026-04-15');
    expect(dayOf(new Date('2026-12-28T18:30:00Z'))).toBe('2026-12-29');
  });

  it('peran MONITOR tidak bisa didaftarkan sendiri', async () => {
    const res = await ctx.call('POST', '/auth/register', { body: { name: 'Coba', email: 'coba-m@contoh.test', phone: '0812', password: PASSWORD, role: 'MONITOR' } });
    expect(res.status).toBe(400);
  });

  it('kebun yang belum tumbuh: tidak dijadwalkan dan tidak bisa dicatat', async () => {
    expect((await must(ctx.call('GET', '/monitoring/schedule', { token: monitor }))).body.meta.total).toBe(0);
    expect((await ctx.call('POST', '/monitoring/inspections', { token: monitor, body: await body() })).status).toBe(409);
  });

  it('jadwal, catat, lalu jadwal berikutnya maju tiga bulan', async () => {
    await ctx.db.update(investments).set({ status: 'GROWING', plantedAt: ago(120) }).where(eq(investments.id, inv));
    const before = (await must(ctx.call('GET', '/monitoring/schedule', { token: monitor }))).body.data[0];
    expect(before).toMatchObject({ investmentId: inv, treeCount: 10, lastVisitOn: null, overdue: true, plantedOn: dayOf(ago(120)) });
    expect(JSON.stringify(before)).not.toContain('Penanam Uji');

    const res = await must(ctx.call('POST', '/monitoring/inspections', { token: monitor, body: await body() }), 201);
    expect(res.body.data).toMatchObject({ aliveCount: 9, treeCount: 10, condition: 'BAIK', monitor: { name: 'Tim Uji' } });
    const today = dayOf(new Date());
    const after = (await must(ctx.call('GET', '/monitoring/schedule', { token: monitor }))).body.data[0];
    expect(after).toMatchObject({ lastVisitOn: today, nextVisitOn: addMonths(today, 3), overdue: false });

    // Kiriman kedua di hari yang sama ditolak.
    expect((await ctx.call('POST', '/monitoring/inspections', { token: monitor, body: await body() })).status).toBe(409);
  });

  it('menolak isian yang tidak masuk akal', async () => {
    const bad = [{ aliveCount: 11 }, { visitedOn: '2999-01-01' }, { visitedOn: dayOf(ago(121)) }, { photoIds: [] }, { notes: ' ' }, { condition: 'BAGUS' }];
    for (const extra of bad) {
      const res = await ctx.call('POST', '/monitoring/inspections', { token: monitor, body: await body({ visitedOn: dayOf(ago(3)), ...extra }) });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    // Foto milik orang lain.
    const other = (await must(ctx.upload(w.farmer.token, PNG), 201)).body.data.id;
    expect((await ctx.call('POST', '/monitoring/inspections', { token: monitor, body: await body({ visitedOn: dayOf(ago(3)), photoIds: [other] }) })).status).toBe(400);
  });

  it('hak akses: siapa melihat dan siapa mencatat', async () => {
    const own = await must(ctx.call('GET', `/investments/${inv}/inspections`, { token: w.investor.token }));
    expect(own.body.meta.total).toBe(1);
    await must(ctx.call('GET', `/investments/${inv}/inspections`, { token: w.farmer.token }));
    await must(ctx.call('GET', '/monitoring/inspections', { token: w.adminS.token }));
    const stranger = await ctx.register('INVESTOR');
    expect((await ctx.call('GET', `/investments/${inv}/inspections`, { token: stranger.token })).status).toBe(403);
    for (const token of [w.investor.token, w.farmer.token, w.buyer.token]) {
      expect((await ctx.call('GET', '/monitoring/schedule', { token })).status).toBe(403);
    }
    for (const token of [w.farmer.token, w.adminS.token]) {
      expect((await ctx.call('POST', '/monitoring/inspections', { token, body: await body({ visitedOn: dayOf(ago(4)) }) })).status).toBe(403);
    }
    // Tim monitoring tidak bisa membuka investasi, dana, atau area admin.
    for (const url of [`/investments/${inv}`, `/investments/${inv}/ledger`, '/admin/summary']) {
      expect((await ctx.call('GET', url, { token: monitor })).status, url).toBe(403);
    }
    const notes = await must(ctx.call('GET', '/notifications', { token: w.investor.token }));
    expect(notes.body.data.some((n: any) => n.title === 'Hasil monitoring kondisi' && n.link === `/investments/${inv}`)).toBe(true);
  });
});
