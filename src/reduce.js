/*
 * Reducing a piece: removing what the clip would only hide.
 *
 *   prune  delete elements that lie wholly outside the piece, then the groups
 *          that leaves empty and the definitions (gradients, clip paths, ...)
 *          nothing refers to any more.
 *   cut    also trim filled, unstroked shapes at the straight cuts, turning
 *          them into paths, and re-anchor their gradients so the colours do
 *          not move.
 *
 * Everything here is conservative. An element is touched only when its
 * position, paint and references can all be worked out from the text; when
 * anything is uncertain it is left whole, and the clip still hides the part
 * outside the piece. The piece keeps its clip either way, so a reduced piece
 * renders like an unreduced one.
 *
 * Like the rest of the library this works on text. It scans the content into
 * a tree of offsets, decides what to change, and splices only those ranges:
 * whatever is not removed or trimmed is still the original text.
 */

const WS = /\s/;
const NAME_END = /[\s>/=]/;

// ---- Scanning ---------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decode the five XML entities and character references; null if anything else is used. */
function decode(value) {
  if (value.indexOf('&') < 0) return value;
  let bad = false;
  const out = value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!(code >= 0 && code <= 0x10ffff)) { bad = true; return m; }
      return String.fromCodePoint(code);
    }
    if (Object.prototype.hasOwnProperty.call(ENTITIES, body)) return ENTITIES[body];
    bad = true;
    return m;
  });
  return bad ? null : out;
}

/**
 * Scan element content into a tree. Offsets are positions in `text`.
 * Throws on markup it cannot follow; the caller then leaves the piece alone.
 */
function scan(text, rootPrefix) {
  const top = { name: '#root', children: [], parent: null };
  let cur = top;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      const e = text.indexOf('-->', i + 4);
      if (e < 0) throw new Error('Unterminated comment');
      i = e + 3;
    } else if (text.startsWith('<![CDATA[', i)) {
      const e = text.indexOf(']]>', i + 9);
      if (e < 0) throw new Error('Unterminated CDATA section');
      i = e + 3;
    } else if (text.startsWith('<?', i)) {
      const e = text.indexOf('?>', i + 2);
      if (e < 0) throw new Error('Unterminated processing instruction');
      i = e + 2;
    } else if (text.startsWith('<!', i)) {
      throw new Error('Unexpected declaration inside the document');
    } else if (text[i + 1] === '/') {
      const e = text.indexOf('>', i);
      if (e < 0) throw new Error('Unterminated closing tag');
      const name = text.slice(i + 2, e).trim();
      if (cur === top || cur.rawName !== name) throw new Error('Mismatched </' + name + '>');
      cur.closeStart = i;
      cur.end = e + 1;
      cur = cur.parent;
      i = e + 1;
    } else {
      const start = i;
      i++;
      const ns = i;
      while (i < n && !NAME_END.test(text[i])) i++;
      const rawName = text.slice(ns, i);
      if (!rawName) throw new Error('Malformed tag');
      const attrs = [];
      let selfClosing = false;
      for (;;) {
        while (i < n && WS.test(text[i])) i++;
        if (i >= n) throw new Error('Unterminated <' + rawName + '> tag');
        if (text[i] === '>') { i++; break; }
        if (text[i] === '/' && text[i + 1] === '>') { selfClosing = true; i += 2; break; }
        const as = i;
        while (i < n && !NAME_END.test(text[i])) i++;
        const aName = text.slice(as, i);
        if (!aName) throw new Error('Malformed <' + rawName + '> tag');
        while (i < n && WS.test(text[i])) i++;
        if (text[i] !== '=') throw new Error('Attribute without a value on <' + rawName + '>');
        i++;
        while (i < n && WS.test(text[i])) i++;
        const q = text[i];
        if (q !== '"' && q !== "'") throw new Error('Unquoted attribute value on <' + rawName + '>');
        const e = text.indexOf(q, i + 1);
        if (e < 0) throw new Error('Unterminated attribute value on <' + rawName + '>');
        attrs.push({ name: aName, raw: text.slice(i + 1, e), start: as, end: e + 1 });
        i = e + 1;
      }
      let name = rawName;
      if (rootPrefix && rawName.startsWith(rootPrefix)) name = rawName.slice(rootPrefix.length);
      else if (rawName.indexOf(':') >= 0 || rootPrefix) name = '#foreign';
      const node = { name, rawName, attrs, start, openEnd: i, end: i, selfClosing, children: [], parent: cur };
      cur.children.push(node);
      if (!selfClosing) cur = node;
    }
  }
  if (cur !== top) throw new Error('Missing </' + cur.rawName + '>');
  return top;
}

function attr(node, name) {
  if (!node.attrs) return null;
  for (const a of node.attrs) if (a.name === name) return a.value !== undefined ? a.value : (a.value = decode(a.raw));
  return null;
}
const hasAttr = (node, name) => !!node.attrs && node.attrs.some((a) => a.name === name);

function walk(node, fn) {
  for (const c of node.children) { fn(c); walk(c, fn); }
}

