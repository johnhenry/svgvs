/*
 * svgvs (scalable vector graphics visual segmentation): split an SVG into
 * independent SVG files along one or more cuts.
 *
 * Each piece is the original document, byte for byte, with its content wrapped
 * in a group that is clipped to that piece. Nothing is converted: text stays
 * text, strokes stay strokes, CSS, filters and animations keep working. The
 * rest of the geometry is still in each file, hidden by the clip.
 *
 * Works on strings only (no DOM), so it runs the same in Node and browsers.
 *
 *   import { splitSvg } from '@johnhenry/svgvs';
 *
 *   const { pieces } = splitSvg(svgText, [
 *     { x1: '50%', y1: 0, x2: '50%', y2: '100%' },                  // straight line
 *     { points: [[0, '50%'], ['50%', '30%'], ['100%', '50%']] },    // curve through points
 *   ]);
 *   pieces.forEach((p) => save(p.key + '.svg', p.svg));
 *
 * A cut is a straight line { x1, y1, x2, y2 } or { points, smooth }: a path
 * through two or more points, curved (the default) or with straight segments
 * (smooth: false). Coordinates are in the root's user units (viewBox units);
 * a string ending in % is relative to the canvas. A cut is extended straight
 * from both ends, so it always divides the whole picture in two: side "a" is
 * on the right-hand side when travelling from the first point to the last
 * (for a line drawn top to bottom, "a" is the left of the picture).
 *
 * With several cuts, each piece is one combination of sides, named by one
 * letter per cut ("ab" = side a of the first cut, side b of the second).
 */

import { analyze, reducePiece } from './reduce.js';
import { makeEdge } from './edge.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const WS = /\s/;

// ---- Root tag scanner -------------------------------------------------

/**
 * Where the root's closing tag starts: the last `</name` after `from` that is
 * not inside a comment, CDATA section or processing instruction, or -1.
 */
function findCloseTag(text, name, from) {
  const tag = '</' + name;
  const skips = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>']];
  let found = -1;
  for (let i = text.indexOf('<', from); i >= 0; i = text.indexOf('<', i)) {
    const skip = skips.find((s) => text.startsWith(s[0], i));
    if (skip) {
      const e = text.indexOf(skip[1], i + skip[0].length);
      i = e < 0 ? i + 1 : e + skip[1].length;
      continue;
    }
    if (text.startsWith(tag, i) && /[\s>]/.test(text[i + tag.length] || '')) found = i;
    i++;
  }
  return found;
}

