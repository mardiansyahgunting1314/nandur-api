// `npm run demo`: migrasi, isi data contoh bila kosong, lalu jalankan server dengan mode demo menyala.
import { fail, start } from './start.js';

if (process.env.NODE_ENV === 'production') fail(new Error('Mode demo tidak boleh dijalankan di produksi.'));
process.env.DEMO_MODE = 'true';
// Demo sering berganti akun dan diuji otomatis dari satu alamat; batas laju auth dilonggarkan kecuali diatur sendiri.
process.env.RATE_LIMIT_AUTH_MAX ??= '300';
start({ seedIfEmpty: true }).catch(fail);