/** Text inside an element, with comments and CDATA markers removed. */
function textOf(text, node) {
  if (node.selfClosing) return '';
  return text.slice(node.openEnd, node.closeStart)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

// ---- Styles -----------------------------------------------------------

// Properties that move, resize or extend what an element draws. If a style
// sheet or a style attribute sets one, positions cannot be trusted.
const MOVING = /(?:^|[;{\s])(?:-[a-z]+-)?(transform|transform-origin|transform-box|translate|rotate|scale|zoom|offset(?:-[a-z]+)?|d|cx|cy|r|rx|ry|x|y|width|height|filter|backdrop-filter|animation(?:-[a-z]+)?|transition(?:-[a-z]+)?|marker(?:-[a-z]+)?|vector-effect|mask(?:-[a-z]+)?|clip-path)\s*:/i;
// Selectors whose match depends on an element's siblings: removing one element would change another's style.
const STRUCTURAL = /:(?:nth|first|last|only|empty|has|not|is|where)|[+~]/i;

function parseDecls(body) {
  const out = new Map();
  for (const part of body.split(';')) {
    const k = part.indexOf(':');
    if (k < 0) continue;
    out.set(part.slice(0, k).trim().toLowerCase(), part.slice(k + 1).trim());
  }
  return out;
}

function styleOf(node) {
  if (node.style !== undefined) return node.style;
  const raw = attr(node, 'style');
  return (node.style = raw ? parseDecls(raw) : null);
}

/**
 * Read every style sheet. Returns { rules, typeNames, attrSelectors } or
 * { blocked: reason }. A rule is { selectors, decls, order }; typeNames are
 * the tag names selectors use, and attrSelectors says whether any selector
 * looks at attributes (both matter when a shape is rewritten as a path).
 */
function readSheets(text, tree) {
  const rules = [];
  const typeNames = new Set();
  let blocked = null;
  let attrSelectors = false;
  let order = 0;
  walk(tree, (node) => {
    if (node.name !== 'style' || blocked) return;
    // A sheet that may not apply (print only, or not CSS) cannot be told from one that does.
    const media = attr(node, 'media'), type = attr(node, 'type');
    if ((hasAttr(node, 'media') && !/^\s*(?:all|screen)?\s*$/i.test(media === null ? '?' : media)) ||
        (hasAttr(node, 'type') && !/^\s*(?:text\/css)?\s*$/i.test(type === null ? '?' : type))) {
      blocked = 'a style element has a media or type attribute, so its rules may not apply'; return;
    }
    let css = textOf(text, node).replace(/\/\*[\s\S]*?\*\//g, '');
    css = css.replace(/@font-face\s*\{[^{}]*\}/gi, '').replace(/@(?:import|charset|namespace)\b[^;{}]*;/gi, '');
    if (css.indexOf('@') >= 0) { blocked = 'a style sheet uses an at-rule (such as @media or @keyframes)'; return; }
    if (/!\s*important/i.test(css)) { blocked = 'a style sheet uses !important'; return; }
    if (css.indexOf('<') >= 0) { blocked = 'a style element contains markup'; return; }
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    let consumed = 0;
    while ((m = re.exec(css))) {
      consumed += m[0].length;
      const selectors = m[1].split(',').map((s) => s.trim()).filter(Boolean);
      if (MOVING.test('{' + m[2])) { blocked = 'a style sheet sets a property that moves or resizes elements'; return; }
      for (const s of selectors) {
        if (STRUCTURAL.test(s)) { blocked = 'a style sheet selects elements by their position among siblings'; return; }
        if (s.indexOf('[') >= 0) attrSelectors = true;
        for (const t of s.match(/(?:^|[\s>|])([a-zA-Z][\w-]*)/g) || []) typeNames.add(t.replace(/^[\s>|]/, ''));
      }
      rules.push({ selectors, decls: parseDecls(m[2]), order: order++ });
    }
    if (css.replace(re, '').trim()) blocked = 'a style sheet could not be read';
  });
  return blocked ? { blocked } : { rules, typeNames, attrSelectors };
}

const SIMPLE = /^(\*|[a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)$/;

/** Does a selector match? 'yes', 'no', or 'maybe' for anything beyond tag, class and id. */
function matches(node, selector) {
  const m = SIMPLE.exec(selector);
  if (!m || (!m[1] && !m[2])) return { hit: 'maybe' };
  if (m[1] && m[1] !== '*' && m[1] !== node.name) return { hit: 'no' };
  let spec = m[1] && m[1] !== '*' ? 1 : 0;
  const classes = (attr(node, 'class') || '').split(/\s+/);
  for (const part of m[2].match(/[.#][\w-]+/g) || []) {
    if (part[0] === '#') {
      if (attr(node, 'id') !== part.slice(1)) return { hit: 'no' };
      spec += 100;
    } else {
      if (classes.indexOf(part.slice(1)) < 0) return { hit: 'no' };
      spec += 10;
    }
  }
  return { hit: 'yes', spec };
}

const UNKNOWN = Symbol('unknown');

/**
 * The value of a property on an element: from its style attribute, then the
 * style sheets, then its presentation attribute, then (if `inherited`) its
 * ancestors. UNKNOWN when a selector that cannot be evaluated might apply.
 */
function resolve(node, prop, sheets, inherited) {
  for (let el = node; el && el.attrs; el = el.parent) {
    if (!el.resolved) el.resolved = new Map();
    let value = el.resolved.get(prop);
    if (value === undefined) {
      value = null;
      const style = styleOf(el);
      if (attr(el, 'style') === null && hasAttr(el, 'style')) value = UNKNOWN;
      else if (style && style.has(prop)) value = style.get(prop);
      else {
        let best = null;
        for (const rule of sheets.rules) {
          if (!rule.decls.has(prop)) continue;
          for (const s of rule.selectors) {
            const hit = matches(el, s);
            if (hit.hit === 'maybe') { value = UNKNOWN; break; }
            if (hit.hit === 'yes' && (!best || hit.spec > best.spec || (hit.spec === best.spec && rule.order >= best.order))) {
              best = { spec: hit.spec, order: rule.order, value: rule.decls.get(prop) };
            }
          }
          if (value === UNKNOWN) break;
        }
        if (value !== UNKNOWN) {
          if (best) value = best.value;
          else if (hasAttr(el, prop)) { value = attr(el, prop); if (value === null) value = UNKNOWN; else value = value.trim(); }
        }
      }
      el.resolved.set(prop, value);
    }
    if (value === UNKNOWN) return UNKNOWN;
    if (value !== null && value !== 'inherit') return value;
    if (!inherited && value === null) return null;
  }
  return null;
}

// ---- Numbers, transforms ----------------------------------------------

const NUM = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?';
const LENGTH = new RegExp('^\\s*(' + NUM + ')\\s*(px)?\\s*$');

/** A user-unit length: a plain number or px. NaN for anything else (%, em, mm...). */
function length(value, fallback) {
  if (value === null || value === undefined) return fallback;
  const m = LENGTH.exec(value);
  return m ? parseFloat(m[1]) : NaN;
}

const NUM_ONLY = new RegExp('^' + NUM + '$');

/**
 * A list of numbers separated by white space or single commas, or null.
 * Strict on purpose: a browser ignores an attribute it cannot parse (or draws
 * only the part before the error), so reading more into one than a browser
 * does would put the shape somewhere it is not.
 */
function numberList(value) {
  const s = value.trim();
  if (!s) return [];
  const out = [];
  for (const part of s.split(/\s*,\s*|\s+/)) {
    if (!NUM_ONLY.test(part)) return null;
    out.push(parseFloat(part));
  }
  return out;
}

const IDENTITY = [1, 0, 0, 1, 0, 0];
// [a b c d e f]: x' = a x + c y + e, y' = b x + d y + f
function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

/** A transform attribute as a matrix, or null if it cannot be read. */
function parseTransform(value) {
  if (value === null) return null;
  let m = IDENTITY;
  const re = /\s*,?\s*([a-zA-Z]+)\s*\(([^)]*)\)/y;
  let pos = 0;
  let hit;
  re.lastIndex = 0;
  while ((hit = re.exec(value))) {
    if (pos === 0 && hit[0].trim()[0] === ',') return null;
    pos = re.lastIndex;
    const a = numberList(hit[2]);
    if (!a || a.some((v) => !isFinite(v))) return null;
    let t;
    switch (hit[1]) {
      case 'matrix': if (a.length !== 6) return null; t = a; break;
      case 'translate': if (a.length < 1 || a.length > 2) return null; t = [1, 0, 0, 1, a[0], a[1] || 0]; break;
      case 'scale': if (a.length < 1 || a.length > 2) return null; t = [a[0], 0, 0, a.length > 1 ? a[1] : a[0], 0, 0]; break;
      case 'rotate': {
        if (a.length !== 1 && a.length !== 3) return null;
        const r = (a[0] * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
        t = [c, s, -s, c, 0, 0];
        if (a.length === 3) t = mul(mul([1, 0, 0, 1, a[1], a[2]], t), [1, 0, 0, 1, -a[1], -a[2]]);
        break;
      }
      case 'skewX': if (a.length !== 1) return null; t = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': if (a.length !== 1) return null; t = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0]; break;
      default: return null;
    }
    m = mul(m, t);
  }
  return value.slice(pos).trim() ? null : m;
}

// ---- Shapes as curves -------------------------------------------------

// A shape is a list of subpaths; a subpath is { start, segs } where each
// segment is { p } (a line to p) or { c1, c2, p } (a cubic Bézier to p).
// Subpaths are treated as closed, which is how a fill treats them.

function arcSegs(from, rx, ry, rotation, large, sweep, to, out) {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (from[0] === to[0] && from[1] === to[1]) return;
  if (!rx || !ry) { out.push({ p: to }); return; }
  const phi = (rotation * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (from[0] - to[0]) / 2, dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (k * rx * y1) / ry, cyp = (-k * ry * x1) / rx;
  const cx = cos * cxp - sin * cyp + (from[0] + to[0]) / 2;
  const cy = sin * cxp + cos * cyp + (from[1] + to[1]) / 2;
  const a1 = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx);
  let da = Math.atan2((-y1 - cyp) / ry, (-x1 - cxp) / rx) - a1;
  if (sweep && da < 0) da += 2 * Math.PI;
  else if (!sweep && da > 0) da -= 2 * Math.PI;
  const steps = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 4) - 1e-9));
  const step = da / steps;
  const h = (4 / 3) * Math.tan(step / 4);
  const at = (a) => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  const tangent = (a) => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  let p0 = from;
  for (let i = 0; i < steps; i++) {
    const a = a1 + step * i, b = a + step;
    const p3 = i === steps - 1 ? to : at(b);
    const ta = tangent(a), tb = tangent(b);
    out.push({ c1: [p0[0] + h * ta[0], p0[1] + h * ta[1]], c2: [p3[0] - h * tb[0], p3[1] - h * tb[1]], p: p3 });
    p0 = p3;
  }
}

const PATH_ARGS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
// The first argument after a command letter takes no comma; later ones take at most one.
const NUM_FIRST = new RegExp('\\s*(' + NUM + ')', 'y');
const NUM_NEXT = new RegExp('\\s*,?\\s*(' + NUM + ')', 'y');
const FLAG_NEXT = /\s*,?\s*([01])/y;

/**
 * Path data as subpaths, or null if it does not parse completely. A browser
 * draws a path up to its first error; this reads nothing a browser would not,
 * so a path it accepts is one that is drawn in full.
 */
function parsePath(d) {
  const subs = [];
  let sub = null;
  let cur = [0, 0], start = [0, 0];
  let lastC = null, lastQ = null; // reflection points
  let i = 0;
  const n = d.length;
  const take = (re) => { re.lastIndex = i; const m = re.exec(d); if (!m) return NaN; i = re.lastIndex; return parseFloat(m[1]); };
  const open = () => { if (!sub) { sub = { start: cur, segs: [] }; subs.push(sub); } };
  let cmd = null;
  for (;;) {
    while (i < n && WS.test(d[i])) i++;
    if (i >= n) break;
    const ch = d[i];
    let first = true;
    if (/[a-zA-Z]/.test(ch)) {
      if (PATH_ARGS[ch.toLowerCase()] === undefined) return null;
      cmd = ch; i++;
    } else if (!cmd || cmd === 'z' || cmd === 'Z') return null;
    else first = false; // the command repeats: more arguments, after an optional comma
    if (subs.length === 0 && cmd !== 'M' && cmd !== 'm') return null;
    const lower = cmd.toLowerCase();
    const rel = cmd === lower;
    const ox = rel ? cur[0] : 0, oy = rel ? cur[1] : 0;
    if (lower === 'z') { if (sub) { cur = sub.start; } sub = null; lastC = lastQ = null; continue; }
    const a = [];
    for (let k = 0; k < PATH_ARGS[lower]; k++) {
      const v = take(lower === 'a' && (k === 3 || k === 4) ? FLAG_NEXT : first && k === 0 ? NUM_FIRST : NUM_NEXT);
      if (!isFinite(v)) return null;
      a.push(v);
    }
    let nextC = null, nextQ = null;
    switch (lower) {
      case 'm':
        cur = [a[0] + ox, a[1] + oy];
        sub = { start: cur, segs: [] }; subs.push(sub);
        cmd = rel ? 'l' : 'L'; // further pairs are line-tos
        break;
      case 'l': open(); cur = [a[0] + ox, a[1] + oy]; sub.segs.push({ p: cur }); break;
      case 'h': open(); cur = [a[0] + ox, cur[1]]; sub.segs.push({ p: cur }); break;
      case 'v': open(); cur = [cur[0], a[0] + oy]; sub.segs.push({ p: cur }); break;
      case 'c': {
        open();
        const c1 = [a[0] + ox, a[1] + oy], c2 = [a[2] + ox, a[3] + oy];
        cur = [a[4] + ox, a[5] + oy]; sub.segs.push({ c1, c2, p: cur }); nextC = c2; break;
      }
      case 's': {
        open();
        const c1 = lastC ? [2 * cur[0] - lastC[0], 2 * cur[1] - lastC[1]] : cur;
        const c2 = [a[0] + ox, a[1] + oy];
        cur = [a[2] + ox, a[3] + oy]; sub.segs.push({ c1, c2, p: cur }); nextC = c2; break;
      }
      case 'q':
      case 't': {
        open();
        const q = lower === 'q' ? [a[0] + ox, a[1] + oy] : (lastQ ? [2 * cur[0] - lastQ[0], 2 * cur[1] - lastQ[1]] : cur);
        const end = lower === 'q' ? [a[2] + ox, a[3] + oy] : [a[0] + ox, a[1] + oy];
        sub.segs.push({
          c1: [cur[0] + (2 / 3) * (q[0] - cur[0]), cur[1] + (2 / 3) * (q[1] - cur[1])],
          c2: [end[0] + (2 / 3) * (q[0] - end[0]), end[1] + (2 / 3) * (q[1] - end[1])],
          p: end,
        });
        cur = end; nextQ = q; break;
      }
      case 'a': {
        open();
        const end = [a[5] + ox, a[6] + oy];
        arcSegs(cur, a[0], a[1], a[2], a[3], a[4], end, sub.segs);
        cur = end; break;
      }
    }
    lastC = nextC; lastQ = nextQ;
  }
  return subs;
}

const GEOMETRY_ATTRS = {
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
  path: ['d'],
};

function ellipseSubs(cx, cy, rx, ry) {
  const segs = [];
  const right = [cx + rx, cy], left = [cx - rx, cy];
  arcSegs(right, rx, ry, 0, 0, 1, left, segs);
  arcSegs(left, rx, ry, 0, 0, 1, right, segs);
  return [{ start: right, segs }];
}

/**
 * The outline of a shape element in its own coordinates, or null when it
 * cannot be worked out (a length with units, bad path data) or draws nothing.
 */
function shapeSubs(node) {
  const len = (name, fallback) => length(attr(node, name), fallback);
  switch (node.name) {
    case 'rect': {
      const x = len('x', 0), y = len('y', 0), w = len('width', NaN), h = len('height', NaN);
      let rx = len('rx', -1), ry = len('ry', -1);
      if (attr(node, 'rx') === 'auto') rx = -1;
      if (attr(node, 'ry') === 'auto') ry = -1;
      if (![x, y, w, h, rx, ry].every(isFinite) || w <= 0 || h <= 0) return null;
      if (rx < 0 && ry < 0) rx = ry = 0;
      else if (rx < 0) rx = ry;
      else if (ry < 0) ry = rx;
      rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
      if (!rx || !ry) {
        return [{ start: [x, y], segs: [{ p: [x + w, y] }, { p: [x + w, y + h] }, { p: [x, y + h] }, { p: [x, y] }] }];
      }
      const segs = [];
      const start = [x + rx, y];
      let p = start;
      const line = (q) => { if (q[0] !== p[0] || q[1] !== p[1]) segs.push({ p: q }); p = q; };
      const arc = (q) => { arcSegs(p, rx, ry, 0, 0, 1, q, segs); p = q; };
      line([x + w - rx, y]); arc([x + w, y + ry]);
      line([x + w, y + h - ry]); arc([x + w - rx, y + h]);
      line([x + rx, y + h]); arc([x, y + h - ry]);
      line([x, y + ry]); arc(start);
      return [{ start, segs }];
    }
    case 'circle': {
      const cx = len('cx', 0), cy = len('cy', 0), r = len('r', NaN);
      if (![cx, cy, r].every(isFinite) || r <= 0) return null;
      return ellipseSubs(cx, cy, r, r);
    }
    case 'ellipse': {
      const cx = len('cx', 0), cy = len('cy', 0), rx = len('rx', NaN), ry = len('ry', NaN);
      if (![cx, cy, rx, ry].every(isFinite) || rx <= 0 || ry <= 0) return null;
      return ellipseSubs(cx, cy, rx, ry);
    }
    case 'line': {
      const v = [len('x1', 0), len('y1', 0), len('x2', 0), len('y2', 0)];
      if (!v.every(isFinite)) return null;
      return [{ start: [v[0], v[1]], segs: [{ p: [v[2], v[3]] }] }];
    }
    case 'polyline':
    case 'polygon': {
      const raw = attr(node, 'points');
      if (raw === null) return null;
      const nums = numberList(raw);
      if (!nums || nums.length < 2 || nums.length % 2 || nums.some((v) => !isFinite(v))) return null;
      const segs = [];
      for (let k = 2; k < nums.length; k += 2) segs.push({ p: [nums[k], nums[k + 1]] });
      return [{ start: [nums[0], nums[1]], segs }];
    }
    case 'path': {
      const d = attr(node, 'd');
      if (d === null) return null;
      const subs = parsePath(d);
      return subs && subs.length ? subs : null;
    }
    default: return null;
  }
}

function eachPoint(subs, fn) {
  for (const s of subs) {
    fn(s.start);
    for (const g of s.segs) { if (g.c1) { fn(g.c1); fn(g.c2); } fn(g.p); }
  }
}

/** The exact bounding box of a shape's outline: [x0, y0, x1, y1]. */
function tightBox(subs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p) => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; };
  for (const s of subs) {
    let p0 = s.start;
    add(p0);
    for (const g of s.segs) {
      add(g.p);
      if (g.c1) {
        for (let axis = 0; axis < 2; axis++) {
          // Extremes of a cubic: roots of its derivative, a quadratic.
          const a = -p0[axis] + 3 * g.c1[axis] - 3 * g.c2[axis] + g.p[axis];
          const b = 2 * (p0[axis] - 2 * g.c1[axis] + g.c2[axis]);
          const c = g.c1[axis] - p0[axis];
          const roots = [];
          if (Math.abs(a) < 1e-12 * (Math.abs(b) + Math.abs(c) + 1)) { if (b) roots.push(-c / b); }
          else {
            const disc = b * b - 4 * a * c;
            if (disc >= 0) { const sq = Math.sqrt(disc); roots.push((-b + sq) / (2 * a), (-b - sq) / (2 * a)); }
          }
          for (const t of roots) if (t > 0 && t < 1) add(cubicAt(p0, g, t));
        }
      }
      p0 = g.p;
    }
  }
  return [x0, y0, x1, y1];
}

function cubicAt(p0, g, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p0[0] + b * g.c1[0] + c * g.c2[0] + d * g.p[0], a * p0[1] + b * g.c1[1] + c * g.c2[1] + d * g.p[1]];
}

