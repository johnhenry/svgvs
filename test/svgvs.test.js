import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitSvg, describeCuts, getCanvas, toPreview } from '../src/index.js';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const PLAIN = `<svg ${NS} viewBox="0 0 100 50"><rect width="100" height="50" fill="red"/></svg>`;
const VERTICAL = { x1: '50%', y1: 0, x2: '50%', y2: '100%' };
const HORIZONTAL = { x1: '100%', y1: '50%', x2: 0, y2: '50%' };
const WAVE = { points: [[0, 25], [25, 10], [50, 25], [75, 40], [100, 25]] };

/** Remove what splitSvg adds, leaving what should be the original text. */
function unwrap(svg) {
  return svg
    .replace(/<(\w+:)?clipPath id="[^"]*">.*?<\/(\w+:)?clipPath>/g, '')
    .replace(/<(\w+:)?g clip-path="url\(#[^)]*\)"( data-split-piece="\w+")?>/g, '')
    .replace(/(<\/(\w+:)?g>)+(?=<\/(\w+:)?svg>)/, '');
}

test('a straight cut gives two exact halves', () => {
  const r = splitSvg(PLAIN, VERTICAL);
  assert.deepEqual(r.pieces.map((p) => p.key), ['a', 'b']);
  assert.deepEqual(r.pieces[0].bounds, { x: 0, y: 0, width: 50, height: 50 });
  assert.deepEqual(r.pieces[1].bounds, { x: 50, y: 0, width: 50, height: 50 });
  assert.equal(r.pieces[0].area, 0.5);
  assert.deepEqual(r.pieces[0].centroid, { x: 25, y: 25 });
  assert.equal(r.a, r.pieces[0].svg);
  assert.equal(r.b, r.pieces[1].svg);
});

test('side a is on the right-hand side of travel', () => {
  // Top to bottom: a is the left of the picture. Reversed: a is the right.
  assert.equal(splitSvg(PLAIN, VERTICAL).pieces[0].centroid.x, 25);
  assert.equal(splitSvg(PLAIN, { x1: 50, y1: 50, x2: 50, y2: 0 }).pieces[0].centroid.x, 75);
});

test('the original document is preserved byte for byte inside the wrapper', () => {
  const tricky = '\uFEFF<?xml version="1.0"?>\n<!-- a > comment <svg> -->\n' +
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd" [ <!ENTITY a "b>"> <!-- don\'t --> ]>\n' +
    `<svg xmlns='http://www.w3.org/2000/svg' width="10cm" height='5cm' data-x="a>b"><circle r="9"/></svg>\n<!-- trailing -->`;
  for (const src of [PLAIN, tricky]) {
    for (const cuts of [VERTICAL, WAVE, [VERTICAL, HORIZONTAL]]) {
      for (const piece of splitSvg(src, cuts).pieces) assert.equal(unwrap(piece.svg), src);
    }
  }
});

