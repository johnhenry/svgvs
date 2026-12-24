// What the pieces look like, drawn by a real browser: which pixels each piece
// paints, with and without overlap, and that `cut` does not change them. test/ checks the text of the pieces only.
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

// `cut` rewrites a <circle> as a path and may trim it, which can change how a
// curved outline is antialiased, but nothing else.
const HOLES = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <path fill="#1d3557" fill-rule="evenodd" d="M20 20H380V280H20ZM60 60H340V240H60Z"/>
  <path fill="#e63946" d="M80 80H320V220H80ZM120 110V190H280V110Z"/>
  <path fill="#2a9d8f" fill-rule="evenodd" d="M200 70L250 230L110 130H290L150 230Z"/></svg>`;

const CHANNELS = [0, 1, 2, 3];
const difference = (p, q, i) => Math.max(...CHANNELS.map((k) => Math.abs(p[4 * i + k] - q[4 * i + k])));

/** How much the pixels around (and including) pixel i differ from each other: large on an outline, small elsewhere. */
function contrast(rgba, i) {
  const x = i % W, y = Math.floor(i / W);
  const around = [];
  for (let v = Math.max(0, y - 1); v <= Math.min(H - 1, y + 1); v++) {
    for (let u = Math.max(0, x - 1); u <= Math.min(W - 1, x + 1); u++) around.push(v * W + u);
  }
  return Math.max(...CHANNELS.map((k) => {
    const values = around.map((j) => rgba[4 * j + k]);
    return Math.max(...values) - Math.min(...values);
  }));
}

for (const [name, cut] of Object.entries(SLOPED)) {
  for (const options of [{}, { overlap: 8 }]) {
    test(`${name}: "cut" looks the same, with ${JSON.stringify(options)}`, () => withPage(async (page) => {
      for (const [what, svg] of Object.entries({ fixture: FIXTURE, holes: HOLES })) {
        const plain = splitSvg(svg, cut, options).pieces;
        const trimmed = splitSvg(svg, cut, { ...options, cut: true }).pieces;
        for (const [i, piece] of trimmed.entries()) {
          assert.ok(piece.trimmed >= 3, `${what} ${piece.key}: ${piece.trimmed} trimmed`);
          const before = await drawSvg(page, plain[i].svg, W, H);
          const after = await drawSvg(page, piece.svg, W, H);
          let changed = 0;
          noPixel(`of ${what} ${piece.key} changed by more than an outline's antialiasing`, (k) => {
            const d = difference(before, after, k);
            if (d <= 2) return false;
            changed++;
            return d > contrast(before, k);
          });
          assert.ok(changed < 0.005 * W * H, `${what} ${piece.key}: ${changed} pixels changed`);
        }
      }
    }));
  }
}
