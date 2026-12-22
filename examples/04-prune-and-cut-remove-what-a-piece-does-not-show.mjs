// By default every piece carries the whole drawing and a clip hides the rest.
// `prune` deletes the elements a piece does not show; `cut` also trims filled
// shapes at straight cuts. Both leave alone whatever they cannot be sure of,
// and the clip stays, so a reduced piece looks the same as a clipped one.
import assert from 'node:assert/strict';
import { splitSvg } from '../src/index.js';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
  <defs>
    <linearGradient id="sky"><stop offset="0" stop-color="gold"/><stop offset="1" stop-color="navy"/></linearGradient>
    <linearGradient id="leaf"><stop offset="0" stop-color="lime"/><stop offset="1" stop-color="green"/></linearGradient>
  </defs>
  <rect width="200" height="100" fill="url(#sky)"/>
  <circle cx="40" cy="50" r="20" fill="url(#leaf)"/>
  <circle cx="160" cy="50" r="20" fill="tomato" stroke="black"/>
  <text x="100" y="90" text-anchor="middle">across the cut</text>
</svg>`;
const middle = { x1: 100, y1: 0, x2: 100, y2: 100 };

// Clip only: both halves contain both circles.
const clipped = splitSvg(svg, middle);
assert.ok(clipped.a.includes('cx="160"') && clipped.b.includes('cx="40"'));
assert.equal(clipped.reduced, undefined);

// prune: each half loses the circle on the other side, and the left circle's
// gradient goes from the right half, where nothing uses it any more.
const pruned = splitSvg(svg, middle, { prune: true });
assert.deepEqual(pruned.reduced, { applied: true, reason: null });
assert.ok(!pruned.a.includes('cx="160"') && !pruned.b.includes('cx="40"'));
assert.ok(pruned.a.includes('id="leaf"') && !pruned.b.includes('id="leaf"'));
assert.deepEqual(pruned.pieces.map((p) => p.removed), [1, 2]);
// What is kept is still the original text: the background is a <rect>, whole.
assert.ok(pruned.a.includes('<rect width="200" height="100" fill="url(#sky)"/>'));

// cut: the background, which crosses the cut, becomes a path that stops there.
const cut = splitSvg(svg, middle, { cut: true, cutMargin: 0 });
assert.match(cut.a, /<path fill="url\(#sky\)" style="fill:url\(#split-clip-fill\)" d="M0,0L100,0L100,100L0,100L0,0Z"\/>/);
assert.deepEqual(cut.pieces.map((p) => p.trimmed), [1, 1]);
// Its gradient ran across the full 200 units. A new gradient that borrows the
// stops of the old one pins it there, so the half does not get the whole fade.
assert.match(cut.a, /<linearGradient id="split-clip-fill" href="#sky" xlink:href="#sky" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1" y2="0" gradientTransform="matrix\(200 0 0 100 0 0\)"\/>/);
// Text is never converted: it crosses the cut and stays whole in both halves.
assert.ok(cut.a.includes('>across the cut</text>') && cut.b.includes('>across the cut</text>'));

// A stroked shape is pruned when it is clear of the piece, but never trimmed:
// trimming it would draw a stroke along the cut.
const through = splitSvg(svg, { x1: 160, y1: 0, x2: 160, y2: 100 }, { cut: true });
assert.ok(through.a.includes('<circle cx="160" cy="50" r="20" fill="tomato" stroke="black"/>'));

// Shapes are trimmed at straight cuts only. Against a curve they are pruned or kept whole.
const wave = splitSvg(svg, { points: [[100, 0], [70, 35], [130, 65], [100, 100]] }, { cut: true });
assert.deepEqual(wave.pieces.map((p) => [p.removed, p.trimmed]), [[1, 0], [2, 0]]);

// A document that cannot be reduced safely is left clipped, and says why.
const scripted = splitSvg(svg.replace('</svg>', '<script>tick()</script></svg>'), middle, { cut: true });
assert.deepEqual(scripted.reduced, { applied: false, reason: 'the document contains a script' });
assert.ok(scripted.a.includes('cx="160"'));

console.log('ok 04: prune removes ' + pruned.pieces.map((p) => p.removed).join(' and ') +
  ' elements from the halves; cut trims the background to a path and re-anchors its gradient');