/** Find and parse the root element's open tag without a DOM. */
function parseRoot(text) {
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  // Skip the prolog: XML declaration, comments, processing instructions, DOCTYPE.
  for (;;) {
    while (i < n && WS.test(text[i])) i++;
    if (text.startsWith('<?', i)) {
      const e = text.indexOf('?>', i);
      if (e < 0) throw new Error('Unterminated processing instruction');
      i = e + 2;
    } else if (text.startsWith('<!--', i)) {
      const e = text.indexOf('-->', i);
      if (e < 0) throw new Error('Unterminated comment');
      i = e + 3;
    } else if (text.startsWith('<!', i)) {
      let depth = 0;
      let quote = null;
      i += 2;
      for (; i < n; i++) {
        const c = text[i];
        if (quote) {
          if (c === quote) quote = null;
        } else if (text.startsWith('<!--', i)) {
          const e = text.indexOf('-->', i);
          if (e < 0) throw new Error('Unterminated comment');
          i = e + 2;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      if (i >= n) throw new Error('Unterminated DOCTYPE');
      i++;
    } else break;
  }

  if (text[i] !== '<') throw new Error('No SVG root element found');
  const start = i;
  i++;
  const nameStart = i;
  while (i < n && !WS.test(text[i]) && text[i] !== '>' && text[i] !== '/') i++;
  const name = text.slice(nameStart, i);
  if (name.split(':').pop() !== 'svg') {
    throw new Error('Root element is <' + name + '>, expected <svg>');
  }

  const attrs = [];
  let selfClosing = false;
  let attrsEnd = -1;
  for (;;) {
    while (i < n && WS.test(text[i])) i++;
    if (i >= n) throw new Error('Unterminated <svg> tag');
    if (text[i] === '>') { attrsEnd = i; i++; break; }
    if (text[i] === '/' && text[i + 1] === '>') { attrsEnd = i; selfClosing = true; i += 2; break; }
    const aStart = i;
    while (i < n && !WS.test(text[i]) && text[i] !== '=' && text[i] !== '>' && text[i] !== '/') i++;
    const aName = text.slice(aStart, i);
    if (!aName) throw new Error('Malformed <svg> tag');
    while (i < n && WS.test(text[i])) i++;
    let value = '';
    if (text[i] === '=') {
      i++;
      while (i < n && WS.test(text[i])) i++;
      const q = text[i];
      if (q !== '"' && q !== "'") throw new Error('Unquoted attribute value on <svg>');
      const e = text.indexOf(q, i + 1);
      if (e < 0) throw new Error('Unterminated attribute value on <svg>');
      value = text.slice(i + 1, e);
      i = e + 1;
    }
    attrs.push({ name: aName, value: value, start: aStart, end: i });
  }

  const prefix = name.includes(':') ? name.slice(0, name.indexOf(':') + 1) : '';
  let closeStart = -1;
  if (!selfClosing) {
    closeStart = findCloseTag(text, name, i);
    if (closeStart < 0) throw new Error('Missing </' + name + '> closing tag');
  }
  return { start, end: i, name, prefix, attrs, selfClosing, attrsEnd, closeStart };
}

function getAttr(root, name) {
  const a = root.attrs.find((x) => x.name === name);
  return a ? a.value : null;
}

function escapeAttr(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

/**
 * Return the root open tag with attributes changed.
 * edits: { name: value } sets or adds, { name: null } removes.
 * The tag is always returned in open (not self-closing) form.
 */
function editOpenTag(text, root, edits) {
  const base = root.start;
  let tag = text.slice(root.start, root.end);
  const close = root.attrsEnd - base;
  let appended = '';
  const replacements = [];
  for (const key of Object.keys(edits)) {
    const value = edits[key];
    const existing = root.attrs.find((x) => x.name === key);
    if (existing) replacements.push({ a: existing, value });
    else if (value !== null) appended += ' ' + key + '="' + escapeAttr(value) + '"';
  }
  // Apply from the end of the tag backwards so earlier offsets stay valid.
  tag = tag.slice(0, close) + appended + '>';
  replacements.sort((p, q) => q.a.start - p.a.start);
  for (const r of replacements) {
    let s = r.a.start - base;
    const e = r.a.end - base;
    if (r.value === null) {
      while (s > 0 && WS.test(tag[s - 1])) s--;
      tag = tag.slice(0, s) + tag.slice(e);
    } else {
      tag = tag.slice(0, s) + r.a.name + '="' + escapeAttr(r.value) + '"' + tag.slice(e);
    }
  }
  return tag;
}

// ---- Canvas -----------------------------------------------------------

const UNIT_PX = { '': 1, px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, q: 96 / 101.6 };
const LENGTH_RE = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i;

function parseLength(str) {
  if (str == null) return null;
  const m = LENGTH_RE.exec(str);
  if (!m) return null;
  const f = UNIT_PX[m[2].toLowerCase()];
  if (f === undefined) return null; // %, em, ex...: not resolvable here
  const v = parseFloat(m[1]) * f;
  return v > 0 ? v : null;
}

function parseViewBox(str) {
  if (str == null) return null;
  const p = str.trim().split(/[\s,]+/).map(Number);
  if (p.length !== 4 || p.some((v) => !isFinite(v)) || p[2] <= 0 || p[3] <= 0) return null;
  return { x: p[0], y: p[1], width: p[2], height: p[3] };
}

function canvasOf(root) {
  const vb = parseViewBox(getAttr(root, 'viewBox'));
  if (vb) return Object.assign(vb, { source: 'viewBox' });
  const w = parseLength(getAttr(root, 'width'));
  const h = parseLength(getAttr(root, 'height'));
  return {
    x: 0, y: 0,
    width: w || 300, height: h || 150,
    source: w && h ? 'size' : 'default', // 'default': size unknown, guessed
  };
}

/** The user-space rectangle the SVG draws into: { x, y, width, height, source }. */
export function getCanvas(svgText) {
  return canvasOf(parseRoot(svgText));
}

// ---- Geometry ---------------------------------------------------------

const TAU = Math.PI * 2;
const CURVE_STEPS = 24;

function num(v) {
  return String(+v.toPrecision(8));
}
const pt = (p) => num(p[0]) + ',' + num(p[1]);

// A whole number, optionally followed by % (of the canvas) or px (a user unit).
const COORD_RE = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%|px)?\s*$/i;

function resolveCoord(v, origin, size) {
  if (typeof v === 'string') {
    const m = COORD_RE.exec(v);
    v = m ? parseFloat(m[1]) : NaN;
    if (m && m[2] === '%') v = origin + (v / 100) * size;
  }
  if (typeof v !== 'number' || !isFinite(v)) throw new Error('Invalid cut coordinate');
  return v;
}

/** Any accepted cut form -> { points: [[x, y], ...], smooth }. */
function normalizeCut(cut, canvas) {
  let raw;
  let smooth = true;
  if (Array.isArray(cut)) raw = cut;
  else if (cut && Array.isArray(cut.points)) { raw = cut.points; smooth = cut.smooth !== false; }
  else if (cut && cut.x1 !== undefined) raw = [[cut.x1, cut.y1], [cut.x2, cut.y2]];
  else throw new Error('A cut must be { x1, y1, x2, y2 } or { points }');
  const points = [];
  for (const p of raw) {
    const q = Array.isArray(p)
      ? [resolveCoord(p[0], canvas.x, canvas.width), resolveCoord(p[1], canvas.y, canvas.height)]
      : [resolveCoord(p.x, canvas.x, canvas.width), resolveCoord(p.y, canvas.y, canvas.height)];
    const last = points[points.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) points.push(q);
  }
  if (points.length < 2) throw new Error('A cut needs at least two different points');
  return { points, smooth: smooth && points.length > 2 };
}

/** Segments of a cut: [p0, p1] lines, or [p0, c1, c2, p1] cubic Béziers (Catmull-Rom). */
function segmentsOf(cut) {
  const P = cut.points;
  const n = P.length;
  const segs = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = P[i];
    const p1 = P[i + 1];
    if (!cut.smooth) { segs.push([p0, p1]); continue; }
    const pm = P[Math.max(i - 1, 0)];
    const pn = P[Math.min(i + 2, n - 1)];
    segs.push([
      p0,
      [p0[0] + (p1[0] - pm[0]) / 6, p0[1] + (p1[1] - pm[1]) / 6],
      [p1[0] - (pn[0] - p0[0]) / 6, p1[1] - (pn[1] - p0[1]) / 6],
      p1,
    ]);
  }
  return segs;
}

function bezierAt(s, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [
    a * s[0][0] + b * s[1][0] + c * s[2][0] + d * s[3][0],
    a * s[0][1] + b * s[1][1] + c * s[2][1] + d * s[3][1],
  ];
}

/**
 * How far the flattened cut (CURVE_STEPS chords to a segment) can lie from
 * the curve itself, which is what the clip path follows. A chord over a
 * parameter step h strays at most h^2 / 8 times the largest second derivative.
 */
function flatteningError(cut) {
  let worst = 0;
  for (const s of segmentsOf(cut)) {
    if (s.length !== 4) continue;
    for (let k = 0; k < 2; k++) {
      worst = Math.max(worst, Math.hypot(s[k][0] - 2 * s[k + 1][0] + s[k + 2][0], s[k][1] - 2 * s[k + 1][1] + s[k + 2][1]));
    }
  }
  return (0.75 * worst) / (CURVE_STEPS * CURVE_STEPS);
}

function pointInPolygon(poly, x, y) { // even-odd
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Everything needed to clip to either side of a cut.
 *
 * The cut is extended straight from both ends to far outside the canvas,
 * then closed around a distant ring: one way round for one side, the other
 * way for the other. Filled with the even-odd rule, the two shapes are exact
 * complements, even if the cut crosses itself.
 */
function cutGeometry(cut, canvas) {
  const P = cut.points;
  const n = P.length;
  const cx = canvas.x + canvas.width / 2;
  const cy = canvas.y + canvas.height / 2;
  let far = 0;
  for (const p of P) far = Math.max(far, Math.hypot(p[0] - cx, p[1] - cy));
  const reach = 100 * (Math.hypot(canvas.width, canvas.height) + far);
  const unit = (a, b) => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const ds = unit(P[0], P[1]);
  const de = unit(P[n - 2], P[n - 1]);
  const farS = [P[0][0] - ds[0] * reach, P[0][1] - ds[1] * reach];
  const farE = [P[n - 1][0] + de[0] * reach, P[n - 1][1] + de[1] * reach];

  let open = 'M' + pt(farS) + 'L' + pt(P[0]);
  const flat = [farS, P[0]];
  const mids = [];
  for (const s of segmentsOf(cut)) {
    if (s.length === 2) {
      open += 'L' + pt(s[1]);
      flat.push(s[1]);
      mids.push([(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2]);
    } else {
      open += 'C' + pt(s[1]) + ' ' + pt(s[2]) + ' ' + pt(s[3]);
      for (let k = 1; k <= CURVE_STEPS; k++) flat.push(bezierAt(s, k / CURVE_STEPS));
      mids.push(bezierAt(s, 0.5));
    }
  }
  open += 'L' + pt(farE);
  flat.push(farE);

  const ringR = 3 * reach;
  const aE = Math.atan2(farE[1] - cy, farE[0] - cx);
  const aS = Math.atan2(farS[1] - cy, farS[0] - cx);
  const forward = (((aS - aE) % TAU) + TAU) % TAU;
  const closure = (dir) => {
    const delta = dir > 0 ? forward : TAU - forward;
    const steps = Math.max(1, Math.ceil(delta / (Math.PI / 4)));
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const ang = aE + (dir * delta * i) / steps;
      out.push([cx + Math.cos(ang) * ringR, cy + Math.sin(ang) * ringR]);
    }
    return out;
  };
  const plus = closure(1);
  const minus = closure(-1);
  const polyPlus = flat.concat(plus);
  const polyMinus = flat.concat(minus);

  // Side "a" is on the right-hand side of travel: test a point just off the first segment.
  const s0 = flat[1], s1 = flat[2];
  const len = Math.hypot(s1[0] - s0[0], s1[1] - s0[1]);
  const eps = Math.min(len / 2, 1e-4 * Math.hypot(canvas.width, canvas.height));
  const tx = (s0[0] + s1[0]) / 2 + (-(s1[1] - s0[1]) / len) * eps;
  const ty = (s0[1] + s1[1]) / 2 + ((s1[0] - s0[0]) / len) * eps;
  const plusIsA = pointInPolygon(polyPlus, tx, ty);
  const close = (ring) => open + ring.map((p) => 'L' + pt(p)).join('') + 'Z';
  return {
    open, flat, mids, centre: [cx, cy],
    straight: n === 2,
    d: { a: close(plusIsA ? plus : minus), b: close(plusIsA ? minus : plus) },
    poly: { a: plusIsA ? polyPlus : polyMinus, b: plusIsA ? polyMinus : polyPlus },
    ring: { a: plusIsA ? plus : minus, b: plusIsA ? minus : plus },
  };
}

/** A band of half-width `o` around the (flattened) cut: quads joined by circles. */
function bandPath(flat, o) {
  let d = '';
  const r = num(o);
  for (let i = 0; i < flat.length - 1; i++) {
    const p = flat[i], q = flat[i + 1];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!len) continue;
    const nx = (-(q[1] - p[1]) / len) * o;
    const ny = ((q[0] - p[0]) / len) * o;
    d += 'M' + pt([p[0] + nx, p[1] + ny]) + 'L' + pt([q[0] + nx, q[1] + ny]) +
      'L' + pt([q[0] - nx, q[1] - ny]) + 'L' + pt([p[0] - nx, p[1] - ny]) + 'Z';
  }
  // Same winding direction as the quads, so everything unions under nonzero fill.
  for (let i = 1; i < flat.length - 1; i++) {
    d += 'M' + pt([flat[i][0] - o, flat[i][1]]) +
      'a' + r + ',' + r + ' 0 1,0 ' + num(2 * o) + ',0a' + r + ',' + r + ' 0 1,0 ' + num(-2 * o) + ',0Z';
  }
  return d;
}

// ---- Pieces -----------------------------------------------------------

function clipConvex(poly, p0, nx, ny, offset) {
  const dist = (p) => (p[0] - p0[0]) * nx + (p[1] - p0[1]) * ny + offset; // >= 0 is inside
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const next = poly[(i + 1) % poly.length];
    const dc = dist(cur);
    const dn = dist(next);
    if (dc >= 0) out.push(cur);
    if ((dc >= 0) !== (dn >= 0)) {
      const t = dc / (dc - dn);
      out.push([cur[0] + (next[0] - cur[0]) * t, cur[1] + (next[1] - cur[1]) * t]);
    }
  }
  return out;
}

