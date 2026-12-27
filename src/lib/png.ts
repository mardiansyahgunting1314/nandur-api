// Pembuat PNG kecil tanpa pustaka luar. Dipakai data contoh (gambar ilustrasi buatan, bukan foto asli) dan tes.
import { crc32, deflateSync } from 'node:zlib';

type Rgb = readonly [number, number, number];

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

export function encodePng(width: number, height: number, pixel: (x: number, y: number) => Rgb): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export type Scene = 'bibit' | 'pohon' | 'kebun' | 'buah' | 'kayu' | 'dokumen';

/** Ilustrasi sederhana dengan warna sistem desain NANDUR. `seed` memberi variasi kecil antar gambar. */
export function illustration(scene: Scene, seed = 0, width = 480, height = 360): Buffer {
  const sky: Rgb = [220, 235, 226]; // daun-100
  const soil: Rgb = [122, 75, 42]; // jati-600
  const leaf: Rgb = [47, 133, 96]; // daun-500
  const dark: Rgb = [29, 91, 67]; // daun-700
  const sun: Rgb = [227, 169, 43]; // kunyit-500
  const paper: Rgb = [243, 246, 242];
  const ink: Rgb = [85, 101, 92];
  const rnd = (n: number) => {
    const v = Math.sin((seed + 1) * 12.9898 + n * 78.233) * 43758.5453;
    return v - Math.floor(v);
  };
  const horizon = Math.round(height * 0.68);
  const inCircle = (x: number, y: number, cx: number, cy: number, r: number) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

  const tree = (x: number, y: number, cx: number, size: number): Rgb | null => {
    const trunkH = size * 1.1;
    if (Math.abs(x - cx) <= size * 0.07 && y <= horizon && y >= horizon - trunkH) return soil;
    if (inCircle(x, y, cx, horizon - trunkH - size * 0.25, size * 0.55)) return leaf;
    if (inCircle(x, y, cx - size * 0.35, horizon - trunkH + size * 0.05, size * 0.38)) return dark;
    if (inCircle(x, y, cx + size * 0.35, horizon - trunkH + size * 0.05, size * 0.38)) return dark;
    return null;
  };

  return encodePng(width, height, (x, y) => {
    if (scene === 'dokumen') {
      const mx = width * 0.2;
      const my = height * 0.1;
      if (x > mx && x < width - mx && y > my && y < height - my) {
        const line = Math.floor((y - my) / 18);
        if (line > 1 && line % 2 === 0 && (y - my) % 18 < 5 && x > mx + 24 && x < width - mx - 24 - rnd(line) * 90) return ink;
        return [255, 255, 255];
      }
      return paper;
    }
    if (scene === 'kayu') {
      // Tumpukan kayu bulat dengan lingkar tahun.
      const r = 46;
      const row = Math.floor((y - 40) / (r * 1.75));
      const cx0 = row % 2 === 0 ? r + 20 : r * 2 + 20;
      const col = Math.round((x - cx0) / (r * 2.05));
      const cx = cx0 + col * r * 2.05;
      const cy = 40 + r + row * r * 1.75;
      const d = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      if (row >= 0 && row < 4 && d <= r) return Math.floor(d / 7) % 2 === 0 ? [196, 148, 98] : [168, 118, 72];
      return [60, 42, 28];
    }
    if (y > horizon) {
      const furrow = Math.floor((y - horizon) / 9) % 2 === 0;
      return furrow ? soil : [108, 66, 36];
    }
    if (inCircle(x, y, width * (0.78 + rnd(1) * 0.1), height * 0.18, 30)) return sun;
    if (scene === 'bibit') {
      const cx = width / 2;
      if (Math.abs(x - cx) <= 3 && y >= horizon - 70) return dark;
      if (inCircle(x, y, cx - 22, horizon - 66, 20) || inCircle(x, y, cx + 22, horizon - 78, 20)) return leaf;
      return sky;
    }
    if (scene === 'kebun') {
      for (let i = 0; i < 6; i++) {
        const t = tree(x, y, 50 + i * 78 + rnd(i) * 14, 44 + rnd(i + 9) * 18);
        if (t) return t;
      }
      return sky;
    }
    const size = 95 + rnd(2) * 30;
    if (scene === 'buah') {
      const fruits: [number, number][] = [
        [width / 2 - 30, horizon - size * 1.3],
        [width / 2 + 34, horizon - size * 1.15],
        [width / 2 + 4, horizon - size * 1.55],
      ];
      for (const [fx, fy] of fruits) if (inCircle(x, y, fx, fy, 13)) return sun;
    }
    return tree(x, y, width / 2 + (rnd(3) - 0.5) * 60, size) ?? sky;
  });
}
