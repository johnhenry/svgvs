// Several cuts: every non-empty combination of sides is one piece, named by
// one letter per cut. Combinations that cover nothing are left out.
import assert from 'node:assert/strict';
import { splitSvg } from '../src/index.js';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="teal"/></svg>';

const crossing = splitSvg(svg, [
  { x1: 200, y1: 0, x2: 200, y2: 300 },   // vertical: a = left
  { x1: 400, y1: 150, x2: 0, y2: 150 },   // horizontal, right to left: a = top
], { crop: true });

assert.deepEqual(crossing.pieces.map((p) => p.key), ['aa', 'ab', 'ba', 'bb']);
// With only straight cuts the bounds are exact, so crop gives exact quarters.
assert.deepEqual(crossing.pieces.map((p) => p.bounds), [
  { x: 0, y: 0, width: 200, height: 150 },     // aa: left, top
  { x: 0, y: 150, width: 200, height: 150 },   // ab: left, bottom
  { x: 200, y: 0, width: 200, height: 150 },   // ba: right, top
  { x: 200, y: 150, width: 200, height: 150 }, // bb: right, bottom
]);
assert.ok(crossing.pieces[3].svg.includes('viewBox="200 150 200 150"'));

// Two parallel cuts make three strips, not four: nothing is left of the first
// cut and right of the second, so "ab" does not exist.
const strips = splitSvg(svg, [
  { x1: 100, y1: 0, x2: 100, y2: 300 },
  { x1: 300, y1: 0, x2: 300, y2: 300 },
]);
assert.deepEqual(strips.pieces.map((p) => p.key), ['aa', 'ba', 'bb']);
assert.deepEqual(strips.pieces.map((p) => p.area), [0.25, 0.5, 0.25]);

console.log('02 ok: crossing cuts give four exact quarters; parallel cuts give three strips');
