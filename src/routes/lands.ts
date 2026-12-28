import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { LAND_DOCUMENT_TYPES, LandDto, type ElevationZone } from '../contract.js';
import { lands, type LandRow, type UserRow } from '../db/schema.js';
import { forbidden, invalidState, notFound } from '../lib/errors.js';
import { IdParams, PageQuery, listResult, pageOf, type Api } from '../lib/http.js';
import { loadLands } from '../serializers.js';
import { claimUploads } from '../services/common.js';
import type { Db } from '../db/client.js';

/** Zona ketinggian: RENDAH di bawah 400 m, MENENGAH 400 sampai di bawah 700 m, TINGGI 700 m ke atas. */
export function zoneOf(elevationM: number): ElevationZone {
  if (elevationM < 400) return 'RENDAH';
  if (elevationM < 700) return 'MENENGAH';
  return 'TINGGI';
}

const s = (max: number) => z.string().trim().min(1).max(max);
export const LandBody = z.object({
  name: s(120),
  province: s(80),
  regency: s(80),
  district: s(80),
  address: s(300),
  areaHa: z.number().positive().max(10_000),
  elevationM: z.number().int().min(-10).max(5000),
  soilType: s(120),
  soilPh: z.number().min(0).max(14).nullish(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  access: z.string().trim().max(500).default(''),
  infrastructure: z.array(s(80)).max(20).default([]),
  existingTrees: z
    .union([z.string().trim().max(500), z.number().nonnegative()])
    .default('')
    .transform((v) => String(v)),
  photoIds: z.array(z.uuid()).max(10).default([]),
  documents: z
    .array(z.object({ type: z.enum(LAND_DOCUMENT_TYPES), uploadId: z.uuid() }))
    .max(10)
    .default([]),
});
const LandPatch = LandBody.partial();

async function ownLand(db: Db, user: UserRow, id: string): Promise<LandRow> {
  const [land] = await db.select().from(lands).where(eq(lands.id, id)).limit(1);
  if (!land) throw notFound('Lahan');
  if (user.role !== 'ADMIN' && land.ownerId !== user.id) throw forbidden();
  return land;
}

export function landRoutes(api: Api) {
  const roles = ['FARMER', 'INVESTOR'] as const;

  api.auth(
    {
      method: 'GET',
      url: '/lands',
      tag: 'Lahan',
      summary: 'Lahan milik sendiri',
      roles,
      query: PageQuery,
      response: LandDto,
      list: true,
    },
    async ({ db, user, query }) => {
      const where = eq(lands.ownerId, user.id);
      const [rows, total] = await Promise.all([
        db.select().from(lands).where(where).orderBy(desc(lands.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(lands, where),
      ]);
      return listResult(await loadLands(db, rows, true), query, total);
    },
  );

  api.auth(
    {
      method: 'GET',
      url: '/lands/:id',
      tag: 'Lahan',
      summary: 'Detail lahan (pemilik atau admin)',
      roles: [...roles, 'ADMIN'],
      params: IdParams,
      response: LandDto,
    },
    async ({ db, user, params }) => {
      const land = await ownLand(db, user, params.id);
      const [dto] = await loadLands(db, [land], true);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/lands',
      tag: 'Lahan',
      summary: 'Tambah lahan (DRAFT). Tujuan ditentukan server: Cultivator Online = PARTNER, penanam = OWN_SERVICE',
      roles,
      body: LandBody,
      response: LandDto,
    },
    async ({ db, user, body }) => {
      const row = await db.transaction(async (tx) => {
        await claimUploads(tx, user, body.photoIds, 'PUBLIC');
        await claimUploads(tx, user, body.documents.map((d) => d.uploadId), 'PRIVATE');
        const [created] = await tx
          .insert(lands)
          .values({
            ...body,
            soilPh: body.soilPh ?? null,
            ownerId: user.id,
            purpose: user.role === 'FARMER' ? 'PARTNER' : 'OWN_SERVICE',
            zone: zoneOf(body.elevationM),
          })
          .returning();
        return created!;
      });
      const [dto] = await loadLands(db, [row], true);
      return { status: 201, data: dto };
    },
  );

  api.auth(
    {
      method: 'PATCH',
      url: '/lands/:id',
      tag: 'Lahan',
      summary: 'Ubah lahan (hanya DRAFT atau REJECTED)',
      roles,
      params: IdParams,
      body: LandPatch,
      response: LandDto,
    },
    async ({ db, user, params, body, req }) => {
      const land = await ownLand(db, user, params.id);
      // Hanya kolom yang benar-benar dikirim klien yang diubah (nilai bawaan skema tidak ikut menimpa).
      const sent = new Set(Object.keys((req.body as Record<string, unknown> | null) ?? {}));
      const patch = Object.fromEntries(Object.entries(body).filter(([k, v]) => sent.has(k) && v !== undefined));
      const row = await db.transaction(async (tx) => {
        if (body.photoIds && sent.has('photoIds')) await claimUploads(tx, user, body.photoIds, 'PUBLIC');
        if (body.documents && sent.has('documents')) {
          await claimUploads(tx, user, body.documents.map((d) => d.uploadId), 'PRIVATE');
        }
        const locked = () => invalidState('Lahan yang sedang ditinjau atau sudah lolos tidak bisa diubah.');
        if (!Object.keys(patch).length) {
          if (land.status !== 'DRAFT' && land.status !== 'REJECTED') throw locked();
          return land;
        }
        const [updated] = await tx
          .update(lands)
          .set({ ...patch, ...(typeof patch.elevationM === 'number' ? { zone: zoneOf(patch.elevationM) } : {}) })
          .where(and(eq(lands.id, land.id), inArray(lands.status, ['DRAFT', 'REJECTED'])))
          .returning();
        if (!updated) throw locked();
        return updated;
      });
      const [dto] = await loadLands(db, [row], true);
      return { data: dto };
    },
  );

  api.auth(
    {
      method: 'POST',
      url: '/lands/:id/submit',
      tag: 'Lahan',
      summary: 'Ajukan lahan untuk diverifikasi admin',
      roles,
      params: IdParams,
      response: LandDto,
    },
    async ({ db, user, params }) => {
      const land = await ownLand(db, user, params.id);
      const [row] = await db
        .update(lands)
        .set({ status: 'SUBMITTED', rejectionReason: null })
        .where(and(eq(lands.id, land.id), inArray(lands.status, ['DRAFT', 'REJECTED'])))
        .returning();
      if (!row) throw invalidState('Lahan ini sudah diajukan atau sudah lolos verifikasi.');
      const [dto] = await loadLands(db, [row], true);
      return { data: dto };
    },
  );
}
