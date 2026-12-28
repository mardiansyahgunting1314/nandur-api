# NANDUR API

Backend untuk NANDUR, platform tanam pohon yang menghubungkan **penanam** (pemilik modal atau lahan), **petani**, **pembeli panen**, dan **admin**. "Nandur" berarti menanam.

Web (Next.js) dan aplikasi mobile (Flutter) berbicara dengan API ini. Aturan mainnya ada di [docs/KONTRAK-API.md](docs/KONTRAK-API.md); panduan pakai dengan contoh `curl` ada di [docs/API.md](docs/API.md).

> Status: **demo lokal**. Semua data fiktif dan pembayaran disimulasikan. Belum boleh menerima uang nyata; lihat [Batasan](#batasan-yang-perlu-diketahui).

## Mulai cepat

Butuh Node.js 22 dan npm. Tidak perlu Docker atau memasang Postgres: tanpa `DATABASE_URL`, server memakai PGlite (Postgres di dalam proses) yang tersimpan di folder `.data/`.

```bash
npm install
npm run demo
```

`npm run demo` menjalankan migrasi, mengisi data contoh bila basis data masih kosong, lalu menyalakan server dengan mode demo.

| Dari | Alamat |
|---|---|
| Komputer yang sama (web) | `http://localhost:4000/v1` |
| Emulator Android | `http://10.0.2.2:4000/v1` |
| HP di Wi-Fi yang sama | `http://<IP-komputer>:4000/v1` |
| Dokumentasi interaktif (OpenAPI) | `http://localhost:4000/docs` |
| Cek hidup | `http://localhost:4000/health` |

Mengulang data dari awal (hentikan server dulu dengan Ctrl+C):

```bash
npm run demo:reset   # hanya menghapus folder .data/ milik proyek ini, lalu mengisi ulang
npm run demo
```

## Akun demo

Semua akun contoh memakai sandi `user123`.

| Peran | Email | Isi |
|---|---|---|
| Penanam (akun utama) | `demo@nandur.com` | 7 investasi, satu di tiap status, plus lahan sendiri |
| Petani | `petani@nandur.test` | Lahan, tugas (ada yang terlambat), laporan, panen, pesanan masuk |
| Pembeli | `pembeli@nandur.test` | Pesanan di berbagai status dan permintaan pasokan |
| Admin | `admin@nandur.test` | Antrean verifikasi, laporan, pencairan, buku dana |

Saat mode demo menyala, objek `User` keempat akun ini membawa `demo: true`, dan klien bisa berpindah peran tanpa mengetik sandi lewat `POST /v1/demo/switch-role` dengan isi `{"role":"FARMER"}`. Akun pendukung lain (tanpa "Ganti peran"): `petani2..5@nandur.test`, `penanam2@nandur.test`, `pembeli2@nandur.test`.

Cerita demo yang didukung dari ujung ke ujung, lengkap dengan perintahnya di [docs/API.md](docs/API.md):

1. Penanam memilih paket, melihat simulasi biaya, setuju, lalu bayar (simulasi).
2. Petani melihat tugas dan mengirim laporan berfoto.
3. Admin meninjau laporan dan mencairkan dana tahap tanam.
4. Penanam melihat kabar, pohon, dan cincin kemajuan.
5. Petani mencatat panen dan menjualnya di Pasar.
6. Pembeli memesan, penjual mengonfirmasi dan mengirim, pembeli menyelesaikan, hasil dibagi.

## Perintah

| Perintah | Guna |
|---|---|
| `npm run demo` | Migrasi + data contoh (bila kosong) + server mode demo di port 4000 |
| `npm run demo:reset` | Hapus `.data/` lalu isi ulang data contoh |
| `npm run dev` | Server pengembangan dengan muat ulang otomatis (mode demo mati) |
| `npm run seed` | Isi data contoh bila basis data kosong. Ditolak di produksi |
| `npm test` | Tes (Vitest) lewat HTTP, tiap berkas memakai PGlite dalam memori |
| `npm run typecheck` / `npm run lint` | Periksa tipe / gaya kode |
| `npm run build` lalu `npm start` | Kompilasi ke `dist/` dan jalankan |
| `npm run db:generate` | Buat migrasi SQL baru setelah mengubah `src/db/schema.ts` |
| `npm run db:migrate` | Jalankan migrasi saja |

## Variabel lingkungan

Lihat [.env.example](.env.example). Untuk demo lokal tidak ada yang wajib diisi.

| Variabel | Bawaan | Keterangan |
|---|---|---|
| `PORT`, `HOST` | `4000`, `0.0.0.0` | `0.0.0.0` supaya emulator dan HP bisa menjangkau |
| `DATABASE_URL` | kosong | Kosong = PGlite di `DATA_DIR/pglite`. Terisi = Postgres |
| `DATA_DIR` | `.data` | Basis data lokal dan berkas unggahan |
| `JWT_SECRET`, `DATA_ENCRYPTION_KEY` | nilai dev | Wajib diganti di produksi, minimal 32 karakter, berbeda |
| `CORS_ORIGINS` | `http://localhost:3000` | Daftar origin web, dipisah koma |
| `PUBLIC_BASE_URL` | kosong | Awalan URL berkas. Kosong = mengikuti alamat yang dipakai klien |
| `PAYMENTS_MODE` | `simulated` | `disabled` mematikan `pay-simulated` |
| `DEMO_MODE` | `false` | "Ganti peran". `npm run demo` menyalakannya |
| `RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_GLOBAL_MAX` | `30`, `1000` | Per menit per IP. `npm run demo` memakai 300 untuk auth |

Dengan `NODE_ENV=production` server **menolak berjalan** bila: rahasia masih bawaan atau pendek, `DATABASE_URL` atau `CORS_ORIGINS` kosong, `DEMO_MODE` menyala, atau `PAYMENTS_MODE=simulated` tanpa `ALLOW_SIMULATED_PAYMENTS_IN_PRODUCTION=true`.

## Susunan kode

```
docs/                Produk, kontrak API, panduan API, skema basis data, catatan agronomi, desain
drizzle/             Migrasi SQL (dibuat drizzle-kit, ikut di-commit)
src/
  server.ts          Titik masuk biasa        demo.ts   Titik masuk `npm run demo`
  start.ts           Buka basis data, (isi data contoh), nyalakan server
  app.ts             Fastify: CORS, batas laju, unggahan, OpenAPI, penanganan galat
  config.ts          Baca dan periksa variabel lingkungan
  contract.ts        Enum dan bentuk objek dari kontrak (Zod)
  serializers.ts     Baris basis data -> objek kontrak
  db/                schema.ts (Drizzle), client.ts (Postgres atau PGlite)
  lib/               http.ts (rute, auth, validasi), money.ts (semua rumus uang),
                     crypto.ts (sandi, token, enkripsi), mailer.ts (antarmuka email),
                     limiter.ts, sniff.ts, storage.ts, png.ts
  services/          Aturan bisnis dalam transaksi: investments, reports, market, sessions
  routes/            auth, account (profil, sesi, preferensi), uploads, public, lands,
                     investments, farmer, market, admin
  seed/              Data contoh; species.json dan care-items.json adalah isi katalog
test/                Tes alur utuh, hak akses, uang dan idempotensi, auth dan unggahan,
                     kata sandi, profil dan sesi, serta alur lahan, verifikasi, dan permintaan
```

## Aturan yang dijaga server

- **Uang** selalu rupiah bulat dan selalu dihitung server (`src/lib/money.ts`). Harga per pohon = harga paket x pengali pupuk (hemat 0,9 / standar 1,0 / intensif 1,2) x pengali perawatan (dasar 1,0 / lengkap 1,15). Biaya pengelolaan 7,5% di atas subtotal. Komisi penjualan 5% dari penjualan kotor.
- **Dana titipan** dicairkan ke petani 40% / 30% / 30% dan hanya bila ada laporan yang disetujui. Tiap tahap hanya sekali.
- **Bagi hasil** dikunci saat pemesanan, dibagi proporsional jumlah pohon, dibulatkan ke bawah; sisa pembulatan masuk ke NANDUR. Jumlah semua bagian selalu tepat sama dengan penjualan kotor.
- **Tidak ada jual berlebih**: slot paket dan stok pasar dikurangi dengan `UPDATE` bersyarat di dalam transaksi, ditambah batasan `CHECK` di basis data.
- **Idempoten**: bayar, cairkan, dan selesaikan pesanan aman dipanggil dua kali; buku dana punya kunci unik per peristiwa. Laporan petani memakai `clientId` dari perangkat sehingga kiriman ulang saat sinyal buruk tidak menggandakan laporan.
- **Hak akses per objek**: pengguna hanya bisa membuka lahan, investasi, pohon, laporan, pesanan, dan berkas privat miliknya (atau yang ia kerjakan). Admin tidak bisa mendaftar sendiri.
- **Kata sandi**: lupa kata sandi memakai kode 6 angka (15 menit, 5 percobaan, sekali pakai, disimpan sebagai HMAC); atur ulang mencabut semua sesi. Kata sandi akun demo tidak bisa diubah.
- **Sesi**: tiap masuk tercatat sebagai satu perangkat. Keluar, mengeluarkan perangkat, ganti atau atur ulang kata sandi langsung menolak access token sesi itu. Akun demo dipakai bersama, jadi tidak bisa mengeluarkan sesi orang lain.
- **Preferensi notifikasi**: laporan, dana, dan pasar bisa dimatikan per pengguna; notifikasi keamanan selalu dikirim.
- **Data sensitif**: sandi di-hash dengan scrypt. Nomor KTP dan rekening dienkripsi (AES-256-GCM) dan hanya ditampilkan tersamar. Refresh token disimpan sebagai hash, berputar, dan seluruh sesi dicabut bila token lama dipakai ulang.
- **Unggahan**: JPG, PNG, WEBP, PDF sampai 8 MB; jenis dikenali dari isi berkas, bukan dari nama. Berkas disajikan dengan `nosniff` dan CSP `sandbox`.
- **Zona ketinggian lahan** ditentukan server dari `elevationM`: RENDAH di bawah 400 m, MENENGAH 400 sampai di bawah 700 m, TINGGI 700 m ke atas.

## Tes

```bash
npm test
```

Tes memanggil API lewat HTTP (`inject`) dan mencakup alur utuh dari daftar sampai bagi hasil, hak akses antar pengguna, pemesanan bersamaan, bayar/cairkan/selesai ganda, token, mode demo, dan unggahan. Berkas tes berjalan paralel (paling banyak 2 pekerja) dengan basis data dalam memori masing-masing.

## Batasan yang perlu diketahui

- **Belum boleh memegang uang nyata.** Pembayaran hanya simulasi. Menghimpun dana dengan janji bagi hasil kemungkinan masuk pengawasan OJK, dan dana titipan harus dipegang bank atau penyelenggara berizin. Lihat [docs/PRODUK.md](docs/PRODUK.md).
- **Angka agronomi dan harga di data contoh adalah perkiraan** dan belum diperiksa agronom. Daftarnya di [docs/CATATAN-AGRONOMI.md](docs/CATATAN-AGRONOMI.md).
- **Foto di data contoh adalah ilustrasi buatan program**, bukan foto kebun.
- PGlite hanya untuk satu proses. Jangan menjalankan `npm run demo` dan `npm run seed` bersamaan pada folder `.data/` yang sama.
- Kode sudah memakai kunci baris dan pembaruan bersyarat untuk Postgres, tetapi tes hanya berjalan di PGlite; **belum diuji pada Postgres sungguhan**.
- Jumlah panen, stok, dan pesanan berupa bilangan bulat (misalnya kg atau m3 utuh).
- Status pohon `SICK`, `DEAD`, `HARVESTED`, status permintaan `MATCHED`, status penawaran `CLOSED`, dan catatan dana `REFUND` sudah ada di skema tetapi belum punya endpoint yang mengubahnya.
- Notifikasi hanya tersimpan di basis data (belum ada push). Verifikasi email saat daftar belum ada.
- **Belum ada layanan email.** Lupa kata sandi sudah lengkap, tetapi kodenya hanya bisa diterima di mode demo (`demoCode` di jawaban). Di luar mode demo endpoint itu menjawab 503 sampai sebuah pengirim email dipasang lewat antarmuka `Mailer` (`src/lib/mailer.ts`, diberikan ke `buildApp`).
- Batas per email untuk lupa kata sandi disimpan di memori satu proses; untuk banyak proses perlu penyimpanan bersama.
- Berkas unggahan disimpan di disk lokal (`DATA_DIR/uploads`), belum di penyimpanan objek.

## Belum dikerjakan

Ditunda sampai setelah demo:

- `Dockerfile` dan `docker-compose.yml` (Postgres opsional).
- Tes pada Postgres sungguhan dan tes kasus tepi yang lebih lengkap.
- Payment gateway, e-KYC, tanda tangan elektronik, notifikasi push, lelang, rating petani (fase berikutnya di `docs/PRODUK.md`).

## Lisensi

Kode sumber terbuka dengan [lisensi MIT](LICENSE): bebas dipakai, diubah, dan dibagikan, asal pemberitahuan hak cipta tetap disertakan.
