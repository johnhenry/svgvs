import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitSvg } from '../src/index.js';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const doc = (inner, attrs = '') => `<svg ${NS} viewBox="0 0 200 100"${attrs}>${inner}</svg>`;
const VERTICAL = { x1: 100, y1: 0, x2: 100, y2: 100 }; // side a is x < 100
const WAVE = { points: [[100, 0], [80, 30], [120, 70], [100, 100]] };

/** What is inside the clipped group of a piece. */
function content(svg) {
  const open = /<g clip-path="url\(#[^)]*\)"[^>]*>(?:<g clip-path="url\(#[^)]*\)">)*/.exec(svg);
  const start = open.index + open[0].length;
  const wrappers = open[0].match(/<g /g).length;
  return svg.slice(start, svg.lastIndexOf('</svg>') - '</g>'.length * wrappers);
}

/** Area enclosed by path data made of M, L, C and Z (what `cut` writes), each subpath taken on its own. */
function areaOf(d) {
  let total = 0;
  for (const sub of d.split('M').filter(Boolean)) {
    const nums = (s) => s.trim().split(/[\s,]+/).map(Number);
    const pts = [];
    const parts = sub.replace(/Z/g, '').split(/(?=[LC])/);
    pts.push(nums(parts[0]));
    for (const part of parts.slice(1)) {
      const v = nums(part.slice(1));
      if (part[0] === 'L') pts.push(v);
      else {
        const p0 = pts[pts.length - 1];
        for (let k = 1; k <= 64; k++) {
          const t = k / 64, u = 1 - t;
          pts.push([0, 1].map((i) => u * u * u * p0[i] + 3 * u * u * t * v[i] + 3 * u * t * t * v[2 + i] + t * t * t * v[4 + i]));
        }
      }
    }
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    total += Math.abs(a) / 2;
  }
  return total;
}
const dOf = (svg, n = 0) => [...content(svg).matchAll(/ d="([^"]*)"/g)][n][1];

test('without prune or cut nothing about the output changes', () => {
  const svg = doc('<rect width="50" height="50"/><rect x="150" width="50" height="50"/>');
  const r = splitSvg(svg, VERTICAL);
  assert.equal(r.reduced, undefined);
  assert.equal(r.pieces[0].removed, undefined);
  assert.equal(content(r.a), '<rect width="50" height="50"/><rect x="150" width="50" height="50"/>');
});

test('prune deletes elements wholly outside a piece and leaves the rest as written', () => {
  const svg = doc(`
  <rect id="left" width="50" height="50"/>
  <rect  id='across'  x="90" width="20" height="20"   fill="red"/>
  <rect id="right" x="150" width="50" height="50"/>
`);
  const r = splitSvg(svg, VERTICAL, { prune: true });
  assert.deepEqual(r.reduced, { applied: true, reason: null });
  assert.equal(content(r.a), `
  <rect id="left" width="50" height="50"/>
  <rect  id='across'  x="90" width="20" height="20"   fill="red"/>
`);
  assert.equal(content(r.b), `
  <rect  id='across'  x="90" width="20" height="20"   fill="red"/>
  <rect id="right" x="150" width="50" height="50"/>
`);
  assert.deepEqual(r.pieces.map((p) => [p.removed, p.trimmed]), [[1, 0], [1, 0]]);
});

test('prune follows transforms, and respects the overlap', () => {
  // Drawn at x = 0..20, moved to x = 150..170 by its groups.
  const moved = '<g transform="translate(100 0)"><g transform="matrix(1 0 0 1 50 0)"><rect width="20" height="20"/></g></g>';
  // Turned half way round a point on the cut: written on the right, drawn on the left.
  const turned = '<rect x="110" y="-10" width="30" height="20" transform="rotate(180 100 0) translate(0 -50)"/>';
  const r = splitSvg(doc(moved + turned), VERTICAL, { prune: true });
  // The groups stay (only shapes are removed); what was inside the left piece's copy is gone.
  assert.ok(!content(r.a).includes('<rect width="20"'));
  assert.ok(content(r.b).includes('<rect width="20"'));
  assert.ok(content(r.a).includes('rotate'));
  assert.ok(!content(r.b).includes('rotate'));
  // A shape 5 units past the cut stays when the piece is extended by 10.
  const near = doc('<rect x="105" width="20" height="20"/>');
  assert.equal(splitSvg(near, VERTICAL, { prune: true }).pieces[0].removed, 1);
  assert.equal(splitSvg(near, VERTICAL, { prune: true, overlap: 10 }).pieces[0].removed, 0);
});