/** All cuts are straight lines: exact pieces by convex clipping. */
function exactPieces(cuts, canvas, overlap) {
  const rect = [
    [canvas.x, canvas.y], [canvas.x + canvas.width, canvas.y],
    [canvas.x + canvas.width, canvas.y + canvas.height], [canvas.x, canvas.y + canvas.height],
  ];
  const total = canvas.width * canvas.height;
  const out = [];
  (function recurse(i, key, poly) {
    if (i === cuts.length) {
      let area = 0, sx = 0, sy = 0;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length];
        const cr = a[0] * b[1] - b[0] * a[1];
        area += cr; sx += (a[0] + b[0]) * cr; sy += (a[1] + b[1]) * cr;
        x0 = Math.min(x0, a[0]); y0 = Math.min(y0, a[1]); x1 = Math.max(x1, a[0]); y1 = Math.max(y1, a[1]);
      }
      area /= 2;
      if (Math.abs(area) <= 1e-12 * total) return;
      out.push({
        key,
        bounds: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
        centroid: { x: sx / (6 * area), y: sy / (6 * area) },
        area: Math.abs(area) / total,
      });
      return;
    }
    const P = cuts[i].points;
    const len = Math.hypot(P[1][0] - P[0][0], P[1][1] - P[0][1]);
    const nx = -(P[1][1] - P[0][1]) / len;
    const ny = (P[1][0] - P[0][0]) / len;
    for (const side of ['a', 'b']) {
      const s = side === 'a' ? 1 : -1;
      const part = clipConvex(poly, P[0], nx * s, ny * s, overlap);
      if (part.length >= 3) recurse(i + 1, key + side, part);
    }
  })(0, '', rect);
  return out;
}