// ---- Trimming at a line ------------------------------------------------

/** The part of a cubic between parameters t0 and t1, as { c1, c2, p } starting at its own first point. */
function subCubic(p0, g, t0, t1) {
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const split = (P, t) => {
    const ab = lerp(P[0], P[1], t), bc = lerp(P[1], P[2], t), cd = lerp(P[2], P[3], t);
    const abc = lerp(ab, bc, t), bcd = lerp(bc, cd, t), mid = lerp(abc, bcd, t);
    return [[P[0], ab, abc, mid], [mid, bcd, cd, P[3]]];
  };
  let P = [p0, g.c1, g.c2, g.p];
  if (t1 < 1) P = split(P, t1)[0];
  if (t0 > 0) P = split(P, t0 / t1)[1];
  return P;
}

/** Roots in (0, 1) of the cubic with Bernstein coefficients f0..f3, in order. */
function bernsteinRoots(f0, f1, f2, f3) {
  const a = -f0 + 3 * f1 - 3 * f2 + f3, b = 3 * f0 - 6 * f1 + 3 * f2, c = -3 * f0 + 3 * f1, d = f0;
  const at = (t) => ((a * t + b) * t + c) * t + d;
  // Split [0, 1] where the derivative is zero; the polynomial is monotonic in between.
  const stops = [0, 1];
  const qa = 3 * a, qb = 2 * b, qc = c;
  if (Math.abs(qa) < 1e-14 * (Math.abs(qb) + Math.abs(qc) + 1)) { if (qb) stops.push(-qc / qb); }
  else {
    const disc = qb * qb - 4 * qa * qc;
    if (disc >= 0) { const sq = Math.sqrt(disc); stops.push((-qb + sq) / (2 * qa), (-qb - sq) / (2 * qa)); }
  }
  const ts = stops.filter((t) => t >= 0 && t <= 1).sort((p, q) => p - q);
  const roots = [];
  for (let i = 0; i < ts.length - 1; i++) {
    let lo = ts[i], hi = ts[i + 1];
    let flo = at(lo);
    const fhi = at(hi);
    if (flo === 0 || fhi === 0 || (flo > 0) === (fhi > 0)) continue;
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2, fm = at(mid);
      if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid;
    }
    const t = (lo + hi) / 2;
    if (t > 1e-9 && t < 1 - 1e-9) roots.push(t);
  }
  return roots;
}

