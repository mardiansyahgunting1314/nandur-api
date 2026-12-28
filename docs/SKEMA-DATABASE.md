# Skema Basis Data

Postgres (atau PGlite saat pengembangan). Sumber kebenaran: `src/db/schema.ts`; migrasi SQL ada di `drizzle/`. Nama kolom memakai `snake_case`. Semua uang `bigint` rupiah bulat. Enum disimpan sebagai `text` dan dijaga oleh validasi server.

```mermaid
erDiagram
  users ||--o{ sessions : "perangkat yang masuk"
  sessions ||--o{ refresh_tokens : "rangkaian token"
  users ||--o{ password_reset_codes : "minta atur ulang sandi"
  users ||--o{ uploads : "mengunggah"
  users ||--o{ lands : "memiliki"
  users ||--o{ packages : "mengerjakan (petani)"
  users ||--o{ investments : "menanam (penanam)"
  users ||--o{ reports : "melapor (petani)"
  users ||--o{ tasks : "ditugasi (petani)"
  users ||--o{ harvests : "memanen (petani)"
  users ||--o{ demands : "meminta (pembeli)"
  users ||--o{ orders : "membeli / menjual"
  users ||--o{ notifications : "menerima"
  species ||--o{ packages : "ditanam"
  lands ||--o{ packages : "lokasi"
  packages ||--o{ investments : "dipesan"
  packages ||--o{ harvests : "dipanen"
  investments ||--o{ trees : "terdiri dari"
  investments ||--o{ reports : "dilaporkan"
  investments ||--o{ tasks : "tugas"
  investments ||--o{ ledger_entries : "catatan dana"
  investments ||--o{ harvest_investments : "ikut panen"
  harvests ||--o{ harvest_investments : "peserta"
  trees ||--o{ reports : "per pohon (opsional)"
  harvests ||--o| listings : "dijual"
  listings ||--o{ orders : "dipesan"
  orders ||--o{ ledger_entries : "bagi hasil"

  users {
    uuid id PK
    text email UK
    text name
    text phone
    text role "INVESTOR FARMER BUYER ADMIN"
    text password_hash "scrypt"
    text verification_status
    text id_number_enc "AES-256-GCM"
    text id_number_last4
    text bank_name
    text bank_account_enc "AES-256-GCM"
    text bank_account_last4
    text bank_holder
    uuid ktp_upload_id
    boolean is_demo "hanya diisi seed"
    text address
    uuid avatar_upload_id "gambar PUBLIC milik sendiri"
    boolean notify_reports "bawaan true"
    boolean notify_funds "bawaan true"
    boolean notify_market "bawaan true"
    timestamptz created_at
  }
  sessions {
    uuid id PK "sama dengan family_id"
    uuid user_id FK
    text device "ringkasan User-Agent; IP tidak disimpan"
    timestamptz created_at
    timestamptz last_used_at
    timestamptz expires_at
    timestamptz revoked_at "dicabut: akses langsung ditolak"
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
    uuid family_id "id sesi (sessions.id)"
    text token_hash UK "sha256"
    timestamptz expires_at
    timestamptz used_at
    timestamptz revoked_at
  }
  password_reset_codes {
    uuid id PK
    uuid user_id FK
    text code_hash "HMAC-SHA256, bukan kode asli"
    timestamptz expires_at "15 menit"
    integer attempts "maks 5, dinaikkan atomik"
    timestamptz used_at "terpakai atau dibatalkan"
    timestamptz created_at
  }
  uploads {
    uuid id PK
    uuid owner_id FK
    text visibility "PUBLIC PRIVATE"
    text mime "dari isi berkas"
    integer size
    text storage_key
  }
  species {
    uuid id PK
    text slug UK
    text name
    text category "KAYU MULTIGUNA"
    jsonb elevation_zones
    jsonb product_types
    jsonb spacing_options
    uuid image_upload_id
  }
  care_items {
    uuid id PK
    text category
    text name
    jsonb species_slugs
  }
  lands {
    uuid id PK
    uuid owner_id FK
    text purpose "PARTNER OWN_SERVICE"
    text status "DRAFT SUBMITTED VERIFIED REJECTED"
    text province
    text regency
    float8 area_ha
    integer elevation_m
    text zone "dihitung server"
    float8 lat
    float8 lng
    jsonb photo_ids
    jsonb documents "privat"
    text rejection_reason
  }
  packages {
    uuid id PK
    uuid species_id FK
    uuid land_id FK
    uuid farmer_id FK
    uuid reserved_for_user_id FK "paket khusus"
    text status "DRAFT OPEN FULL CLOSED"
    bigint price_per_tree
    integer total_slots
    integer available_slots "CHECK 0..total"
    integer share_investor_pct
    integer share_farmer_pct
    integer share_platform_pct
  }
  investments {
    uuid id PK
    text code UK "NDR-XXXXXX"
    uuid investor_id FK
    uuid package_id FK
    integer tree_count
    text status
    bigint unit_price
    bigint subtotal
    bigint management_fee
    bigint total "CHECK subtotal + fee"
    bigint escrow_balance "CHECK >= 0"
    integer share_investor_pct "dikunci saat pesan"
    timestamptz paid_at
    timestamptz planted_at
  }
  trees {
    uuid id PK
    text code UK "NDR-XXXXXX-001"
    uuid investment_id FK
    integer seq
    text status "PLANNED ALIVE SICK DEAD HARVESTED"
    float8 lat
    float8 lng
    float8 latest_height_cm
    float8 latest_diameter_cm
    uuid latest_photo_upload_id
  }
  reports {
    uuid id PK
    uuid client_id UK "idempoten dari perangkat"
    uuid investment_id FK
    uuid tree_id FK
    uuid farmer_id FK
    text activity
    text status "SUBMITTED APPROVED NEEDS_REVISION"
    timestamptz occurred_at
    jsonb photo_ids
    text review_note
  }
  tasks {
    uuid id PK
    uuid investment_id FK
    uuid farmer_id FK
    text activity
    text status "TODO DONE"
    timestamptz due_date
  }
  harvests {
    uuid id PK
    uuid package_id FK
    uuid farmer_id FK
    text product_type
    integer quantity
    text unit
  }
  harvest_investments {
    uuid harvest_id PK
    uuid investment_id PK
  }
  listings {
    uuid id PK
    uuid harvest_id FK "UK: satu panen satu penawaran"
    uuid seller_id FK
    integer quantity
    integer available_quantity "CHECK 0..quantity"
    bigint price_per_unit
    text status "OPEN SOLD CLOSED"
  }
  demands {
    uuid id PK
    uuid buyer_id FK
    text type "ONE_TIME REGULAR"
    text status "OPEN MATCHED CLOSED"
    bigint target_price
  }
  orders {
    uuid id PK
    uuid listing_id FK
    uuid buyer_id FK
    uuid seller_id FK
    integer quantity
    bigint total
    text status
  }
  ledger_entries {
    uuid id PK
    text type
    bigint amount "CHECK >= 0"
    uuid investment_id FK
    uuid order_id FK
    uuid user_id FK
    text milestone
    text idempotency_key UK
    text note
  }
  notifications {
    uuid id PK
    uuid user_id FK
    text title
    text link
    timestamptz read_at
  }
```

