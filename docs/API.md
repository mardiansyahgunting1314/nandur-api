# Panduan API NANDUR

Panduan ini menunjukkan cara memakai API dengan contoh `curl` yang bisa langsung dijalankan pada data contoh. Daftar lengkap endpoint dan bentuk objek ada di [KONTRAK-API.md](KONTRAK-API.md); versi interaktifnya ada di `http://localhost:4000/docs` saat server berjalan.

Semua contoh di bawah sudah dijalankan berurutan pada data contoh yang baru diisi. Contoh memakai `jq` untuk membaca JSON.

## Persiapan

```bash
npm install
npm run demo          # terminal pertama, biarkan berjalan
```

Di terminal kedua:

```bash
API=http://localhost:4000/v1
```

Dari emulator Android alamatnya `http://10.0.2.2:4000/v1`.

## Bentuk jawaban

Sukses selalu `{ "data": ... }`. Daftar menambahkan `meta`:

```json
{ "data": [], "meta": { "page": 1, "pageSize": 20, "total": 0 } }
```

Daftar menerima `?page=1&pageSize=20`, paling banyak 100 per halaman. Katalog (`/species`, `/care-items`) dan pohon (`/investments/:id/trees`) bawaannya 100 per halaman.

Gagal selalu `{ "error": { "code", "message", "details"? } }`, dengan `message` berbahasa Indonesia yang bisa langsung ditampilkan:

```bash
curl -s $API/me | jq
```

```json
{ "error": { "code": "UNAUTHENTICATED", "message": "Anda belum masuk. Silakan masuk lalu coba lagi." } }
```

| Kode | HTTP | Arti |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Isian salah. `details.issues` berisi `[{ path, message }]` per kolom |
| `UNAUTHENTICATED` | 401 | Belum masuk, token kedaluwarsa, atau email/sandi salah |
| `FORBIDDEN` | 403 | Peran tidak sesuai atau data milik orang lain |
| `NOT_FOUND` | 404 | Data tidak ada (atau tidak boleh diketahui keberadaannya) |
| `CONFLICT` | 409 | Bentrok: email sudah terdaftar, slot atau stok tidak cukup, tahap sudah dicairkan |
| `INVALID_STATE` | 409 | Tindakan tidak cocok dengan status saat ini |
| `RATE_LIMITED` | 429 | Terlalu banyak permintaan; coba lagi sebentar |
| `INVALID_CODE` | 400 | Kode atur ulang salah, kedaluwarsa, sudah dipakai, atau habis percobaan |
| `WRONG_PASSWORD` | 400 | Kata sandi saat ini salah (ganti kata sandi) |
| `DEMO_ACCOUNT` | 409 | Kata sandi akun demo bersama tidak bisa diubah |
| `EMAIL_NOT_CONFIGURED` | 503 | Pengirim email belum dipasang dan mode demo mati |
| `INTERNAL` | 500 | Gangguan server |

Semua uang adalah bilangan bulat rupiah dan dihitung server. Kolom uang yang dikirim klien diabaikan.

## Masuk dan token

```bash
LOGIN=$(curl -s $API/auth/login -H 'content-type: application/json' \
  -d '{"email":"demo@nandor.com","password":"password123"}')
echo "$LOGIN" | jq '.data.user'
PENANAM=$(echo "$LOGIN" | jq -r '.data.accessToken')
```

`accessToken` berlaku 15 menit dan dikirim sebagai `Authorization: Bearer <token>`. `accessToken` juga membawa id sesi, sehingga sesi yang dicabut langsung ditolak. `refreshToken` berlaku 30 hari dan **sekali pakai**: tiap `POST /auth/refresh` mengembalikan pasangan baru. Bila refresh token lama dipakai lagi, seluruh sesi itu dicabut dan pengguna harus masuk ulang.

```bash
REFRESH=$(echo "$LOGIN" | jq -r '.data.refreshToken')
curl -s $API/auth/refresh -H 'content-type: application/json' \
  -d "{\"refreshToken\":\"$REFRESH\"}" | jq '.data | keys'
```

