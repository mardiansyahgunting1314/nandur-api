import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Penyimpanan berkas unggahan. Kunci selalu dibuat server (UUID), tidak pernah dari nama berkas klien. */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

export function diskStorage(dir: string): Storage {
  const safe = (key: string) => {
    if (!/^[a-f0-9-]{36}$/.test(key)) throw new Error('Kunci berkas tidak sah');
    return path.join(dir, key);
  };
  return {
    async put(key, data) {
      await mkdir(dir, { recursive: true });
      await writeFile(safe(key), data, { mode: 0o600 });
    },
    async get(key) {
      try {
        return await readFile(safe(key));
      } catch {
        return null;
      }
    },
  };
}

export function memoryStorage(): Storage {
  const files = new Map<string, Buffer>();
  return {
    async put(key, data) {
      files.set(key, data);
    },
    async get(key) {
      return files.get(key) ?? null;
    },
  };
}