/**
 * Keep the part of a closed subpath where f >= 0 (f is A x + B y + C).
 * The pieces that stay are joined by straight lines along f = 0. For any
 * point inside the half-plane the winding number is unchanged, so the result
 * fills the same way under either fill rule.
 * Returns the subpath itself if nothing was removed, null if nothing is left.
 */
function trimSub(sub, f) {
  const pieces = []; // runs of segments that stay: { start, segs }
  let run = null;
  let touched = false;
  const keep = (from, seg) => {
    const last = run && run.segs.length ? run.segs[run.segs.length - 1].p : run && run.start;
    if (!run || last[0] !== from[0] || last[1] !== from[1]) { run = { start: from, segs: [] }; pieces.push(run); }
    run.segs.push(seg);
  };
  const segs = sub.segs.slice();
  const end = segs.length ? segs[segs.length - 1].p : sub.start;
  if (end[0] !== sub.start[0] || end[1] !== sub.start[1]) segs.push({ p: sub.start }); // the closing edge
  let p0 = sub.start;
  for (const g of segs) {
    if (!g.c1) {
      const a = f(p0), b = f(g.p);
      if (a >= 0 && b >= 0) keep(p0, g);
      else if (a < 0 && b < 0) touched = true;
      else {
        touched = true;
        const t = a / (a - b);
        const x = [p0[0] + (g.p[0] - p0[0]) * t, p0[1] + (g.p[1] - p0[1]) * t];
        if (a >= 0) keep(p0, { p: x }); else keep(x, { p: g.p });
      }
    } else {
      const roots = bernsteinRoots(f(p0), f(g.c1), f(g.c2), f(g.p));
      const ts = [0].concat(roots, [1]);
      for (let k = 0; k < ts.length - 1; k++) {
        const inside = f(cubicAt(p0, g, (ts[k] + ts[k + 1]) / 2)) >= 0;
        if (!inside) { touched = true; continue; }
        if (ts.length === 2) { keep(p0, g); continue; }
        touched = true;
        const P = subCubic(p0, g, ts[k], ts[k + 1]);
        keep(P[0], { c1: P[1], c2: P[2], p: P[3] });
      }
    }
    p0 = g.p;
  }
  if (!touched) return sub;
  if (!pieces.length) return null;
  const out = { start: pieces[0].start, segs: [] };
  pieces.forEach((piece, i) => {
    if (i > 0) out.segs.push({ p: piece.start });
    for (const g of piece.segs) out.segs.push(g);
  });
  return out;
}

