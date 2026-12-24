// Shared by the browser tests. Not named *.test.* and not under test/, so that
// `node --test` (npm test) does not pick anything here up.
import { chromium } from 'playwright';

/** Run `fn(page)` in a fresh Chromium page, failing on any uncaught page error. */
export async function withPage(fn) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const result = await fn(page);
    if (errors.length) throw new Error('Errors in the page: ' + errors.join('; '));
    return result;
  } finally {
    await browser.close();
  }
}

const bytes = (base64) => new Uint8Array(Buffer.from(base64, 'base64'));

/** Draw an SVG document to a width x height canvas; returns its RGBA bytes. */
export async function drawSvg(page, svg, width, height) {
  return bytes(await page.evaluate(async ({ svg, width, height }) => {
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    const ctx = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);
    return new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer).toBase64();
  }, { svg, width, height }));
}

/** Stroke path data on a canvas, with round joins; returns its RGBA bytes. */
export async function drawStroke(page, d, lineWidth, width, height) {
  return bytes(await page.evaluate(({ d, lineWidth, width, height }) => {
    const ctx = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
    Object.assign(ctx, { lineWidth, lineJoin: 'round' });
    ctx.stroke(new Path2D(d));
    return new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer).toBase64();
  }, { d, lineWidth, width, height }));
}
