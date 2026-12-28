# NANDUR: Konsep Produk

"Nandur" berarti *menanam* (Jawa). Platform ini menghubungkan orang yang punya modal, petani yang punya lahan dan keahlian, dan pembeli hasil panen.

Sumber: "Project Idea mas Heru", "Aplikasi Tanam Pohon Draft_02", "Proposal Bisnis Agritech Budidaya Pohon draft_02".


## Istilah peran
- **Cultivator Online**: pelaksana pekerjaan budidaya (peran `FARMER` di kode dan API). Tim dibentuk dengan standar kompetensi tertentu; bisa perorangan, Kelompok Tani, Gapoktan, koperasi, dan sebagainya.
- **Petani**: pemilik lahan. Petani bisa berperan juga sebagai Cultivator Online.
- Teks di layar memakai istilah ini. Di dokumen lama, "petani" sebagai pelaksana berarti Cultivator Online.

## Pengguna

| Peran | Kode | Kebutuhan utama | Perangkat |
|---|---|---|---|
| Penanam (investor / pemilik lahan) | `INVESTOR` | Menanam tanpa lahan atau tanpa waktu merawat, lalu memantau pohonnya | Web, mobile |
| Petani / Operator Lapang / Kultivator | `FARMER` | Modal, tugas yang jelas, panduan, lapor dari kebun | Mobile (sinyal lemah) |
| Pembeli panen | `BUYER` | Pasokan sekali atau rutin | Web, mobile |
| Manajemen NANDUR | `ADMIN` | Verifikasi, dana titipan, bagi hasil | Web |

## Tiga menu inti penanam: Tanam, Monitoring, Panen

```mermaid
flowchart TD
  A[Petani mendaftar] --> B[Ajukan lahan + dokumen]
  B --> C{Verifikasi admin}
  C -- Ditolak --> B
  C -- Lolos --> D[Admin terbitkan paket tanam]
  E[Penanam mendaftar] --> F[Pilih jenis pohon dan lokasi]
  D --> F
  F --> G[Atur jumlah, jarak tanam, pupuk, perawatan, panen]
  G --> H[Simulasi biaya dari server]
  H --> I[Setujui perjanjian, dana titipan]
  I --> J[Petani menanam, tiap pohon dapat ID dan GPS]
  J --> K[Laporan foto dan ukuran berkala]
  K --> L{Admin tinjau laporan}
  L -- Perlu perbaikan --> K
  L -- Disetujui --> M[Pencairan dana bertahap ke petani]
  M --> K
  K --> N[Panen]
  N --> O[Dijual di Pasar]
  P[Pembeli: beli atau ajukan permintaan] --> O
  O --> Q[Bagi hasil penanam, petani, NANDUR]
```

## Cakupan MVP
1. Registrasi per peran dan verifikasi petani + lahan.
2. Katalog jenis pohon (kayu, multiguna) dan panduan pemeliharaan (pupuk, suplemen, hama-penyakit-gulma, perawatan).
3. Paket tanam, kustomisasi, simulasi biaya, pemesanan.
4. Buku besar dana titipan. Pembayaran **disimulasikan**, belum ada uang nyata.
5. Pohon ber-ID dan berkoordinat, tugas, laporan petani (bisa dibuat offline), tinjauan admin.
6. Jasa budidaya untuk pemilik lahan: penanam mengajukan lahannya sendiri, admin membuat paket khusus untuknya.
7. Panen, pasar harga tetap, permintaan pembeli sekali/rutin, bagi hasil.

## Fase berikutnya
Lelang, kuesioner di aplikasi, rating petani, upah per aktivitas kultivator, paket CSR/korporasi, asuransi, notifikasi push, video, payment gateway, e-KYC, tanda tangan elektronik.

## Aturan bisnis
- Semua uang bilangan bulat rupiah. Harga selalu dihitung server.
- Biaya pengelolaan (operator) 7,5% di atas subtotal. Komisi penjualan 5% dari penjualan kotor.
- Bagi hasil ditetapkan per paket (contoh 50/40/10), dikunci saat pemesanan.
- Pencairan modal ke petani bertahap: tanam 40%, tumbuh 30%, menjelang panen 30%, dan hanya jika ada laporan yang disetujui.
- Bagian penanam dibagi proporsional jumlah pohon. Sisa pembulatan masuk ke NANDUR.
- Proyeksi hasil selalu berupa rentang dan disertai peringatan bahwa hasil tidak dijamin.

## Yang harus dibereskan sebelum menerima uang nyata
- **Izin**: menghimpun dana masyarakat dengan janji bagi hasil kemungkinan masuk wilayah pengawasan OJK. Perlu konsultasi hukum tentang bentuk usaha dan izinnya.
- **Dana titipan** harus dipegang bank atau penyelenggara berizin, bukan rekening perusahaan.
- **UU Pelindungan Data Pribadi**: KTP, rekening, dan dokumen lahan adalah data sensitif.
- **Angka agronomi dan harga** di data contoh harus diperiksa agronom.
