import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { hashPassword } from '../src/lib/crypto.js';
import type { Mailer } from '../src/lib/mailer.js';
import { illustration } from '../src/lib/png.js';

export interface Res<T = any> {
  status: number;
  body: T;
  headers: Record<string, unknown>;
}

export interface TestCtx {
  app: FastifyInstance;
  db: Db;
  config: Config;
  close: () => Promise<void>;
  call: <T = any>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; userAgent?: string },
  ) => Promise<Res<T>>;
  upload: (token: string, file: Buffer, visibility?: 'PUBLIC' | 'PRIVATE') => Promise<Res>;
  register: (role: 'INVESTOR' | 'FARMER' | 'BUYER', name?: string) => Promise<Session>;
  admin: () => Promise<Session>;
}

export interface Session {
  token: string;
  refreshToken: string;
  id: string;
  email: string;
}

export const PASSWORD = 'RahasiaUji123!';
export const PNG = illustration('pohon', 1, 32, 24);

/** Aplikasi utuh dengan basis data PGlite dalam memori; tiap berkas tes punya miliknya sendiri. */
export async function makeCtx(overrides: Partial<Config> = {}, extra: { mailer?: Mailer } = {}): Promise<TestCtx> {
  const config: Config = {
    ...loadConfig({ NODE_ENV: 'test' }),
    rateLimitAuthMax: 10_000,
    rateLimitGlobalMax: 100_000,
    ...overrides,
  };
  const handle = await openDb({ pgliteDir: null });
  const app = await buildApp({ db: handle.db, config, mailer: extra.mailer ?? null });
  await app.ready();

  const call: TestCtx['call'] = async (method, url, opts = {}) => {
    const res = await app.inject({
      method,
      url: `/v1${url}`,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.userAgent ? { 'user-agent': opts.userAgent } : {}),
      },
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });
    let body: unknown;
    try {
      body = res.body ? JSON.parse(res.body) : null;
    } catch {
      body = res.rawPayload;
    }
    return { status: res.statusCode, body: body as never, headers: res.headers };
  };

  const upload: TestCtx['upload'] = async (token, file, visibility) => {
    const boundary = `----nandur${randomUUID()}`;
    const parts = [
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="../../foto.html"\r\nContent-Type: text/html\r\n\r\n`,
      ),
      file,
      Buffer.from('\r\n'),
      ...(visibility
        ? [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="visibility"\r\n\r\n${visibility}\r\n`)]
        : []),
      Buffer.from(`--${boundary}--\r\n`),
    ];
    const res = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat(parts),
    });
    return { status: res.statusCode, body: JSON.parse(res.body), headers: res.headers };
  };

  let n = 0;
  const register: TestCtx['register'] = async (role, name) => {
    const email = `${role.toLowerCase()}${++n}-${randomUUID().slice(0, 8)}@contoh.test`;
    const res = await call('POST', '/auth/register', {
      body: { name: name ?? `Pengguna ${role} ${n}`, email, phone: '081200000000', password: PASSWORD, role },
    });
    if (res.status !== 201) throw new Error(`register gagal: ${JSON.stringify(res.body)}`);
    return { token: res.body.data.accessToken, refreshToken: res.body.data.refreshToken, id: res.body.data.user.id, email };
  };

  const admin: TestCtx['admin'] = async () => {
    const email = `admin-${randomUUID().slice(0, 8)}@contoh.test`;
    await handle.db.insert(users).values({
      name: 'Admin Uji',
      email,
      phone: '081100000000',
      role: 'ADMIN',
      verificationStatus: 'VERIFIED',
      passwordHash: await hashPassword(PASSWORD, config.passwordCostLog2),
    });
    const res = await call('POST', '/auth/login', { body: { email, password: PASSWORD } });
    return { token: res.body.data.accessToken, refreshToken: res.body.data.refreshToken, id: res.body.data.user.id, email };
  };

  return {
    app,
    db: handle.db,
    config,
    call,
    upload,
    register,
    admin,
    close: async () => {
      await app.close();
      await handle.close();
    },
  };
}