// Twelve significant digits: enough that a coordinate far from the origin
// (a map, a drawing with an offset viewBox) is written back as it was read.
const fmt = (v) => String(+v.toPrecision(12));
const pair = (p) => fmt(p[0]) + ',' + fmt(p[1]);

function pathData(subs) {
  let d = '';
  for (const s of subs) {
    d += 'M' + pair(s.start);
    for (const g of s.segs) d += g.c1 ? 'C' + pair(g.c1) + ' ' + pair(g.c2) + ' ' + pair(g.p) : 'L' + pair(g.p);
    d += 'Z';
  }
  return d;
}

// ---- Deciding what may be touched --------------------------------------

const SHAPES = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path']);
const TAKES_MARKERS = new Set(['line', 'polyline', 'polygon', 'path']);
const ANIMATION = new Set(['animate', 'animateTransform', 'animateMotion', 'animateColor', 'set']);
const DEFINITIONS = new Set(['linearGradient', 'radialGradient', 'pattern', 'clipPath', 'mask', 'filter', 'marker', 'symbol']);

function escapeAttr(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

/**
 * Read a document once, for every piece. Returns an object for reducePiece,
 * or { reason } when the document cannot be reduced safely at all.
 *
 * rootAttrs: the root element's attributes as [{ name, value }].
 */
export function analyze(inner, rootAttrs, rootPrefix) {
  let tree;
  try {
    tree = scan(inner, rootPrefix);
  } catch (e) {
    return { reason: 'the markup could not be followed (' + e.message + ')' };
  }
  // The root element takes part in inheritance (fill and stroke are often set there).
  tree.name = 'svg';
  tree.attrs = rootAttrs.map((a) => ({ name: a.name, raw: a.value }));
  // In a piece the content sits inside the clip groups the split adds, so a
  // rule such as `g { stroke: red }` reaches every element through them.
  const wrapper = { name: 'g', attrs: [], children: tree.children, parent: tree };
  for (const c of tree.children) c.parent = wrapper;

  const rootText = rootAttrs.map((a) => a.name + '="' + a.value + '"').join(' ');
  const all = rootText + inner;
  if (/<(?:[\w-]+:)?script[\s>/]/.test(inner)) return { reason: 'the document contains a script' };
  // Event handlers are scripts too, and animations can aim at an element from anywhere.
  let handler = null;
  const animated = new Set();
  const look = (node) => {
    for (const a of node.attrs) if (/^on/i.test(a.name)) handler = a.name;
    if (!ANIMATION.has(node.name)) return;
    for (const name of ['href', 'xlink:href']) {
      const target = attr(node, name);
      if (target && target[0] === '#') animated.add(target.slice(1));
    }
  };
  look(tree);
  walk(tree, look);
  if (handler) return { reason: 'the document has an event handler (' + handler + '), which is a script' };
  const rootId = attr(tree, 'id');
  const aimsElsewhere = (c) => hasAttr(c, 'href') || hasAttr(c, 'xlink:href');
  if (tree.children.some((c) => ANIMATION.has(c.name) && !aimsElsewhere(c)) || (rootId && animated.has(rootId))) {
    return { reason: 'the root element is animated' };
  }
  if (/vector-effect/i.test(all)) return { reason: 'the document uses vector-effect' };
  const sheets = readSheets(inner, tree);
  if (sheets.blocked) return { reason: sheets.blocked };

  // The widest a stroke can reach from the outline, in the element's own units.
  let widest = 1, miter = 4;
  const strokeRe = /stroke-(width|miterlimit)\s*[:=]\s*["']?\s*([^;"'}\s]+)/gi;
  let m;
  while ((m = strokeRe.exec(all))) {
    const v = length(m[2], NaN);
    if (!isFinite(v)) return { reason: 'a stroke width is not a plain number' };
    if (m[1].toLowerCase() === 'width') widest = Math.max(widest, v); else miter = Math.max(miter, v);
  }
  const reach = (widest / 2) * Math.max(miter, Math.SQRT2);

  const byId = new Map();
  walk(tree, (node) => { const id = attr(node, 'id'); if (id) byId.set(id, node); });
  const referenced = new Set();
  const refRe = /#([^\s"'()<>;,]+)/g;
  while ((m = refRe.exec(all))) referenced.add(m[1]);

  // Walk what is drawn, collecting the shapes that may be touched.
  const shapes = [];
  // The groups walked into, parents before children. Only these can be left
  // empty, and each has passed the checks a shape gets: no filter or mask (a
  // filter in user space can paint with nothing in the group), no animation,
  // no id that something refers to, and the same for every group around it.
  const groups = [];
  const hasAnimation = (node) => node.children.some((c) => ANIMATION.has(c.name));
  const blockedHere = (node) => {
    if (node.attrs.some((a) => attr(node, a.name) === null)) return true; // an entity we cannot decode
    const style = attr(node, 'style');
    if (style && MOVING.test(';' + style)) return true;
    if (hasAttr(node, 'filter') || hasAttr(node, 'transform-origin') || hasAttr(node, 'mask')) return true;
    if (hasAnimation(node)) return true;
    const id = attr(node, 'id');
    if (id && referenced.has(id)) return true;
    return false;
  };
  const boxUnits = (node, unitsAttr) => {
    // true if the referenced clip path is sized by the bounding box of whatever uses it
    const value = attr(node, 'clip-path');
    if (value === null) return false;
    const ref = /^\s*url\(\s*["']?#([^"')\s]+)["']?\s*\)\s*$/.exec(value);
    const target = ref && byId.get(ref[1]);
    return !target || target.name !== 'clipPath' || attr(target, unitsAttr) === 'objectBoundingBox';
  };
  (function visit(parent, ctm, markers) {
    for (const node of parent.children) {
      if (node.name !== 'g' && node.name !== 'a' && node.name !== 'image' && !SHAPES.has(node.name)) continue;
      if (blockedHere(node)) continue;
      let m2 = ctm;
      if (hasAttr(node, 'transform')) {
        const t = parseTransform(attr(node, 'transform'));
        if (!t) continue;
        m2 = mul(ctm, t);
      }
      const marked = markers || node.attrs.some((a) => a.name.startsWith('marker')) ||
        (styleOf(node) && Array.from(styleOf(node).keys()).some((k) => k.startsWith('marker')));
      if (node.name === 'g' || node.name === 'a') {
        // A clip sized by the group's bounding box would move if the group's content changed.
        if (boxUnits(node, 'clipPathUnits')) continue;
        if (node.name === 'g') groups.push(node);
        visit(node, m2, marked);
      } else if (node.name === 'image') {
        const v = ['x', 'y', 'width', 'height'].map((k) => length(attr(node, k), k === 'x' || k === 'y' ? 0 : NaN));
        if (!v.every(isFinite) || v[2] <= 0 || v[3] <= 0) continue;
        shapes.push({ node, ctm: m2, box: [v[0], v[1], v[0] + v[2], v[1] + v[3]], image: true });
      } else {
        if (marked && TAKES_MARKERS.has(node.name)) continue;
        const subs = shapeSubs(node);
        if (!subs) continue;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        eachPoint(subs, (p) => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; });
        shapes.push({ node, ctm: m2, subs, box: [x0, y0, x1, y1], bboxClip: boxUnits(node, 'clipPathUnits') });
      }
    }
  })(tree, IDENTITY, tree.attrs.some((a) => a.name.startsWith('marker')));

  for (const s of shapes) {
    // The rectangle in the root's units that the element cannot draw outside of.
    const stroke = s.image ? 'none' : resolve(s.node, 'stroke', sheets, true);
    s.unstroked = stroke === null || stroke === 'none';
    const scale = Math.hypot(s.ctm[0], s.ctm[1], s.ctm[2], s.ctm[3]);
    const pad = s.unstroked ? 0 : reach * scale;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of [[s.box[0], s.box[1]], [s.box[2], s.box[1]], [s.box[2], s.box[3]], [s.box[0], s.box[3]]]) {
      const p = apply(s.ctm, c);
      if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
    }
    s.extent = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  }
  return { inner, tree, sheets, shapes, groups, byId, rootPrefix, rootText, animated };
}

