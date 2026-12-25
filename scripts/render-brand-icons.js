// Renders every site, app, connector and listing icon and the social image from core/brand-mark.js.
// Run `npm run brand:render` after changing the mark; the files are committed.
import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { brandIcon, brandMark, brandMonochrome } from '../core/brand-mark.js';
import { brandPalette } from '../core/brand-theme.js';

const output = 'dashboard/icons';
const rounded = brandIcon({ padding: 3, radius: 6 });
// iOS and Android apply their own corner shape; the mark stays inside the maskable safe zone.
const square = brandIcon({ padding: 5, radius: 0 });
writeFileSync(`${output}/favicon.svg`, `${rounded}\n`);

const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true, headless: true });
/** @param {string} html @param {number} width @param {number} height @param {boolean} [opaque] */
async function render(html, width, height, opaque = false) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(`<style>*{margin:0}svg{display:block}</style>${html}`);
  await page.evaluate('document.fonts.ready.then(() => null)');
  const png = await page.screenshot({ omitBackground: !opaque });
  await page.close();
  return png;
}
/** @param {string} svg @param {number} size @param {boolean} [opaque] No alpha channel. */
function icon(svg, size, opaque) {
  return render(svg.replace('<svg ', `<svg width="${size}" height="${size}" `), size, size, opaque);
}
/** An .ico holding PNG images. @param {{size:number,png:Buffer}[]} images */
function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

/** @param {string} file */
const font = (file) => `data:font/ttf;base64,${readFileSync(`dashboard/${file}`, 'base64')}`;
const social = `<style>@font-face{font-family:Geist;src:url(${font('geist-semibold.ttf')});font-weight:600}@font-face{font-family:Geist;src:url(${font('geist-regular.ttf')});font-weight:400}
body{width:1200px;height:630px;background:${brandPalette.background} radial-gradient(circle,#ffffff14 1px,transparent 1.4px) 0 0/14px 14px;font-family:Geist;color:#fafafa;display:flex;flex-direction:column;justify-content:center;padding:0 96px;box-sizing:border-box}
div{display:flex;align-items:center;gap:36px;font-size:112px;font-weight:600;letter-spacing:-.03em}p{margin-top:36px;font-size:40px;color:${brandPalette.muted}}</style><div>${brandMark(150)}myself.md</div><p>Your data. In your context.</p>`;

const [small, medium, large, touch, android, store, card] = await Promise.all([
  icon(rounded, 16),
  icon(rounded, 32),
  icon(rounded, 48),
  icon(square, 180),
  icon(square, 192),
  icon(square, 512),
  render(social, 1200, 630),
]);
writeFileSync(
  `${output}/favicon.ico`,
  ico([
    { size: 16, png: small },
    { size: 32, png: medium },
    { size: 48, png: large },
  ]),
);
writeFileSync(`${output}/apple-touch-icon.png`, touch);
writeFileSync(`${output}/icon-192.png`, android);
writeFileSync(`${output}/icon-512.png`, store);
writeFileSync(`${output}/social-card.png`, card);
// Published icon address used by the MCP server metadata and directory listings.
writeFileSync('dashboard/favicon.png', await icon(rounded, 256));

// Phone and watch app icons (app.json, plugins/with-watch.cjs). The stores reject an icon with an
// alpha channel, so the 1024 px master is written opaque. Android crops adaptive layers to a circle
// 66/108 of their width; the extra padding keeps the strands inside it.
const layer = brandIcon({ padding: 13, radius: 0, background: 'none' });
const [master, web, foreground, monochrome, listing, listing400, listing256] = await Promise.all([
  icon(square, 1024, true),
  icon(square, 64, true),
  icon(layer, 1024),
  icon(brandMonochrome({ padding: 13 }), 1024),
  icon(square, 1024),
  icon(square, 400),
  icon(square, 256),
]);
writeFileSync('assets/myself-icon.png', master);
writeFileSync('assets/myself-favicon.png', web);
writeFileSync('assets/myself-foreground.png', foreground);
writeFileSync('assets/myself-monochrome.png', monochrome);
// Connector and plugin packages, at the sizes already submitted to each directory.
for (const file of [
  'distribution/claude/icon.png',
  'distribution/claude-plugin/myself-md/icon.png',
  'distribution/cline/myself-md/icon.png',
  'distribution/gemini/myself-md/icon.png',
  'distribution/openai/myself-md/assets/icon.png',
  'launch-video/public/icon.png',
  'launch-video/public/product-hunt/icon.png',
])
  writeFileSync(file, listing);
writeFileSync('distribution/cline/myself-md/logo.png', listing400);
writeFileSync('distribution/cursor/myself-md/assets/icon.png', listing256);
await browser.close();
