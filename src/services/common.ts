import { and, eq, inArray } from 'drizzle-orm';
import type { Visibility } from '../contract.js';
import type { Db } from '../db/client.js';
import { notifications, uploads, type UserRow } from '../db/schema.js';
import { validation } from '../lib/errors.js';

export const rupiah = (n: number) => `Rp${n.toLocaleString('id-ID')}`;

export async function notify(db: Db, userId: string, title: string, body: string, link: string | null = null) {
  await db.insert(notifications).values({ userId, title, body, link });
}

/**
 * Memastikan semua berkas milik pengguna (admin boleh memakai berkas siapa pun), lalu menyetel
 * visibilitasnya: foto laporan/lahan/pasar menjadi PUBLIC agar bisa dilihat penanam dan pembeli,
 * dokumen dan KTP dipaksa PRIVATE.
 */
export async function claimUploads(db: Db, user: UserRow, ids: string[], visibility: Visibility) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const rows = await db
    .select({ id: uploads.id })
    .from(uploads)
    .where(
      user.role === 'ADMIN' ? inArray(uploads.id, unique) : and(inArray(uploads.id, unique), eq(uploads.ownerId, user.id)),
    );
  if (rows.length !== unique.length) {
    throw validation('Ada berkas yang tidak ditemukan atau bukan milik Anda. Unggah ulang lalu coba lagi.');
  }
  await db.update(uploads).set({ visibility }).where(inArray(uploads.id, unique));
}