/** Curved cuts: find the pieces by sampling a grid over the canvas. */
function sampledPieces(geoms, canvas, overlap, resolution) {
  const big = Math.max(canvas.width, canvas.height);
  const cell = big / resolution;
  const nx = Math.max(1, Math.round(canvas.width / cell));
  const ny = Math.max(1, Math.round(canvas.height / cell));
  const cw = canvas.width / nx;
  const ch = canvas.height / ny;
  const map = new Map();
  for (let j = 0; j < ny; j++) {
    const y = canvas.y + (j + 0.5) * ch;
    for (let i = 0; i < nx; i++) {
      const x = canvas.x + (i + 0.5) * cw;
      let key = '';
      for (const g of geoms) key += pointInPolygon(g.poly.a, x, y) ? 'a' : 'b';
      let m = map.get(key);
      if (!m) map.set(key, (m = { n: 0, sx: 0, sy: 0, x0: x, y0: y, x1: x, y1: y }));
      m.n++; m.sx += x; m.sy += y;
      if (x < m.x0) m.x0 = x; if (x > m.x1) m.x1 = x;
      if (y < m.y0) m.y0 = y; if (y > m.y1) m.y1 = y;
    }
  }
  const out = [];
  const right = canvas.x + canvas.width;
  const bottom = canvas.y + canvas.height;
  for (const [key, m] of map) {
    // Pad by one cell (the sampling error) plus the overlap, inside the canvas.
    const x0 = Math.max(canvas.x, m.x0 - cw - overlap);
    const y0 = Math.max(canvas.y, m.y0 - ch - overlap);
    const x1 = Math.min(right, m.x1 + cw + overlap);
    const y1 = Math.min(bottom, m.y1 + ch + overlap);
    out.push({
      key,
      bounds: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
      centroid: { x: m.sx / m.n, y: m.sy / m.n },
      area: m.n / (nx * ny),
    });
  }
  return out;
}

