import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { VISIBILITIES, type Visibility } from '../contract.js';
import { uploads } from '../db/schema.js';
import { forbidden, notFound, unauthenticated, validation } from '../lib/errors.js';
import { IdParams, type Api } from '../lib/http.js';
import { sniffMime } from '../lib/sniff.js';
import { uploadUrl } from '../serializers.js';

export function uploadRoutes(api: Api) {
  api.auth(
    {
      method: 'POST',
      url: '/uploads',
      tag: 'Berkas',
      summary: 'Unggah JPG, PNG, WEBP, atau PDF (maks 8 MB). Jenis berkas dicek dari isinya',
      multipart: true,
      response: z.object({ id: z.uuid(), url: z.string() }),
    },
    async ({ db, storage, user, req, baseUrl }) => {
      if (!req.isMultipart()) throw validation('Kirim berkas sebagai multipart/form-data dengan kolom "file".');
      let file: Buffer | null = null;
      let visibility: Visibility = 'PRIVATE';
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || file) {
            part.file.resume();
            continue;
          }
          file = await part.toBuffer();
        } else if (part.fieldname === 'visibility') {
          const v = z.enum(VISIBILITIES).safeParse(part.value);
          if (!v.success) throw validation('visibility harus PUBLIC atau PRIVATE.');
          visibility = v.data;
        }
      }
      if (!file || file.length === 0) throw validation('Berkas belum dipilih. Pilih foto atau dokumen lalu coba lagi.');
      const mime = sniffMime(file);
      if (!mime) throw validation('Jenis berkas tidak didukung. Pakai JPG, PNG, WEBP, atau PDF.');
      const id = randomUUID();
      await storage.put(id, file);
      await db.insert(uploads).values({ id, ownerId: user.id, visibility, mime, size: file.length, storageKey: id });
      return { status: 201, data: { id, url: uploadUrl(baseUrl, id) } };
    },
  );

  api.open(
    {
      method: 'GET',
      url: '/uploads/:id',
      tag: 'Berkas',
      summary: 'Ambil berkas. PUBLIC tanpa token; PRIVATE hanya pemilik atau admin',
      params: IdParams,
    },
    async ({ db, storage, user, params, reply }) => {
      const [u] = await db.select().from(uploads).where(eq(uploads.id, params.id)).limit(1);
      if (!u) throw notFound('Berkas');
      if (u.visibility === 'PRIVATE') {
        if (!user) throw unauthenticated();
        if (user.role !== 'ADMIN' && u.ownerId !== user.id) throw forbidden();
      }
      const data = await storage.get(u.storageKey);
      if (!data) throw notFound('Berkas');
      reply
        .header('Content-Type', u.mime)
        .header('Content-Length', data.length)
        // Jenis isi berasal dari pemeriksaan server; peramban dilarang menebak dan menjalankan isi berkas.
        .header('Content-Disposition', u.mime === 'application/pdf' ? 'attachment' : 'inline')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        .header('Cache-Control', u.visibility === 'PUBLIC' ? 'public, max-age=86400' : 'private, no-store')
        .send(data);
    },
  );
}