test('prune keeps anything whose extent it cannot be sure of', () => {
  const kept = [
    '<text x="150" y="50">words</text>',
    '<rect x="150" width="20" height="20" filter="url(#f)"/>',
    '<rect id="used" x="150" width="20" height="20"/><use href="#used" x="-140"/>',
    '<rect x="150" width="20" height="20"><animate attributeName="x" to="0" dur="1s"/></rect>',
    '<g><animateTransform attributeName="transform" type="translate" to="-150 0" dur="1s"/><rect x="150" width="20" height="20"/></g>',
    '<rect x="150" width="20" height="20" style="transform: translate(-150px)"/>',
    '<rect x="50%" width="20" height="20" transform="translate(60)"/>',
    '<rect x="150" width="20" height="20" transform="rotate(10) nonsense(3)"/>',
    '<svg x="150" width="20" height="20"><rect width="20" height="20"/></svg>',
    '<g mask="url(#m)"><rect x="150" width="20" height="20"/></g>',
    // A stroke reaches past the outline: 104 - 10 / 2 * 4 (a mitre) is left of the cut.
    '<rect x="104" width="20" height="20" stroke="black" stroke-width="10"/>',
  ];
  for (const el of kept) {
    const r = splitSvg(doc(el), VERTICAL, { prune: true });
    assert.equal(r.pieces[0].removed, 0, el);
    assert.equal(content(r.a), el, el);
  }
  // The same stroked shape far enough away is removed.
  assert.equal(splitSvg(doc('<rect x="150" width="20" height="20" stroke="black" stroke-width="10"/>'), VERTICAL, { prune: true }).pieces[0].removed, 1);
});

test('prune then drops the definitions nothing uses any more', () => {
  const svg = doc(`
  <defs>
    <linearGradient id="warm"><stop offset="0" stop-color="red"/></linearGradient>
    <linearGradient id="warmer" href="#warm" x2="0" y2="1"/>
    <linearGradient id="cool"><stop offset="0" stop-color="blue"/></linearGradient>
  </defs>
  <rect width="50" height="50" fill="url(#cool)"/>
  <rect x="150" width="50" height="50" fill="url(#warmer)"/>
`);
  const r = splitSvg(svg, VERTICAL, { prune: true });
  // The left piece lost the right rectangle, so "warmer" is unused, and then so is "warm".
  assert.equal(content(r.a), `
  <defs>
    <linearGradient id="cool"><stop offset="0" stop-color="blue"/></linearGradient>
  </defs>
  <rect width="50" height="50" fill="url(#cool)"/>
`);
  assert.equal(r.pieces[0].removed, 3);
  // The right piece keeps the chain it still uses.
  assert.ok(content(r.b).includes('id="warm"') && content(r.b).includes('id="warmer"') && !content(r.b).includes('id="cool"'));
  // A <defs> left empty goes too.
  const lone = splitSvg(doc('<defs><clipPath id="c"><rect width="9" height="9"/></clipPath></defs><rect x="150" width="9" height="9" clip-path="url(#c)"/>'), VERTICAL, { prune: true });
  assert.equal(content(lone.a), '');
});

test('a document that cannot be reduced safely is left alone, with the reason', () => {
  const cases = [
    ['<script>move()</script><rect x="150" width="20" height="20"/>', /script/],
    ['<style>@media (min-width: 500px) { rect { fill: red } }</style><rect x="150" width="20" height="20"/>', /at-rule/],
    ['<style>.go { transform: translateX(-150px) }</style><rect class="go" x="150" width="20" height="20"/>', /moves or resizes/],
    ['<style>rect:first-child { fill: red }</style><rect x="150" width="20" height="20"/>', /siblings/],
    ['<rect x="150" width="20" height="20" stroke="red" stroke-width="1em"/>', /stroke width/],
    ['<g><rect x="150" width="20" height="20"/>', /could not be followed/],
  ];
  for (const [inner, why] of cases) {
    const svg = doc(inner);
    const r = splitSvg(svg, VERTICAL, { cut: true });
    assert.equal(r.reduced.applied, false, inner);
    assert.match(r.reduced.reason, why);
    assert.equal(r.a, splitSvg(svg, VERTICAL).a, inner);
    assert.deepEqual([r.pieces[0].removed, r.pieces[0].trimmed], [0, 0]);
  }
});