## Lupa, atur ulang, dan ganti kata sandi

Alurnya: minta kode (6 angka) dengan email, lalu kirim kode itu bersama kata sandi baru.

```bash
EMAIL_UJI="lupa-$(date +%s)@contoh.test"
curl -s $API/auth/register -H 'content-type: application/json' \
  -d "{\"name\":\"Pengguna Lupa\",\"email\":\"$EMAIL_UJI\",\"phone\":\"081234567890\",\"password\":\"sandi-lama-123\",\"role\":\"BUYER\"}" | jq '.data.user.email'

LUPA=$(curl -s $API/auth/forgot-password -H 'content-type: application/json' -d "{\"email\":\"$EMAIL_UJI\"}")
echo "$LUPA" | jq          # 202 { "data": { "sent": true, "demoCode": "123456" } }
KODE=$(echo "$LUPA" | jq -r '.data.demoCode')

curl -s -o /dev/null -w '%{http_code}\n' $API/auth/reset-password -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL_UJI\",\"code\":\"$KODE\",\"password\":\"sandi-baru-456\"}"    # 204

MASUK=$(curl -s $API/auth/login -H 'content-type: application/json' -d "{\"email\":\"$EMAIL_UJI\",\"password\":\"sandi-baru-456\"}")
curl -s -o /dev/null -w '%{http_code}\n' $API/auth/change-password \
  -H "authorization: Bearer $(echo "$MASUK" | jq -r '.data.accessToken')" -H 'content-type: application/json' \
  -d "{\"currentPassword\":\"sandi-baru-456\",\"newPassword\":\"sandi-ketiga-789\",\"refreshToken\":\"$(echo "$MASUK" | jq -r '.data.refreshToken')\"}"   # 204

curl -s $API/auth/forgot-password -H 'content-type: application/json' -d '{"email":"demo@nandor.com"}' | jq '.error.code'   # "DEMO_ACCOUNT"
```

Yang perlu diketahui klien:

- `forgot-password` selalu menjawab **202 `{ sent: true }`**, baik email terdaftar maupun tidak, supaya orang tidak bisa mengecek email siapa yang terdaftar. Tampilkan pesan netral seperti "Bila email terdaftar, kode sudah dikirim".
- `demoCode` hanya ada saat `DEMO_MODE=true` **dan** email terdaftar. Di luar mode demo kode hanya dikirim lewat email. Saat ini **belum ada layanan email yang dipasang**: tanpa mode demo jawabannya 503 `EMAIL_NOT_CONFIGURED` untuk semua email.
- Kode berlaku 15 menit, sekali pakai, paling banyak 5 percobaan. Meminta kode baru membatalkan kode lama. Semua kegagalan dijawab sama: 400 `INVALID_CODE`; arahkan pengguna meminta kode baru.
- `reset-password` yang berhasil (204) mencabut **semua** refresh token; pengguna masuk lagi dengan kata sandi baru.
- `change-password` (perlu token) menjawab 204. Kata sandi lama salah: 400 `WRONG_PASSWORD`. Semua sesi lain dicabut. Agar sesi yang sedang dipakai tidak ikut tercabut, sertakan `refreshToken` sesi itu di isi permintaan (opsional; tanpa itu semua refresh token dicabut dan pengguna perlu masuk lagi setelah access token habis).
- Akun demo bersama (`demo@nandor.com`, `admin@`, `petani@`, `pembeli@nandur.test`) selalu ditolak 409 `DEMO_ACCOUNT` di ketiga endpoint.
- Batas: 5 permintaan kode dan 15 percobaan atur ulang per email per 15 menit (429 `RATE_LIMITED`), ditambah batas per alamat IP untuk semua rute auth.

Server tidak pernah menulis kode ke log dan hanya menyimpan HMAC-nya.

## Profil, perangkat yang masuk, dan preferensi notifikasi

Contoh ini memakai akun baru, karena akun demo dipakai bersama dan sengaja dibatasi.

