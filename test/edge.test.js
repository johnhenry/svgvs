// `cut` at curved cuts: trimmed outlines are compared with the original ones
// point by point, by winding number, which is what both fill rules go by.
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitSvg, describeCuts } from '../src/index.js';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const doc = (inner) => `<svg ${NS} viewBox="0 0 200 100">${inner}</svg>`;
const WAVE = { points: [[100, 0], [80, 30], [120, 70], [100, 100]] };
const ZIGZAG = { points: [[100, 0], [70, 30], [130, 60], [100, 100]], smooth: false };
const DIAGONAL = Math.hypot(200, 100);

/** Path data made of M, L, C and Z, as closed polygons. */
function polygons(d, steps = 200) {
  return d.split('M').filter(Boolean).map((sub) => {
    const pts = [];
    for (const part of ('M' + sub.replace(/Z\s*$/, '')).match(/[MLC][^MLC]*/g)) {
      const v = part.slice(1).trim().split(/[\s,]+/).map(Number);
      if (part[0] !== 'C') { pts.push(v); continue; }
      const p = pts[pts.length - 1];
      for (let k = 1; k <= steps; k++) {
        const t = k / steps, u = 1 - t;
        pts.push([0, 1].map((i) => u * u * u * p[i] + 3 * u * u * t * v[i] + 3 * u * t * t * v[2 + i] + t * t * t * v[4 + i]));
      }
    }
    return pts;
  });
}

const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

function winding(polys, p) {
  let n = 0;
  for (const poly of polys) {
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length];
      if (a[1] <= p[1] && b[1] > p[1] && cross(a, b, p) > 0) n++;
      if (a[1] > p[1] && b[1] <= p[1] && cross(a, b, p) < 0) n--;
    });
  }
  return n;
}

function distance(line, p, closed) {
  let best = Infinity;
  for (let i = closed ? 0 : 1; i < line.length; i++) {
    const a = line[(i || line.length) - 1], b = line[i];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
    best = Math.min(best, Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]));
  }
  return best;
}

const pathsOf = (svg) => [...svg.slice(svg.indexOf('data-split-piece')).matchAll(/<path[^>]* d="([^"]*)"/g)].map((m) => m[1]);
/** The two sides of a cut, as the clip paths of an unreduced split have them. */
const sidesOf = (cut) => {
  const r = splitSvg(doc(''), cut);
  const [a, b] = [r.a, r.b].map((svg) => polygons(/<path clip-rule="evenodd" d="([^"]*)"/.exec(svg)[1]));
  return { a, b };
};

/** Small deterministic random numbers. */
function random(seed) {
  let s = seed;
  return (lo, hi) => { s = (s * 48271) % 2147483647; return lo + (s / 2147483647) * (hi - lo); };
}

/**
 * Trim `d` (made of M, L, C, Z) at `cut` and check both pieces against it:
 * nothing shown has changed, and nothing is left much further than the margin.
 * Returns how many of the pieces had the shape trimmed.
 */
function check(d, cut, options, rand, label, matrix) {
  const place = (polys) => (matrix ? polys.map((q) => q.map(([x, y]) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]])) : polys);
  const whole = place(polygons(d));
  const line = polygons(describeCuts({ x: 0, y: 0, width: 200, height: 100 }, cut)[0].d)[0];
  const sides = sidesOf(cut);
  const overlap = options.overlap || 0;
  const margin = options.cutMargin ?? DIAGONAL / 200;
  const r = splitSvg(doc(`<path${matrix ? ` transform="matrix(${matrix})"` : ''} d="${d}"/>`), cut, { cut: true, ...options });
  let trimmed = 0;
  for (const p of r.pieces) {
    if (!p.trimmed) continue;
    trimmed++;
    const left = place(polygons(pathsOf(p.svg)[0]));
    // The edge is where the trimmed outline is not the original one.
    for (const poly of left) {
      for (const q of poly) {
        if (whole.some((w) => distance(w, q, true) < 1e-2)) continue;
        const away = distance(line, q);
        assert.ok(away >= overlap - 1e-6, `${label}: the edge comes within ${away} of the cut at ${q}`);
      }
    }
    for (let k = 0; k < 150; k++) {
      const q = k % 2 ? [rand(0, 200), rand(0, 100)] : line[Math.floor(rand(1, line.length - 1))].map((v) => v + rand(-1, 1) * (overlap + 3 * margin + 1));
      if (whole.concat(left).some((w) => distance(w, q, true) < 1e-2)) continue;
      const away = distance(line, q);
      if (away < 1e-2) continue;
      const shown = winding(sides[p.key], q) % 2 !== 0 || away < overlap;
      if (shown) assert.equal(winding(left, q), winding(whole, q), `${label}: piece ${p.key} changed at ${q}`);
      else if (away > overlap + 2 * margin + 1e-2) {
        assert.equal(winding(left, q), 0, `${label}: piece ${p.key} still has something at ${q}, ${away} away`);
      }
    }
  }
  return trimmed;
}