test('cut trims a filled shape at the cut and keeps its other attributes', () => {
  const svg = doc('<rect class="box" x="40" y="10" width="120" height="80" fill="teal" opacity=".5"/>');
  const r = splitSvg(svg, VERTICAL, { cut: true, cutMargin: 0 });
  assert.equal(content(r.a), '<path class="box" fill="teal" opacity=".5" d="M40,10L100,10L100,90L40,90L40,10Z"/>');
  assert.equal(content(r.b), '<path class="box" fill="teal" opacity=".5" d="M100,10L160,10L160,90L100,90Z"/>');
  assert.deepEqual(r.pieces.map((p) => p.trimmed), [1, 1]);
  // By default a trimmed shape reaches a little past the cut (0.5% of the diagonal), under the clip.
  const margin = Math.hypot(200, 100) / 200;
  assert.ok(Math.abs(areaOf(dOf(splitSvg(svg, VERTICAL, { cut: true }).a)) - (60 + margin) * 80) < 1e-2);
  // With an overlap it reaches that much further.
  assert.ok(Math.abs(areaOf(dOf(splitSvg(svg, VERTICAL, { cut: true, cutMargin: 0, overlap: 7 }).a)) - 67 * 80) < 1e-3);
});

test('cut keeps curves as curves, and the two parts add up to the whole', () => {
  const svg = doc('<circle cx="110" cy="50" r="40"/><ellipse cx="90" cy="50" rx="60" ry="20"/>' +
    '<rect x="60" y="20" width="90" height="60" rx="20"/><path d="M70 10 q 40 -30 60 20 t -20 60 a 30 20 15 0 1 -40 -80 z"/>');
  const diagonal = { x1: 80, y1: 0, x2: 120, y2: 100 };
  const r = splitSvg(svg, diagonal, { cut: true, cutMargin: 0 });
  const whole = [Math.PI * 40 * 40, Math.PI * 60 * 20, 90 * 60 - (4 - Math.PI) * 20 * 20];
  for (let i = 0; i < 4; i++) {
    const a = dOf(r.a, i), b = dOf(r.b, i);
    assert.match(a, /C/);
    assert.doesNotMatch(a, /[AaQqTtSsHhVv]/);
    if (i < 3) assert.ok(Math.abs(areaOf(a) + areaOf(b) - whole[i]) < 1e-3 * whole[i], `shape ${i}: ${areaOf(a) + areaOf(b)} vs ${whole[i]}`);
  }
  assert.equal(content(r.a).match(/<path/g).length, 4);
  assert.doesNotMatch(content(r.a), /<circle|<ellipse|<rect/);
});

test('cut works in the coordinates of a transformed shape', () => {
  const svg = doc('<g transform="translate(60 0) scale(2)"><rect width="40" height="10"/></g>'); // covers x = 60..140
  const r = splitSvg(svg, VERTICAL, { cut: true, cutMargin: 0 });
  assert.equal(dOf(r.a), 'M0,0L20,0L20,10L0,10L0,0Z');
  assert.equal(dOf(r.b), 'M20,0L40,0L40,10L20,10Z');
});

test('cut keeps holes: each subpath is trimmed on its own', () => {
  const ring = '<path fill-rule="evenodd" d="M40 10H160V90H40Z M70 30H130V70H70Z"/>';
  const r = splitSvg(doc(ring), VERTICAL, { cut: true, cutMargin: 0 });
  const d = dOf(r.a);
  assert.equal(d.split('M').length - 1, 2);
  assert.equal(areaOf('M' + d.split('M')[1]) - areaOf('M' + d.split('M')[2]), 60 * 80 - 30 * 40);
  assert.match(content(r.a), /fill-rule="evenodd"/);
});