```bash
EMAIL_AKUN="akun-$(date +%s)@contoh.test"
AKUN=$(curl -s $API/auth/register -A 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131 Safari/537.36' \
  -H 'content-type: application/json' \
  -d "{\"name\":\"Pemilik Akun\",\"email\":\"$EMAIL_AKUN\",\"phone\":\"081234567890\",\"password\":\"sandi-akun-123\",\"role\":\"INVESTOR\"}" | jq -r '.data.accessToken')

# Foto profil: unggah sebagai PUBLIC, lalu pasang dengan avatarUploadId.
curl -s "$(curl -s $API/listings | jq -r '.data[0].photoUrl')" -o /tmp/nandur-avatar.png
AVATAR=$(curl -s $API/uploads -H "authorization: Bearer $AKUN" -F "file=@/tmp/nandur-avatar.png" -F "visibility=PUBLIC" | jq -r '.data.id')
curl -s -X PATCH $API/me -H "authorization: Bearer $AKUN" -H 'content-type: application/json' \
  -d "{\"address\":\"Jl. Contoh No. 5, Sleman\",\"avatarUploadId\":\"$AVATAR\"}" | jq '.data | {name, address, avatarUrl, isDemo}'

# Masuk dari "perangkat" kedua, lalu lihat daftar perangkat.
HP=$(curl -s $API/auth/login -A 'NANDUR/0.2 (Android 14; Dart/3.5)' -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL_AKUN\",\"password\":\"sandi-akun-123\"}" | jq -r '.data.accessToken')
curl -s $API/me/sessions -H "authorization: Bearer $AKUN" | jq '.data[] | {id, device, current}'

# Keluarkan perangkat lain: token HP langsung ditolak.
curl -s -o /dev/null -w '%{http_code}\n' -X POST $API/me/sessions/revoke-others -H "authorization: Bearer $AKUN"   # 204
curl -s $API/me -H "authorization: Bearer $HP" | jq -r '.error.code'                                              # UNAUTHENTICATED

# Preferensi notifikasi.
curl -s -X PATCH $API/me/preferences -H "authorization: Bearer $AKUN" -H 'content-type: application/json' \
  -d '{"market":false}' | jq '.data'
```

**Profil.** `User` sekarang membawa `avatarUrl` (atau `null`), `address` (atau `null`), dan `isDemo`. `PATCH /me` menerima `name`, `phone`, `address`, dan `avatarUploadId`; kolom yang tidak dikirim tidak berubah. `avatarUploadId` harus unggahan milik sendiri, `PUBLIC`, dan berupa gambar; selain itu 400. `null` menghapus foto; `address` kosong atau `null` menghapus alamat.

**Perangkat yang masuk.** Satu baris per sesi masuk yang masih berlaku: `{ id, device, createdAt, lastUsedAt, current }`. Sesi ini selalu di urutan pertama.

- `device` diringkas dari `User-Agent` saat masuk, misalnya "Chrome di macOS" atau "Aplikasi NANDUR di Android". Aplikasi mobile sebaiknya mengirim `User-Agent` yang memuat kata `NANDUR` dan nama sistemnya. IP tidak disimpan.
- `DELETE /me/sessions/:id` (204) mengeluarkan satu perangkat; id milik orang lain atau yang sudah dicabut dijawab 404. `POST /me/sessions/revoke-others` (204) mengeluarkan semua kecuali sesi ini.
- Pencabutan berlaku **seketika**: access token sesi yang dicabut langsung dijawab 401, tidak menunggu 15 menit. Ini juga berlaku untuk keluar (`logout`), ganti kata sandi, dan atur ulang kata sandi. Klien yang menerima 401 dan gagal `refresh` harus kembali ke layar masuk.
- `lastUsedAt` diperbarui saat token diperpanjang dan paling sering tiap 5 menit saat dipakai.
- Access token yang terbit sebelum fitur ini (tanpa id sesi) tetap diterima sampai habis; pada token seperti itu semua baris `current: false`.
- **Akun demo dipakai bersama**: daftar hanya menampilkan sesi ini, dan mengeluarkan sesi lain atau `revoke-others` dijawab 409 `DEMO_ACCOUNT`. `switch-role` hanya mencabut refresh token sesi pemanggil.

