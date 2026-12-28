import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { AppError } from './lib/errors.js';
import { makeApi, type Deps } from './lib/http.js';
import { keyedLimiter } from './lib/limiter.js';
import type { Mailer } from './lib/mailer.js';
import { diskStorage, memoryStorage, type Storage } from './lib/storage.js';
import { accountRoutes } from './routes/account.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { farmerRoutes } from './routes/farmer.js';
import { investmentRoutes } from './routes/investments.js';
import { landRoutes } from './routes/lands.js';
import { marketRoutes } from './routes/market.js';
import { monitoringRoutes } from './routes/monitoring.js';
import { publicRoutes } from './routes/public.js';
import { uploadRoutes } from './routes/uploads.js';

z.config(z.locales.id());

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export async function buildApp(opts: {
  db: Db;
  config: Config;
  storage?: Storage;
  /** Pengirim email. Belum ada layanan yang dipasang; tanpa ini lupa kata sandi hanya hidup di mode demo. */
  mailer?: Mailer | null;
}): Promise<FastifyInstance> {
  const { config } = opts;
  const deps: Deps = {
    db: opts.db,
    config,
    storage: opts.storage ?? (config.env === 'test' ? memoryStorage() : diskStorage(config.uploadDir)),
    mailer: opts.mailer ?? null,
    resetLimiter: { forgot: keyedLimiter(5, 15 * 60 * 1000), reset: keyedLimiter(15, 15 * 60 * 1000) },
  };

  const app = Fastify({
    logger: config.env === 'test' ? false : { level: config.logLevel, redact: ['req.headers.authorization'] },
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  });

  // Validasi dilakukan Zod di lib/http.ts; skema JSON hanya untuk dokumentasi.
  app.setValidatorCompiler(() => () => true);
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send({
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
      });
    }
    const status = err.statusCode ?? 500;
    if (status === 429) {
      return reply.code(429).send({
        error: { code: 'RATE_LIMITED', message: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.' },
      });
    }
    if (status === 413 || err.code === 'FST_REQ_FILE_TOO_LARGE') {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Berkas terlalu besar. Ukuran paling besar 8 MB.' },
      });
    }
    if (status === 503) {
      return reply.code(503).send({
        error: { code: 'INTERNAL', message: 'Server sedang sibuk. Coba lagi beberapa saat.' },
      });
    }
    if (status >= 400 && status < 500) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Permintaan tidak bisa dibaca. Periksa data yang dikirim.' },
      });
    }
    req.log.error({ err }, 'kesalahan tak terduga');
    return reply.code(500).send({
      error: { code: 'INTERNAL', message: 'Terjadi gangguan di server. Coba lagi beberapa saat.' },
    });
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Alamat tidak ditemukan.' } }),
  );

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
  });

  await app.register(cors, {
    // Hanya origin di CORS_ORIGINS. Permintaan tanpa header Origin (aplikasi mobile, curl) tidak terpengaruh CORS.
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  });
  await app.register(rateLimit, { global: true, max: config.rateLimitGlobalMax, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });

  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'NANDUR API',
        version: '1.0.0',
        description:
          'API platform tanam pohon NANDUR. Sumber kebenaran: docs/KONTRAK-API.md, panduan: docs/API.md. ' +
          'Jawaban sukses `{ data, meta? }`, gagal `{ error: { code, message, details? } }`. ' +
          'Pembayaran disimulasikan; belum ada uang nyata.',
      },
      servers: [{ url: '/' }],
      tags: [
        { name: 'Auth', description: 'Daftar, masuk, token, kata sandi, verifikasi Cultivator Online' },
        { name: 'Akun', description: 'Profil, perangkat yang masuk, preferensi notifikasi' },
        { name: 'Demo', description: 'Ganti peran akun contoh (hanya DEMO_MODE=true)' },
        { name: 'Berkas', description: 'Unggah dan ambil foto atau dokumen' },
        { name: 'Publik', description: 'Katalog pohon, panduan, paket tanam, pasar, statistik' },
        { name: 'Lahan', description: 'Lahan milik petani atau penanam' },
        { name: 'Penanam', description: 'Simulasi biaya, investasi, pohon, dana titipan' },
        { name: 'Cultivator Online', description: 'Tugas, laporan, lokasi pohon, panen' },
        { name: 'Monitoring', description: 'Kunjungan berkala tim monitoring: jadwal dan hasil' },
        { name: 'Pasar', description: 'Hasil panen dijual, pesanan, permintaan pembeli' },
        { name: 'Notifikasi', description: 'Kabar untuk pengguna' },
        { name: 'Admin', description: 'Verifikasi, paket, pencairan, tinjauan laporan, buku dana' },
      ],
      components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.get('/health', { schema: { hide: true } }, async () => ({ data: { status: 'ok' } }));

  await app.register(
    async (v1) => {
      const api = makeApi(v1, deps);
      authRoutes(api);
      accountRoutes(api);
      uploadRoutes(api);
      publicRoutes(api);
      landRoutes(api);
      investmentRoutes(api);
      farmerRoutes(api);
      marketRoutes(api);
      monitoringRoutes(api);
      adminRoutes(api);
    },
    { prefix: '/v1' },
  );

  return app;
}
