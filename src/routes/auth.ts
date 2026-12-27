import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { AuthResultDto, NotificationDto, ROLES, UserDto } from '../contract.js';
import type { Db } from '../db/client.js';
import { notifications, refreshTokens, users, type UserRow } from '../db/schema.js';
import {
  encryptField,
  hashPassword,
  newOpaqueToken,
  sha256,
  signAccessToken,
  verifyPassword,
} from '../lib/crypto.js';
import { conflict, forbidden, invalidState, notFound, unauthenticated } from '../lib/errors.js';
import { IdParams, PageQuery, listResult, pageOf, type Api, type Deps } from '../lib/http.js';
import { notificationDto, userDto } from '../serializers.js';
import { claimUploads } from '../services/common.js';

const name = z.string().trim().min(2).max(100);
const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9\s-]{7,18}$/, 'Nomor HP hanya berisi angka, 8 sampai 15 digit');
const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(200));

const RegisterBody = z.object({
  name,
  email,
  phone,
  password: z.string().min(8).max(200),
  role: z.enum(['INVESTOR', 'FARMER', 'BUYER']),
});
const LoginBody = z.object({ email, password: z.string().min(1).max(200) });
const RefreshBody = z.object({ refreshToken: z.string().min(10).max(500) });
const VerificationBody = z.object({
  idNumber: z.string().trim().regex(/^\d{16}$/, 'NIK harus 16 angka'),
  bankName: z.string().trim().min(2).max(80),
  bankAccount: z.string().trim().regex(/^\d{5,20}$/, 'Nomor rekening hanya angka, 5 sampai 20 digit'),
  bankHolder: z.string().trim().min(2).max(100),
  ktpUploadId: z.uuid(),
});

const DAY = 24 * 3600 * 1000;

export async function issueTokens(deps: Deps, db: Db, user: UserRow, familyId: string = randomUUID()) {
  const refreshToken = newOpaqueToken();
  await db.insert(refreshTokens).values({
    userId: user.id,
    familyId,
    tokenHash: sha256(refreshToken),
    expiresAt: new Date(Date.now() + deps.config.refreshTokenTtlDays * DAY),
  });
  const accessToken = await signAccessToken(deps.config.jwtSecret, user.id, user.role, deps.config.accessTokenTtlSec);
  return { accessToken, refreshToken };
}

const WRONG_LOGIN = 'Email atau kata sandi salah. Periksa lagi lalu coba masuk.';
const BAD_REFRESH = 'Sesi Anda sudah berakhir. Silakan masuk lagi.';

