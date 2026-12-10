// Pure size-limit policy for the offline cache (no electron: unit-tested).

export interface CacheEntry {
  trackId: string;
  cachedAt: string;
  fileSize: number;
  pinned?: boolean;
}

/**
 * Split entries into the ones to keep and the ones to delete so the total
 * fits in maxBytes. Oldest cachedAt goes first; unparsable dates count as
 * oldest. Kept entries stay in oldest-first order.
 */
export function planEviction<T extends CacheEntry>(entries: readonly T[], maxBytes: number): { keep: T[]; evict: T[] } {
  const time = (e: T) => { const t = Date.parse(e.cachedAt); return Number.isFinite(t) ? t : 0; };
  const ordered = [...entries].sort((a, b) => time(a) - time(b));
  const keep: T[] = [];
  const evict: T[] = [];
  let total = ordered.reduce((sum, e) => sum + (e.fileSize > 0 ? e.fileSize : 0), 0);
  for (const entry of ordered) {
    if (total <= maxBytes || entry.pinned) keep.push(entry);
    else {
      evict.push(entry);
      total -= entry.fileSize > 0 ? entry.fileSize : 0;
    }
  }
  return { keep, evict };
}