test('cut re-anchors a gradient sized by the shape, so the colours do not move', () => {
  const svg = doc(
    '<linearGradient id="g" x2="100%" gradientTransform="rotate(10)"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>' +
    '<linearGradient id="fixed" gradientUnits="userSpaceOnUse" x2="200"><stop offset="0" stop-color="red"/></linearGradient>' +
    '<rect x="40" y="10" width="120" height="80" fill="url(#g)"/>' +
    '<rect x="40" y="10" width="120" height="80" style="opacity:.5;fill:url(#g) gold"/>' +
    '<rect x="40" y="10" width="120" height="80" fill="url(#fixed)"/>');
  const r = splitSvg(svg, VERTICAL, { cut: true, cutMargin: 0 });
  // One new gradient, shared by both shapes: same stops (by reference), placed on the original 120 x 80 box.
  const made = r.a.match(/<linearGradient id="split-clip-fill"[^>]*>/g);
  assert.equal(made.length, 1);
  assert.equal(made[0], '<linearGradient id="split-clip-fill" href="#g" xlink:href="#g" gradientUnits="userSpaceOnUse" ' +
    'x1="0" y1="0" x2="1" y2="0" gradientTransform="matrix(120 0 0 80 40 10) rotate(10)"/>');
  assert.match(r.a, /xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink"/);
  const paths = content(r.a).match(/<path[^>]*>/g);
  assert.match(paths[0], /fill="url\(#g\)" style="fill:url\(#split-clip-fill\)"/);
  assert.match(paths[1], /style="opacity:\.5;fill:url\(#split-clip-fill\) gold"/);
  // A gradient in user space does not depend on the shape, so it is used as it is.
  assert.match(paths[2], /^<path fill="url\(#fixed\)" d=/);
  // A radial gradient keeps its own coordinates, and percentages become fractions.
  const radial = splitSvg(doc('<radialGradient id="r" cx="30%" r=".8" fx=".2"><stop offset="0"/></radialGradient><circle cx="100" cy="50" r="40" fill="url(#r)"/>'), VERTICAL, { cut: true });
  assert.match(radial.a, /<radialGradient id="split-clip-fill" href="#r" xlink:href="#r" gradientUnits="userSpaceOnUse" cx="0\.3" cy="0\.5" r="0\.8" fx="0\.2" fy="0\.5" gradientTransform="matrix\(80 0 0 80 60 10\)"\/>/);
});

test('cut leaves a shape whole when trimming it could change how it looks', () => {
  const whole = [
    '<rect x="40" y="10" width="120" height="80" stroke="black"/>',
    '<g stroke="black"><rect x="40" y="10" width="120" height="80"/></g>',
    '<style>.edge { stroke: black }</style><rect class="edge" x="40" y="10" width="120" height="80"/>',
    '<style>g > rect { stroke: black }</style><g><rect x="40" y="10" width="120" height="80"/></g>',
    // Styled by its tag name, which becoming a <path> would lose.
    '<style>rect { fill: red }</style><rect x="40" y="10" width="120" height="80"/>',
    '<pattern id="p" width=".2" height=".2"><circle r="3"/></pattern><rect x="40" y="10" width="120" height="80" fill="url(#p)"/>',
    '<clipPath id="c" clipPathUnits="objectBoundingBox"><circle cx=".5" cy=".5" r=".5"/></clipPath><rect x="40" y="10" width="120" height="80" clip-path="url(#c)"/>',
    '<rect x="40" y="10" width="120" height="80" fill="url(#missing)"/>',
    '<image x="40" y="10" width="120" height="80" href="photo.png"/>',
    '<text x="40" y="50">across the cut</text>',
  ];
  for (const inner of whole) {
    const r = splitSvg(doc(inner), VERTICAL, { cut: true });
    assert.equal(r.reduced.applied, true, inner);
    assert.equal(r.pieces[0].trimmed, 0, inner);
    assert.equal(content(r.a), inner, inner);
  }
  // A stroke set to none where it matters is not a stroke.
  const none = splitSvg(doc('<g stroke="black"><rect x="40" y="10" width="120" height="80" stroke="none"/></g>'), VERTICAL, { cut: true });
  assert.equal(none.pieces[0].trimmed, 1);
  // The root element's attributes count: icon sets put stroke there.
  const icon = splitSvg(doc('<rect x="40" y="10" width="120" height="80"/>', ' fill="none" stroke="currentColor"'), VERTICAL, { cut: true });
  assert.equal(icon.pieces[0].trimmed, 0);
});

test('cut trims at curved cuts too, alone or together with straight ones', () => {
  const svg = doc('<rect x="40" y="10" width="120" height="80"/><rect x="170" y="10" width="20" height="20"/>');
  const curved = splitSvg(svg, WAVE, { cut: true });
  assert.deepEqual(curved.pieces.map((p) => [p.trimmed, p.removed]), [[1, 1], [1, 0]]);
  assert.match(content(curved.a), /^<path d="M40,10L[^"]*Z"\/>$/);
  // The straight cut halves the rect, and the wave shares out each half.
  const both = splitSvg(svg, [WAVE, { x1: 0, y1: 50, x2: 200, y2: 50 }], { cut: true, cutMargin: 0 });
  assert.deepEqual(both.pieces.map((p) => p.trimmed), [1, 1, 1, 1]);
  const parts = ['aa', 'ab', 'ba', 'bb'].map((key) => areaOf(dOf(both.pieces.find((p) => p.key === key).svg)));
  assert.ok(Math.abs(parts[0] + parts[2] - 120 * 40) < 1e-2 && Math.abs(parts[1] + parts[3] - 120 * 40) < 1e-2, String(parts));
  assert.ok(Math.abs(parts[0] - parts[3]) < 1e-2 && parts[1] < parts[0], String(parts)); // the wave is the same upside down
});

test('a prefixed document is reduced with its prefix', () => {
  const svg = '<svg:svg xmlns:svg="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><svg:rect x="40" y="10" width="120" height="80"/><svg:rect x="150" width="9" height="9"/></svg:svg>';
  const r = splitSvg(svg, VERTICAL, { cut: true, cutMargin: 0 });
  assert.match(r.a, /<svg:path d="M40,10L100,10L100,90L40,90L40,10Z"\/><\/svg:g><\/svg:svg>$/);
});

test('the fixture reduces: every piece is smaller in elements and still balanced markup', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const svg = fs.readFileSync(path.join(here, 'fixtures', 'reduce.svg'), 'utf8');
  const cuts = [{ x1: 200, y1: 0, x2: 200, y2: 300 }, { x1: 0, y1: 140, x2: 400, y2: 160 }];
  const r = splitSvg(svg, cuts, { cut: true });
  assert.equal(r.pieces.length, 4);
  for (const p of r.pieces) {
    assert.ok(p.removed >= 5 && p.trimmed >= 2, `${p.key}: removed ${p.removed}, trimmed ${p.trimmed}`);
    const opens = p.svg.match(/<[a-zA-Z][^>]*[^/]>|<[a-zA-Z]>/g).length;
    const closes = p.svg.match(/<\/[a-zA-Z][^>]*>/g).length;
    assert.equal(opens, closes, p.key);
    assert.match(p.svg, /<text[^>]*>STILL TEXT<\/text>/);
    assert.doesNotMatch(p.svg, /<path class="outlined"/); // stroked: never trimmed
  }
  assert.deepEqual(r.pieces.map((p) => p.svg.includes('<circle class="outlined"')), [true, true, false, false]);
  // The gradient used only by the small circle in the top right corner survives only there (piece bb).
  assert.deepEqual(r.pieces.map((p) => p.svg.includes('id="unused-here"')), [false, false, false, true]);
});

