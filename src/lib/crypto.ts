import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  scrypt as scryptCb,
  timingSafeEqual,
} from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { Role } from '../contract.js';

// ---------- Kata sandi (scrypt) ----------
function scrypt(password: string, salt: Buffer, costLog2: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, 64, { N: 2 ** costLog2, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export async function hashPassword(password: string, costLog2: number): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, costLog2);
  return `scrypt$${costLog2}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, cost, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !cost || !salt || !hash) return false;
  const costLog2 = Number(cost);
  if (!Number.isInteger(costLog2) || costLog2 < 10 || costLog2 > 20) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), costLog2);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// ---------- Token ----------
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function newOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

const ISSUER = 'nandur-api';

export async function signAccessToken(
  secret: string,
  userId: string,
  role: Role,
  ttlSec: number,
  sessionId: string,
): Promise<string> {
  return new SignJWT({ role, sid: sessionId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSec)
    .sign(new TextEncoder().encode(secret));
}

/** `sessionId` null untuk token lama yang diterbitkan sebelum sesi dicatat; token itu tetap berlaku sampai habis. */
export async function verifyAccessToken(
  secret: string,
  token: string,
): Promise<{ userId: string; sessionId: string | null } | null> {
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      issuer: ISSUER,
      algorithms: ['HS256'],
    });
    if (typeof payload.sub !== 'string') return null;
    return { userId: payload.sub, sessionId: typeof payload.sid === 'string' ? payload.sid : null };
  } catch {
    return null;
  }
}

// ---------- Enkripsi kolom (AES-256-GCM) ----------
function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(`nandur:field:${secret}`).digest();
}

export function encryptField(secret: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
}

export function decryptField(secret: string, stored: string): string {
  const [v, iv, tag, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Format data terenkripsi tidak dikenal');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

/** "************1234": nomor tidak pernah dikembalikan utuh. */
export function maskTail(last4: string | null, totalLength = 12): string | null {
  if (!last4) return null;
  return '*'.repeat(Math.max(4, totalLength - last4.length)) + last4;
}

// ---------- Kode atur ulang kata sandi ----------
/** 6 angka dari CSPRNG, termasuk yang berawalan nol. */
export function newResetCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** HMAC dengan kunci server dan id pengguna: isi basis data saja tidak cukup untuk menebak kode. */
export function hashResetCode(secret: string, userId: string, code: string): string {
  return createHmac('sha256', `nandur:reset:${secret}`).update(`${userId}:${code}`).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}
