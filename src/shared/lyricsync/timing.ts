export interface TimedLine { t: number; end: number; text: string; words: Array<[number, string]> }

export const MAX_SYNC_SECONDS = 15 * 60;
export interface SyncSegment { start: number; duration: number }

export function readSyncSegment(value: unknown): SyncSegment {
  if (value === undefined) return { start: 0, duration: MAX_SYNC_SECONDS };
  if (!value || typeof value !== 'object') throw new Error('Invalid audio segment');
  const { start, duration } = value as Partial<SyncSegment>;
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start >= 86400 ||
      typeof duration !== 'number' || !Number.isFinite(duration) || duration < 5 || duration > MAX_SYNC_SECONDS) {
    throw new Error('Choose a segment between 5 seconds and 15 minutes');
  }
  return { start: Math.round(start * 100) / 100, duration: Math.round(duration * 100) / 100 };
}

/** Move line onsets while preserving order and keeping word times inside the line. */
export function retimeLines<T extends TimedLine>(lines: T[], raw: unknown, duration: number): T[] {
  if (raw === undefined) return lines;
  if (!Array.isArray(raw) || raw.length !== lines.length) throw new Error('Invalid line timings');
  if (!raw.every((time, i) => typeof time === 'number' && Number.isFinite(time) && time >= 0 &&
      time <= duration && (i === 0 || time >= raw[i - 1]))) throw new Error('Line timings must be in order and within the track');
  return lines.map((line, i) => {
    const t = raw[i];
    if (t === line.t && (raw[i + 1] === undefined || raw[i + 1] >= line.end)) return line;
    const delta = t - line.t;
    const end = Math.max(t, Math.min(duration, raw[i + 1] ?? duration, line.end + delta));
    return { ...line, t, end, words: line.words.map(([time, word]) => [Math.max(t, Math.min(end, time + delta)), word]) };
  });
}