test('the CLI takes --prune and --cut', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgvs-reduce-'));
  try {
    const input = path.join(dir, 'in.svg');
    fs.writeFileSync(input, doc('<rect x="40" y="10" width="120" height="80"/><rect x="150" width="9" height="9"/>'));
    const bin = path.join(here, '..', 'bin', 'svgvs.js');
    execFileSync(process.execPath, [bin, input, '--prune'], { cwd: dir });
    assert.equal(content(fs.readFileSync(path.join(dir, 'in-1.svg'), 'utf8')), '<rect x="40" y="10" width="120" height="80"/>');
    const out = execFileSync(process.execPath, [bin, input, '--cut', '--cut-margin', '0'], { cwd: dir, encoding: 'utf8' });
    assert.equal(content(fs.readFileSync(path.join(dir, 'in-1.svg'), 'utf8')), '<path d="M40,10L100,10L100,90L40,90L40,10Z"/>');
    assert.match(out, /1 removed, 1 trimmed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Regressions found in review of #8 --------------------------------

const GRADIENT = '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>';

test('a rule that styles the added clip group reaches the content', () => {
  // In a piece the content is inside a <g>, so `g { stroke }` gives the rectangle a stroke that reaches x = 95.
  const el = '<style>g{stroke:red;stroke-width:20}</style><rect x="105" width="50" height="50"/>';
  const r = splitSvg(doc(el), VERTICAL, { cut: true });
  assert.deepEqual([r.pieces[0].removed, r.pieces[0].trimmed], [0, 0]);
  assert.equal(content(r.a), el);
  // And a shape across the cut now has a stroke, so it is not trimmed.
  const across = splitSvg(doc('<style>g{stroke:red}</style><rect x="40" y="10" width="120" height="80"/>'), VERTICAL, { cut: true });
  assert.equal(across.pieces[0].trimmed, 0);
});

test('a definition the root element refers to is kept', () => {
  const svg = doc(GRADIENT + '<rect width="50" height="50"/><rect x="150" width="20" height="20" fill="green"/>', ' fill="url(#g)"');
  const r = splitSvg(svg, VERTICAL, { prune: true });
  assert.equal(r.pieces[0].removed, 1);
  assert.equal(content(r.a), GRADIENT + '<rect width="50" height="50"/>');
});

test('a definition whose id needs escaping is kept rather than guessed at', () => {
  const defs = '<defs><linearGradient id="a&amp;b"><stop offset="0" stop-color="red"/></linearGradient></defs>';
  const r = splitSvg(doc(defs + '<rect width="50" height="50" fill="url(#a&amp;b)"/><rect x="150" width="20" height="20"/>'), VERTICAL, { prune: true });
  assert.equal(content(r.a), defs + '<rect width="50" height="50" fill="url(#a&amp;b)"/>');
});

test('prune reads numbers no more generously than a browser does', () => {
  const kept = [
    // A browser ignores a transform it cannot parse; these must not be read as scale(2, 0) or translate(64).
    '<rect x="60" width="20" height="50" transform="scale(2,)"/>',
    '<rect x="40" width="20" height="50" transform="translate(0x40)"/>',
    '<rect x="40" width="20" height="50" transform=",translate(70)"/>',
    // Property names are not case sensitive, and old prefixes still work.
    '<style>rect{STROKE:red;Stroke-Width:40}</style><rect x="110" width="50" height="50"/>',
    '<rect x="110" width="50" height="50" style="-webkit-transform:translate(-50px,0)"/>',
  ];
  for (const el of kept) {
    const r = splitSvg(doc(el), VERTICAL, { prune: true });
    assert.equal(r.pieces[0].removed, 0, el);
    assert.equal(content(r.a), el, el);
  }
});

test('prune allows for the curve of a curved cut, not only its flattened outline', () => {
  // The cut is flattened to chords to test against; this square sits between a chord and the curve itself.
  const cut = { points: [[500, 0], [100, 500], [500, 1000]] };
  const svg = `<svg ${NS} viewBox="0 0 1000 1000"><rect x="100.55" y="510.49" width="0.17" height="0.17"/></svg>`;
  const r = splitSvg(svg, cut, { prune: true });
  assert.deepEqual(r.pieces.map((p) => p.removed), [0, 0]);
  // Shapes clear of the curve are still removed.
  const far = splitSvg(`<svg ${NS} viewBox="0 0 1000 1000"><rect x="10" y="500" width="50" height="50"/></svg>`, cut, { prune: true });
  assert.deepEqual(far.pieces.map((p) => p.removed).sort(), [0, 1]);
});

test('more documents that are left alone, with the reason', () => {
  const cases = [
    ['<rect x="150" width="20" height="20"/>', ' onload="move()"', /event handler \(onload\)/],
    ['<rect x="150" width="20" height="20" onclick="move()"/>', '', /event handler \(onclick\)/],
    // Inherited by everything: the stroke becomes 60 wide.
    ['<set attributeName="stroke-width" to="60"/><rect x="110" width="50" height="50"/>', ' stroke="black"', /root element is animated/],
    ['<defs><set href="#top" attributeName="stroke-width" to="60"/></defs><rect x="110" width="50" height="50"/>', ' id="top" stroke="black"', /root element is animated/],
    // Read as applying, this would hide the stroke the screen shows.
    ['<style media="print">rect{stroke:none}</style><rect x="105" width="50" height="50"/>', ' stroke="red" stroke-width="20"', /media or type/],
    ['<style type="text/less">rect{stroke:none}</style><rect x="105" width="50" height="50"/>', ' stroke="red" stroke-width="20"', /media or type/],
  ];
  for (const [inner, attrs, why] of cases) {
    const svg = doc(inner, attrs);
    const r = splitSvg(svg, VERTICAL, { cut: true });
    assert.equal(r.reduced.applied, false, inner);
    assert.match(r.reduced.reason, why);
    assert.equal(r.a, splitSvg(svg, VERTICAL).a, inner);
  }
  // An ordinary style element still reduces.
  const plain = splitSvg(doc('<style type="text/css" media="all">.x{fill:red}</style><rect x="150" width="20" height="20"/>'), VERTICAL, { prune: true });
  assert.deepEqual([plain.reduced.applied, plain.pieces[0].removed], [true, 1]);
  // An animation aimed elsewhere by href is not an animation of the root.
  const elsewhere = splitSvg(doc('<rect id="r" width="9" height="9"/><set href="#r" attributeName="x" to="5"/><rect x="150" width="20" height="20"/>'), VERTICAL, { prune: true });
  assert.deepEqual([elsewhere.reduced.applied, elsewhere.pieces[0].removed], [true, 1]);
});

test('an impossible character reference does not throw', () => {
  const el = '<rect x="40" y="10" width="120" height="80" fill="&#x110000;"/>';
  const r = splitSvg(doc(el), VERTICAL, { cut: true });
  assert.equal(content(r.a), el);
});

test('cut leaves a shape whole in more cases where a path would not look the same', () => {
  const rect = '<rect x="40" y="10" width="120" height="80"/>';
  const whole = [
    // Rules the new <path> would start or stop matching.
    '<style>path { fill: red }</style>' + rect,
    '<style>[width] { opacity: .3 }</style>' + rect,
    '<style>@namespace s url(http://www.w3.org/2000/svg); s|rect { opacity: .2 }</style>' + rect,
    // Fills that may turn out to be a gradient sized by the box.
    GRADIENT + '<g fill="url(#g)"><rect x="40" y="10" width="120" height="80" fill="bogus"/></g>',
    GRADIENT + '<g fill="url(#g)"><rect x="40" y="10" width="120" height="80" style="fill:unset"/></g>',
    GRADIENT + '<rect x="40" y="10" width="120" height="80" style="--p:url(#g);fill:var(--p)"/>',
    // A gradient the copy would not follow, and a box browsers may measure differently.
    GRADIENT + '<defs><animate href="#g" attributeName="x2" values="0;1" dur="1s"/></defs><rect x="40" y="10" width="120" height="80" fill="url(#g)"/>',
    '<linearGradient id="t" style="transform:rotate(45deg)"><stop offset="0" stop-color="red"/></linearGradient><rect x="40" y="10" width="120" height="80" fill="url(#t)"/>',
    GRADIENT + '<path d="M0 0 M40 10 h120 v80 h-120z" fill="url(#g)"/>',
    // Path data and points a browser stops reading part way through.
    '<path d="M40 10 L160,,10 L160 90 40 90z"/>',
    '<path d="M40 10 L160 10 L160 90 40 90,z"/>',
    '<path d="M,40 10 L160 10 L160 90 40 90z"/>',
    '<polygon points="40,10 160,10 160,90 40,0x5a"/>',
  ];
  for (const inner of whole) {
    const r = splitSvg(doc(inner), VERTICAL, { cut: true });
    assert.equal(r.reduced.applied, true, inner);
    assert.equal(r.pieces[0].trimmed, 0, inner);
    assert.equal(content(r.a), inner, inner);
  }
  // What is still trimmed: a plain colour under a gradient group, and compact but valid path data.
  const stillTrimmed = [
    GRADIENT + '<g fill="url(#g)"><rect x="40" y="10" width="120" height="80" fill="#f00"/></g>',
    GRADIENT + '<rect x="40" y="10" width="120" height="80" fill="URL(#g)"/>',
    '<path d="M40 10L160 10 160,90,40 90z"/>',
    '<path d="M40,50a60 40 0 01120 0a60,40,0,0,1,-120,0"/>',
    '<path d="M40 10h1.5.5 118v80H40"/>',
  ];
  for (const inner of stillTrimmed) {
    assert.equal(splitSvg(doc(inner), VERTICAL, { cut: true }).pieces[0].trimmed, 1, inner);
  }
  assert.match(splitSvg(doc(stillTrimmed[1]), VERTICAL, { cut: true }).a, /style="fill:url\(#split-clip-fill\)"/);
});

test('cut writes well-formed attributes', () => {
  // A stray d on a shape that is not a path must not end up next to the new one.
  const stray = splitSvg(doc('<rect d="M0 0" x="40" y="10" width="120" height="80"/>'), VERTICAL, { cut: true, cutMargin: 0 });
  assert.equal(content(stray.a), '<path d="M40,10L100,10L100,90L40,90L40,10Z"/>');
  // &quot; holds a semicolon; the declarations around it must survive the new fill.
  const quoted = splitSvg(doc(GRADIENT + '<rect x="40" y="10" width="120" height="80" style="font-family:&quot;A;B&quot;;fill:url(#g);opacity:.5;"/>'), VERTICAL, { cut: true });
  assert.match(content(quoted.a), /<path style="font-family:&quot;A;B&quot;;opacity:\.5;fill:url\(#split-clip-fill\)" d=/);
});

test('cut keeps the precision of coordinates far from the origin', () => {
  const svg = `<svg ${NS} viewBox="1000000 0 200 100">${GRADIENT}<rect x="1000040.5" y="10.25" width="120" height="80" fill="url(#g)"/></svg>`;
  const r = splitSvg(svg, { x1: 1000100, y1: 0, x2: 1000100, y2: 100 }, { cut: true, cutMargin: 0 });
  assert.equal(dOf(r.a), 'M1000040.5,10.25L1000100,10.25L1000100,90.25L1000040.5,90.25L1000040.5,10.25Z');
  assert.match(r.a, /gradientTransform="matrix\(120 0 0 80 1000040\.5 10\.25\)"/);
});

test('prune removes the groups it empties', () => {
  const svg = doc('<defs><clipPath id="c"><rect width="200" height="100"/></clipPath></defs>\n' +
    '<g transform="translate(150 0)" clip-path="url(#c)">\n  <g id="layer">\n    <rect width="20" height="20"/>\n  </g>\n  <g><rect width="9" height="9"/></g>\n</g>\n');
  const r = splitSvg(svg, VERTICAL, { prune: true });
  assert.equal(content(r.a), '');
  // Two shapes, three groups, and the clip path only the outer group used.
  assert.equal(r.pieces[0].removed, 6);
  assert.ok(content(r.b).includes('id="layer"'));
  assert.equal(r.pieces[1].removed, 0);
});

test('prune keeps a group that still holds something, or that may matter while empty', () => {
  const shape = '<rect x="150" width="20" height="20"/>';
  const left = (inner) => content(splitSvg(doc(inner), VERTICAL, { prune: true }).a);
  // Something else is still in it: text, a comment, another element, or a shape that stays.
  assert.equal(left('<g>words' + shape + '</g>'), '<g>words</g>');
  assert.equal(left('<g><!-- note -->' + shape + '</g>'), '<g><!-- note --></g>');
  assert.equal(left('<g><title>t</title>' + shape + '</g>'), '<g><title>t</title></g>');
  assert.equal(left('<g><rect width="9" height="9"/>' + shape + '</g>'), '<g><rect width="9" height="9"/></g>');
  // These groups are never reduced inside, so they are not emptied.
  for (const g of ['<g filter="url(#f)">', '<g style="filter: url(#f)">', '<g mask="url(#m)">', '<g id="used">']) {
    const inner = g + shape + '</g>' + (g.includes('used') ? '<use href="#used" x="-140"/>' : '');
    assert.equal(left(inner), inner, g);
  }
  const animated = '<g><animate attributeName="opacity" to="0" dur="1s"/>' + shape + '</g>';
  assert.equal(left(animated), animated);
  // A group that was already empty is not prune's to remove.
  assert.equal(left('<g></g>' + shape), '<g></g>');
});

test('prune removes the groups it leaves empty, innermost first', () => {
  const svg = doc(`
  <g transform="translate(100 0)">
    <g fill="red">
      <rect x="50" width="20" height="20"/>
      <rect x="60" width="20" height="20"/>
    </g>
  </g>
  <g><rect x="150" width="20" height="20"/><rect width="20" height="20"/></g>
`);
  const r = splitSvg(svg, VERTICAL, { prune: true });
  // Left piece: both nested groups go with their two shapes; the last group still holds a shape.
  assert.equal(content(r.a), `
  <g><rect width="20" height="20"/></g>
`);
  assert.equal(r.pieces[0].removed, 5);
  // Right piece: nothing was emptied.
  assert.equal(r.pieces[1].removed, 1);
  assert.ok(content(r.b).includes('<g fill="red">'));
  // The last reference to a definition can be on the group that went.
  const clipped = doc('<defs><clipPath id="c"><rect width="200" height="100"/></clipPath></defs>' +
    '<g clip-path="url(#c)"><rect x="150" width="20" height="20"/></g>');
  const c = splitSvg(clipped, VERTICAL, { prune: true });
  assert.equal(content(c.a), '');
  assert.equal(c.pieces[0].removed, 3);
  // With cut, a shape trimmed away to nothing empties its group the same way: the
  // curve stays right of x = 110, though a control point puts its box across the cut.
  const t = splitSvg(doc('<g><path d="M150 0C60 50 150 100 150 100Z"/></g>'), VERTICAL, { cut: true });
  assert.equal(content(t.a), '');
  assert.equal(t.pieces[0].removed, 2);
});

test('prune keeps a group that is not provably empty, or that may still draw or be used', () => {
  const far = '<rect x="150" width="20" height="20"/>';
  const kept = [
    // A filter in user space can paint with nothing inside the group (feFlood).
    ['<g filter="url(#f)">' + far + '</g>', 0],
    ['<g style="filter: url(#f)">' + far + '</g>', 0],
    ['<g mask="url(#m)">' + far + '</g>', 0],
    // Something refers to the group, or animates it.
    ['<g id="used">' + far + '</g><use href="#used" x="-140"/>', 0],
    ['<g><animateTransform attributeName="transform" type="translate" to="-150 0" dur="1s"/>' + far + '</g>', 0],
    ['<g id="aim">' + far + '</g><animate href="#aim" attributeName="opacity" to="0" dur="1s"/>', 0],
    // A clip sized by the group's box, and a transform that cannot be read.
    ['<clipPath id="c" clipPathUnits="objectBoundingBox"><rect width="1" height="1"/></clipPath><g clip-path="url(#c)">' + far + '</g>', 0],
    ['<g transform="nonsense(3)">' + far + '</g>', 0],
    // Emptied of shapes, but something else is still inside.
    ['<g>' + far + '<title>label</title></g>', 1],
    ['<g>' + far + '<!-- note --></g>', 1],
    ['<g>' + far + 'words</g>', 1],
    ['<g>' + far + '<text x="150" y="50">words</text></g>', 1],
    // Links are not groups.
    ['<a href="https://example.com/">' + far + '</a>', 1],
    // A group that was empty to begin with is not prune's to remove.
    ['<g></g><g/>', 0],
  ];
  for (const [el, removed] of kept) {
    const r = splitSvg(doc(el), VERTICAL, { prune: true });
    assert.equal(r.pieces[0].removed, removed, el);
    assert.equal(content(r.a), removed ? el.replace(far, '') : el, el);
  }
  // An emptied group is removed even when the group around it has to stay.
  const nested = splitSvg(doc('<g><title>t</title><g>' + far + '</g></g>'), VERTICAL, { prune: true });
  assert.equal(content(nested.a), '<g><title>t</title></g>');
});
