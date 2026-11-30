import * as THREE from '../vendor/three.module.js';

function pushTriangle(out, a, b, c) {
  out.push(...a, ...b, ...c);
}
function surfaceOfRevolution(out, profile, rx, ry, cx, cy, angle = 0, segments = 72) {
  const point = (s, z, t) => {
    const x = rx * s * Math.cos(t),
      y = ry * s * Math.sin(t);
    return [
      cx + x * Math.cos(angle) - y * Math.sin(angle),
      cy + x * Math.sin(angle) + y * Math.cos(angle),
      z,
    ];
  };
  for (let j = 0; j < profile.length - 1; j++)
    for (let k = 0; k < segments; k++) {
      const t = (k * 2 * Math.PI) / segments,
        t1 = ((k + 1) * 2 * Math.PI) / segments;
      const a = point(...profile[j], t),
        b = point(...profile[j], t1),
        c = point(...profile[j + 1], t1),
        d = point(...profile[j + 1], t);
      pushTriangle(out, a, b, d);
      pushTriangle(out, b, c, d);
    }
}
export function demoGeometry() {
  const p = [];
  const toothAngles = [-1.52, -1.22, -0.91, -0.61, -0.31, 0, 0.31, 0.61, 0.91, 1.22, 1.52];
  for (let i = 0; i < toothAngles.length; i++) {
    if (i === 1 || i === 9) continue;
    const t = toothAngles[i],
      cx = 23 * Math.sin(t),
      cy = 25 * Math.cos(t) - 10;
    const posterior = Math.abs(t) > 0.85,
      rx = posterior ? 4.1 : 3.15,
      ry = posterior ? 4.1 : 3.15;
    const profile = [];
    const knots = [
      [0, -0.3],
      [0.62, -0.3],
      [0.67, 0.3],
      [0.73, 1.5],
      [0.88, 3],
      [1, 4.5],
      [0.99, 5.3],
      [0.91, 6.4],
      [0.75, 7.2],
      [0.38, 7.6],
      [0, 7.7],
    ];
    for (let j = 0; j < knots.length - 1; j++)
      for (let s = 0; s < 4; s++) {
        const f = s / 4;
        profile.push([
          knots[j][0] * (1 - f) + knots[j + 1][0] * f,
          knots[j][1] * (1 - f) + knots[j + 1][1] * f,
        ]);
      }
    profile.push(knots.at(-1));
    surfaceOfRevolution(p, profile, rx, ry, cx, cy, -t);
  }
  // U-shaped base, intentionally labeled as synthetic and included in analysis.
  const n = 120;
  for (let j = 0; j < n; j++) {
    const t0 = -1.72 + (j * 3.44) / n,
      t1 = -1.72 + ((j + 1) * 3.44) / n;
    const pos = (r, t, z) => [(23 + r) * Math.sin(t), (25 + r) * Math.cos(t) - 10, z];
    const a = pos(-4.5, t0, -0.5),
      b = pos(4.5, t0, -0.5),
      c = pos(4.5, t1, -0.5),
      d = pos(-4.5, t1, -0.5);
    const e = pos(-4, t0, -4),
      f = pos(4, t0, -4),
      g = pos(4, t1, -4),
      h = pos(-4, t1, -4);
    for (const [u, v, w, x] of [
      [a, b, c, d],
      [f, e, h, g],
      [b, f, g, c],
      [e, a, d, h],
    ]) {
      pushTriangle(p, u, v, x);
      pushTriangle(p, v, w, x);
    }
    if (j === 0) {
      pushTriangle(p, a, e, b);
      pushTriangle(p, b, e, f);
    }
    if (j === n - 1) {
      pushTriangle(p, d, c, h);
      pushTriangle(p, c, g, h);
    }
  }
  return geometryFrom(p);
}
export function calibrationGeometry() {
  const p = [],
    profile = [];
  // Radius 4 at z=0 and radius 5 at z=4. At z=0, horizontal undercut is 1 mm.
  profile.push([0, -1], [0.8, -1]);
  for (let i = 0; i <= 40; i++) profile.push([0.8 + (0.2 * i) / 40, i / 10]);
  profile.push([1, 4.2], [0, 4.2]);
  surfaceOfRevolution(p, profile, 5, 5, 0, 0, 0, 192);
  return geometryFrom(p);
}
function geometryFrom(p) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  return g;
}

// Add actual surface samples on sparse STL faces, without changing their shape.
export function refineGeometry(geometry, maxEdge = 0.8, maxTriangles = 350000) {
  const a = geometry.getAttribute('position').array,
    initial = a.length / 9;
  if (initial >= maxTriangles) return geometry;
  let count = initial;
  const out = [];
  const split = (p, q, r, level = 0) => {
    const d = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
    const pq = d(p, q),
      qr = d(q, r),
      rp = d(r, p),
      longest = Math.max(pq, qr, rp);
    if (level < 12 && count + 1 <= maxTriangles && longest > maxEdge) {
      // Longest-edge bisection avoids exploding skinny cap triangles into 4^n faces.
      count++;
      const mid = (u, v) => u.map((x, i) => (x + v[i]) / 2);
      if (longest === pq) {
        const m = mid(p, q);
        split(p, m, r, level + 1);
        split(m, q, r, level + 1);
      } else if (longest === qr) {
        const m = mid(q, r);
        split(p, q, m, level + 1);
        split(p, m, r, level + 1);
      } else {
        const m = mid(r, p);
        split(p, q, m, level + 1);
        split(m, q, r, level + 1);
      }
    } else out.push(...p, ...q, ...r);
  };
  for (let i = 0; i < a.length; i += 9) {
    const p = Array.from(a.subarray(i, i + 3)),
      q = Array.from(a.subarray(i + 3, i + 6)),
      r = Array.from(a.subarray(i + 6, i + 9));
    const u = q.map((x, j) => x - p[j]),
      v = r.map((x, j) => x - p[j]);
    if (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) < 1e-12)
      continue;
    split(p, q, r);
  }
  if (out.length === a.length) return geometry;
  const g = geometryFrom(out);
  geometry.dispose();
  return g;
}
