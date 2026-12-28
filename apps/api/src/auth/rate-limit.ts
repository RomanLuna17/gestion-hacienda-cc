// Limitador local de ventana fija: acotado en memoria, reloj inyectable.
// El proceso es único y loopback en 03B. No confiar en X-Forwarded-For.
export function createRateLimiter(
  limit: number,
  windowMs: number,
  maxKeys = 4096,
  clock: () => number = Date.now,
) {
  const entries = new Map<string, { count: number; expires: number }>();
  return {
    allow(key: string): boolean {
      const now = clock();
      const existing = entries.get(key);
      if (existing && existing.expires > now) {
        if (existing.count >= limit) return false;
        existing.count++;
        return true;
      }
      if (entries.size >= maxKeys) {
        for (const [item, value] of entries)
          if (value.expires <= now) entries.delete(item);
        if (entries.size >= maxKeys && !entries.has(key)) return false;
      }
      entries.set(key, { count: 1, expires: now + windowMs });
      return true;
    },
  };
}
