/*
 * Trimming filled shapes at a curved cut (one with more than two points).
 *
 * A piece shows one side of the cut and, with an overlap, a band beyond it.
 * An *edge* is a line on the far side of all that, running along the whole
 * cut: the cut itself when shapes have to stop exactly on it, or else a
 * polyline that is at least `overlap` and mostly `overlap + margin` away from it. What
 * a shape has beyond the edge is replaced by the stretch of the edge between
 * the point where the outline leaves and the point where it comes back.
 *
 * Why that cannot change what the piece shows: what is shown is one connected
 * region that goes on to infinity (the cut does not cross itself), and the
 * edge never enters it. The stretch that is taken out and the one that is put
 * in form a loop outside that region. A loop cannot wind around any point of
 * an unbounded region it does not enter, so the winding number of the outline
 * stays the same at every point shown, under either fill rule.
 *
 * Whatever does not hold up to a check makes the shape stay whole.
 */

import { cubicAt, subCubic, bernsteinRoots } from './cubic.js';
import { intersectCubics } from './intersect.js';

const MAX_STEPS = 256; // chords to a cut segment
const EPS = 1e-9;

// A segment of a cut or an edge is [p0, p1] or [p0, c1, c2, p1].
const last = (s) => s[s.length - 1];
const pointOn = (s, t) => (s.length === 2
  ? [s[0][0] + (s[1][0] - s[0][0]) * t, s[0][1] + (s[1][1] - s[0][1]) * t]
  : cubicAt(s[0], { c1: s[1], c2: s[2], p: s[3] }, t));

// ---- Making an edge ----------------------------------------------------

/** 3/4 of the largest second difference: a chord over 1/n of the curve strays at most this / n^2. */
function bend(segs) {
  let worst = 0;
  for (const s of segs) {
    for (let k = 0; k + 2 < s.length; k++) {
      worst = Math.max(worst, Math.hypot(s[k][0] - 2 * s[k + 1][0] + s[k + 2][0], s[k][1] - 2 * s[k + 1][1] + s[k + 2][1]));
    }
  }
  return 0.75 * worst;
}

function flatten(segs, steps) {
  const out = [segs[0][0]];
  for (const s of segs) {
    const n = s.length === 2 ? 1 : steps;
    for (let k = 1; k <= n; k++) {
      const p = k === n ? last(s) : pointOn(s, k / n);
      const q = out[out.length - 1];
      if (p[0] !== q[0] || p[1] !== q[1]) out.push(p);
    }
  }
  return out;
}

function pointToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  const t = l ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

function segmentsApart(a, b, c, d) {
  const o = (p, q, s) => (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]);
  if ((o(a, b, c) > 0) !== (o(a, b, d) > 0) && (o(c, d, a) > 0) !== (o(c, d, b) > 0)) return 0;
  return Math.min(pointToSegment(a, c, d), pointToSegment(b, c, d), pointToSegment(c, a, b), pointToSegment(d, a, b));
}

/** Whether segment a-b comes closer than `reach` to the polyline. */
function comesNear(a, b, line, reach) {
  const x0 = Math.min(a[0], b[0]) - reach, x1 = Math.max(a[0], b[0]) + reach;
  const y0 = Math.min(a[1], b[1]) - reach, y1 = Math.max(a[1], b[1]) + reach;
  for (let i = 1; i < line.length; i++) {
    const c = line[i - 1], d = line[i];
    if ((c[0] < x0 && d[0] < x0) || (c[0] > x1 && d[0] > x1) || (c[1] < y0 && d[1] < y0) || (c[1] > y1 && d[1] > y1)) continue;
    if (segmentsApart(a, b, c, d) < reach) return true;
  }
  return false;
}

/** Whether a polyline crosses or touches itself, or may do so given that it is only within `err` of the curve. */
function meetsItself(line, err) {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    if (i + 1 < line.length) { // the next chord shares a point: only turning right back is a touch
      const c = line[i + 1];
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      if (ux * vx + uy * vy < 0 && Math.abs(ux * vy - uy * vx) <= EPS * Math.hypot(ux, uy) * Math.hypot(vx, vy)) return true;
    }
    if (comesNear(a, b, line.slice(i + 1), 2 * err + Number.MIN_VALUE)) return true;
  }
  return false;
}

/**
 * The polyline moved sideways by `by`, to the side `sign` says (1: the left of
 * travel on screen, away from side "a"). Corners are extended to where the
 * moved lines meet; on the outside of a sharp one that takes more than one
 * point, so that none is further than `by + room` from the corner.
 */
