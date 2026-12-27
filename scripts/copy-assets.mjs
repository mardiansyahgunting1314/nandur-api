// Menyalin berkas JSON data contoh ke dist/ setelah kompilasi.
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('dist/seed', { recursive: true });
for (const f of ['species.json', 'care-items.json']) cpSync(`src/seed/${f}`, `dist/seed/${f}`);
