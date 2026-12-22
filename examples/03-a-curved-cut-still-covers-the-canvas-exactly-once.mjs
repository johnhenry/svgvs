// A curved cut, even one that crosses itself, divides the canvas into pieces
// that cover every point exactly once. The cut is extended straight from both
// ends, so it does not need to reach the edges of the picture.
import assert from 'node:assert/strict';
import { splitSvg } from '../src/index.js';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="plum"/></svg>';

// A wave through five points, drawn as real cubic Béziers in the clip path.
const wave = splitSvg(svg, { points: [[0, 150], [100, 60], [200, 150], [300, 240], [400, 150]] });
assert.equal(wave.pieces.length, 2);
assert.match(wave.a, /clip-rule="evenodd" d="M[^"]*C/);
// The wave is symmetric, so each side gets half the canvas (found by sampling).
assert.ok(Math.abs(wave.pieces[0].area - 0.5) < 0.01);

// A short cut in the middle of the picture still splits all of it.
const short = splitSvg(svg, { points: [[150, 100], [200, 150], [250, 100]] });
assert.equal(short.pieces.length, 2);

// A cut that loops over itself: the areas of the pieces still sum to the whole.
const loop = splitSvg(svg, { points: [[0, 150], [300, 60], [300, 240], [120, 30], [400, 180]] });
const total = loop.pieces.reduce((sum, p) => sum + p.area, 0);
assert.ok(Math.abs(total - 1) < 1e-9);

// The same points joined by straight segments instead of a curve.
const zigzag = splitSvg(svg, { points: [[0, 150], [100, 60], [200, 150], [300, 240], [400, 150]], smooth: false });
assert.doesNotMatch(zigzag.a, /d="[^"]*C/);

console.log('03 ok: curved, short and self-crossing cuts all cover the canvas exactly once');