test('missing namespaces are added so each file stands alone', () => {
  const r = splitSvg('<svg width="200" height="100"><use xlink:href="#q"/><text id="q">hi</text></svg>', VERTICAL);
  assert.match(r.a, /<svg width="200" height="100" xmlns="http:\/\/www\.w3\.org\/2000\/svg" xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink">/);
});

test('a prefixed root keeps its prefix on the added elements', () => {
  const r = splitSvg('<svg:svg xmlns:svg="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100"><svg:circle r="40"/></svg:svg>', VERTICAL);
  assert.match(r.a, /<svg:clipPath id="split-clip"><svg:path /);
  assert.match(r.a, /<\/svg:g><\/svg:svg>$/);
  assert.doesNotMatch(r.a, / xmlns="/);
});

test('a self-closing root is opened', () => {
  const r = splitSvg(`<svg ${NS} viewBox="0 0 10 10"/>`, VERTICAL);
  assert.match(r.a, /<svg [^>]*viewBox="0 0 10 10"><clipPath .*<\/g><\/svg>$/);
});

test('clip ids avoid ids already in the document, and each other', () => {
  const src = `<svg ${NS} viewBox="0 0 10 10"><g id="split-clip"/><g id='split-clip-2'/></svg>`;
  const ids = [...splitSvg(src, [VERTICAL, HORIZONTAL]).pieces[0].svg.matchAll(/<clipPath id="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['split-clip-3', 'split-clip-4']);
});

test('the canvas comes from viewBox, then absolute size, then a 300x150 default', () => {
  assert.deepEqual(getCanvas(PLAIN), { x: 0, y: 0, width: 100, height: 50, source: 'viewBox' });
  assert.equal(getCanvas(`<svg ${NS} width="1in" height="48px"/>`).width, 96);
  assert.equal(getCanvas(`<svg ${NS} width="1in" height="48px"/>`).source, 'size');
  assert.deepEqual(getCanvas(`<svg ${NS} width="100%"/>`), { x: 0, y: 0, width: 300, height: 150, source: 'default' });
});

test('crop sets viewBox and scales width and height, keeping units', () => {
  const src = `<svg ${NS} viewBox="0 0 100 50" width="20cm" height="10cm"><rect/></svg>`;
  const r = splitSvg(src, VERTICAL, { crop: true });
  assert.match(r.b, /<svg [^>]*viewBox="50 0 50 50" width="10cm" height="10cm">/);
  // Without a viewBox, user units are px: one is added.
  const px = splitSvg(`<svg ${NS} width="200" height="100"><rect/></svg>`, VERTICAL, { crop: true });
  assert.match(px.b, /<svg [^>]*width="100" height="100" viewBox="100 0 100 100">/);
  // Without crop the root tag is untouched.
  assert.ok(splitSvg(src, VERTICAL).b.startsWith(`<svg ${NS} viewBox="0 0 100 50" width="20cm" height="10cm">`));
});

test('two crossing lines give four exact quarters', () => {
  const r = splitSvg(PLAIN, [VERTICAL, HORIZONTAL]);
  assert.deepEqual(r.pieces.map((p) => p.key), ['aa', 'ab', 'ba', 'bb']);
  for (const p of r.pieces) assert.equal(p.area, 0.25);
  assert.deepEqual(r.pieces[0].bounds, { x: 0, y: 0, width: 50, height: 25 });
  assert.equal(r.a, undefined);
  // Nested clip groups, one per cut.
  assert.equal(r.pieces[0].svg.match(/<g clip-path=/g).length, 2);
});

test('empty combinations of sides are left out', () => {
  // Two parallel lines: no point is left of the first and right of the second.
  const r = splitSvg(PLAIN, [{ x1: 30, y1: 0, x2: 30, y2: 50 }, { x1: 70, y1: 0, x2: 70, y2: 50 }]);
  assert.deepEqual(r.pieces.map((p) => p.key), ['aa', 'ba', 'bb']);
  // A line that misses the canvas leaves one piece.
  const miss = splitSvg(PLAIN, { x1: -5, y1: 0, x2: -5, y2: 10 });
  assert.deepEqual(miss.pieces.map((p) => p.key), ['b']);
  assert.equal(miss.a, null);
});

test('curved cuts partition the canvas: every sample is in exactly one piece', () => {
  for (const cuts of [WAVE, [WAVE, VERTICAL], { points: [[0, 25], [75, 10], [75, 40], [30, 5], [100, 30]] }]) {
    const r = splitSvg(PLAIN, cuts);
    const total = r.pieces.reduce((sum, p) => sum + p.area, 0);
    assert.ok(Math.abs(total - 1) < 1e-9, 'areas sum to ' + total);
    assert.ok(r.pieces.length >= 2);
  }
});

test('a symmetric wave splits the canvas in half and uses real curves', () => {
  const r = splitSvg(PLAIN, WAVE);
  assert.ok(Math.abs(r.pieces[0].area - 0.5) < 0.01);
  assert.match(r.a, /clip-rule="evenodd" d="M[^"]*C[^"]*Z"/);
  // smooth: false joins the same points with straight segments.
  assert.doesNotMatch(splitSvg(PLAIN, { ...WAVE, smooth: false }).a, /d="[^"]*C/);
});

test('overlap adds a band to every clip and widens the bounds', () => {
  const none = splitSvg(PLAIN, VERTICAL);
  const some = splitSvg(PLAIN, VERTICAL, { overlap: 2 });
  assert.equal(none.a.match(/<path /g).length, 1);
  assert.equal(some.a.match(/<path /g).length, 2);
  assert.deepEqual(some.pieces[0].bounds, { x: 0, y: 0, width: 52, height: 50 });
  assert.deepEqual(some.pieces[1].bounds, { x: 48, y: 0, width: 52, height: 50 });
});

test('cuts can be given in several forms', () => {
  const line = splitSvg(PLAIN, VERTICAL).a;
  assert.equal(splitSvg(PLAIN, [VERTICAL]).a, line);
  assert.equal(splitSvg(PLAIN, [[50, 0], [50, 50]]).a, line);
  assert.equal(splitSvg(PLAIN, [{ x: 50, y: 0 }, { x: 50, y: 50 }]).a, line);
  assert.equal(splitSvg(PLAIN, { points: [['50%', '0%'], ['50%', '100%']] }).a, line);
  assert.equal(splitSvg(PLAIN, [[[50, 0], [50, 50]]]).a, line);
});

test('bad input throws a message that says what is wrong', () => {
  assert.throws(() => splitSvg('<html></html>', VERTICAL), /Root element is <html>/);
  assert.throws(() => splitSvg('', VERTICAL), /No SVG root element/);
  assert.throws(() => splitSvg('<svg', VERTICAL), /Unterminated <svg> tag/);
  assert.throws(() => splitSvg(PLAIN, { x1: 1, y1: 1, x2: 1, y2: 1 }), /at least two different points/);
  assert.throws(() => splitSvg(PLAIN, { x1: 'x', y1: 1, x2: 1, y2: 2 }), /Invalid cut coordinate/);
  assert.throws(() => splitSvg(PLAIN, []), /No cuts given/);
  assert.throws(() => splitSvg(PLAIN, {}), /A cut must be/);
});

test('toPreview makes the box match the canvas without changing content', () => {
  const p = toPreview('<svg width="200" height="100" preserveAspectRatio="none"><rect/></svg>');
  assert.equal(p, `<svg preserveAspectRatio="none" ${NS} viewBox="0 0 200 100"><rect/></svg>`);
});

test('describeCuts returns the extended path and one midpoint per segment', () => {
  const [line] = describeCuts(PLAIN, VERTICAL);
  assert.deepEqual(line.points, [[50, 0], [50, 50]]);
  assert.deepEqual(line.mids, [[50, 25]]);
  assert.match(line.d, /^M50,-[\d.]+L50,0L50,50L50,[\d.]+$/);
  const [wave] = describeCuts(getCanvas(PLAIN), WAVE);
  assert.equal(wave.mids.length, 4);
  assert.equal(wave.smooth, true);
});

test('the CLI writes numbered files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgvs-'));
  const input = path.join(dir, 'in.svg');
  fs.writeFileSync(input, PLAIN);
  const bin = fileURLToPath(new URL('../bin/svgvs.js', import.meta.url));
  const out = execFileSync(process.execPath, [bin, input, '--curve', '0,25 50,10 100,25', '--line', '50%,0,50%,100%', '--crop'], { encoding: 'utf8' });
  assert.equal(out.trim().split('\n').length, 4);
  for (const n of [1, 2, 3, 4]) assert.ok(fs.readFileSync(path.join(dir, 'in-' + n + '.svg'), 'utf8').includes('clip-path='));
  assert.throws(() => execFileSync(process.execPath, [bin, path.join(dir, 'missing.svg')], { stdio: 'pipe' }));
  fs.rmSync(dir, { recursive: true });
});

