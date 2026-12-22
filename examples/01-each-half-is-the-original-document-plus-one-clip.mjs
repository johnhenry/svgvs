// Splitting changes nothing inside the document: each half is the original
// text with one clipped group wrapped around its content.
import assert from 'node:assert/strict';
import { splitSvg } from '../src/index.js';

const original = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
  <style>.label { font: 700 24px sans-serif; }</style>
  <rect width="200" height="100" fill="gold"/>
  <text class="label" x="100" y="58" text-anchor="middle">HELLO</text>
</svg>`;

// A vertical line down the middle. Side "a" is on the right-hand side when
// travelling from the first point to the second, so here it is the left half.
const { a, b, pieces } = splitSvg(original, { x1: '50%', y1: 0, x2: '50%', y2: '100%' });

assert.equal(pieces.length, 2);
assert.deepEqual(pieces[0].bounds, { x: 0, y: 0, width: 100, height: 100 });

// The text element crosses the cut, and is still a <text> element in both files.
for (const half of [a, b]) {
  assert.ok(half.includes('<text class="label" x="100" y="58" text-anchor="middle">HELLO</text>'));
  assert.ok(half.includes('<style>.label { font: 700 24px sans-serif; }</style>'));
}

// Take the wrapper away and the original comes back, byte for byte.
const unwrapped = a
  .replace(/<clipPath id="split-clip">.*?<\/clipPath><g clip-path="url\(#split-clip\)" data-split-piece="a">/, '')
  .replace(/<\/g>(?=<\/svg>$)/, '');
assert.equal(unwrapped, original);

console.log('01 ok: both halves contain the untouched document, wrapped in one clip');
