import { and, eq, isNull, ne, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { refreshTokens, sessions } from '../db/schema.js';

/** Nama perangkat ringkas dari User-Agent, mis. "Chrome di macOS" atau "Aplikasi NANDUR di Android". */
export function deviceOf(userAgent: string | undefined): string {
  const ua = (userAgent ?? '').slice(0, 400);
  if (!ua.trim()) return 'Perangkat tidak dikenal';
  const os = /android/i.test(ua)
    ? 'Android'
    : /iphone|ipad|ipod|\bios\b/i.test(ua)
      ? 'iOS'
      : /mac os x|macos|macintosh|darwin/i.test(ua)
        ? 'macOS'
        : /windows/i.test(ua)
          ? 'Windows'
          : /linux|x11/i.test(ua)
            ? 'Linux'
            : null;
  const app = /nandur|dart|flutter|okhttp|cfnetwork/i.test(ua)
    ? 'Aplikasi NANDUR'
    : /edg(e|a|ios)?\//i.test(ua)
      ? 'Edge'
      : /opr\/|opera/i.test(ua)
        ? 'Opera'
        : /firefox|fxios/i.test(ua)
          ? 'Firefox'
          : /chrome|crios|chromium/i.test(ua)
            ? 'Chrome'
            : /safari/i.test(ua)
              ? 'Safari'
              : /curl|wget|httpie|postman|insomnia|node|undici|lightmyrequest/i.test(ua)
                ? 'Alat pengembang'
                : null;
  if (app && os) return `${app} di ${os}`;
  return app ?? (os ? `Peramban di ${os}` : 'Perangkat tidak dikenal');
}

/**
 * Mencabut sesi beserta seluruh refresh token-nya. Karena access token membawa id sesi,
 * akses dari sesi yang dicabut langsung ditolak tanpa menunggu token habis.
 */
export async function revokeSessions(
  db: Db,
  userId: string,
  scope: { only?: string; except?: string | null } = {},
): Promise<number> {
  const now = new Date();
  const sessionScope: SQL | undefined = scope.only
    ? eq(sessions.id, scope.only)
    : scope.except
      ? ne(sessions.id, scope.except)
      : undefined;
  const tokenScope: SQL | undefined = scope.only
    ? eq(refreshTokens.familyId, scope.only)
    : scope.except
      ? ne(refreshTokens.familyId, scope.except)
      : undefined;
  const revoked = await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), sessionScope))
    .returning({ id: sessions.id });
  await db
    .update(refreshTokens)
    .set({ revokedAt: now })
    .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt), tokenScope));
  return revoked.length;
}