// ---- Splitting --------------------------------------------------------

function usedIds(text) {
  const used = new Set();
  const re = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text))) used.add(m[1] !== undefined ? m[1] : m[2]);
  return used;
}

function freshId(used, base) {
  let id = base;
  for (let k = 2; used.has(id); k++) id = base + '-' + k;
  used.add(id);
  return id;
}

function namespaceEdits(text, root) {
  const edits = {};
  if (!root.prefix && getAttr(root, 'xmlns') === null) edits.xmlns = SVG_NS;
  if (/\sxlink:[\w-]+\s*=/.test(text) && getAttr(root, 'xmlns:xlink') === null) edits['xmlns:xlink'] = XLINK_NS;
  return edits;
}

function scaledLength(str, ratio) {
  const m = LENGTH_RE.exec(str || '');
  if (!m || m[2] === '%') return null;
  return num(parseFloat(m[1]) * ratio) + m[2];
}

function cropEdits(root, canvas, bounds) {
  const edits = { viewBox: [bounds.x, bounds.y, bounds.width, bounds.height].map(num).join(' ') };
  const w = getAttr(root, 'width');
  const h = getAttr(root, 'height');
  if (canvas.source === 'viewBox') {
    const sw = scaledLength(w, bounds.width / canvas.width);
    const sh = scaledLength(h, bounds.height / canvas.height);
    if (sw) edits.width = sw;
    if (sh) edits.height = sh;
  } else {
    // No viewBox: user units are px, so the new size is the cropped size.
    edits.width = scaledLength(w, bounds.width / canvas.width) || num(bounds.width);
    edits.height = scaledLength(h, bounds.height / canvas.height) || num(bounds.height);
  }
  return edits;
}