const RECT = 'M40,10L160,10L160,90L40,90Z';
const MODES = [{}, { cutMargin: 0 }, { overlap: 4 }, { overlap: 4, cutMargin: 0.2 }, { cutMargin: 5 }];

test('a shape across a curved cut is trimmed along it, by default within the margin', () => {
  for (const [name, cut] of Object.entries({ WAVE, ZIGZAG })) {
    for (const mode of MODES) assert.equal(check(RECT, cut, mode, random(7), `${name} ${JSON.stringify(mode)}`), 2);
  }
});

test('with cutMargin 0 and no overlap the edge is the cut itself', () => {
  const r = splitSvg(doc('<rect x="0" y="0" width="200" height="100"/>'), WAVE, { cut: true, cutMargin: 0 });
  const cut = describeCuts({ x: 0, y: 0, width: 200, height: 100 }, WAVE)[0].d;
  const curves = cut.match(/C[^L]*/)[0].split('C').filter(Boolean).map((c) => c.split(/[\s,]+/).map(Number));
  // Piece b meets the cut from its end to its start or the other way round; one of the two has the cut's own numbers in order.
  const found = [r.a, r.b].map((svg) => pathsOf(svg)[0].match(/C[^LCZ]*/g).map((c) => c.slice(1).split(/[\s,]+/).map(Number)));
  const same = (x, y) => x.length === y.length && x.every((c, i) => c.every((v, k) => Math.abs(v - y[i][k]) < 1e-5));
  assert.ok(found.some((f) => same(f, curves)), JSON.stringify(found));
  assert.deepEqual(found.map((f) => f.length), [3, 3]);
  // A straight-sided cut keeps its corners.
  const z = splitSvg(doc('<rect x="0" y="0" width="200" height="100"/>'), ZIGZAG, { cut: true, cutMargin: 0 });
  assert.equal(pathsOf(z.a)[0], 'M0,0L100,0L70,30L130,60L100,100L0,100L0,0Z');
});

test('with an overlap and cutMargin 0 a shape across a curved cut stays whole', () => {
  const svg = doc('<rect x="40" y="10" width="120" height="80"/><rect x="170" y="10" width="20" height="20"/>');
  const r = splitSvg(svg, WAVE, { cut: true, cutMargin: 0, overlap: 3 });
  assert.deepEqual(r.pieces.map((p) => [p.trimmed, p.removed]), [[0, 1], [0, 0]]); // still pruned
  assert.match(r.a, /<rect x="40" y="10" width="120" height="80"\/>/);
  // A straight cut is not affected.
  assert.equal(splitSvg(svg, { x1: 100, y1: 0, x2: 100, y2: 100 }, { cut: true, cutMargin: 0, overlap: 3 }).pieces[0].trimmed, 1);
});

test('without cut, and with prune only, a curved cut trims nothing', () => {
  const svg = doc('<rect x="40" y="10" width="120" height="80"/>');
  for (const options of [{}, { prune: true }]) {
    for (const p of splitSvg(svg, WAVE, options).pieces) assert.match(p.svg, /<rect x="40" y="10" width="120" height="80"\/>/);
  }
});

test('holes stay holes and overlaps stay overlaps at a curved cut', () => {
  const holed = 'M40,10L160,10L160,90L40,90ZM70,30L130,30L130,70L70,70Z'; // same direction: a hole only with evenodd
  const reversed = 'M40,10L160,10L160,90L40,90ZM70,30L70,70L130,70L130,30Z'; // a hole with either rule
  const star = 'M100,5L130,95L45,40L155,40L70,95Z'; // wound twice in the middle
  for (const d of [holed, reversed, star]) {
    for (const cut of [WAVE, ZIGZAG]) {
      for (const mode of MODES) assert.equal(check(d, cut, mode, random(11), `${d} ${JSON.stringify(mode)}`), 2);
    }
  }
  const r = splitSvg(doc(`<path fill-rule="evenodd" d="${holed}"/>`), WAVE, { cut: true });
  assert.match(r.a, /<path fill-rule="evenodd" d="M[^M]*M[^M]*"\/>/);
});

