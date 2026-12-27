import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    pool: 'forks',
    // Berkas uji berjalan paralel, tiap berkas memakai basis data PGlite dalam memori sendiri.
    // Dibatasi agar mesin tidak kewalahan.
    maxWorkers: 3,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
