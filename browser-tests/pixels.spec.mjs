// What the pieces look like, drawn by a real browser: which pixels each piece
// paints, with and without overlap. test/ checks the text of the pieces only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { splitSvg, describeCuts, getCanvas } from '../src/index.js';
import { withPage, drawSvg, drawStroke } from './helpers.mjs';

// Its first shape is an opaque rect over the whole canvas, so the alpha of a
// piece's pixel says how much of that pixel the piece covers.
const FIXTURE = fs.readFileSync(new URL('../test/fixtures/reduce.svg', import.meta.url), 'utf8');
const { width: W, height: H } = getCanvas(FIXTURE);

// On pixel boundaries, so nothing is antialiased.
const ALIGNED = {
  'a vertical cut': { x1: 200, y1: 0, x2: 200, y2: 300 },
  'two crossing cuts': [{ x1: 200, y1: 0, x2: 200, y2: 300 }, { x1: 400, y1: 150, x2: 0, y2: 150 }],
};
const SLOPED = {
  'a diagonal cut': { x1: 0, y1: 0, x2: 400, y2: 300 },
  'a curved cut': { points: [[150, 0], [260, 90], [120, 200], [230, 300]] },
  'a cut with sharp corners': { points: [[150, 0], [280, 90], [110, 130], [230, 300]], smooth: false },
};

/** The alpha of every pixel: one Uint8Array per piece. */
async function pieceAlphas(page, cuts, overlap) {
  const out = [];
  for (const p of splitSvg(FIXTURE, cuts, { overlap }).pieces) out.push(alphaOf(await drawSvg(page, p.svg, W, H)));
  return out;
}

const alphaOf = (rgba) => Uint8Array.from({ length: rgba.length / 4 }, (_, i) => rgba[i * 4 + 3]);

/** The alpha of a line `width` wide along the cut, drawn by the canvas: an independent idea of the band. */
async function alongCut(page, cut, width) {
  return alphaOf(await drawStroke(page, describeCuts(FIXTURE, cut)[0].d, width, W, H));
}

/** Fail with the number of pixels for which `isBad` holds, and where the first one is. */
function noPixel(what, isBad) {
  const bad = [];
  for (let i = 0; i < W * H; i++) if (isBad(i)) bad.push(i);
  assert.equal(bad.length, 0, `${bad.length} pixels ${what}, the first at ${bad[0] % W},${Math.floor(bad[0] / W)}`);
}

const opaqueIn = (alphas, i) => alphas.filter((a) => a[i] === 255).length;
const paintedIn = (alphas, i) => alphas.filter((a) => a[i] > 0).length;

for (const [name, cuts] of Object.entries(ALIGNED)) {
  test(`${name} on pixel boundaries paints every pixel in exactly one piece`, () => withPage(async (page) => {
    const alphas = await pieceAlphas(page, cuts, 0);
    noPixel('are not painted by exactly one piece', (i) => paintedIn(alphas, i) !== 1 || opaqueIn(alphas, i) !== 1);
  }));
}

for (const [name, cut] of Object.entries(SLOPED)) {
  test(`${name} without overlap puts no pixel in two pieces`, () => withPage(async (page) => {
    const alphas = await pieceAlphas(page, cut, 0);
    // The edge itself is antialiased, so a pixel on it is partly in both.
    const edge = await alongCut(page, cut, 4);
    noPixel('are fully painted by two pieces', (i) => opaqueIn(alphas, i) > 1);
    noPixel('away from the cut are not in exactly one piece', (i) => !edge[i] && (paintedIn(alphas, i) !== 1 || opaqueIn(alphas, i) !== 1));
  }));

  test(`${name} with overlap puts the whole band in both pieces, and nothing else`, () => withPage(async (page) => {
    const overlap = 8;
    const alphas = await pieceAlphas(page, cut, overlap);
    // 1.5 to 2 pixels of slack on each side of the band, for its antialiased edge.
    const inside = await alongCut(page, cut, 2 * overlap - 3);
    const around = await alongCut(page, cut, 2 * overlap + 4);
    assert.ok(inside.filter((a) => a === 255).length > 2 * overlap * H / 2, 'the band is not empty');
    noPixel('in the band are missing from a piece', (i) => inside[i] === 255 && opaqueIn(alphas, i) !== 2);
    noPixel('outside the band are not in exactly one piece', (i) => !around[i] && (paintedIn(alphas, i) !== 1 || opaqueIn(alphas, i) !== 1));
  }));
}