export const SPECIES_ROW = {
  slug: 'sengon',
  name: 'Sengon',
  latinName: 'Falcataria moluccana',
  category: 'KAYU' as const,
  description: 'Pohon kayu cepat tumbuh.',
  elevationMin: 0,
  elevationMax: 1500,
  elevationZones: ['RENDAH' as const, 'MENENGAH' as const],
  soil: 'Gembur',
  phMin: 5,
  phMax: 7,
  harvestYearsMin: 5,
  harvestYearsMax: 8,
  productTypes: ['KAYU' as const],
  yieldPerTree: 'Perkiraan',
  marketNote: 'Industri kayu lapis',
  risks: ['Karat tumor'],
  spacingOptions: ['3x3', '4x4'],
};

export const LAND_BODY = {
  name: 'Kebun Uji',
  province: 'Jawa Tengah',
  regency: 'Wonosobo',
  district: 'Kertek',
  address: 'Dusun Uji RT 01',
  areaHa: 1.5,
  elevationM: 650,
  soilType: 'Andosol',
  soilPh: 6.1,
  lat: -7.36,
  lng: 109.9,
  access: 'Jalan desa',
  infrastructure: ['Sumber air'],
  existingTrees: 'Beberapa pohon kelapa',
};

export interface World {
  adminS: Session;
  farmer: Session;
  investor: Session;
  buyer: Session;
  speciesId: string;
  landId: string;
  packageId: string;
}

/**
 * Menyiapkan dunia kecil lewat HTTP: petani terverifikasi, lahan lolos, dan satu paket terbuka.
 * `pkg` menimpa kolom paket.
 */
export async function makeWorld(ctx: TestCtx, pkg: Record<string, unknown> = {}): Promise<World> {
  const { species } = await import('../src/db/schema.js');
  const [sp] = await ctx.db.insert(species).values(SPECIES_ROW).onConflictDoNothing().returning();
  const adminS = await ctx.admin();
  const [farmer, investor, buyer] = await Promise.all([
    ctx.register('FARMER', 'Petani Uji'),
    ctx.register('INVESTOR', 'Penanam Uji'),
    ctx.register('BUYER', 'Pembeli Uji'),
  ]);
  const ktp = await ctx.upload(farmer.token, PNG, 'PRIVATE');
  await must(
    ctx.call('POST', '/me/verification', {
      token: farmer.token,
      body: { idNumber: '3301010101010001', bankName: 'Bank Uji', bankAccount: '1234567890', bankHolder: 'Petani Uji', ktpUploadId: ktp.body.data.id },
    }),
  );
  await must(ctx.call('POST', `/admin/users/${farmer.id}/verify`, { token: adminS.token, body: { approve: true } }));
  const land = await must(ctx.call('POST', '/lands', { token: farmer.token, body: LAND_BODY }), 201);
  await must(ctx.call('POST', `/lands/${land.body.data.id}/submit`, { token: farmer.token }));
  await must(ctx.call('POST', `/admin/lands/${land.body.data.id}/review`, { token: adminS.token, body: { approve: true } }));
  const speciesId = sp!.id;
  const created = await must(
    ctx.call('POST', '/admin/packages', {
      token: adminS.token,
      body: {
        speciesId,
        landId: land.body.data.id,
        farmerId: farmer.id,
        title: 'Paket Sengon Uji',
        pricePerTree: 35_000,
        totalSlots: 100,
        minTrees: 5,
        durationMonths: 60,
        shareInvestorPct: 50,
        shareFarmerPct: 40,
        sharePlatformPct: 10,
        projectionLowPerTree: 60_000,
        projectionHighPerTree: 110_000,
        description: 'Paket untuk pengujian',
        ...pkg,
      },
    }),
    201,
  );
  await must(ctx.call('POST', `/admin/packages/${created.body.data.id}/publish`, { token: adminS.token }));
  return { adminS, farmer, investor, buyer, speciesId, landId: land.body.data.id, packageId: created.body.data.id };
}

export async function must(p: Promise<Res>, status = 200): Promise<Res> {
  const res = await p;
  if (res.status !== status) {
    throw new Error(`Harapan status ${status}, dapat ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res;
}

export const investBody = (packageId: string, treeCount = 10) => ({
  packageId,
  treeCount,
  spacing: '3x3',
  fertilizerPlan: 'STANDAR',
  carePlan: 'DASAR',
  harvestMethod: 'SEKALIGUS',
});

export const reportBody = (investmentId: string, activity: string, extra: Record<string, unknown> = {}) => ({
  clientId: randomUUID(),
  investmentId,
  activity,
  occurredAt: new Date(Date.now() - 3600_000).toISOString(),
  notes: `Laporan ${activity.toLowerCase()}`,
  photoIds: [],
  ...extra,
});