/** Can this shape be trimmed? Returns null, or { gradient } describing a fill to re-anchor. */
function trimmable(doc, s) {
  if (s.image || !s.unstroked || s.bboxClip) return null;
  const node = s.node;
  if (node.name === 'line') return null;
  // Becoming a <path> must not change which style rules match: none may select the
  // old tag name, the new one, or any attribute (the geometry attributes go).
  if (doc.sheets.attrSelectors) return null;
  if (node.name !== 'path' && (doc.sheets.typeNames.has(node.name) || doc.sheets.typeNames.has('path'))) return null;
  const det = s.ctm[0] * s.ctm[3] - s.ctm[1] * s.ctm[2];
  if (!isFinite(det) || Math.abs(det) < 1e-12) return null;
  // Turning a shape into a path must not make markers appear.
  for (const prop of ['marker', 'marker-start', 'marker-mid', 'marker-end']) {
    const v = resolve(node, prop, doc.sheets, true);
    if (v !== null && v !== 'none') return null;
  }
  const fill = resolve(node, 'fill', doc.sheets, true);
  if (fill === UNKNOWN) return null;
  if (fill === null) return {};
  if (/var\(/i.test(fill)) return null; // could stand for a gradient
  if (!/url\(/i.test(fill)) {
    // A colour. But a value the browser rejects (or `unset`) falls back to the
    // inherited fill, so unless this is plainly a colour, no ancestor may
    // bring a paint server that would be sized by the shape's box.
    if (/^(?:none|#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([^()]*\))$/i.test(fill)) return {};
    for (let el = node.parent; el && el.attrs; el = el.parent) {
      const above = resolve(el, 'fill', doc.sheets, false);
      if (above === UNKNOWN || (above !== null && /url\(|var\(/i.test(above))) return null;
    }
    return {};
  }
  const ref = /^url\(\s*["']?#([^"')\s]+)["']?\s*\)(.*)$/i.exec(fill);
  if (!ref) return null;
  const paint = doc.byId.get(ref[1]);
  if (!paint) return null;
  if (paint.name === 'pattern') {
    const ok = attr(paint, 'patternUnits') === 'userSpaceOnUse' && attr(paint, 'patternContentUnits') !== 'objectBoundingBox' &&
      !hasAttr(paint, 'href') && !hasAttr(paint, 'xlink:href');
    return ok ? {} : null;
  }
  if (paint.name !== 'linearGradient' && paint.name !== 'radialGradient') return null;
  // Follow the href chain for each attribute the gradient does not set itself.
  const chain = [];
  for (let g = paint, guard = 0; g; guard++) {
    if (guard > 20 || g.children.some((c) => ANIMATION.has(c.name)) || doc.animated.has(attr(g, 'id'))) return null;
    if (g.name !== 'linearGradient' && g.name !== 'radialGradient') return null;
    if (hasAttr(g, 'style') && (attr(g, 'style') === null || MOVING.test(';' + attr(g, 'style')))) return null;
    chain.push(g);
    const href = hasAttr(g, 'href') ? attr(g, 'href') : hasAttr(g, 'xlink:href') ? attr(g, 'xlink:href') : null;
    if (href === null) break;
    if (href[0] !== '#') return null;
    g = doc.byId.get(href.slice(1));
    if (!g) return null;
  }
  const get = (name) => { for (const g of chain) if (hasAttr(g, name)) return attr(g, name); return null; };
  if (get('gradientUnits') === 'userSpaceOnUse') return {};
  // Browsers need not agree on whether a move-to with nothing after it counts towards the box.
  if (s.subs.some((sub) => !sub.segs.length)) return null;
  const fraction = (name, fallback) => {
    const v = get(name);
    if (v === null) return fallback;
    const pm = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%?)\s*$/i.exec(v);
    return pm ? parseFloat(pm[1]) / (pm[2] ? 100 : 1) : NaN;
  };
  let coords;
  if (paint.name === 'linearGradient') {
    coords = { x1: fraction('x1', 0), y1: fraction('y1', 0), x2: fraction('x2', 1), y2: fraction('y2', 0) };
  } else {
    const cx = fraction('cx', 0.5), cy = fraction('cy', 0.5);
    coords = { cx, cy, r: fraction('r', 0.5), fx: fraction('fx', cx), fy: fraction('fy', cy) };
    if (get('fr') !== null) coords.fr = fraction('fr', 0);
  }
  if (Object.keys(coords).some((k) => !isFinite(coords[k]))) return null;
  return { gradient: { id: ref[1], rest: ref[2], tag: paint.rawName, coords, transform: get('gradientTransform') } };
}

// ---- Reducing one piece ------------------------------------------------

function rectHitsPolygon(r, poly) {
  // Any polygon corner inside the rectangle, any rectangle corner inside the
  // polygon (even-odd), or any edge crossing an edge of the rectangle.
  const inRect = (p) => p[0] >= r[0] && p[0] <= r[2] && p[1] >= r[1] && p[1] <= r[3];
  const corners = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
  const crosses = (a, b, c, d) => {
    const o = (p, q, s) => (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]);
    const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
    return (d1 > 0) !== (d2 > 0) && (d3 > 0) !== (d4 > 0);
  };
  let inside = false;
  const x = r[0], y = r[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (inRect(a)) return true;
    // Cheap rejection before the four edge tests.
    if (!(Math.max(a[0], b[0]) < r[0] || Math.min(a[0], b[0]) > r[2] || Math.max(a[1], b[1]) < r[1] || Math.min(a[1], b[1]) > r[3])) {
      for (let k = 0; k < 4; k++) if (crosses(a, b, corners[k], corners[(k + 1) % 4])) return true;
    }
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Reduce the content for one piece.
 *
 * region: { planes: [{ x, y, nx, ny }], polys: [polygon], slack, overlap, margin }
 *   planes  one per straight cut: the piece is where (p - (x, y)) . n >= 0
 *   polys   one per curved cut: the side of that cut this piece is on
 *   slack   how far a polygon's edge can lie from the curve it stands for
 * options: { cut, newId(base) }
 *
 * Returns { inner, defs, removed, trimmed, needsXlink }.
 */
export function reducePiece(doc, region, options) {
  const inner = doc.inner;
  const edits = []; // { start, end, text }
  const keepAway = region.overlap;
  let removed = 0, trimmed = 0;
  const gradients = new Map();
  let defs = '';
  const gone = new Set(); // the elements removed from this piece

  const outside = (e) => {
    const r = [e[0] - keepAway, e[1] - keepAway, e[2] + keepAway, e[3] + keepAway];
    for (const pl of region.planes) {
      let any = false;
      for (const c of [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]]) {
        if ((c[0] - pl.x) * pl.nx + (c[1] - pl.y) * pl.ny >= 0) { any = true; break; }
      }
      if (!any) return true;
    }
    if (!region.polys.length) return false;
    const slack = region.slack || 0;
    const wide = [r[0] - slack, r[1] - slack, r[2] + slack, r[3] + slack];
    for (const poly of region.polys) if (!rectHitsPolygon(wide, poly)) return true;
    return false;
  };

  const erase = (node) => {
    const s = node.start;
    const e = node.end;
    // Take the element's own line with it when it has one to itself.
    let b = s;
    while (b > 0 && (inner[b - 1] === ' ' || inner[b - 1] === '\t')) b--;
    if ((b === 0 || inner[b - 1] === '\n') && (inner[e] === '\n' || inner[e] === '\r')) {
      edits.push({ start: b, end: e + (inner[e] === '\r' && inner[e + 1] === '\n' ? 2 : 1), text: '' });
    } else edits.push({ start: s, end: e, text: '' });
  };
  const remove = (node) => { erase(node); gone.add(node); removed++; };

  for (const s of doc.shapes) {
    if (outside(s.extent)) { remove(s.node); continue; }
    if (!options.cut || !region.planes.length) continue;
    const how = trimmable(doc, s);
    if (!how) continue;
    // Each plane in the shape's own coordinates, pushed out by the overlap and the margin.
    let subs = s.subs;
    let changed = false;
    for (const pl of region.planes) {
      const A = pl.nx * s.ctm[0] + pl.ny * s.ctm[1];
      const B = pl.nx * s.ctm[2] + pl.ny * s.ctm[3];
      const C = pl.nx * (s.ctm[4] - pl.x) + pl.ny * (s.ctm[5] - pl.y) + region.overlap + region.margin;
      const f = (p) => A * p[0] + B * p[1] + C;
      const next = [];
      for (const sub of subs) {
        const t = trimSub(sub, f);
        if (t !== sub) changed = true;
        if (t) next.push(t);
      }
      subs = next;
      if (!subs.length) break;
    }
    if (!changed) continue;
    if (!subs.length) { remove(s.node); continue; }

    const node = s.node;
    let fillStyle = null;
    if (how.gradient) {
      const box = tightBox(s.subs);
      const w = box[2] - box[0], h = box[3] - box[1];
      if (!(w > 0) || !(h > 0)) continue; // nothing is painted with a zero-size box
      const g = how.gradient;
      const key = g.id + '|' + box.join(',');
      let id = gradients.get(key);
      if (!id) {
        id = options.newId();
        gradients.set(key, id);
        const coords = Object.keys(g.coords).map((k) => ' ' + k + '="' + fmt(g.coords[k]) + '"').join('');
        const matrix = 'matrix(' + [w, 0, 0, h, box[0], box[1]].map(fmt).join(' ') + ')';
        defs += '<' + g.tag + ' id="' + id + '" href="#' + escapeAttr(g.id) + '" xlink:href="#' + escapeAttr(g.id) +
          '" gradientUnits="userSpaceOnUse"' + coords + ' gradientTransform="' +
          escapeAttr(matrix + (g.transform ? ' ' + g.transform : '')) + '"/>';
      }
      fillStyle = 'fill:url(#' + id + ')' + g.rest;
    }

    // Rewrite the open tag: a path with the new outline; every other attribute stays as written.
    const drop = new Set(GEOMETRY_ATTRS[node.name].concat(['pathLength', 'd'])); // a stray d must not be written twice
    const prefix = node.rawName.slice(0, node.rawName.length - node.name.length);
    let tag = '<' + prefix + 'path';
    let styled = false;
    for (const a of node.attrs) {
      if (drop.has(a.name)) continue;
      if (a.name === 'style' && fillStyle) {
        // Split the decoded value: an entity such as &quot; holds a semicolon of its own.
        const rest = attr(node, 'style').replace(/[;\s]+$/, '').split(';').filter((part) => {
          const k = part.indexOf(':');
          return k < 0 || part.slice(0, k).trim().toLowerCase() !== 'fill';
        });
        tag += ' style="' + escapeAttr(rest.concat([fillStyle]).join(';')) + '"';
        styled = true;
      } else tag += ' ' + inner.slice(a.start, a.end);
    }
    if (fillStyle && !styled) tag += ' style="' + escapeAttr(fillStyle) + '"';
    tag += ' d="' + pathData(subs) + '"' + (node.selfClosing ? '/>' : '>');
    edits.push({ start: node.start, end: node.openEnd, text: tag });
    if (!node.selfClosing && node.closeStart !== undefined) {
      edits.push({ start: node.closeStart, end: node.end, text: '</' + prefix + 'path>' });
    }
    trimmed++;
  }

  // Groups this left empty, innermost first: every element in it was removed
  // above and nothing but white space is written between them. A group that
  // was empty to begin with, or holds a comment or a title, stays as written.
  if (gone.size) {
    const emptied = [];
    for (let k = doc.groups.length - 1; k >= 0; k--) {
      const g = doc.groups[k];
      if (g.selfClosing || !g.children.length || !g.children.every((c) => gone.has(c))) continue;
      let from = g.openEnd, blank = true;
      for (const c of g.children) {
        if (inner.slice(from, c.start).trim()) { blank = false; break; }
        from = c.end;
      }
      if (!blank || inner.slice(from, g.closeStart).trim()) continue;
      gone.add(g);
      removed++;
      emptied.push(g);
    }
    // One edit for the outermost group of each run, in place of the edits inside it.
    for (const g of emptied) {
      if (gone.has(g.parent)) continue;
      for (let j = edits.length - 1; j >= 0; j--) {
        if (edits[j].start >= g.start && edits[j].end <= g.end) edits.splice(j, 1);
      }
      erase(g);
    }
  }

  let out = inner;
  if (edits.length) {
    edits.sort((p, q) => q.start - p.start);
    for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }

  // Definitions nothing refers to any more.
  if (removed) {
    const pass = dropUnused(out, defs + ' ' + doc.rootText, doc.rootPrefix);
    out = pass.text;
    removed += pass.removed;
  }
  return { inner: out, defs, removed, trimmed, needsXlink: defs !== '' };
}

/**
 * Remove the definitions in `text` that nothing refers to. `extra` is the
 * rest of the piece that can hold a reference: the gradients `cut` added and
 * the root element's attributes.
 */
function dropUnused(text, extra, rootPrefix) {
  let tree;
  try { tree = scan(text, rootPrefix); } catch (e) { return { text, removed: 0 }; }
  const candidates = [];
  walk(tree, (node) => {
    if (DEFINITIONS.has(node.name) && node.parent && node.parent.name === 'defs') {
      // Only ids that are written the same way wherever they are referred to (no entities, no escapes).
      const id = attr(node, 'id');
      if (id && /^[\w.:-]+$/.test(id)) candidates.push({ node, id, gone: false });
    }
  });
  if (!candidates.length) return { text, removed: 0 };
  const uses = (id, skip) => {
    // Is "#id" used anywhere outside the ranges being removed?
    const needle = '#' + id;
    const hay = [extra, text];
    for (let h = 0; h < 2; h++) {
      let from = 0;
      for (;;) {
        const at = hay[h].indexOf(needle, from);
        if (at < 0) break;
        from = at + 1;
        const next = hay[h][at + needle.length];
        if (next !== undefined && /[\w.:-]/.test(next)) continue; // part of a longer id
        if (h === 1 && skip.some((c) => at >= c.node.start && at < c.node.end)) continue;
        return true;
      }
    }
    return false;
  };
  for (let changed = true; changed;) {
    changed = false;
    const gone = candidates.filter((c) => c.gone);
    for (const c of candidates) {
      if (c.gone) continue;
      if (!uses(c.id, gone.concat([c]))) { c.gone = true; changed = true; }
    }
  }
  const cuts = candidates.filter((c) => c.gone).map((c) => c.node);
  if (!cuts.length) return { text, removed: 0 };
  // A <defs> left with nothing in it goes too.
  const emptied = new Set();
  for (const node of cuts) {
    const d = node.parent;
    if (emptied.has(d) || d.attrs.length || !d.children.every((c) => cuts.indexOf(c) >= 0)) continue;
    let rest = text.slice(d.openEnd, d.closeStart);
    for (const c of d.children.slice().reverse()) rest = rest.slice(0, c.start - d.openEnd) + rest.slice(c.end - d.openEnd);
    if (!rest.trim()) emptied.add(d);
  }
  const ranges = cuts.filter((n) => !emptied.has(n.parent)).concat(Array.from(emptied));
  ranges.sort((p, q) => q.start - p.start);
  let out = text;
  for (const node of ranges) {
    let b = node.start;
    const e = node.end;
    while (b > 0 && (out[b - 1] === ' ' || out[b - 1] === '\t')) b--;
    if ((b === 0 || out[b - 1] === '\n') && (out[e] === '\n' || out[e] === '\r')) {
      out = out.slice(0, b) + out.slice(e + (out[e] === '\r' && out[e + 1] === '\n' ? 2 : 1));
    } else out = out.slice(0, node.start) + out.slice(e);
  }
  return { text: out, removed: cuts.length };
}