test('a closing tag inside a comment or processing instruction after the root is not the root\'s', () => {
  for (const after of ['\n<!-- </svg> -->', '<?note </svg> ?>', '<!-- </svg> --><!-- </svg> -->']) {
    const src = PLAIN + after;
    const r = splitSvg(src, VERTICAL);
    for (const piece of r.pieces) assert.ok(piece.svg.endsWith('</g></svg>' + after), piece.svg);
    assert.equal(toPreview(src).endsWith(after), true);
  }
  // Inside the root, too: the root's own closing tag is still the one found.
  const inside = `<svg ${NS} viewBox="0 0 100 50"><!-- </svg> --><style><![CDATA[/* </svg> */]]></style></svg >`;
  assert.ok(splitSvg(inside, VERTICAL).a.endsWith('</style></g></svg >'));
  assert.throws(() => splitSvg(`<svg ${NS}><rect/><!-- </svg> -->`, VERTICAL), /Missing <\/svg> closing tag/);
});

test('a coordinate that is not a whole number, percentage or px length is rejected', () => {
  for (const bad of ['abc%', '%', '100junk', '50%%', '', 'Infinity%', '1,5', NaN, Infinity]) {
    assert.throws(() => splitSvg(PLAIN, { x1: bad, y1: 0, x2: 50, y2: 50 }), /Invalid cut coordinate/, String(bad));
  }
  for (const good of ['50', ' 50 ', '50%', '50 %', '50px', '5e1', 50]) {
    assert.equal(splitSvg(PLAIN, { x1: good, y1: 0, x2: good, y2: 50 }).pieces.length, 2, String(good));
  }
});

