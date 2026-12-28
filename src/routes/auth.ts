import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuthResultDto, NotificationDto, ROLES, UserDto } from '../contract.js';
import type { Db } from '../db/client.js';
import { notifications, passwordResetCodes, refreshTokens, sessions, users, type UserRow } from '../db/schema.js';
import {
  encryptField,
  hashPassword,
  hashResetCode,
  newOpaqueToken,
  newResetCode,
  safeEqualHex,
  sha256,
  signAccessToken,
  verifyPassword,
} from '../lib/crypto.js';
import { AppError, conflict, forbidden, invalidState, notFound, unauthenticated } from '../lib/errors.js';
import { IdParams, PageQuery, listResult, pageOf, type Api, type Deps } from '../lib/http.js';
import { notificationDto, userDto } from '../serializers.js';
import { claimUploads, notify } from '../services/common.js';
import { deviceOf, revokeSessions } from '../services/sessions.js';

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

const password = z.string().min(8).max(200);
const ForgotBody = z.object({ email });
const ResetBody = z.object({
  email,
  code: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
  password,
});
const ChangePasswordBody = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: password,
  refreshToken: z
    .string()
    .min(10)
    .max(500)
    .optional()
    .describe('Opsional: refresh token sesi ini, supaya sesi ini tidak ikut dicabut'),
});

export const RESET_CODE_TTL_MS = 15 * 60 * 1000;
export const RESET_MAX_ATTEMPTS = 5;

const invalidCode = () =>
  new AppError('INVALID_CODE', 'Kode salah atau sudah tidak berlaku. Minta kode baru lalu coba lagi.');
const demoAccount = () =>
  new AppError('DEMO_ACCOUNT', 'Kata sandi akun bersama ini tidak bisa diubah. Daftar akun sendiri untuk memakai fitur ini.');
const tooMany = () => new AppError('RATE_LIMITED', 'Terlalu banyak percobaan untuk email ini. Tunggu 15 menit lalu coba lagi.');

const DAY = 24 * 3600 * 1000;

/**
 * Menerbitkan pasangan token. Tanpa `sessionId` berarti masuk baru: sesi baru dicatat dengan nama perangkat
 * dari User-Agent. Dengan `sessionId` berarti perpanjangan sesi yang sama.
 */