test('a shape that only touches a curved cut, or has corners on it', () => {
  // The cut passes through [80, 30], where it runs along the diagonal, and [120, 70].
  const cases = ['M80,30L20,30L20,60Z', 'M80,30L120,70L150,20Z', 'M80,30L120,70L20,90Z', 'M60,30L80,30L120,30L120,60L60,60Z'];
  for (const cut of [WAVE, { ...WAVE, smooth: false }]) {
    for (const d of cases) for (const mode of MODES) check(d, cut, mode, random(13), `${d} ${JSON.stringify(mode)}`);
  }
});

test('a transformed shape is trimmed in its own coordinates', () => {
  // Turned, skewed, mirrored and scaled; together with its transform it lies across the cut.
  for (const matrix of [[0, 2, -2, 0, 200, 0], [-10, 3, 2, 8, 100, 40], [0.01, 0, 0, 0.01, 100, 50]]) {
    const size = matrix[0] === 0.01 ? 4000 : matrix[0] === -10 ? 5 : 45;
    const d = matrix[0] ? `M${-size},${-size}L${size},${-size}C${2 * size},0 0,${size} ${-size},${size}Z` : 'M5,5L45,5L45,95L5,95Z';
    for (const mode of MODES) assert.equal(check(d, WAVE, mode, random(17), `${matrix} ${JSON.stringify(mode)}`, matrix), 2);
  }
});

test('a cut that crosses or touches itself, or doubles back, trims nothing', () => {
  const cuts = [
    { points: [[60, 0], [150, 60], [150, 30], [60, 90]] },
    { points: [[60, 0], [150, 60], [150, 30], [60, 90]], smooth: false },
    { points: [[60, 0], [120, 50], [80, 50], [120, 50], [60, 100]], smooth: false },
  ];
  for (const cut of cuts) for (const mode of MODES) assert.equal(check(RECT, cut, mode, random(19), ''), 0);
});

test('random shapes and random curved cuts: what is shown never changes', () => {
  // More of them: SVGVS_RANDOM=<seed>,<count> node --test test/edge.test.js
  const [seed, count] = (process.env.SVGVS_RANDOM || '20261223,25').split(',').map(Number);
  const rand = random(seed);
  const at = () => [rand(-20, 220), rand(-20, 120)].map((v) => +v.toFixed(3));
  let trimmed = 0;
  for (let n = 0; n < count; n++) {
    const subs = Array.from({ length: 1 + Math.floor(rand(0, 3)) }, () => {
      let d = 'M' + at();
      for (let k = 0; k < 3 + Math.floor(rand(0, 4)); k++) d += rand(0, 1) < 0.5 ? 'L' + at() : `C${at()} ${at()} ${at()}`;
      return d + 'Z';
    });
    const size = 3 + Math.floor(rand(0, 3));
    const points = Array.from({ length: size }, (_, i) => [rand(40, 160), (100 * i) / (size - 1)].map((v) => +v.toFixed(3)));
    const cut = { points, smooth: rand(0, 1) < 0.7 };
    const mode = MODES[n % MODES.length];
    trimmed += check(subs.join(''), cut, { ...mode }, rand, `#${n} ${JSON.stringify(cut)} ${JSON.stringify(mode)}`);
  }
  assert.ok(trimmed > count * 1.5, `most of them were trimmed: ${trimmed} of ${2 * count}`);
});

test('a shape far larger than the canvas is left whole, not removed', () => {
  // The extended cut ends about a hundred diagonals out; an outline beyond that used to count as outside on both sides.
  const cut = { points: [[12, 0], [9, 8], [15, 16], [12, 24]] };
  for (const n of [4000, 12000, 15000, 1e5, 1e7]) {
    // One around everything; one that covers only the left piece, so no segment of the cut is near its box; and a turned one.
    const shapes = {
      all: `<rect x="${-n}" y="${-n}" width="${2 * n}" height="${2 * n}" fill="red"/>`,
      left: `<rect x="${-n}" y="2" width="${n + 5}" height="4" fill="red"/>`,
      turned: `<rect x="${-n}" y="${-n}" width="${2 * n}" height="${2 * n}" transform="rotate(45)" fill="red"/>`,
    };
    for (const [name, shape] of Object.entries(shapes)) for (const mode of MODES) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${shape}</svg>`;
      const { pieces } = splitSvg(svg, cut, { ...mode, prune: true, cut: true });
      const kept = pieces.filter((p) => p.svg.includes('fill="red"')).length;
      assert.ok(name === 'left' ? kept >= 1 : kept === 2, `${name} ${n} ${JSON.stringify(mode)}: ${kept} of ${pieces.length}`);
    }
  }
});