test('an idBase that cannot be written as an id and a url() reference is rejected', () => {
  for (const bad of ['a"b', "a'b", 'a b', 'a<b', 'a>b', 'a&b', 'a(b', 'a)b', 'a\\b']) {
    assert.throws(() => splitSvg(PLAIN, VERTICAL, { idBase: bad }), /Invalid idBase/, bad);
  }
  assert.match(splitSvg(PLAIN, VERTICAL, { idBase: 'my.clip_1:é' }).a, /<clipPath id="my\.clip_1:é">/);
});

test('uniqueIds gives every piece its own ids, so pieces can share one document', () => {
  const taken = PLAIN.replace('<rect', '<rect id="split-clip-a"');
  const r = splitSvg(taken, [VERTICAL, HORIZONTAL], { uniqueIds: true });
  const added = r.pieces.flatMap((p) => [...p.svg.matchAll(/<clipPath id="([^"]*)"/g)].map((m) => m[1]));
  assert.equal(added.length, 8);
  assert.equal(new Set([...added, 'split-clip-a']).size, 9);
  for (const p of r.pieces) {
    for (const [, id] of p.svg.matchAll(/url\(#([^)]*)\)/g)) assert.ok(p.svg.includes('<clipPath id="' + id + '"'), id);
  }
  // Off by default: every piece uses the same ids.
  for (const p of splitSvg(PLAIN, VERTICAL).pieces) assert.match(p.svg, /<clipPath id="split-clip">/);
  // The gradients cut adds are per piece too.
  const grad = `<svg ${NS} viewBox="0 0 100 50"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect width="100" height="50" fill="url(#g)"/></svg>`;
  const fills = splitSvg(grad, VERTICAL, { cut: true, uniqueIds: true }).pieces.map((p) => /<linearGradient id="([^"]*-fill)"/.exec(p.svg)[1]);
  assert.equal(new Set(fills).size, 2);
});

test('the CLI rejects values it used to guess at', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgvs-'));
  try {
    const input = path.join(dir, 'in.svg');
    fs.writeFileSync(input, PLAIN);
    const bin = fileURLToPath(new URL('../bin/svgvs.js', import.meta.url));
    const run = (...args) => spawnSync(process.execPath, [bin, input, ...args], { encoding: 'utf8' });
    for (const args of [['--line', 'x%,0,50%,100%'], ['--line', '100junk,0,50,50'], ['--overlap', 'abc'], ['--overlap'],
      ['--cut', '--cut-margin', '2x'], ['--out'], ['--out', '--crop']]) {
      const r = run(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /Error: /, args.join(' '));
    }
    assert.deepEqual(fs.readdirSync(dir), ['in.svg']);
    const r = run('--cut-margin', '2');
    assert.equal(r.status, 0);
    assert.match(r.stderr, /--cut-margin does nothing without --cut/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