export async function issueTokens(
  deps: Deps,
  db: Db,
  user: UserRow,
  userAgent: string | undefined,
  sessionId?: string,
) {
  const refreshToken = newOpaqueToken();
  const expiresAt = new Date(Date.now() + deps.config.refreshTokenTtlDays * DAY);
  const id = sessionId ?? randomUUID();
  const now = new Date();
  await db
    .insert(sessions)
    .values({ id, userId: user.id, device: deviceOf(userAgent), expiresAt, lastUsedAt: now })
    .onConflictDoUpdate({ target: sessions.id, set: { lastUsedAt: now, expiresAt } });
  await db.insert(refreshTokens).values({ userId: user.id, familyId: id, tokenHash: sha256(refreshToken), expiresAt });
  const accessToken = await signAccessToken(deps.config.jwtSecret, user.id, user.role, deps.config.accessTokenTtlSec, id);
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
      summary: 'Daftar akun penanam, Cultivator Online, atau pembeli (admin tidak bisa lewat sini)',
      body: RegisterBody,
      response: AuthResultDto,
      strictRateLimit: true,
    },
    async (ctx) => {
      const { db, config, body, req, baseUrl } = ctx;
      const passwordHash = await hashPassword(body.password, config.passwordCostLog2);
      const [user] = await db
        .insert(users)
        .values({ name: body.name, email: body.email, phone: body.phone, role: body.role, passwordHash })
        .onConflictDoNothing({ target: users.email })
        .returning();
      if (!user) throw conflict('Email ini sudah terdaftar. Silakan masuk, atau pakai email lain.');
      const tokens = await issueTokens(ctx, db, user, req.headers['user-agent']);
      return { status: 201, data: { user: userDto(user, config.demoMode, baseUrl), ...tokens } };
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
      const { db, config, body, req, baseUrl } = ctx;
      const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
      // Tetap menghitung hash untuk email yang tidak ada agar waktu jawab tidak membocorkan keberadaan akun.
      dummyHash ??= hashPassword('kata-sandi-pembanding', config.passwordCostLog2);
      const ok = await verifyPassword(body.password, user?.passwordHash ?? (await dummyHash));
      if (!user || !ok) throw unauthenticated(WRONG_LOGIN);
      const tokens = await issueTokens(ctx, db, user, req.headers['user-agent']);
      return { data: { user: userDto(user, config.demoMode, baseUrl), ...tokens } };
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
      const { db, body, req } = ctx;
      const [row] = await db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, sha256(body.refreshToken)))
        .limit(1);
      if (!row || row.revokedAt || row.expiresAt.getTime() < Date.now()) throw unauthenticated(BAD_REFRESH);
      const revokeFamily = () => revokeSessions(db, row.userId, { only: row.familyId });
      const [session] = await db.select().from(sessions).where(eq(sessions.id, row.familyId)).limit(1);
      if (session?.revokedAt) throw unauthenticated(BAD_REFRESH);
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
      return { data: await issueTokens(ctx, db, user, req.headers['user-agent'], row.familyId) };
    },
  );

  api.open(
    {
      method: 'POST',
      url: '/auth/logout',
      tag: 'Auth',
      summary: 'Keluar: mencabut sesi itu; access token-nya langsung ditolak (selalu 204)',
      body: RefreshBody,
    },
    async ({ db, body }) => {
      const [row] = await db
        .select({ familyId: refreshTokens.familyId, userId: refreshTokens.userId })
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, sha256(body.refreshToken)))
        .limit(1);
      if (row) await revokeSessions(db, row.userId, { only: row.familyId });
    },
  );

  api.open(
    {
      method: 'POST',
      url: '/auth/forgot-password',
      tag: 'Auth',
      summary:
        'Minta kode atur ulang kata sandi (6 angka, 15 menit). Jawaban 202 sama untuk email terdaftar atau tidak; demoCode hanya saat DEMO_MODE',
      body: ForgotBody,
      response: z.object({ sent: z.literal(true), demoCode: z.string().optional() }),
      strictRateLimit: true,
    },
    async ({ db, config, mailer, resetLimiter, body, req }) => {
      if (!config.demoMode && !mailer) {
        throw new AppError(
          'EMAIL_NOT_CONFIGURED',
          'Pengiriman email belum dipasang di server ini, jadi kode belum bisa dikirim. Hubungi admin NANDUR.',
        );
      }
      const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
      if (user?.isDemo) throw demoAccount();
      // Batas per email berlaku sama untuk email terdaftar maupun tidak.
      if (!resetLimiter.forgot.hit(body.email)) throw tooMany();
      if (!user) return { status: 202, data: { sent: true } };

      const code = newResetCode();
      const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS);
      await db.transaction(async (tx) => {
        // Kode baru membatalkan kode lama.
        await tx
          .update(passwordResetCodes)
          .set({ usedAt: new Date() })
          .where(and(eq(passwordResetCodes.userId, user.id), isNull(passwordResetCodes.usedAt)));
        await tx.insert(passwordResetCodes).values({
          userId: user.id,
          codeHash: hashResetCode(config.dataEncryptionKey, user.id, code),
          expiresAt,
        });
        // Bersih-bersih kode yang sudah lama kedaluwarsa.
        await tx.delete(passwordResetCodes).where(lt(passwordResetCodes.expiresAt, new Date(Date.now() - DAY)));
      });
      if (mailer) {
        try {
          await mailer.sendPasswordReset({ email: user.email, name: user.name }, code, expiresAt);
        } catch {
          // Kode tidak pernah ditulis ke log; jawaban tetap sama agar tidak membocorkan keberadaan akun.
          req.log.error({ userId: user.id }, 'gagal mengirim email atur ulang kata sandi');
        }
      }
      return { status: 202, data: { sent: true, ...(config.demoMode ? { demoCode: code } : {}) } };
    },
  );

  api.open(
    {
      method: 'POST',
      url: '/auth/reset-password',
      tag: 'Auth',
      summary: 'Atur ulang kata sandi dengan kode. Kode sekali pakai, 5 percobaan; sukses mencabut semua sesi (204)',
      body: ResetBody,
      strictRateLimit: true,
    },
    async ({ db, config, resetLimiter, body }) => {
      const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
      if (user?.isDemo) throw demoAccount();
      if (!resetLimiter.reset.hit(body.email)) throw tooMany();
      if (!user || !/^\d{6}$/.test(body.code)) throw invalidCode();

      // Percobaan dihitung lebih dulu dan secara atomik: tebakan bersamaan tidak bisa melewati batas.
      const active = await db
        .update(passwordResetCodes)
        .set({ attempts: sql`${passwordResetCodes.attempts} + 1` })
        .where(
          and(
            eq(passwordResetCodes.userId, user.id),
            isNull(passwordResetCodes.usedAt),
            gt(passwordResetCodes.expiresAt, new Date()),
            lt(passwordResetCodes.attempts, RESET_MAX_ATTEMPTS),
          ),
        )
        .returning({ id: passwordResetCodes.id, codeHash: passwordResetCodes.codeHash });
      const given = hashResetCode(config.dataEncryptionKey, user.id, body.code);
      const match = active.find((c) => safeEqualHex(c.codeHash, given));
      if (!match) throw invalidCode();

      const passwordHash = await hashPassword(body.password, config.passwordCostLog2);
      await db.transaction(async (tx) => {
        const [used] = await tx
          .update(passwordResetCodes)
          .set({ usedAt: new Date() })
          .where(and(eq(passwordResetCodes.id, match.id), isNull(passwordResetCodes.usedAt)))
          .returning({ id: passwordResetCodes.id });
        if (!used) throw invalidCode();
        await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
        await revokeSessions(tx, user.id);
        await notify(tx, user.id, 'security', 'Kata sandi diubah', 'Kata sandi Anda baru saja diatur ulang. Bila bukan Anda, segera hubungi admin NANDUR.', '/me');
      });
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/auth/change-password',
      tag: 'Auth',
      summary: 'Ganti kata sandi saat sudah masuk. Sesi lain dicabut (204)',
      body: ChangePasswordBody,
      strictRateLimit: true,
    },
    async ({ db, config, user, body }) => {
      if (user.isDemo) throw demoAccount();
      if (!(await verifyPassword(body.currentPassword, user.passwordHash))) {
        throw new AppError('WRONG_PASSWORD', 'Kata sandi saat ini salah. Periksa lagi lalu coba ulang.');
      }
      const passwordHash = await hashPassword(body.newPassword, config.passwordCostLog2);
      await db.transaction(async (tx) => {
        // Sesi yang refresh token-nya ikut dikirim dipertahankan; semua sesi lain dicabut.
        let keepFamily: string | null = null;
        if (body.refreshToken) {
          const [row] = await tx
            .select({ familyId: refreshTokens.familyId, userId: refreshTokens.userId })
            .from(refreshTokens)
            .where(eq(refreshTokens.tokenHash, sha256(body.refreshToken)))
            .limit(1);
          if (row?.userId === user.id) keepFamily = row.familyId;
        }
        await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
        await revokeSessions(tx, user.id, { except: keepFamily });
        await tx
          .update(passwordResetCodes)
          .set({ usedAt: new Date() })
          .where(and(eq(passwordResetCodes.userId, user.id), isNull(passwordResetCodes.usedAt)));
      });
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/me/verification',
      tag: 'Auth',
      summary: 'Cultivator Online mengajukan verifikasi (KTP dan rekening); status menjadi PENDING',
      roles: ['FARMER'],
      body: VerificationBody,
      response: UserDto,
    },
    async ({ db, user, body, config, baseUrl }) => {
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
      return { data: userDto(row, config.demoMode, baseUrl) };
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
      const { db, config, user, body, req, baseUrl, sessionId } = ctx;
      if (!config.demoMode) throw notFound('Alamat');
      if (!user.isDemo) throw forbidden('Akun ini tidak bisa berganti peran.');
      const [target] = await db
        .select()
        .from(users)
        .where(and(eq(users.isDemo, true), eq(users.role, body.role)))
        .orderBy(users.createdAt)
        .limit(1);
      if (!target) throw notFound('Akun contoh untuk peran ini');
      // Refresh token sesi pemanggil dicabut. Akun demo dipakai bersama, jadi sesi orang lain tidak disentuh,
      // dan access token lama dibiarkan habis sendiri supaya permintaan yang sedang berjalan tidak gagal.
      await db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(refreshTokens.userId, user.id),
            isNull(refreshTokens.revokedAt),
            sessionId ? eq(refreshTokens.familyId, sessionId) : undefined,
          ),
        );
      if (sessionId) {
        await db
          .update(sessions)
          .set({ expiresAt: new Date(Date.now() + config.accessTokenTtlSec * 1000) })
          .where(eq(sessions.id, sessionId));
      }
      const tokens = await issueTokens(ctx, db, target, req.headers['user-agent']);
      return { data: { user: userDto(target, true, baseUrl), ...tokens } };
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