function asCutList(cuts) {
  // A bare list of points ([[x, y], ...] or [{ x, y }, ...]) is one cut, not a list of cuts.
  const first = Array.isArray(cuts) ? cuts[0] : null;
  const isPoint = (v) => Array.isArray(v)
    ? !Array.isArray(v[0]) && (typeof v[0] !== 'object' || v[0] === null)
    : !!v && typeof v === 'object' && v.x !== undefined && v.x1 === undefined && v.points === undefined;
  const single = !Array.isArray(cuts) || isPoint(first);
  return single ? [cuts] : cuts;
}

/**
 * Split an SVG along one cut or an array of cuts (see the top of this file).
 *
 * options: overlap     extend every piece past each cut by this many user units
 *                      (default 0); a small value hides the hairline seam when
 *                      the pieces are put back together.
 *          crop        set each file's viewBox to its own piece (default false:
 *                      every file keeps the original frame, so they line up
 *                      when stacked). Exact for straight cuts; with curves it
 *                      is found by sampling and is generous by up to one cell.
 *          resolution  sampling grid size along the longer side, used only
 *                      when a cut has more than two points (default 256). A
 *                      piece thinner than a cell can be missed.
 *          idBase      id prefix for the clip paths (made unique if taken).
 *                      Throws if it holds white space, a control character
 *                      or any of " ' < > & ( ) \
 *          uniqueIds   put the piece key in every added id, so that no two
 *                      pieces of one call share one (default false).
 *          prune       delete the elements that lie wholly outside each piece,
 *                      and the definitions nothing uses any more (default
 *                      false). Only elements whose position can be worked out
 *                      from the text are removed; the rest stay, clipped.
 *          cut         prune, and also trim filled shapes without a stroke at
 *                      the cuts, so that what is left of them is a path that
 *                      stops near the cut (default false). Stroked shapes,
 *                      text and images are left whole: the clip hides them.
 *          cutMargin   how far past a cut a trimmed shape still reaches, in
 *                      user units (default 0.5% of the canvas diagonal). The
 *                      clip hides this margin; it keeps the edge of the piece
 *                      drawn by the clip alone, exactly as without `cut`.
 *                      With 0 a shape stops exactly on the cut, but shapes
 *                      crossing a curved cut are left whole if there is also
 *                      an overlap.
 *
 * Returns { pieces, canvas, cuts }. Each piece is { key, svg, bounds,
 * centroid, area } where area is the fraction of the canvas. Empty pieces
 * are left out. With prune or cut, each piece also has `removed` and
 * `trimmed` (how many elements were deleted and trimmed) and the result has
 * `reduced`: { applied, reason }, where reason says why a document was left
 * alone (for example, it contains a script). With a single cut, result.a and result.b are the two SVG
 * strings (null when that side is empty).
 */