function moved(line, by, room, sign) {
  const widest = 2 * Math.acos(by / (by + room));
  const normals = [];
  for (let i = 1; i < line.length; i++) {
    const dx = line[i][0] - line[i - 1][0], dy = line[i][1] - line[i - 1][1];
    const l = Math.hypot(dx, dy);
    normals.push([(sign * dy) / l, (-sign * dx) / l]);
  }
  const out = [[line[0][0] + normals[0][0] * by, line[0][1] + normals[0][1] * by]];
  for (let i = 1; i < line.length - 1; i++) {
    const m = normals[i - 1], n = normals[i];
    const turn = Math.atan2(m[0] * n[1] - m[1] * n[0], m[0] * n[0] + m[1] * n[1]);
    const outside = turn * sign > 0;
    const parts = outside ? Math.max(1, Math.ceil(Math.abs(turn) / widest - EPS)) : 1;
    const reach = by / Math.cos(turn / parts / 2);
    if (!(Math.abs(reach) < 1e3 * by)) continue;
    for (let k = 0; k < parts; k++) {
      const a = ((k + 0.5) * turn) / parts, c = Math.cos(a), s = Math.sin(a);
      out.push([line[i][0] + (m[0] * c - m[1] * s) * reach, line[i][1] + (m[0] * s + m[1] * c) * reach]);
    }
  }
  const n = normals[normals.length - 1], e = last(line);
  out.push([e[0] + n[0] * by, e[1] + n[1] * by]);
  return out;
}

/**
 * A polyline along the cut, on the side `sign` says, that comes no closer to
 * it than `overlap` (nor to `band`, the flattened cut that the overlap is
 * drawn around). Null if there is none to be had this way.
 */
function outerLine(segs, band, sign, overlap, margin) {
  const slack = margin / 4;
  const steps = Math.max(1, Math.ceil(Math.sqrt(bend(segs) / slack)));
  if (steps > MAX_STEPS) return null;
  const line = flatten(segs, steps);
  // Where the cut bends tighter than the distance, the moved line folds back
  // towards it. Those points go, and the check below judges what is left.
  const by = overlap + margin;
  const far = (p) => !comesNear(p, p, line, by - slack);
  const out = moved(line, by, margin, sign).filter(far);
  if (out.length < 2) return null;
  const ends = [line[0], last(line)];
  if ([out[0], last(out)].some((p, k) => Math.hypot(p[0] - ends[k][0], p[1] - ends[k][1]) > 2 * by)) return null;
  for (let i = 1; i < out.length; i++) {
    if (comesNear(out[i - 1], out[i], line, overlap + slack)) return null;
    if (overlap && comesNear(out[i - 1], out[i], band, overlap)) return null;
  }
  return out;
}

/**
 * The edges of a curved cut, { a, b }: for each side of the cut, where to trim
 * the shapes of a piece on that side. Null for a side (or altogether) when
 * shapes have to be left whole.
 *
 * segments: the cut's own. geometry: what cutGeometry() made of it.
 *
 * An edge is { segs, poly, near, centre, within }: its segments, the polygon
 * that holds everything to be kept, how close to that polygon's outline a point
 * has to be for the polygon not to tell which side it is on, and the circle
 * inside which the segments are all there is to the outline. Further out they
 * stop and the ring closes the polygon, so nothing can be said there.
 */
export function makeEdge(segments, geometry, overlap, margin) {
  // A cubic cannot be moved sideways exactly, and without a margin there is no
  // room for an approximation.
  if (!margin && overlap) return null;
  const { flat, ring, centre } = geometry;
  const segs = [[flat[0], flat[1]], ...segments, [flat[flat.length - 2], last(flat)]];
  segs[segs.length - 1][0] = last(segments[segments.length - 1]);

  // A cut that crosses itself closes in regions of its own.
  const steps = 16;
  if (meetsItself(flatten(segs, steps), bend(segs) / (steps * steps))) return null;

  let size = 0;
  for (const s of segments) for (const p of s) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]));
  const bounded = (e) => {
    const ends = [e.segs[0][0], last(last(e.segs))];
    return { ...e, centre, within: Math.min(...ends.map((p) => Math.hypot(p[0] - centre[0], p[1] - centre[1]))) };
  };
  const edge = (side, sign) => {
    if (!margin) {
      const near = bend(segs) / (MAX_STEPS * MAX_STEPS) + EPS * size;
      return bounded({ segs, poly: flatten(segs, MAX_STEPS).concat(ring[side]), near });
    }
    const line = outerLine(segs, flat, sign, overlap, margin);
    return line && bounded({ segs: line.slice(1).map((p, i) => [line[i], p]), poly: line.concat(ring[side]), near: EPS * size });
  };
  return { a: edge('a', 1), b: edge('b', -1) };
}

// ---- Trimming at an edge -----------------------------------------------