export function authRoutes(api: Api) {
  let dummyHash: Promise<string> | null = null;

  api.open(
    {
      method: 'POST',
      url: '/auth/register',
      tag: 'Auth',
      summary: 'Daftar akun penanam, petani, atau pembeli (admin tidak bisa lewat sini)',
      body: RegisterBody,
      response: AuthResultDto,
      strictRateLimit: true,
    },
    async (ctx) => {
      const { db, config, body } = ctx;
      const passwordHash = await hashPassword(body.password, config.passwordCostLog2);
      const [user] = await db
        .insert(users)
        .values({ name: body.name, email: body.email, phone: body.phone, role: body.role, passwordHash })
        .onConflictDoNothing({ target: users.email })
        .returning();
      if (!user) throw conflict('Email ini sudah terdaftar. Silakan masuk, atau pakai email lain.');
      const tokens = await issueTokens(ctx, db, user);
      return { status: 201, data: { user: userDto(user, config.demoMode), ...tokens } };
    },
  );

  api.open(
    {
      method: 'POST',
      url: '/auth/login',
      tag: 'Auth',
      summary: 'Masuk dengan email dan kata sandi',
      body: LoginBody,
      response: AuthResultDto,
      strictRateLimit: true,
    },
    async (ctx) => {
      const { db, config, body } = ctx;
      const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
      // Tetap menghitung hash untuk email yang tidak ada agar waktu jawab tidak membocorkan keberadaan akun.
      dummyHash ??= hashPassword('kata-sandi-pembanding', config.passwordCostLog2);
      const ok = await verifyPassword(body.password, user?.passwordHash ?? (await dummyHash));
      if (!user || !ok) throw unauthenticated(WRONG_LOGIN);
      const tokens = await issueTokens(ctx, db, user);
      return { data: { user: userDto(user, config.demoMode), ...tokens } };
    },
  );

  api.open(
    {
      method: 'POST',
      url: '/auth/refresh',
      tag: 'Auth',
      summary: 'Tukar refresh token dengan pasangan token baru (token lama hangus)',
      body: RefreshBody,
      response: z.object({ accessToken: z.string(), refreshToken: z.string() }),
      strictRateLimit: true,
    },
    async (ctx) => {
      const { db, body } = ctx;
      const [row] = await db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, sha256(body.refreshToken)))
        .limit(1);
      if (!row || row.revokedAt || row.expiresAt.getTime() < Date.now()) throw unauthenticated(BAD_REFRESH);
      const revokeFamily = () =>
        db
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.familyId, row.familyId), isNull(refreshTokens.revokedAt)));
      // Token yang sudah pernah ditukar dipakai lagi = kemungkinan dicuri: seluruh rangkaian sesi dicabut.
      if (row.usedAt) {
        await revokeFamily();
        throw unauthenticated(BAD_REFRESH);
      }
      const [claimed] = await db
        .update(refreshTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(refreshTokens.id, row.id), isNull(refreshTokens.usedAt), isNull(refreshTokens.revokedAt)))
        .returning({ id: refreshTokens.id });
      if (!claimed) {
        await revokeFamily();
        throw unauthenticated(BAD_REFRESH);
      }
      const [user] = await db.select().from(users).where(eq(users.id, row.userId)).limit(1);
      if (!user) throw unauthenticated(BAD_REFRESH);
      return { data: await issueTokens(ctx, db, user, row.familyId) };
    },
  );

  api.open(
    {
      method: 'POST',
      url: '/auth/logout',
      tag: 'Auth',
      summary: 'Keluar: mencabut refresh token dan rangkaiannya (selalu 204)',
      body: RefreshBody,
    },
    async ({ db, body }) => {
      const [row] = await db
        .select({ familyId: refreshTokens.familyId })
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, sha256(body.refreshToken)))
        .limit(1);
      if (row) {
        await db
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.familyId, row.familyId), isNull(refreshTokens.revokedAt)));
      }
    },
  );

  api.auth(
    { method: 'GET', url: '/me', tag: 'Auth', summary: 'Profil akun yang sedang masuk', response: UserDto },
    async ({ user, config }) => ({ data: userDto(user, config.demoMode) }),
  );

  api.auth(
    {
      method: 'PATCH',
      url: '/me',
      tag: 'Auth',
      summary: 'Ubah nama atau nomor HP',
      body: z.object({ name: name.optional(), phone: phone.optional() }),
      response: UserDto,
    },
    async ({ db, user, body, config }) => {
      const patch = { ...(body.name ? { name: body.name } : {}), ...(body.phone ? { phone: body.phone } : {}) };
      if (!Object.keys(patch).length) return { data: userDto(user, config.demoMode) };
      const [row] = await db.update(users).set(patch).where(eq(users.id, user.id)).returning();
      return { data: userDto(row!, config.demoMode) };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/me/verification',
      tag: 'Auth',
      summary: 'Petani mengajukan verifikasi (KTP dan rekening); status menjadi PENDING',
      roles: ['FARMER'],
      body: VerificationBody,
      response: UserDto,
    },
    async ({ db, user, body, config }) => {
      if (user.verificationStatus === 'VERIFIED') {
        throw invalidState('Akun Anda sudah terverifikasi. Tidak perlu mengajukan lagi.');
      }
      const row = await db.transaction(async (tx) => {
        await claimUploads(tx, user, [body.ktpUploadId], 'PRIVATE');
        const [updated] = await tx
          .update(users)
          .set({
            verificationStatus: 'PENDING',
            // Nomor disimpan terenkripsi; hanya 4 digit akhir yang bisa ditampilkan.
            idNumberEnc: encryptField(config.dataEncryptionKey, body.idNumber),
            idNumberLast4: body.idNumber.slice(-4),
            bankName: body.bankName,
            bankAccountEnc: encryptField(config.dataEncryptionKey, body.bankAccount),
            bankAccountLast4: body.bankAccount.slice(-4),
            bankHolder: body.bankHolder,
            ktpUploadId: body.ktpUploadId,
            verificationSubmittedAt: new Date(),
            verificationReason: null,
          })
          .where(eq(users.id, user.id))
          .returning();
        return updated!;
      });
      return { data: userDto(row, config.demoMode) };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/demo/switch-role',
      tag: 'Demo',
      summary: 'Ganti peran: masuk sebagai akun contoh peran lain (hanya akun demo, hanya DEMO_MODE=true)',
      body: z.object({ role: z.enum(ROLES) }),
      response: AuthResultDto,
      strictRateLimit: true,
    },
    async (ctx) => {
      const { db, config, user, body } = ctx;
      if (!config.demoMode) throw notFound('Alamat');
      if (!user.isDemo) throw forbidden('Hanya akun demo yang bisa berganti peran.');
      const [target] = await db
        .select()
        .from(users)
        .where(and(eq(users.isDemo, true), eq(users.role, body.role)))
        .orderBy(users.createdAt)
        .limit(1);
      if (!target) throw notFound('Akun contoh untuk peran ini');
      // Refresh token lama milik akun pemanggil dicabut.
      await db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.userId, user.id), isNull(refreshTokens.revokedAt)));
      const tokens = await issueTokens(ctx, db, target);
      return { data: { user: userDto(target, true), ...tokens } };
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/notifications',
      tag: 'Notifikasi',
      summary: 'Daftar notifikasi milik sendiri, terbaru dulu',
      query: PageQuery,
      response: NotificationDto,
      list: true,
    },
    async ({ db, user, query }) => {
      const where = eq(notifications.userId, user.id);
      const [rows, total] = await Promise.all([
        db
          .select()
          .from(notifications)
          .where(where)
          .orderBy(desc(notifications.createdAt))
          .limit(pageOf(query).limit)
          .offset(pageOf(query).offset),
        db.$count(notifications, where),
      ]);
      return listResult(rows.map(notificationDto), query, total);
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/notifications/:id/read',
      tag: 'Notifikasi',
      summary: 'Tandai notifikasi sudah dibaca',
      params: IdParams,
      response: NotificationDto,
    },
    async ({ db, user, params }) => {
      const [n] = await db.select().from(notifications).where(eq(notifications.id, params.id)).limit(1);
      if (!n) throw notFound('Notifikasi');
      if (n.userId !== user.id) throw forbidden();
      if (n.readAt) return { data: notificationDto(n) };
      const [row] = await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(eq(notifications.id, n.id))
        .returning();
      return { data: notificationDto(row!) };
    },
  );
}
