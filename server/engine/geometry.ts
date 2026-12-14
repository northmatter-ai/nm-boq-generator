import type { Pt } from './types.ts';

export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
export const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x;
export const len = (a: Pt) => Math.hypot(a.x, a.y);
export const dist = (a: Pt, b: Pt) => len(sub(a, b));
export const unit = (a: Pt): Pt => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
export const normal = (a: Pt): Pt => ({ x: -a.y, y: a.x });
export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Signed shoelace area (positive when counter-clockwise). */
export function signedArea(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}
export const area = (poly: Pt[]) => Math.abs(signedArea(poly));

export function perimeter(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) s += dist(poly[i], poly[(i + 1) % poly.length]);
  return s;
}

export function centroid(poly: Pt[]): Pt {
  const a = signedArea(poly);
  if (Math.abs(a) < 1e-9) return mul(poly.reduce(add, { x: 0, y: 0 }), 1 / poly.length);
  let cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const f = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Drop a repeated closing vertex and near-duplicate points. */
export function cleanPoly(pts: Pt[], tol = 0.5): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > tol) out.push(p);
  if (out.length > 1 && dist(out[0], out[out.length - 1]) <= tol) out.pop();
  return out;
}

/** If the polygon is (close to) a rectangle, return its centre, long axis direction and sides. */
export function asRect(pts: Pt[], tolDeg = 2): { c: Pt; dir: Pt; long: number; short: number } | null {
  const p = cleanPoly(pts);
  if (p.length !== 4) return null;
  for (let i = 0; i < 4; i++) {
    const e1 = unit(sub(p[(i + 1) % 4], p[i])), e2 = unit(sub(p[(i + 2) % 4], p[(i + 1) % 4]));
    if (Math.abs(dot(e1, e2)) > Math.sin((tolDeg * Math.PI) / 180)) return null;
  }
  const s1 = dist(p[0], p[1]), s2 = dist(p[1], p[2]);
  const dir = s1 >= s2 ? unit(sub(p[1], p[0])) : unit(sub(p[2], p[1]));
  return { c: centroid(p), dir, long: Math.max(s1, s2), short: Math.min(s1, s2) };
}

/** Rectangle polygon around a centreline segment a→b with the given width. */
export function segmentRect(a: Pt, b: Pt, width: number): Pt[] {
  const n = mul(normal(unit(sub(b, a))), width / 2);
  return [sub(a, n), sub(b, n), add(b, n), add(a, n)];
}

/** Sutherland–Hodgman clip of a polygon against a convex clip polygon. */
export function clipConvex(subject: Pt[], clip: Pt[]): Pt[] {
  const ccw = signedArea(clip) > 0 ? clip : [...clip].reverse();
  let out = subject;
  for (let i = 0; i < ccw.length && out.length; i++) {
    const a = ccw[i], b = ccw[(i + 1) % ccw.length];
    const inside = (p: Pt) => cross(sub(b, a), sub(p, a)) >= -1e-9;
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j], q = input[(j + 1) % input.length];
      const pin = inside(p), qin = inside(q);
      if (pin) out.push(p);
      if (pin !== qin) {
        const r = sub(q, p), s = sub(b, a);
        const t = cross(sub(a, p), s) / cross(r, s);
        out.push(add(p, mul(r, t)));
      }
    }
  }
  return out;
}

export const overlapArea = (a: Pt[], b: Pt[]) => {
  const c = clipConvex(a, b);
  return c.length >= 3 ? area(c) : 0;
};

/** Projection parameter of p on the line a→b (0 at a, |ab| at b, in mm). */
export const project = (p: Pt, a: Pt, dir: Pt) => dot(sub(p, a), dir);

/** Perpendicular distance from p to the infinite line through a along unit dir. */
export const perpDist = (p: Pt, a: Pt, dir: Pt) => Math.abs(cross(dir, sub(p, a)));

export function rotate(p: Pt, angle: number): Pt {
  const c = Math.cos(angle), s = Math.sin(angle);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

export function convexHull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(sub(lower[lower.length - 1], lower[lower.length - 2]), sub(q, lower[lower.length - 2])) <= 0) lower.pop();
    lower.push(q);
  }
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(sub(upper[upper.length - 1], upper[upper.length - 2]), sub(q, upper[upper.length - 2])) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export const round = (v: number, dp = 3) => Math.round(v * 10 ** dp) / 10 ** dp;
