import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Role } from '../contract.js';
import type { Db } from '../db/client.js';
import { users, type UserRow } from '../db/schema.js';
import { verifyAccessToken } from './crypto.js';
import { forbidden, unauthenticated, validation } from './errors.js';
import type { KeyedLimiter } from './limiter.js';
import type { Mailer } from './mailer.js';
import type { Storage } from './storage.js';

export interface Deps {
  db: Db;
  config: Config;
  storage: Storage;
  /** Pengirim email; `null` berarti belum dipasang. */
  mailer: Mailer | null;
  /** Pembatas per email: permintaan kode dan percobaan atur ulang kata sandi. */
  resetLimiter: { forgot: KeyedLimiter; reset: KeyedLimiter };
}

export interface Meta {
  page: number;
  pageSize: number;
  total: number;
}

export interface Result {
  data?: unknown;
  meta?: Meta;
  status?: number;
}

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;

export interface Ctx<U, B, Q, P> extends Deps {
  req: FastifyRequest;
  reply: FastifyReply;
  user: U;
  body: Out<B>;
  query: Out<Q>;
  params: Out<P>;
  /** Awalan URL absolut untuk tautan berkas, mis. http://10.0.2.2:4000 */
  baseUrl: string;
}

export interface RouteSpec<B, Q, P> {
  method: 'GET' | 'POST' | 'PATCH';
  url: string;
  tag: string;
  summary: string;
  roles?: readonly Role[];
  body?: B;
  query?: Q;
  params?: P;
  /** Bentuk `data` pada jawaban sukses (hanya untuk dokumentasi). */
  response?: z.ZodType;
  list?: boolean;
  /** Batas laju ketat untuk rute auth. */
  strictRateLimit?: boolean;
  multipart?: boolean;
}

const pageSize = (def: number) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .default(def)
    .transform((n) => Math.min(n, 100));

export const PageQuery = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: pageSize(20) });
/** Untuk daftar yang biasanya ditampilkan utuh (katalog, pohon di peta). */
export const BigPageQuery = PageQuery.extend({ pageSize: pageSize(100) });
export const IdParams = z.object({ id: z.uuid() });

export function pageOf(q: { page: number; pageSize: number }) {
  return { limit: q.pageSize, offset: (q.page - 1) * q.pageSize };
}
export function listResult(data: unknown[], q: { page: number; pageSize: number }, total: number): Result {
  return { data, meta: { page: q.page, pageSize: q.pageSize, total } };
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  return rest;
}

function parse(schema: z.ZodType, value: unknown, where: string): unknown {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    throw validation(`Data ${where} belum benar. Periksa isian lalu coba lagi.`, {
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

async function authenticate(deps: Deps, req: FastifyRequest): Promise<UserRow | null> {
  const header = req.headers.authorization;
  if (!header || !header.toLowerCase().startsWith('bearer ')) return null;
  const userId = await verifyAccessToken(deps.config.jwtSecret, header.slice(7).trim());
  if (!userId) return null;
  const [row] = await deps.db.select().from(users).where(eq(users.id, userId)).limit(1);
  return row ?? null;
}

export function baseUrlOf(config: Config, req: FastifyRequest): string {
  return config.publicBaseUrl ?? `${req.protocol}://${req.host}`;
}

const ERROR_SCHEMA = {
  type: 'object',
  properties: {
    error: {
      type: 'object',
      properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} },
    },
  },
};

export function makeApi(app: FastifyInstance, deps: Deps) {
  function register<U, B, Q, P>(
    mode: 'required' | 'optional',
    spec: RouteSpec<B, Q, P>,
    handler: (ctx: Ctx<U, B, Q, P>) => Promise<Result | void>,
  ) {
    const dataSchema = spec.response ? jsonSchema(spec.response) : {};
    const success = spec.list
      ? {
          type: 'object',
          properties: {
            data: { type: 'array', items: dataSchema },
            meta: {
              type: 'object',
              properties: { page: { type: 'integer' }, pageSize: { type: 'integer' }, total: { type: 'integer' } },
            },
          },
        }
      : { type: 'object', properties: { data: dataSchema } };
    const roleNote = spec.roles ? ` Peran: ${spec.roles.join(', ')}.` : '';
    app.route({
      method: spec.method,
      url: spec.url,
      config: spec.strictRateLimit
        ? { rateLimit: { max: deps.config.rateLimitAuthMax, timeWindow: '1 minute' } }
        : {},
      schema: {
        tags: [spec.tag],
        summary: spec.summary,
        description: (mode === 'required' ? 'Perlu token.' : 'Tanpa token (token opsional).') + roleNote,
        ...(mode === 'required' ? { security: [{ bearerAuth: [] }] } : {}),
        ...(spec.multipart
          ? {
              consumes: ['multipart/form-data'],
              body: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary' },
                  visibility: { type: 'string', enum: ['PUBLIC', 'PRIVATE'] },
                },
              },
            }
          : spec.body
            ? { body: jsonSchema(spec.body as unknown as z.ZodType) }
            : {}),
        ...(spec.query ? { querystring: jsonSchema(spec.query as unknown as z.ZodType) } : {}),
        ...(spec.params ? { params: jsonSchema(spec.params as unknown as z.ZodType) } : {}),
        response: { 200: success, '4xx': ERROR_SCHEMA },
      },
      handler: async (req, reply) => {
        const user = await authenticate(deps, req);
        if (mode === 'required') {
          if (!user) throw unauthenticated();
          if (spec.roles && !spec.roles.includes(user.role)) {
            throw forbidden('Peran akun Anda tidak bisa memakai fitur ini.');
          }
        }
        const ctx = {
          ...deps,
          req,
          reply,
          user: user as U,
          params: (spec.params ? parse(spec.params as unknown as z.ZodType, req.params, 'alamat') : undefined) as Out<P>,
          query: (spec.query ? parse(spec.query as unknown as z.ZodType, req.query, 'pencarian') : undefined) as Out<Q>,
          body: (spec.body ? parse(spec.body as unknown as z.ZodType, req.body, 'kiriman') : undefined) as Out<B>,
          baseUrl: baseUrlOf(deps.config, req),
        };
        const result = await handler(ctx);
        if (reply.sent) return reply;
        if (!result) return reply.code(204).send();
        const { status, ...payload } = result;
        return reply.code(status ?? 200).send(payload);
      },
    });
  }

  return {
    /** Rute yang wajib masuk; `roles` membatasi peran. */
    auth<B = undefined, Q = undefined, P = undefined>(
      spec: RouteSpec<B, Q, P>,
      handler: (ctx: Ctx<UserRow, B, Q, P>) => Promise<Result | void>,
    ) {
      register('required', spec, handler);
    },
    /** Rute publik; `user` terisi bila token sah ikut dikirim. */
    open<B = undefined, Q = undefined, P = undefined>(
      spec: RouteSpec<B, Q, P>,
      handler: (ctx: Ctx<UserRow | null, B, Q, P>) => Promise<Result | void>,
    ) {
      register('optional', spec, handler);
    },
  };
}

export type Api = ReturnType<typeof makeApi>;
