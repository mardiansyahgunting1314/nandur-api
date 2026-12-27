import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { UserDto } from '../contract.js';
import { sessions, uploads, users } from '../db/schema.js';
import { AppError, notFound, validation } from '../lib/errors.js';
import { IdParams, type Api } from '../lib/http.js';
import { userDto } from '../serializers.js';
import { revokeSessions } from '../services/sessions.js';

const ProfilePatch = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9][0-9\s-]{7,18}$/, 'Nomor HP hanya berisi angka, 8 sampai 15 digit')
    .optional(),
  address: z.string().trim().max(300).nullish().describe('Teks kosong atau null menghapus alamat'),
  avatarUploadId: z.uuid().nullish().describe('Unggahan PUBLIC milik sendiri berjenis gambar; null menghapus foto'),
});

const SessionDto = z.object({
  id: z.uuid(),
  device: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string(),
  current: z.boolean(),
});
const PreferencesDto = z.object({ reports: z.boolean(), funds: z.boolean(), market: z.boolean() });

const sharedDemo = () =>
  new AppError('DEMO_ACCOUNT', 'Akun demo dipakai bersama, jadi perangkat lain tidak bisa dikeluarkan dari sini.');

export function accountRoutes(api: Api) {
  api.auth(
    { method: 'GET', url: '/me', tag: 'Akun', summary: 'Profil akun yang sedang masuk', response: UserDto },
    async ({ user, config, baseUrl }) => ({ data: userDto(user, config.demoMode, baseUrl) }),
  );

  api.auth(
    {
      method: 'PATCH',
      url: '/me',
      tag: 'Akun',
      summary: 'Ubah nama, nomor HP, alamat, atau foto profil',
      body: ProfilePatch,
      response: UserDto,
    },
    async ({ db, user, body, config, baseUrl }) => {
      const patch: Partial<typeof users.$inferInsert> = {};
      if (body.name) patch.name = body.name;
      if (body.phone) patch.phone = body.phone;
      if (body.address !== undefined) patch.address = body.address || null;
      if (body.avatarUploadId === null) patch.avatarUploadId = null;
      if (body.avatarUploadId) {
        const [file] = await db.select().from(uploads).where(eq(uploads.id, body.avatarUploadId)).limit(1);
        // Pesan yang sama untuk "tidak ada" dan "milik orang lain" agar keberadaan berkas orang tidak bocor.
        if (!file || file.ownerId !== user.id) {
          throw validation('Foto tidak ditemukan atau bukan milik Anda. Unggah ulang lalu coba lagi.');
        }
        if (file.visibility !== 'PUBLIC') {
          throw validation('Foto profil harus diunggah dengan visibility PUBLIC karena terlihat pengguna lain.');
        }
        if (!file.mime.startsWith('image/')) throw validation('Foto profil harus berupa gambar JPG, PNG, atau WEBP.');
        patch.avatarUploadId = file.id;
      }
      if (!Object.keys(patch).length) return { data: userDto(user, config.demoMode, baseUrl) };
      const [row] = await db.update(users).set(patch).where(eq(users.id, user.id)).returning();
      return { data: userDto(row!, config.demoMode, baseUrl) };
    },
  );

  // ---------- Perangkat yang masuk ----------
  api.auth(
    {
      method: 'GET',
      url: '/me/sessions',
      tag: 'Akun',
      summary: 'Perangkat yang sedang masuk. Akun demo hanya melihat sesi ini',
      response: SessionDto,
      list: true,
    },
    async ({ db, user, sessionId }) => {
      const rows = await db
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, user.id),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, new Date()),
            // Akun demo dipakai banyak orang: jangan perlihatkan perangkat orang lain.
            user.isDemo ? eq(sessions.id, sessionId ?? '00000000-0000-0000-0000-000000000000') : undefined,
          ),
        )
        .orderBy(desc(sessions.lastUsedAt))
        .limit(100);
      const data = rows
        .map((s) => ({
          id: s.id,
          device: s.device,
          createdAt: s.createdAt.toISOString(),
          lastUsedAt: s.lastUsedAt.toISOString(),
          current: s.id === sessionId,
        }))
        .sort((a, b) => Number(b.current) - Number(a.current));
      return { data, meta: { page: 1, pageSize: 100, total: data.length } };
    },
  );

  api.auth(
    {
      method: 'DELETE',
      url: '/me/sessions/:id',
      tag: 'Akun',
      summary: 'Keluarkan satu perangkat. Aksesnya langsung ditolak (204)',
      params: IdParams,
    },
    async ({ db, user, sessionId, params }) => {
      if (user.isDemo && params.id !== sessionId) throw sharedDemo();
      const revoked = await db.transaction((tx) => revokeSessions(tx, user.id, { only: params.id }));
      if (!revoked) throw notFound('Sesi');
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/me/sessions/revoke-others',
      tag: 'Akun',
      summary: 'Keluarkan semua perangkat lain; sesi ini tetap masuk (204)',
    },
    async ({ db, user, sessionId }) => {
      if (user.isDemo) throw sharedDemo();
      // Token lama tanpa id sesi tidak punya "sesi ini": semua sesi tercatat dicabut.
      await db.transaction((tx) => revokeSessions(tx, user.id, { except: sessionId }));
    },
  );

  // ---------- Preferensi notifikasi ----------
  api.auth(
    {
      method: 'GET',
      url: '/me/preferences',
      tag: 'Akun',
      summary: 'Preferensi notifikasi: laporan, dana, pasar',
      response: PreferencesDto,
    },
    async ({ user }) => ({ data: { reports: user.notifyReports, funds: user.notifyFunds, market: user.notifyMarket } }),
  );

  api.auth(
    {
      method: 'PATCH',
      url: '/me/preferences',
      tag: 'Akun',
      summary: 'Nyalakan atau matikan jenis notifikasi. Notifikasi keamanan selalu dikirim',
      body: z.object({ reports: z.boolean().optional(), funds: z.boolean().optional(), market: z.boolean().optional() }),
      response: PreferencesDto,
    },
    async ({ db, user, body }) => {
      const patch = {
        ...(body.reports !== undefined ? { notifyReports: body.reports } : {}),
        ...(body.funds !== undefined ? { notifyFunds: body.funds } : {}),
        ...(body.market !== undefined ? { notifyMarket: body.market } : {}),
      };
      const row = Object.keys(patch).length
        ? (await db.update(users).set(patch).where(eq(users.id, user.id)).returning())[0]!
        : user;
      return { data: { reports: row.notifyReports, funds: row.notifyFunds, market: row.notifyMarket } };
    },
  );
}
