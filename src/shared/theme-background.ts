// Custom background picture for the themes panel. Pure (no electron imports)
// so the tests can load it under plain node.

/** Largest picture accepted, checked before reading the file. */
export const BG_MAX_BYTES = 20 * 1024 * 1024;
/** Darkening over the picture, percent. */
export const BG_DIM_RANGE = { min: 0, max: 90, default: 45 } as const;
/** Blur of the picture, CSS pixels. */
export const BG_BLUR_RANGE = { min: 0, max: 40, default: 0 } as const;
export const BG_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'] as const;

export type BackgroundMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

/** Picture type from the file's leading bytes; null for anything else. */
export function sniffImageMime(buf: Uint8Array): BackgroundMime | null {
  const at = (offset: number, bytes: number[]) => bytes.every((b, i) => buf[offset + i] === b);
  if (buf.length >= 3 && at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (buf.length >= 8 && at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (buf.length >= 6 && (at(0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || at(0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))) return 'image/gif';
  if (buf.length >= 12 && at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

export const isBackgroundDim = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= BG_DIM_RANGE.min && v <= BG_DIM_RANGE.max;
export const isBackgroundBlur = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= BG_BLUR_RANGE.min && v <= BG_BLUR_RANGE.max;
