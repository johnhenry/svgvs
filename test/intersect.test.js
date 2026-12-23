import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intersectCubics } from '../src/intersect.js';

const line = (p, q) => [p, [p[0] + (q[0] - p[0]) / 3, p[1] + (q[1] - p[1]) / 3],
  [p[0] + (2 * (q[0] - p[0])) / 3, p[1] + (2 * (q[1] - p[1])) / 3], q];
const ARCH = [[0, 0], [0, 100], [100, 100], [100, 0]]; // highest at (50, 75)
const near = (a, b, tol = 1e-5) => assert.ok(Math.abs(a - b) <= tol, a + ' is not ' + b);

test('intersect: a crossing is found where it is, with both parameters', () => {
  const r = intersectCubics(line([0, 0], [100, 100]), line([0, 100], [100, 0]));
  assert.equal(r.length, 1);
  near(r[0].t, 0.5); near(r[0].u, 0.5); near(r[0].x, 50); near(r[0].y, 50);
});

test('intersect: every crossing of two curves, in order along the first', () => {
  const two = intersectCubics(ARCH, line([-10, 30], [110, 30]));
  assert.equal(two.length, 2);
  assert.ok(two[0].t < two[1].t);
  for (const hit of two) near(hit.y, 30);
  // An S against its mirror image: nine, the most two cubics can have. Three
  // of them (the ends and the middle) lie on the diagonal of symmetry.
  const s = [[0, 0], [100, 300], [0, -200], [100, 100]];
  const nine = intersectCubics(s, s.map(([x, y]) => [y, x]));
  assert.equal(nine.length, 9);
  assert.equal(nine.filter((hit) => Math.abs(hit.x - hit.y) < 1e-6).length, 3);
});

test('intersect: a tangent touch counts once and a near miss not at all', () => {
  const touch = intersectCubics(ARCH, line([-10, 75], [110, 75]));
  assert.equal(touch.length, 1);
  near(touch[0].t, 0.5, 1e-3); near(touch[0].x, 50, 0.1);
  assert.deepEqual(intersectCubics(ARCH, line([-10, 75.001], [110, 75.001])), []);
  // Just inside, it is two crossings.
  assert.equal(intersectCubics(ARCH, line([-10, 74.999], [110, 74.999])).length, 2);
});

test('intersect: curves that do not reach each other', () => {
  assert.deepEqual(intersectCubics(ARCH, line([0, 90], [100, 90])), []);
  assert.deepEqual(intersectCubics(ARCH, line([200, 0], [300, 100])), []);
});

test('intersect: a shared endpoint counts once', () => {
  const r = intersectCubics(ARCH, line([100, 0], [200, 50]));
  assert.equal(r.length, 1);
  near(r[0].t, 1); near(r[0].u, 0);
});

test('intersect: a loop crossed at its knot gives both passes', () => {
  const loop = [[0, 0], [150, 100], [-50, 100], [100, 0]];
  const self = intersectCubics(loop, line([50, -10], [50, 100]));
  assert.equal(self.length, 3); // the knot twice, the top once
});

test('intersect: curves that run along each other give null, not a list', () => {
  assert.equal(intersectCubics(ARCH, ARCH), null);
  assert.equal(intersectCubics(line([0, 0], [100, 0]), line([50, 0], [150, 0])), null);
});

test('intersect: the answer does not depend on the scale', () => {
  for (const k of [1e-4, 1, 1e6]) {
    const big = ARCH.map(([x, y]) => [x * k, y * k]);
    const r = intersectCubics(big, line([-10 * k, 30 * k], [110 * k, 30 * k]));
    assert.equal(r.length, 2);
    near(r[0].y / k, 30);
  }
});