**Preferensi notifikasi.** `GET /me/preferences` mengembalikan `{ reports, funds, market }`, semuanya `true` sejak awal. `PATCH` menerima sebagian kolom. Jenis yang dimatikan tidak lagi dibuat untuk pengguna itu (tidak muncul di `GET /notifications`):

| Jenis | Notifikasi |
|---|---|
| `reports` | Laporan disetujui / perlu diperbaiki, kabar baru dari kebun, tugas baru, hasil tinjauan lahan, paket khusus siap |
| `funds` | Pembayaran diterima, dana dicairkan, bagi hasil diterima, investasi selesai |
| `market` | Pesanan baru / dikonfirmasi / dikirim / selesai / dibatalkan, pohon dipanen |
| selalu dikirim | Kata sandi diubah, hasil verifikasi akun petani |

## Ganti peran (hanya mode demo)

Akun contoh membawa `"demo": true`. Dengan token akun demo, klien bisa berpindah ke akun contoh peran lain tanpa sandi. Jawabannya sama seperti login. Refresh token lama milik akun pemanggil dicabut.

```bash
ganti() {  # pakai: ganti FARMER  -> mencetak accessToken akun contoh peran itu
  curl -s $API/demo/switch-role -H "authorization: Bearer $PENANAM" \
    -H 'content-type: application/json' -d "{\"role\":\"$1\"}" | jq -r '.data.accessToken'
}
PETANI=$(ganti FARMER); ADMIN=$(ganti ADMIN); PEMBELI=$(ganti BUYER)
curl -s $API/me -H "authorization: Bearer $PETANI" | jq '.data | {email, role, demo}'
```

Selain akun demo jawabannya 403. Bila `DEMO_MODE` mati jawabannya 404 dan kolom `demo` tidak ada.

## Cerita demo

### 1. Penanam memilih paket, simulasi biaya, setuju, bayar

```bash
curl -s "$API/packages?speciesSlug=sengon" | jq '.data[] | {id, title, pricePerTree, availableSlots, minTrees, spacingOptions}'
PAKET=$(curl -s "$API/packages?speciesSlug=sengon" | jq -r '.data[0].id')

PESANAN="{\"packageId\":\"$PAKET\",\"treeCount\":20,\"spacing\":\"3x3\",\"fertilizerPlan\":\"STANDAR\",\"carePlan\":\"LENGKAP\",\"harvestMethod\":\"SEKALIGUS\"}"
curl -s $API/investments/quote -H 'content-type: application/json' -d "$PESANAN" | jq '.data'

INVESTASI=$(curl -s $API/investments -H "authorization: Bearer $PENANAM" -H 'content-type: application/json' \
  -d "$(echo "$PESANAN" | jq -c '. + {agree: true}')" | jq -r '.data.id')

curl -s -X POST $API/investments/$INVESTASI/pay-simulated -H "authorization: Bearer $PENANAM" \
  | jq '.data | {code, status, total, escrowBalance, progressPct}'
```

Simulasi biaya mengembalikan `unitPrice`, `subtotal`, `managementFee` (5%), `total`, rentang proyeksi, dan `disclaimer` yang wajib ditampilkan. Setelah bayar: status `FUNDED`, pohon dibuat (`PLANNED`), dan petani mendapat tiga tugas. `pay-simulated` aman dipanggil ulang.

### 2. Petani melihat tugas dan mengirim laporan berfoto

