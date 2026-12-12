const path = require('path');
const fs = require('fs');

const SVG_INPUT = path.join(__dirname, '..', 'icons', 'sixteencloud_logo_light.svg');
const SVG_WINTER = path.join(__dirname, '..', 'icons', 'sixteencloud_logo_light_winter.svg');
const SVG_DARK = path.join(__dirname, '..', 'icons', 'sixteencloud_logo_dark.svg');
const ICONS_DIR = path.join(__dirname, '..', 'assets', 'icons');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const WINTER_DIR = path.join(ASSETS_DIR, 'winter-icons');

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024];
// Extra sizes keep the tray and title-bar icons crisp at fractional scaling.
const ICO_SIZES = SIZES.filter(size => size <= 256);

function requiredFiles() {
  const iconFiles = SIZES.map(size => path.join(ICONS_DIR, `icon-${size}.png`));
  return [
    ...iconFiles,
    path.join(ICONS_DIR, 'icon.png'),
    path.join(ICONS_DIR, 'icon.ico'),
    path.join(WINTER_DIR, 'icon.png'),
    path.join(WINTER_DIR, 'icon.ico'),
    path.join(ASSETS_DIR, 'installer-header.bmp'),
  ];
}

function hasPrebuiltIcons() {
  return requiredFiles().every(file => fs.existsSync(file));
}

function prepareLogo(file) {
  const logo = fs.readFileSync(file, 'utf8');
  // Underlay the white silhouette with a thin dark edge for light taskbars.
  const visiblePaths = logo.replace(/<mask\b[\s\S]*?<\/mask>/g, '');
  const whitePaths = [...visiblePaths.matchAll(/<path\b[^>]+fill="white"\/>/g)].map(([p]) => p).join('');
  const outline = `<g stroke="#25262a" stroke-width="32" stroke-linejoin="round">${whitePaths}</g>`;
  return Buffer.from(logo.replace('viewBox="0 0 800 800"', 'viewBox="-18 -18 836 836"')
    .replace(/<g clip-path="url\(#[^)]+\)">/, group => outline + group));
}

async function main() {
  if (!fs.existsSync(ICONS_DIR)) {
    fs.mkdirSync(ICONS_DIR, { recursive: true });
  }

  let sharp;
  try {
    sharp = require('sharp');
  } catch (err) {
    if (hasPrebuiltIcons()) {
      console.warn('[generate-icons] sharp is unavailable on this runtime. Using existing prebuilt icons.');
      return;
    }
    throw new Error(`sharp is unavailable and required icon assets are missing: ${err.message}`);
  }

  const render = (svg, size) => sharp(svg)
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png();
  const svgBuffer = prepareLogo(SVG_INPUT);

  // Generate PNGs
  for (const size of SIZES) {
    const outPath = path.join(ICONS_DIR, `icon-${size}.png`);
    await render(svgBuffer, size).toFile(outPath);
    console.log(`Generated ${outPath}`);
  }

  // Copy 256px as icon.png (used at runtime)
  fs.copyFileSync(
    path.join(ICONS_DIR, 'icon-256.png'),
    path.join(ICONS_DIR, 'icon.png')
  );
  console.log('Copied icon.png');

  // Generate NSIS installer header BMP (150x57) from dark logo
  try {
    const darkSvg = fs.readFileSync(SVG_DARK);
    const headerPath = path.join(ASSETS_DIR, 'installer-header.bmp');
    const W = 150, H = 57;
    const { data } = await sharp(darkSvg)
      .resize(W, H, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .raw()
      .toBuffer({ resolveWithObject: true });

    // Build BMP file manually (24-bit, bottom-up)
    const rowSize = Math.ceil(W * 3 / 4) * 4; // rows padded to 4-byte boundary
    const pixelDataSize = rowSize * H;
    const fileSize = 54 + pixelDataSize;
    const bmp = Buffer.alloc(fileSize);

    // BMP Header (14 bytes)
    bmp.write('BM', 0);
    bmp.writeUInt32LE(fileSize, 2);
    bmp.writeUInt32LE(54, 10); // pixel data offset

    // DIB Header (40 bytes)
    bmp.writeUInt32LE(40, 14); // header size
    bmp.writeInt32LE(W, 18);
    bmp.writeInt32LE(H, 22);
    bmp.writeUInt16LE(1, 26); // planes
    bmp.writeUInt16LE(24, 28); // bits per pixel
    bmp.writeUInt32LE(pixelDataSize, 34);

    // Pixel data (bottom-up, BGR)
    for (let y = 0; y < H; y++) {
      const srcRow = (H - 1 - y) * W * 3; // flip vertically
      const dstRow = 54 + y * rowSize;
      for (let x = 0; x < W; x++) {
        const si = srcRow + x * 3;
        const di = dstRow + x * 3;
        bmp[di] = data[si + 2];     // B
        bmp[di + 1] = data[si + 1]; // G
        bmp[di + 2] = data[si];     // R
      }
    }

    fs.writeFileSync(headerPath, bmp);
    console.log(`Generated ${headerPath}`);
  } catch (err) {
    console.error('Failed to generate installer header BMP:', err.message);
  }

  // Generate ICO from multiple sizes using png-to-ico
  try {
    const pngToIco = require('png-to-ico');
    const pngBuffers = ICO_SIZES.map(s =>
      fs.readFileSync(path.join(ICONS_DIR, `icon-${s}.png`))
    );
    const icoBuffer = await pngToIco(pngBuffers);
    const icoPath = path.join(ICONS_DIR, 'icon.ico');
    fs.writeFileSync(icoPath, icoBuffer);
    console.log(`Generated ${icoPath}`);

    // The installed icons live in ICONS_DIR. The running app selects the
    // seasonal assets separately, so shortcuts keep using the normal icon.
    fs.mkdirSync(WINTER_DIR, { recursive: true });
    const winterSvg = prepareLogo(SVG_WINTER);
    const winterPNGs = await Promise.all(ICO_SIZES.map(size => render(winterSvg, size).toBuffer()));
    fs.writeFileSync(path.join(WINTER_DIR, 'icon.png'), winterPNGs.at(-1));
    fs.writeFileSync(path.join(WINTER_DIR, 'icon.ico'), await pngToIco(winterPNGs));
    console.log(`Generated winter icons in ${WINTER_DIR}`);
  } catch (err) {
    console.error('Failed to generate ICO:', err.message);
    console.log('Install png-to-ico: npm install --save-dev png-to-ico');
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