export function splitSvg(svgText, cuts, options) {
  const opts = options || {};
  const overlap = Math.max(0, +opts.overlap || 0);
  const root = parseRoot(svgText);
  const canvas = canvasOf(root);
  const list = asCutList(cuts).map((c) => normalizeCut(c, canvas));
  if (!list.length) throw new Error('No cuts given');
  const geoms = list.map((c) => cutGeometry(c, canvas));
  const found = geoms.every((g) => g.straight)
    ? exactPieces(list, canvas, overlap)
    : sampledPieces(geoms, canvas, overlap, Math.max(8, Math.round(+opts.resolution || 256)));
  found.sort((p, q) => (p.key < q.key ? -1 : 1));

  const used = usedIds(svgText);
  const base = String(opts.idBase || 'split-clip');
  // Anything here would break the id attribute or the url(#...) that refers to it.
  if (/[\s"'<>&()\\\x00-\x1f\x7f]/.test(base)) throw new Error('Invalid idBase: ' + JSON.stringify(base));
  const shared = opts.uniqueIds ? null : geoms.map(() => freshId(used, base));
  const p = root.prefix;
  const inner = root.selfClosing ? '' : svgText.slice(root.end, root.closeStart);
  const tail = root.selfClosing ? '</' + root.name + '>' : svgText.slice(root.closeStart);
  const before = svgText.slice(0, root.start);
  const nsEdits = namespaceEdits(svgText, root);
  const bands = overlap > 0 ? geoms.map((g) => '<' + p + 'path d="' + bandPath(g.flat, overlap) + '"/>') : null;

  // Reducing (prune, cut): read the document once, then work out each piece.
  const wantReduce = !!(opts.prune || opts.cut);
  let doc = null;
  let reduced = null;
  if (wantReduce) {
    doc = root.selfClosing ? { reason: 'the document is empty' } : analyze(inner, root.attrs, p);
    reduced = doc.reason ? { applied: false, reason: doc.reason } : { applied: true, reason: null };
    if (doc.reason) doc = null;
  }
  const margin = opts.cutMargin != null && isFinite(+opts.cutMargin)
    ? Math.max(0, +opts.cutMargin)
    : Math.hypot(canvas.width, canvas.height) / 200;
  // Where `cut` trims at each curved cut, for either side; null where it cannot.
  const edges = doc && opts.cut
    ? geoms.map((g, i) => (g.straight ? null : makeEdge(segmentsOf(list[i]), g, overlap, margin)))
    : null;

  const pieces = found.map((piece) => {
    const pieceBase = shared ? base : base + '-' + piece.key;
    const ids = shared || geoms.map(() => freshId(used, pieceBase));
    const edits = Object.assign({}, nsEdits, opts.crop ? cropEdits(root, canvas, piece.bounds) : null);
    let content = inner;
    let extra = '';
    const counts = wantReduce ? { removed: 0, trimmed: 0 } : null;
    if (doc) {
      const region = { planes: [], polys: [], edges: [], slack: 0, overlap, margin };
      geoms.forEach((g, i) => {
        const side = piece.key[i];
        if (!g.straight) {
          region.polys.push(g.poly[side]);
          region.slack = Math.max(region.slack, flatteningError(list[i]));
          if (edges && edges[i] && edges[i][side]) region.edges.push(edges[i][side]);
          return;
        }
        const P = list[i].points;
        const len = Math.hypot(P[1][0] - P[0][0], P[1][1] - P[0][1]);
        const s = side === 'a' ? 1 : -1;
        region.planes.push({ x: P[0][0], y: P[0][1], nx: (-(P[1][1] - P[0][1]) / len) * s, ny: ((P[1][0] - P[0][0]) / len) * s });
      });
      const taken = new Set(used);
      const r = reducePiece(doc, region, { cut: !!opts.cut, newId: () => freshId(taken, pieceBase + '-fill') });
      content = r.inner;
      extra = r.defs;
      counts.removed = r.removed;
      counts.trimmed = r.trimmed;
      if (r.needsXlink && getAttr(root, 'xmlns:xlink') === null) edits['xmlns:xlink'] = XLINK_NS;
    }
    let defs = '';
    let open = '';
    let close = '';
    geoms.forEach((g, i) => {
      defs += '<' + p + 'clipPath id="' + ids[i] + '"><' + p + 'path clip-rule="evenodd" d="' + g.d[piece.key[i]] + '"/>' +
        (bands ? bands[i] : '') + '</' + p + 'clipPath>';
      open += '<' + p + 'g clip-path="url(#' + ids[i] + ')"' + (i === 0 ? ' data-split-piece="' + piece.key + '"' : '') + '>';
      close += '</' + p + 'g>';
    });
    return Object.assign({ svg: before + editOpenTag(svgText, root, edits) + defs + extra + open + content + close + tail }, piece, counts);
  });

  const result = { pieces, canvas, cuts: list };
  if (reduced) result.reduced = reduced;
  if (list.length === 1) {
    for (const side of ['a', 'b']) {
      const hit = pieces.find((x) => x.key === side);
      result[side] = hit ? hit.svg : null;
    }
  }
  return result;
}

/**
 * How cuts look on the canvas, for drawing them in an editor: for each cut,
 * { points, smooth, d, mids } where d is the open path including its straight
 * extensions and mids are the midpoints of its segments.
 */
export function describeCuts(svgTextOrCanvas, cuts) {
  const canvas = typeof svgTextOrCanvas === 'string' ? getCanvas(svgTextOrCanvas) : svgTextOrCanvas;
  return asCutList(cuts).map((c) => {
    const cut = normalizeCut(c, canvas);
    const g = cutGeometry(cut, canvas);
    return { points: cut.points, smooth: cut.smooth, d: g.open, mids: g.mids };
  });
}

/**
 * A copy of the SVG whose box maps exactly onto its canvas: viewBox set,
 * width/height removed. Rendering is unchanged; useful for previews where
 * pointer positions must convert to user units.
 */
export function toPreview(svgText) {
  const root = parseRoot(svgText);
  const c = canvasOf(root);
  const edits = Object.assign(namespaceEdits(svgText, root), {
    viewBox: [c.x, c.y, c.width, c.height].map(num).join(' '),
    width: null,
    height: null,
  });
  const rest = root.selfClosing ? '</' + root.name + '>' : svgText.slice(root.end);
  return svgText.slice(0, root.start) + editOpenTag(svgText, root, edits) + rest;
}