```bash
curl -s "$API/tasks?status=TODO&pageSize=50" -H "authorization: Bearer $PETANI" \
  | jq --arg i "$INVESTASI" '.data[] | select(.investmentId == $i) | {id, title, activity, dueDate}'
TUGAS=$(curl -s "$API/tasks?status=TODO&pageSize=50" -H "authorization: Bearer $PETANI" \
  | jq -r --arg i "$INVESTASI" '.data[] | select(.investmentId == $i and .activity == "PENANAMAN") | .id')

# Contoh ini memakai salah satu gambar data contoh sebagai "foto".
curl -s "$(curl -s $API/listings | jq -r '.data[0].photoUrl')" -o /tmp/nandur-foto.png
FOTO=$(curl -s $API/uploads -H "authorization: Bearer $PETANI" \
  -F "file=@/tmp/nandur-foto.png" -F "visibility=PUBLIC" | jq -r '.data.id')

CLIENT_ID=$(uuidgen | tr 'A-Z' 'a-z')
LAPORAN=$(curl -s $API/reports -H "authorization: Bearer $PETANI" -H 'content-type: application/json' -d "{
  \"clientId\":\"$CLIENT_ID\", \"investmentId\":\"$INVESTASI\", \"activity\":\"PENANAMAN\",
  \"occurredAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"notes\":\"20 bibit sudah ditanam.\",
  \"condition\":\"BAIK\", \"photoIds\":[\"$FOTO\"]}" | jq -r '.data.id')

curl -s -X POST $API/tasks/$TUGAS/done -H "authorization: Bearer $PETANI" | jq '.data | {title, status}'
```

`clientId` dibuat di perangkat. Mengirim ulang laporan dengan `clientId` yang sama (misalnya setelah sinyal putus) mengembalikan laporan lama dengan status 200, bukan 201, tanpa menggandakan apa pun. Laporan `PENANAMAN` mengubah investasi menjadi `PLANTING`. Foto yang ditempel ke laporan otomatis menjadi `PUBLIC` agar penanam bisa melihatnya.

### 3. Admin meninjau laporan dan mencairkan dana

```bash
curl -s "$API/admin/reports?status=SUBMITTED" -H "authorization: Bearer $ADMIN" \
  | jq '.data[] | {id, activity, farmer: .farmer.name, notes}'

curl -s $API/admin/reports/$LAPORAN/review -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  -d '{"status":"APPROVED","recommendation":"Siram tiap sore selama dua minggu."}' | jq '.data | {status, recommendation}'

curl -s $API/admin/investments/$INVESTASI/release -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  -d '{"milestone":"PLANTING"}' | jq '.data | {status, subtotal, escrowBalance}'
```

Persetujuan laporan tanam membuat investasi `GROWING`, mengisi `plantedAt`, dan pohon menjadi `ALIVE`. Pencairan `PLANTING` memindahkan 40% subtotal ke petani. Mencairkan tahap yang sama dua kali dijawab 409. Untuk meminta perbaikan, kirim `{"status":"NEEDS_REVISION","reviewNote":"..."}`; petani lalu memperbaiki dengan `PATCH /reports/:id`.

### 4. Penanam melihat kabar, pohon, dan kemajuan

```bash
curl -s $API/investments/$INVESTASI -H "authorization: Bearer $PENANAM" | jq '.data | {status, progressPct, plantedAt, escrowBalance}'
curl -s "$API/investments/$INVESTASI/trees?pageSize=3" -H "authorization: Bearer $PENANAM" | jq '.data[] | {code, status, plantedAt, latestPhotoUrl}'
curl -s $API/investments/$INVESTASI/reports -H "authorization: Bearer $PENANAM" | jq '.data[] | {activity, status, recommendation, photos}'
curl -s $API/investments/$INVESTASI/ledger -H "authorization: Bearer $PENANAM" | jq '.data[] | {type, amount, note}'
curl -s "$API/notifications?pageSize=3" -H "authorization: Bearer $PENANAM" | jq '.data[] | {title, body, link}'
curl -s $API/me/portfolio -H "authorization: Bearer $PENANAM" | jq '.data'
```

`progressPct` mengisi cincin "Lingkar Tahun": belum bayar 0, dana masuk 20, sedang ditanam 30, tumbuh 40 sampai 80 (mengikuti umur dibanding lama paket), panen 90, selesai 100.

### 5. Petani mencatat panen dan menjualnya

