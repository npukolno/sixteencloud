// Built-in cover accent: the dominant hue of a small downscaled cover. Used
// when neither the desktop cover-accent script nor matugen is installed
// (Windows, macOS and most Linux setups), so the accent works everywhere.

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

const HUE_BINS = 12;

/**
 * Pixels are 4 bytes each, in `order` (Electron's nativeImage.toBitmap() is BGRA).
 * Colourful pixels are grouped by hue and the heaviest group wins, weighted by
 * saturation so a small vivid area beats a large dull one of another hue.
 * A cover without colour gives its average grey. Null when nothing is opaque.
 */
export function dominantAccent(pixels: Uint8Array, order: 'bgra' | 'rgba' = 'bgra'): string | null {
  const ri = order === 'bgra' ? 2 : 0;
  const bi = order === 'bgra' ? 0 : 2;
  const bins = Array.from({ length: HUE_BINS }, () => [0, 0, 0, 0]);
  const all = [0, 0, 0, 0];
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 40) continue;
    const r = pixels[i + ri], g = pixels[i + 1], b = pixels[i + bi];
    all[0] += r; all[1] += g; all[2] += b; all[3] += 1;
    const [h, s, l] = rgbToHsl(r, g, b);
    if (s < 0.16 || l < 0.14 || l > 0.92) continue;
    const bin = bins[Math.min(HUE_BINS - 1, Math.floor(h * HUE_BINS))];
    bin[0] += r * s; bin[1] += g * s; bin[2] += b * s; bin[3] += s;
  }
  let best = bins[0];
  for (const bin of bins) if (bin[3] > best[3]) best = bin;
  const pick = best[3] > 0 ? best : all[3] > 0 ? all : null;
  if (!pick) return null;
  const to = (v: number) => Math.round(v / pick[3]).toString(16).padStart(2, '0');
  return `#${to(pick[0])}${to(pick[1])}${to(pick[2])}`;
}
