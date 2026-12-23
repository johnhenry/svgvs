/*
 * Where two cubic Béziers meet. Internal: the first step towards trimming
 * shapes that cross a curved cut (issue #6). Nothing calls it yet.
 *
 * A curve is [p0, c1, c2, p1], each point [x, y], like a smooth cut's
 * segments. A straight line is the cubic with its control points at one and
 * two thirds of the way, which keeps its parameter proportional to length.
 */

const TOLERANCE = 1e-8;   // of the size of the two curves together
const MAX_PAIRS = 200000; // subdivision budget
const MAX_SPAN = 0.02;    // one contact spread over more of a curve than this is an overlap

const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];

function at(s, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [
    a * s[0][0] + b * s[1][0] + c * s[2][0] + d * s[3][0],
    a * s[0][1] + b * s[1][1] + c * s[2][1] + d * s[3][1],
  ];
}

function halves(s) {
  const [p0, p1, p2, p3] = s;
  const a = mid(p0, p1), b = mid(p1, p2), c = mid(p2, p3);
  const d = mid(a, b), e = mid(b, c);
  const m = mid(d, e);
  return [[p0, a, d, m], [m, e, c, p3]];
}

function box(s) {
  const xs = s.map((p) => p[0]), ys = s.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** How far the curve can be from its chord walked at constant speed. */
function bend(s) {
  let worst = 0;
  for (let k = 0; k < 2; k++) {
    worst = Math.max(worst, Math.hypot(s[k][0] - 2 * s[k + 1][0] + s[k + 2][0], s[k][1] - 2 * s[k + 1][1] + s[k + 2][1]));
  }
  return 0.75 * worst;
}

const gap = (a, b, t, u) => {
  const p = at(a, t), q = at(b, u);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
};

const clamp = (v) => Math.min(1, Math.max(0, v));

/**
 * Where two segments come within `reach`, as [fraction of p, fraction of q].
 * Segments running along each other give both ends of the shared stretch.
 */
function contacts(p0, p1, q0, q1, reach) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
  const ex = q1[0] - q0[0], ey = q1[1] - q0[1];
  const tries = [];
  const det = dx * ey - dy * ex;
  if (det) {
    const s = ((q0[0] - p0[0]) * ey - (q0[1] - p0[1]) * ex) / det;
    const u = ((q0[0] - p0[0]) * dy - (q0[1] - p0[1]) * dx) / det;
    if (s >= 0 && s <= 1 && u >= 0 && u <= 1) tries.push([s, u]);
  }
  // Otherwise the closest pair includes an end of one of them.
  const onto = (x, a, vx, vy) => {
    const l = vx * vx + vy * vy;
    return l ? clamp(((x[0] - a[0]) * vx + (x[1] - a[1]) * vy) / l) : 0;
  };
  tries.push([0, onto(p0, q0, ex, ey)], [1, onto(p1, q0, ex, ey)], [onto(q0, p0, dx, dy), 0], [onto(q1, p0, dx, dy), 1]);
  return tries.filter(([s, u]) => Math.hypot(p0[0] + dx * s - q0[0] - ex * u, p0[1] + dy * s - q0[1] - ey * u) <= reach);
}

/**
 * Whether the curves stay within `reach` all the way from one find to another.
 * One midpoint is not enough: it can be a third, separate meeting.
 */
const together = (a, b, p, q, reach) => [0.25, 0.5, 0.75].every(
  (f) => gap(a, b, p.t + (q.t - p.t) * f, p.u + (q.u - p.u) * f) <= reach);

/** Newton steps on a(t) = b(u), kept only while they bring the points closer. */
function polish(a, b, hit) {
  const slope = (s, t) => {
    const u = 1 - t;
    return [0, 1].map((k) => 3 * (u * u * (s[1][k] - s[0][k]) + 2 * u * t * (s[2][k] - s[1][k]) + t * t * (s[3][k] - s[2][k])));
  };
  for (let i = 0; i < 8 && hit.d > 0; i++) {
    const p = at(a, hit.t), q = at(b, hit.u);
    const da = slope(a, hit.t), db = slope(b, hit.u);
    const det = da[1] * db[0] - da[0] * db[1];
    if (!det) break;
    const fx = p[0] - q[0], fy = p[1] - q[1];
    const t = clamp(hit.t + (fx * db[1] - fy * db[0]) / det);
    const u = clamp(hit.u + (fx * da[1] - fy * da[0]) / det);
    const d = gap(a, b, t, u);
    if (!(d < hit.d)) break;
    hit = { t, u, d };
  }
  return hit;
}

/**
 * The places where cubic `a` meets cubic `b`, as [{ t, u, x, y }] in order
 * along `a`: a(t) and b(u) are the same point to within 1e-8 of the size of
 * the curves. Crossings, touches and shared endpoints all count, once each.
 *
 * Returns null when the answer is not a set of separate points (the curves
 * run along each other) or cannot be worked out within the budget. A caller
 * trimming a shape must then leave it whole.
 */
export function intersectCubics(a, b) {
  const all = box(a.concat(b));
  const tol = Math.hypot(all[2] - all[0], all[3] - all[1]) * TOLERANCE;
  if (!(tol > 0)) return null; // both are the same single point, or not numbers

  const found = [];
  const stack = [[a, 0, 1, b, 0, 1]];
  for (let n = 0; stack.length; n++) {
    if (n >= MAX_PAIRS) return null;
    const [p, t0, t1, q, u0, u1] = stack.pop();
    const m = box(p), k = box(q);
    if (m[0] > k[2] + tol || k[0] > m[2] + tol || m[1] > k[3] + tol || k[1] > m[3] + tol) continue;
    const bp = bend(p), bq = bend(q);
    if (bp <= tol && bq <= tol) {
      for (const [s, v] of contacts(p[0], p[3], q[0], q[3], 3 * tol)) {
        const t = t0 + (t1 - t0) * s, u = u0 + (u1 - u0) * v;
        found.push({ t, u, d: gap(a, b, t, u) });
      }
    } else if (bp >= bq) {
      const [l, r] = halves(p);
      const tm = (t0 + t1) / 2;
      stack.push([l, t0, tm, q, u0, u1], [r, tm, t1, q, u0, u1]);
    } else {
      const [l, r] = halves(q);
      const um = (u0 + u1) / 2;
      stack.push([p, t0, t1, l, u0, um], [p, t0, t1, r, um, u1]);
    }
  }

  // Neighbouring finds are one contact if the curves stay together between them.
  found.sort((p, q) => p.t - q.t || p.u - q.u);
  const groups = [];
  for (const hit of found) {
    const g = groups.find((x) => together(a, b, x.last, hit, 4 * tol));
    if (!g) {
      groups.push({ first: hit, last: hit, best: hit });
      continue;
    }
    g.last = hit;
    if (hit.d < g.best.d) g.best = hit;
    if (hit.t - g.first.t > MAX_SPAN || Math.abs(hit.u - g.first.u) > MAX_SPAN) return null;
  }

  return groups.map((g) => {
    const { t, u } = polish(a, b, g.best);
    const [x, y] = at(a, t);
    return { t, u, x, y };
  }).sort((p, q) => p.t - q.t);
}
