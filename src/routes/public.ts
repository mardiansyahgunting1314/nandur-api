import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  CARE_CATEGORIES,
  CareItemDto,
  ELEVATION_ZONES,
  ListingDto,
  PRODUCT_TYPES,
  PackageDto,
  SPECIES_CATEGORIES,
  SpeciesDto,
} from '../contract.js';
import { careItems, harvests, lands, listings, packages, species, trees, users } from '../db/schema.js';
import { notFound } from '../lib/errors.js';
import { BigPageQuery, IdParams, PageQuery, listResult, pageOf, type Api } from '../lib/http.js';
import { careItemDto, loadListings, loadPackages, speciesDto } from '../serializers.js';

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const text = z.string().trim().min(1).max(100).optional();
const jsonHas = (col: unknown, value: string) => sql`${col} @> ${JSON.stringify([value])}::jsonb`;

export function publicRoutes(api: Api) {
  api.open(
    {
      method: 'GET',
      url: '/species',
      tag: 'Publik',
      summary: 'Katalog jenis pohon',
      query: BigPageQuery.extend({
        category: z.enum(SPECIES_CATEGORIES).optional(),
        zone: z.enum(ELEVATION_ZONES).optional(),
        q: text,
      }),
      response: SpeciesDto,
      list: true,
    },
    async ({ db, query, baseUrl }) => {
      const conds: (SQL | undefined)[] = [];
      if (query.category) conds.push(eq(species.category, query.category));
      if (query.zone) conds.push(jsonHas(species.elevationZones, query.zone));
      if (query.q) {
        conds.push(
          or(ilike(species.name, like(query.q)), ilike(species.latinName, like(query.q)), ilike(species.description, like(query.q))),
        );
      }
      const where = and(...conds);
      const [rows, total] = await Promise.all([
        db.select().from(species).where(where).orderBy(asc(species.createdAt), asc(species.name)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(species, where),
      ]);
      return listResult(rows.map((s) => speciesDto(s, baseUrl)), query, total);
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/species/:slug',
      tag: 'Publik',
      summary: 'Detail jenis pohon',
      params: z.object({ slug: z.string().max(60) }),
      response: SpeciesDto,
    },
    async ({ db, params, baseUrl }) => {
      const [row] = await db.select().from(species).where(eq(species.slug, params.slug)).limit(1);
      if (!row) throw notFound('Jenis pohon');
      return { data: speciesDto(row, baseUrl) };
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/care-items',
      tag: 'Publik',
      summary: 'Panduan pemeliharaan: pupuk, suplemen, pengendalian hama, perawatan',
      query: BigPageQuery.extend({
        category: z.enum(CARE_CATEGORIES).optional(),
        species: z.string().max(60).optional().describe('slug jenis pohon'),
      }),
      response: CareItemDto,
      list: true,
    },
    async ({ db, query }) => {
      const conds: (SQL | undefined)[] = [];
      if (query.category) conds.push(eq(careItems.category, query.category));
      if (query.species) {
        // Daftar slug kosong berarti berlaku untuk semua jenis pohon.
        conds.push(or(jsonHas(careItems.speciesSlugs, query.species), sql`jsonb_array_length(${careItems.speciesSlugs}) = 0`));
      }
      const where = and(...conds);
      const [rows, total] = await Promise.all([
        db.select().from(careItems).where(where).orderBy(asc(careItems.sortOrder)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(careItems, where),
      ]);
      return listResult(rows.map(careItemDto), query, total);
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/packages',
      tag: 'Publik',
      summary: 'Paket tanam yang dibuka. Paket khusus hanya terlihat oleh pemilik reservasinya',
      query: PageQuery.extend({
        category: z.enum(SPECIES_CATEGORIES).optional(),
        zone: z.enum(ELEVATION_ZONES).optional(),
        province: text,
        speciesSlug: z.string().max(60).optional(),
      }),
      response: PackageDto,
      list: true,
    },
    async ({ db, query, user, baseUrl }) => {
      const conds: (SQL | undefined)[] = [
        eq(packages.status, 'OPEN'),
        user ? or(isNull(packages.reservedForUserId), eq(packages.reservedForUserId, user.id)) : isNull(packages.reservedForUserId),
      ];
      if (query.category || query.speciesSlug) {
        conds.push(
          inArray(
            packages.speciesId,
            db
              .select({ id: species.id })
              .from(species)
              .where(
                and(
                  query.category ? eq(species.category, query.category) : undefined,
                  query.speciesSlug ? eq(species.slug, query.speciesSlug) : undefined,
                ),
              ),
          ),
        );
      }
      if (query.zone || query.province) {
        conds.push(
          inArray(
            packages.landId,
            db
              .select({ id: lands.id })
              .from(lands)
              .where(
                and(
                  query.zone ? eq(lands.zone, query.zone) : undefined,
                  query.province ? ilike(lands.province, like(query.province)) : undefined,
                ),
              ),
          ),
        );
      }
      const where = and(...conds);
      const [rows, total] = await Promise.all([
        db.select().from(packages).where(where).orderBy(desc(packages.createdAt), asc(packages.title)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(packages, where),
      ]);
      return listResult(await loadPackages(db, rows, baseUrl), query, total);
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/packages/:id',
      tag: 'Publik',
      summary: 'Detail paket tanam',
      params: IdParams,
      response: PackageDto,
    },
    async ({ db, params, user, baseUrl }) => {
      const [row] = await db.select().from(packages).where(eq(packages.id, params.id)).limit(1);
      const insider = user && (user.role === 'ADMIN' || user.id === row?.farmerId || user.id === row?.reservedForUserId);
      // Draf dan paket khusus orang lain diperlakukan seolah tidak ada.
      if (!row || (!insider && (row.status === 'DRAFT' || row.reservedForUserId))) throw notFound('Paket tanam');
      const [dto] = await loadPackages(db, [row], baseUrl);
      return { data: dto };
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/listings',
      tag: 'Publik',
      summary: 'Pasar: hasil panen yang sedang dijual',
      query: PageQuery.extend({ productType: z.enum(PRODUCT_TYPES).optional(), q: text }),
      response: ListingDto,
      list: true,
    },
    async ({ db, query, baseUrl }) => {
      const conds: (SQL | undefined)[] = [eq(listings.status, 'OPEN')];
      if (query.productType) {
        conds.push(
          inArray(listings.harvestId, db.select({ id: harvests.id }).from(harvests).where(eq(harvests.productType, query.productType))),
        );
      }
      if (query.q) conds.push(ilike(listings.title, like(query.q)));
      const where = and(...conds);
      const [rows, total] = await Promise.all([
        db.select().from(listings).where(where).orderBy(desc(listings.createdAt)).limit(pageOf(query).limit).offset(pageOf(query).offset),
        db.$count(listings, where),
      ]);
      return listResult(await loadListings(db, rows, baseUrl), query, total);
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/listings/:id',
      tag: 'Publik',
      summary: 'Detail hasil panen yang dijual',
      params: IdParams,
      response: ListingDto,
    },
    async ({ db, params, baseUrl }) => {
      const [row] = await db.select().from(listings).where(eq(listings.id, params.id)).limit(1);
      if (!row) throw notFound('Hasil panen');
      const [dto] = await loadListings(db, [row], baseUrl);
      return { data: dto };
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/stats/public',
      tag: 'Publik',
      summary: 'Angka ringkas untuk beranda',
      response: z.object({ treesPlanted: z.number(), farmers: z.number(), hectares: z.number(), provinces: z.number() }),
    },
    async ({ db }) => {
      const [treesPlanted, farmers, [land]] = await Promise.all([
        db.$count(trees, inArray(trees.status, ['ALIVE', 'SICK', 'HARVESTED'])),
        db.$count(users, and(eq(users.role, 'FARMER'), eq(users.verificationStatus, 'VERIFIED'))),
        db
          .select({
            hectares: sql<number>`coalesce(sum(${lands.areaHa}), 0)::float8`,
            provinces: sql<number>`count(distinct ${lands.province})::int`,
          })
          .from(lands)
          .where(eq(lands.status, 'VERIFIED')),
      ]);
      return {
        data: {
          treesPlanted,
          farmers,
          hectares: Math.round(Number(land?.hectares ?? 0) * 100) / 100,
          provinces: Number(land?.provinces ?? 0),
        },
      };
    },
  );
}
