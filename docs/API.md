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
| `INTERNAL` | 500 | Gangguan server |

Semua uang adalah bilangan bulat rupiah dan dihitung server. Kolom uang yang dikirim klien diabaikan.

## Masuk dan token

```bash
LOGIN=$(curl -s $API/auth/login -H 'content-type: application/json' \
  -d '{"email":"demo@nandor.com","password":"password123"}')
echo "$LOGIN" | jq '.data.user'
PENANAM=$(echo "$LOGIN" | jq -r '.data.accessToken')
```

`accessToken` berlaku 15 menit dan dikirim sebagai `Authorization: Bearer <token>`. `refreshToken` berlaku 30 hari dan **sekali pakai**: tiap `POST /auth/refresh` mengembalikan pasangan baru. Bila refresh token lama dipakai lagi, seluruh sesi itu dicabut dan pengguna harus masuk ulang.

```bash
REFRESH=$(echo "$LOGIN" | jq -r '.data.refreshToken')
curl -s $API/auth/refresh -H 'content-type: application/json' \
  -d "{\"refreshToken\":\"$REFRESH\"}" | jq '.data | keys'
```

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
| Investasi `COMPLETED` | Saat semua panennya punya penawaran, stoknya 0, dan tidak ada pesanan yang masih berjalan |