```bash
PANEN=$(curl -s $API/harvests -H "authorization: Bearer $PETANI" -H 'content-type: application/json' -d "{
  \"packageId\":\"$PAKET\", \"productType\":\"KAYU\", \"quantity\":12, \"unit\":\"m3\",
  \"harvestedAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"notes\":\"Penjarangan pertama.\"}" | jq -r '.data.id')

JUALAN=$(curl -s $API/listings -H "authorization: Bearer $PETANI" -H 'content-type: application/json' -d "{
  \"harvestId\":\"$PANEN\", \"title\":\"Kayu sengon hasil penjarangan\", \"pricePerUnit\":950000,
  \"shippingNote\":\"Ambil di tepi jalan desa.\", \"photoId\":\"$FOTO\"}" | jq -r '.data.id')
curl -s $API/listings/$JUALAN | jq '.data | {title, quantity, availableQuantity, unit, pricePerUnit, status}'
```

Mencatat panen mengubah semua investasi `GROWING` pada paket itu menjadi `HARVESTED`. Satu panen hanya bisa dijual sekali. Jumlah memakai bilangan bulat.

### 6. Pembeli memesan sampai bagi hasil

```bash
ORDER=$(curl -s $API/orders -H "authorization: Bearer $PEMBELI" -H 'content-type: application/json' \
  -d "{\"listingId\":\"$JUALAN\",\"quantity\":12,\"shippingAddress\":\"Gudang contoh, Jl. Contoh No. 1, Temanggung\"}" | jq -r '.data.id')

curl -s -X POST $API/orders/$ORDER/confirm  -H "authorization: Bearer $PETANI"  | jq -r '.data.status'
curl -s -X POST $API/orders/$ORDER/ship     -H "authorization: Bearer $PETANI"  | jq -r '.data.status'
curl -s -X POST $API/orders/$ORDER/complete -H "authorization: Bearer $PEMBELI" | jq '.data | {status, total}'

curl -s "$API/admin/ledger?pageSize=5" -H "authorization: Bearer $ADMIN" | jq '.data[] | {type, amount, note}'
curl -s $API/investments/$INVESTASI -H "authorization: Bearer $PENANAM" | jq '.data | {status, progressPct}'
```

Stok berkurang saat pesanan dibuat; pesanan bisa dibatalkan sebelum dikirim dan stoknya kembali. Saat pembeli menyelesaikan pesanan, server mencatat komisi 5% lalu membagi sisanya ke penanam, petani, dan NANDUR sesuai persentase yang dikunci saat pemesanan. Jumlah semua baris selalu sama persis dengan total pesanan, dan memanggil `complete` dua kali tidak membagi dua kali. Bila seluruh stok panen terjual dan semua pesanannya selesai, investasi menjadi `COMPLETED`.

Setelah mencoba, kembalikan data ke keadaan awal: hentikan server, lalu `npm run demo:reset && npm run demo`.

## Hal lain yang sering dipakai

**Daftar akun baru** (admin tidak bisa lewat sini):

```bash
curl -s $API/auth/register -H 'content-type: application/json' \
  -d "{\"name\":\"Pengguna Baru\",\"email\":\"baru-$(date +%s)@contoh.test\",\"phone\":\"081234567890\",\"password\":\"rahasia-panjang\",\"role\":\"FARMER\"}" \
  | jq '.data.user'
```

**Katalog dan panduan** (tanpa token):

```bash
curl -s "$API/species?category=MULTIGUNA" | jq '.data[] | {slug, name, harvestYearsMin, harvestYearsMax}'
curl -s "$API/care-items?species=sengon&category=PUPUK" | jq '.data[] | {name, dosage}'
curl -s $API/stats/public | jq '.data'
```

**Contoh galat validasi:**

```bash
curl -s $API/auth/register -H 'content-type: application/json' -d '{"name":"A","email":"bukan-email","password":"123","role":"ADMIN"}' | jq '.error'
```

**Berkas.** `POST /uploads` (multipart: `file`, `visibility`) menerima JPG, PNG, WEBP, PDF sampai 8 MB. Jenis dikenali dari isi berkas. `url` yang dikembalikan mengikuti alamat yang dipakai klien (jadi benar juga di emulator), kecuali `PUBLIC_BASE_URL` diisi. Berkas `PRIVATE` hanya bisa diambil pemilik atau admin dengan header `Authorization`. Foto laporan, foto lahan, dan foto pasar otomatis `PUBLIC`; KTP dan dokumen lahan selalu dipaksa `PRIVATE`.