## Cara membaca buku dana (`ledger_entries`)

`amount` selalu positif; arah uang ditentukan `type`.

| Jenis | Arti | Kunci unik (`idempotency_key`) |
|---|---|---|
| `DEPOSIT` | Penanam menyetor `total` ke dana titipan | `deposit:<investasi>` |
| `MANAGEMENT_FEE` | Biaya pengelolaan 7,5% keluar dari titipan ke NANDUR | `fee:<investasi>` |
| `RELEASE_TO_FARMER` | Pencairan bertahap ke petani | `release:<investasi>:<tahap>` |
| `REFUND` | Pengembalian ke penanam (belum ada endpoint) | - |
| `SALE_COMMISSION` | Komisi 5% dari penjualan kotor | `sale:<pesanan>:commission` |
| `PAYOUT_INVESTOR` | Bagian tiap penanam | `sale:<pesanan>:investor:<investasi>` |
| `PAYOUT_FARMER` | Bagian petani | `sale:<pesanan>:farmer` |
| `PAYOUT_PLATFORM` | Bagian NANDUR + sisa pembulatan | `sale:<pesanan>:platform` |

Dua persamaan yang selalu benar dan diuji di `test/`:

- `investments.escrow_balance = DEPOSIT - MANAGEMENT_FEE - RELEASE_TO_FARMER - REFUND` untuk investasi itu.
- Jumlah `SALE_COMMISSION + PAYOUT_*` sebuah pesanan `= orders.total`.

## Penjaga di tingkat basis data

- `packages.available_slots` dan `listings.available_quantity` tidak bisa negatif (`CHECK`), sehingga jual berlebih mustahil walau ada kesalahan di kode.
- `ledger_entries.idempotency_key`, `reports.client_id`, `listings.harvest_id`, `investments.code`, `trees.code`, dan `users.email` unik.
- `investments.total = subtotal + management_fee` dan `escrow_balance >= 0` (`CHECK`).

## Kode atur ulang kata sandi (`password_reset_codes`)

Ditambahkan oleh migrasi `0001_password_reset.sql` (hanya menambah tabel; data lama tidak disentuh).

- Yang disimpan adalah HMAC-SHA256 dari kode dengan kunci server dan id pengguna, bukan kodenya.
- Kode baru menandai semua kode lama pengguna itu sebagai terpakai (`used_at`), jadi paling banyak satu kode aktif.
- Tiap percobaan menaikkan `attempts` dengan satu `UPDATE ... WHERE attempts < 5` sebelum kode dibandingkan, sehingga tebakan bersamaan tidak bisa melewati batas.
- Baris yang kedaluwarsa lebih dari sehari dihapus saat ada permintaan kode baru.

## Sesi masuk (`sessions`) dan profil

Ditambahkan oleh migrasi `0002_profile_sessions.sql`: tabel `sessions`, lima kolom baru di `users` (semuanya boleh kosong atau punya nilai bawaan), dan satu pengisian data.

- Satu sesi = satu rangkaian refresh token; `sessions.id` sama dengan `refresh_tokens.family_id`. Access token membawa id ini (`sid`), dan tiap permintaan memeriksa `revoked_at`.
- Migrasi mengisi satu baris `sessions` untuk tiap rangkaian token yang sudah ada (perangkat "Perangkat tidak dikenal"), sehingga pengguna yang sedang masuk tidak terlempar. Rangkaian tanpa token aktif ditandai dicabut.
- Mencabut sesi juga mencabut semua refresh token rangkaiannya, dalam satu fungsi (`src/services/sessions.ts`).
- Preferensi notifikasi disimpan sebagai tiga kolom boolean di `users`; `notify()` memeriksanya sebelum menulis ke `notifications`.

## Mengubah skema

1. Ubah `src/db/schema.ts`.
2. `npm run db:generate` untuk membuat berkas migrasi baru di `drizzle/`.
3. Commit berkas migrasinya. Migrasi dijalankan otomatis saat server atau tes membuka basis data.
