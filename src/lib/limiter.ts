/**
 * Pembatas sederhana di memori: paling banyak `max` kejadian per kunci dalam jendela `windowMs`.
 * Berlaku per proses server; untuk lebih dari satu proses perlu penyimpanan bersama (mis. Redis).
 */
export interface KeyedLimiter {
  /** Mencatat satu kejadian. `false` bila kunci itu sudah melewati batas. */
  hit(key: string): boolean;
}

export function keyedLimiter(max: number, windowMs: number): KeyedLimiter {
  const hits = new Map<string, number[]>();
  return {
    hit(key) {
      const now = Date.now();
      if (hits.size > 10_000) {
        for (const [k, times] of hits) if (times.every((t) => now - t >= windowMs)) hits.delete(k);
      }
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      return true;
    },
  };
}
