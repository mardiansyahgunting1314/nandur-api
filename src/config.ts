import { z } from 'zod';

export const DEV_JWT_SECRET = 'dev-only-jwt-secret-jangan-dipakai-di-produksi';
export const DEV_DATA_KEY = 'dev-only-data-key-jangan-dipakai-di-produksi';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  // 0.0.0.0 supaya emulator Android (10.0.2.2) dan perangkat di jaringan lokal bisa menjangkau server.
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default('.data'),
  JWT_SECRET: z.string().default(DEV_JWT_SECRET),
  DATA_ENCRYPTION_KEY: z.string().default(DEV_DATA_KEY),
  CORS_ORIGINS: z.string().optional(),
  PUBLIC_BASE_URL: z.url().optional(),
  PAYMENTS_MODE: z.enum(['simulated', 'disabled']).default('simulated'),
  ALLOW_SIMULATED_PAYMENTS_IN_PRODUCTION: bool,
  DEMO_MODE: bool,
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).default(30),
  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().min(1).default(1000),
  TRUST_PROXY: bool,
  LOG_LEVEL: z.string().default('info'),
});

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  host: string;
  databaseUrl: string | undefined;
  /** Folder PGlite; `null` berarti basis data dalam memori (untuk tes). */
  pgliteDir: string | null;
  uploadDir: string;
  jwtSecret: string;
  dataEncryptionKey: string;
  corsOrigins: string[];
  publicBaseUrl: string | undefined;
  paymentsMode: 'simulated' | 'disabled';
  /** Mengaktifkan POST /v1/demo/switch-role dan kolom User.demo. Selalu mati di produksi. */
  demoMode: boolean;
  rateLimitAuthMax: number;
  rateLimitGlobalMax: number;
  trustProxy: boolean;
  logLevel: string;
  /** Biaya scrypt (log2 N). Diturunkan saat tes agar cepat. */
  passwordCostLog2: number;
  accessTokenTtlSec: number;
  refreshTokenTtlDays: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Konfigurasi lingkungan tidak sah: ${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const origins = (e.CORS_ORIGINS ?? 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);

  if (e.NODE_ENV === 'production') {
    const problems: string[] = [];
    if (e.JWT_SECRET === DEV_JWT_SECRET || e.JWT_SECRET.length < 32) {
      problems.push('JWT_SECRET wajib diisi nilai acak minimal 32 karakter');
    }
    if (e.DATA_ENCRYPTION_KEY === DEV_DATA_KEY || e.DATA_ENCRYPTION_KEY.length < 32) {
      problems.push('DATA_ENCRYPTION_KEY wajib diisi nilai acak minimal 32 karakter');
    }
    if (e.JWT_SECRET === e.DATA_ENCRYPTION_KEY) problems.push('JWT_SECRET dan DATA_ENCRYPTION_KEY tidak boleh sama');
    if (!e.DATABASE_URL) problems.push('DATABASE_URL wajib diisi (PGlite hanya untuk pengembangan)');
    if (!e.CORS_ORIGINS) problems.push('CORS_ORIGINS wajib diisi');
    if (origins.includes('*')) problems.push('CORS_ORIGINS tidak boleh "*"');
    if (e.DEMO_MODE) problems.push('DEMO_MODE tidak boleh menyala di produksi');
    if (e.PAYMENTS_MODE === 'simulated' && !e.ALLOW_SIMULATED_PAYMENTS_IN_PRODUCTION) {
      problems.push(
        'PAYMENTS_MODE=simulated ditolak di produksi. Isi PAYMENTS_MODE=disabled, atau ALLOW_SIMULATED_PAYMENTS_IN_PRODUCTION=true bila memang disengaja',
      );
    }
    if (problems.length) {
      throw new Error(`Server menolak berjalan di produksi:\n- ${problems.join('\n- ')}`);
    }
  }

  return {
    env: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    databaseUrl: e.DATABASE_URL,
    pgliteDir: e.NODE_ENV === 'test' ? null : `${e.DATA_DIR}/pglite`,
    uploadDir: `${e.DATA_DIR}/uploads`,
    jwtSecret: e.JWT_SECRET,
    dataEncryptionKey: e.DATA_ENCRYPTION_KEY,
    corsOrigins: origins,
    publicBaseUrl: e.PUBLIC_BASE_URL?.replace(/\/$/, ''),
    paymentsMode: e.PAYMENTS_MODE,
    demoMode: e.DEMO_MODE,
    rateLimitAuthMax: e.RATE_LIMIT_AUTH_MAX,
    rateLimitGlobalMax: e.RATE_LIMIT_GLOBAL_MAX,
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    passwordCostLog2: e.NODE_ENV === 'test' ? 10 : 15,
    accessTokenTtlSec: 15 * 60,
    refreshTokenTtlDays: 30,
  };
}