**Tautan notifikasi** (`link`) berupa jalur ringkas seperti `/investments/<id>`, `/reports/<id>`, `/orders/<id>`, `/lands/<id>`, `/packages/<id>`, `/tasks/<id>`, atau `/me`. Klien memetakannya ke layar masing-masing.

## Pilihan penafsiran kontrak

Beberapa hal tidak dirinci kontrak; inilah yang dipakai server:

| Hal | Pilihan |
|---|---|
| `Land.existingTrees` | Teks. Angka yang dikirim diubah menjadi teks |
| `Land.zone` | Selalu dihitung server dari `elevationM` (<400 RENDAH, 400 sampai <700 MENENGAH, >=700 TINGGI) |
| `Land.documents` | Tidak disertakan untuk selain pemilik dan admin (termasuk di dalam `Package.land`) |
| Jumlah panen, stok, pesanan | Bilangan bulat |
| Mengakses milik orang lain | 403. Paket draf atau paket khusus orang lain: 404 |
| `pay-simulated` dan `orders/:id/complete` diulang | 200 dengan data yang sama, tanpa efek |
| `release` tahap yang sama diulang | 409 `CONFLICT` |
| `POST /reports` | 201 bila baru, 200 bila `clientId` sudah ada |
| `pay-simulated` saat `PAYMENTS_MODE` bukan `simulated` | 403 |
| `GET /admin/users/:id` | `User` + `verification: { idNumberMasked, bankName, bankAccountMasked, bankHolder, ktpUploadId, submittedAt, rejectionReason }` atau `null` |
| `POST /investments/quote` | Boleh tanpa token |
| `GET /harvests` | Penanam juga boleh: panen dari investasinya |
| `GET /investments/:id/ledger` untuk petani | Hanya baris miliknya (pencairan) |
| `GET /trees/:id` → `reports[]` | Laporan pohon itu ditambah laporan yang berlaku untuk seluruh investasi |
| `PATCH /admin/packages/:id` setelah terbit | Hanya `title`, `description`, dan `status` (`OPEN`/`CLOSED`) |
| Penjual pesanan | Petani pemilik panen; admin juga boleh `confirm`, `ship`, `cancel` |
| `change-password` "refresh token lain dicabut" | Isi boleh membawa `refreshToken` (opsional) untuk menandai sesi yang dipertahankan. Tanpa itu semua dicabut |
| `DEMO_ACCOUNT` | Berlaku untuk akun bertanda demo di basis data, tidak tergantung `DEMO_MODE` |
| Batas lupa kata sandi per email | 5 permintaan kode dan 15 percobaan atur ulang per 15 menit, dijawab 429 `RATE_LIMITED` |
| `reset-password` untuk email tak terdaftar atau kode bukan 6 angka | 400 `INVALID_CODE`, sama seperti kode salah |
| `User.avatarUrl`, `User.address` | Selalu ada; `null` bila kosong. `isDemo` selalu ada (tanda di basis data), terpisah dari `demo: true` yang hanya muncul saat `DEMO_MODE` |
| Hasil verifikasi akun petani | Diperlakukan seperti notifikasi keamanan: selalu dikirim, tidak ikut `reports` |
| `GET /me/sessions` | `data` berupa larik, ditambah `meta`; tanpa paginasi (maks 100) |
| `DELETE /me/sessions/:id` untuk sesi sendiri yang sedang dipakai | Boleh (sama dengan keluar), termasuk di akun demo |
| `revoke-others` dengan access token lama tanpa id sesi | Semua sesi tercatat dicabut, karena tidak ada "sesi ini" |
| `switch-role` | Hanya mencabut refresh token sesi pemanggil; access token lama dibiarkan habis sendiri (maks 15 menit) |
| Investasi `COMPLETED` | Saat semua panennya punya penawaran, stoknya 0, dan tidak ada pesanan yang masih berjalan |