/** 1 inside the polygon, -1 outside, 0 within `near` of its outline. */
function sideOf(poly, near, p) {
  let inside = false;
  const [x, y] = p;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (Math.min(a[0], b[0]) <= x + near && Math.max(a[0], b[0]) >= x - near &&
      Math.min(a[1], b[1]) <= y + near && Math.max(a[1], b[1]) >= y - near && pointToSegment(p, a, b) <= near) return 0;
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside ? 1 : -1;
}

function boxOf(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}
const apart = (a, b, by) => a[0] > b[2] + by || b[0] > a[2] + by || a[1] > b[3] + by || b[1] > a[3] + by;

/** Signed area function of the line through a and b: zero on it. */
const lineThrough = (a, b) => (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

/** How far along a-b the foot of p is: 0 at a, 1 at b. */
function along(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
}

const LOST = Symbol('leave the shape whole');

/**
 * Where a segment of a shape meets one of the edge, strictly between the ends
 * of the shape's: [{ t, u }]. A place where the edge has a corner may be found
 * for both of the segments that meet there.
 */
function meetings(shape, edge) {
  const curved = shape.length === 4;
  const found = [];
  const add = (t, u) => {
    if (t > EPS && t < 1 - EPS && u >= -EPS && u <= 1 + EPS) found.push({ t, u: Math.min(1, Math.max(0, u)) });
  };
  if (edge.length === 2) {
    const f = shape.map(lineThrough(edge[0], edge[1]));
    const ts = curved ? bernsteinRoots(...f) : (f[0] > 0) !== (f[1] > 0) ? [f[0] / (f[0] - f[1])] : [];
    for (const t of ts) add(t, along(pointOn(shape, t), edge[0], edge[1]));
  } else if (!curved) {
    const f = edge.map(lineThrough(shape[0], shape[1]));
    const reach = EPS * Math.hypot(shape[1][0] - shape[0][0], shape[1][1] - shape[0][1]) ** 2;
    const us = bernsteinRoots(...f);
    if (Math.abs(f[0]) <= reach) us.push(0);
    if (Math.abs(f[3]) <= reach) us.push(1);
    for (const u of us) add(along(pointOn(edge, u), shape[0], shape[1]), u);
  } else {
    const hits = intersectCubics(shape, edge);
    if (!hits) throw LOST; // they run along each other
    for (const { t, u } of hits) add(t, u);
  }
  return found;
}

/** The place on the edge nearest to p, which has to be on it: { i, u }. */
function locate(p, segs, reach) {
  let best = null;
  segs.forEach((s, i) => {
    const at = (u) => { const q = pointOn(s, u); return Math.hypot(q[0] - p[0], q[1] - p[1]); };
    let u;
    if (s.length === 2) u = Math.min(1, Math.max(0, along(p, s[0], s[1])));
    else {
      u = 0;
      for (let k = 1; k <= 64; k++) if (at(k / 64) < at(u)) u = k / 64;
      let lo = Math.max(0, u - 1 / 64), hi = Math.min(1, u + 1 / 64);
      for (let k = 0; k < 80; k++) {
        const m = lo + (hi - lo) / 3, n = hi - (hi - lo) / 3;
        if (at(m) < at(n)) hi = n; else lo = m;
      }
      u = (lo + hi) / 2;
    }
    const d = at(u);
    if (!best || d < best.d) best = { i, u, d };
  });
  if (!best || best.d > reach) throw LOST;
  return best;
}

/** The edge between two places on it, as the segments of a shape from point `a` to point `b`. */
function stretch(segs, from, to, a, b) {
  const back = from.i > to.i || (from.i === to.i && from.u > to.u);
  const [lo, hi] = back ? [to, from] : [from, to];
  const parts = [];
  for (let i = lo.i; i <= hi.i; i++) {
    const s = segs[i];
    const u0 = i === lo.i ? lo.u : 0, u1 = i === hi.i ? hi.u : 1;
    if (u1 - u0 < 1e-12) continue;
    parts.push(s.length === 2 ? [pointOn(s, u0), pointOn(s, u1)] : subCubic(s[0], { c1: s[1], c2: s[2], p: s[3] }, u0, u1));
  }
  if (back) { parts.reverse(); for (const p of parts) p.reverse(); }
  if (!parts.length) parts.push([a, b]);
  last(parts)[last(parts).length - 1] = b;
  return parts.map((p) => (p.length === 2 ? { p: p[1] } : { c1: p[1], c2: p[2], p: p[3] }));
}

/** One subpath: itself if nothing goes, null if nothing stays. */
function trimSub(sub, segs, side, reach) {
  const parts = []; // { from, seg, inside, start, end }: start and end say where on the edge, if known
  const outline = sub.segs.slice();
  const end = outline.length ? last(outline).p : sub.start;
  if (end[0] !== sub.start[0] || end[1] !== sub.start[1]) outline.push({ p: sub.start }); // the closing edge
  let p0 = sub.start;
  for (const g of outline) {
    const s = g.c1 ? [p0, g.c1, g.c2, g.p] : [p0, g.p];
    const box = boxOf(s);
    const stops = [{ t: 0 }];
    const hits = [];
    if (box[0] !== box[2] || box[1] !== box[3]) {
      segs.forEach(({ seg, box: b }, i) => {
        if (!apart(box, b, reach)) for (const { t, u } of meetings(s, seg)) hits.push({ t, at: { i, u } });
      });
    }
    hits.sort((a, b) => a.t - b.t);
    for (const h of hits) if (h.t - last(stops).t > EPS) stops.push(h);
    stops.push({ t: 1 });
    for (let k = 1; k < stops.length; k++) {
      const a = stops[k - 1], b = stops[k];
      const whole = stops.length === 2;
      const from = k === 1 ? p0 : last(parts).seg.p;
      const to = k === stops.length - 1 ? g.p : pointOn(s, b.t);
      let seg = whole ? g : { p: to };
      if (!whole && g.c1) { const P = subCubic(p0, g, a.t, b.t); seg = { c1: P[1], c2: P[2], p: to }; }
      // The whole part is on one side. Points on the edge itself do not say
      // which; a part with nothing but those is as good inside.
      const votes = new Set([0.5, 0.25, 0.75, 0.1, 0.9].map((f) => side(pointOn(s, a.t + (b.t - a.t) * f))));
      if (votes.has(1) && votes.has(-1)) throw LOST;
      parts.push({ from, seg, inside: !votes.has(-1), start: a.at, end: b.at });
    }
    p0 = g.p;
  }
  if (!parts.some((p) => !p.inside)) return parts.length || side(sub.start) >= 0 ? sub : null;
  const first = parts.findIndex((p) => p.inside);
  if (first < 0) return null;

  const plain = segs.map((x) => x.seg);
  const out = { start: parts[first].from, segs: [] };
  for (let k = 0; k < parts.length; k++) {
    const part = parts[(first + k) % parts.length];
    if (part.inside) { out.segs.push(part.seg); continue; }
    // Everything up to the next part inside is one excursion.
    let back = part;
    while (k + 1 < parts.length && !parts[(first + k + 1) % parts.length].inside) back = parts[(first + ++k) % parts.length];
    const from = part.start || locate(part.from, plain, reach);
    const to = back.end || locate(back.seg.p, plain, reach);
    for (const seg of stretch(plain, from, to, part.from, back.seg.p)) out.segs.push(seg);
  }
  return out;
}

/**
 * Trim the subpaths of a shape at an edge. They are in the shape's own
 * coordinates, which `ctm` takes to the edge's; the edge is brought to them,
 * so that what is not trimmed keeps its numbers.
 *
 * Returns `subs` itself if nothing changed, or null if the shape has to be
 * left as it is.
 */
export function trimAtEdge(subs, edge, ctm) {
  const [a, b, c, d, e, f] = ctm;
  const det = a * d - b * c;
  const toShape = (p) => [(d * (p[0] - e) - c * (p[1] - f)) / det, (a * (p[1] - f) - b * (p[0] - e)) / det];
  const toEdge = (p) => [a * p[0] + c * p[1] + e, b * p[0] + d * p[1] + f];
  const side = (p) => sideOf(edge.poly, edge.near, toEdge(p));

  const points = subs.flatMap((s) => [s.start, ...s.segs.flatMap((g) => (g.c1 ? [g.c1, g.c2, g.p] : [g.p]))]);
  const box = boxOf(points);
  // Not `>=`: a box that is not a number has to be left alone too.
  const covered = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(toEdge)
    .every((p) => Math.hypot(p[0] - edge.centre[0], p[1] - edge.centre[1]) < edge.within);
  if (!covered) return null;
  const reach = 1e-6 * Math.hypot(box[2] - box[0], box[3] - box[1]);
  const all = edge.segs.map((s) => { const seg = s.map(toShape); return { seg, box: boxOf(seg) }; });
  if (all.every((s) => apart(box, s.box, reach))) return side(subs[0].start) < 0 ? [] : subs;

  try {
    const out = [];
    let changed = false;
    for (const sub of subs) {
      const t = trimSub(sub, all, side, reach);
      if (t !== sub) changed = true;
      if (t) out.push(t);
    }
    return changed ? out : subs;
  } catch (x) {
    if (x === LOST) return null;
    throw x;
  }
}
