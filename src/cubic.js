/*
 * Cubic Béziers, as a first point p0 and a segment { c1, c2, p }.
 */

export function cubicAt(p0, g, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p0[0] + b * g.c1[0] + c * g.c2[0] + d * g.p[0], a * p0[1] + b * g.c1[1] + c * g.c2[1] + d * g.p[1]];
}

/** The part of a cubic between parameters t0 and t1, as { c1, c2, p } starting at its own first point. */
export function subCubic(p0, g, t0, t1) {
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
export function bernsteinRoots(f0, f1, f2, f3) {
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
