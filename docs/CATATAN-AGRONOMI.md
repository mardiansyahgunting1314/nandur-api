# Catatan Agronomi: yang masih harus diperiksa ahli

Isi katalog pohon (`src/seed/species.json`) dan panduan pemeliharaan (`src/seed/care-items.json`) disusun sebagai bahan demo. Angka-angkanya **belum diperiksa agronom** dan tidak boleh dipakai sebagai anjuran budidaya atau dasar janji hasil sebelum diperiksa.

## Perlu diperiksa agronom

- **Semua nilai `yieldPerTree`**: perkiraan tanpa sumber.
- **Sebagian besar `spacingOptions`** (pilihan jarak tanam).
- **Balsa**: ketinggian, pH, dan umur panen.
- **Eukaliptus**: pH dan daur tebang.
- **Umur panen pertama** durian, kelengkeng, alpukat, sawit, dan karet.
- **Kelengkeng**: batas atas ketinggian dan pH.
- **Kopi robusta**: ketinggian 200 sampai 1.000 m dpl ditetapkan pemilik produk; pustaka memberi batas yang berbeda-beda (umumnya sampai 800 m). pH, jarak tanam, dan umur berbuah dari petunjuk teknis dinas pertanian; hasil per pohon perkiraan.
- **Jati**: umur panen terendah 15 tahun.
- **Takaran** pupuk kandang, penjarangan, dan penyiangan.

## Perlu diperiksa terhadap aturan yang berlaku

- Status **pendaftaran di Kementerian Pertanian** dan **label tanaman sasaran** yang berlaku saat ini untuk: glifosat, metil metsulfuron, abamektin, mankozeb, tembaga hidroksida, dan fosfonat.
- **Parakuat, karbofuran, endosulfan, dan klorpirifos sengaja tidak dimasukkan.** Status hukum parakuat saat ini belum dipastikan.

## Angka lain di data contoh

- **Harga paket, proyeksi hasil per pohon, dan harga pasar** di data contoh (`src/seed/index.ts`) adalah karangan untuk demo, bukan hasil survei.
- **Zona ketinggian lahan** dihitung server: RENDAH di bawah 400 m, MENENGAH 400 sampai di bawah 700 m, TINGGI 700 m ke atas. Batas ini juga perlu disetujui agronom.
- Proyeksi selalu ditampilkan sebagai rentang dengan peringatan bahwa hasil tidak dijamin.
