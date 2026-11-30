// Surface patch selection and deterministic surface sampling, independent of UI.
export function surfaceTopology(p) {
  const vertices = new Map(),
    incident = [],
    faceVertices = new Uint32Array(p.length / 3),
    centers = new Float32Array(p.length / 3),
    normals = new Float32Array(p.length / 3);
  for (let f = 0; f < p.length / 9; f++) {
    const i = f * 9;
    for (let v = 0; v < 3; v++) {
      const k = i + 3 * v,
        key = [p[k], p[k + 1], p[k + 2]].map((x) => Math.round(x * 1e5)).join(',');
      let id = vertices.get(key);
      if (id === undefined) {
        id = incident.length;
        vertices.set(key, id);
        incident.push([]);
      }
      faceVertices[f * 3 + v] = id;
      incident[id].push(f);
    }
    for (let a = 0; a < 3; a++) centers[f * 3 + a] = (p[i + a] + p[i + 3 + a] + p[i + 6 + a]) / 3;
    const a = [p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]],
      b = [p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]];
    const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
      length = Math.hypot(...n) || 1;
    n.forEach((x, a) => (normals[f * 3 + a] = x / length));
  }
  return { incident, faceVertices, centers, normals };
}
export function brushPatch(topology, seed, point, radius) {
  const { incident, faceVertices, centers, normals } = topology;
  if (!Number.isInteger(seed) || seed < 0 || seed >= centers.length / 3 || !(radius > 0)) return [];
  const queue = [seed],
    seen = new Set([seed]),
    out = [];
  for (let k = 0; k < queue.length; k++) {
    const f = queue[k];
    if (f !== seed) {
      if (Math.hypot(...point.map((x, a) => x - centers[f * 3 + a])) > radius) continue;
      if ([0, 1, 2].reduce((s, a) => s + normals[seed * 3 + a] * normals[f * 3 + a], 0) < 0.1) continue;
    }
    out.push(f);
    for (let v = 0; v < 3; v++)
      for (const n of incident[faceVertices[f * 3 + v]])
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
  }
  return out;
}
export function sampleRegionTriangles(p, faces, limit = 80) {
  const valid = [...faces]
    .filter((f) => Number.isInteger(f) && f >= 0 && f < p.length / 9)
    .sort((a, b) => a - b);
  const cumulative = [];
  let total = 0;
  for (const f of valid) {
    const i = f * 9,
      a = [p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]],
      b = [p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]];
    total += Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2;
    cumulative.push(total);
  }
  if (!total) return [];
  const selected = new Set();
  let j = 0;
  if (valid.length <= limit) valid.forEach((f) => selected.add(f));
  else
    for (let k = 0; k < limit; k++) {
      const t = (total * (k + 0.5)) / limit;
      while (cumulative[j] < t) j++;
      selected.add(valid[j]);
    }
  return [...selected].map((face) => ({
    face,
    points: [0, 1, 2].map((v) => Array.from(p.subarray(face * 9 + v * 3, face * 9 + v * 3 + 3))),
  }));
}

const sub = (a, b) => a.map((x, k) => x - b[k]),
  dot = (a, b) => a.reduce((s, x, k) => s + x * b[k], 0),
  mix = (a, b, t) => a.map((x, k) => x + (b[k] - x) * t);
export const pointDistance = (a, b) => Math.hypot(...sub(a, b));
export function triangleArea([a, b, c]) {
  const u = sub(b, a),
    v = sub(c, a);
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
}
export const triangleCenter = (points) => [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k], 0) / 3);
// Closest point on the actual selected surface, including triangle interiors.
export function closestTrianglePoint(p, [a, b, c]) {
  const ab = sub(b, a),
    ac = sub(c, a),
    ap = sub(p, a),
    d1 = dot(ab, ap),
    d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a.slice();
  const bp = sub(p, b),
    d3 = dot(ab, bp),
    d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b.slice();
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return mix(a, b, d1 / (d1 - d3));
  const cp = sub(p, c),
    d5 = dot(ab, cp),
    d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c.slice();
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return mix(a, c, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return mix(b, c, (d4 - d3) / (d4 - d3 + (d5 - d6)));
  const inv = 1 / (va + vb + vc),
    v = vb * inv,
    w = vc * inv;
  return a.map((x, k) => x + ab[k] * v + ac[k] * w);
}
// Area weighting prevents a dense part of the mesh from moving the focus.
// Project the centroid back to a selected face; it must never float in space.
export function regionFocus(triangles) {
  const entries = triangles
    .map((t) => ({ ...t, area: triangleArea(t.points), centroid: triangleCenter(t.points) }))
    .filter((t) => t.area > 1e-12);
  const area = entries.reduce((s, t) => s + t.area, 0);
  if (!area) throw new Error('區域沒有有效的牙面面積');
  const centroid = [0, 1, 2].map((k) => entries.reduce((s, t) => s + t.centroid[k] * t.area, 0) / area);
  let center = null;
  for (const t of entries) {
    const point = closestTrianglePoint(centroid, t.points),
      distance = pointDistance(point, centroid);
    if (!center || distance < center.distance) center = { point, face: t.face, distance };
  }
  const centralArea = area * 0.3,
    core = [];
  let remaining = centralArea;
  for (const t of entries.sort(
    (a, b) =>
      pointDistance(a.centroid, center.point) - pointDistance(b.centroid, center.point) || a.face - b.face,
  )) {
    if (remaining <= 1e-12) break;
    const weight = Math.min(t.area, remaining);
    remaining -= weight;
    core.push({ face: t.face, point: t.centroid, weight });
  }
  // At most 24 area-stratified central samples; repeated picks keep their weight.
  let coreSamples;
  if (core.length <= 24) coreSamples = core.map((s) => ({ ...s, weight: s.weight / centralArea }));
  else {
    const picked = new Map();
    let j = 0,
      cumulative = core[0].weight;
    for (let k = 0; k < 24; k++) {
      const target = (centralArea * (k + 0.5)) / 24;
      while (cumulative < target) {
        j++;
        cumulative += core[j].weight;
      }
      const s = core[j],
        previous = picked.get(s.face);
      if (previous) previous.weight += 1 / 24;
      else picked.set(s.face, { ...s, weight: 1 / 24 });
    }
    coreSamples = [...picked.values()];
  }
  return {
    center: { point: center.point, face: center.face },
    coreSamples,
    focusRadiusMm: Math.sqrt(area / Math.PI),
  };
}
export function sampleCenteredRegion(p, faces, limit = 80) {
  const all = sampleRegionTriangles(p, faces, faces.size ?? faces.length).filter(
      (t) => triangleArea(t.points) > 1e-12,
    ),
    focus = regionFocus(all),
    byFace = new Map(all.map((t) => [t.face, t]));
  const selected = new Set([focus.center.face, ...focus.coreSamples.map((s) => s.face)]);
  const budget = Math.max(1, limit);
  if (selected.size > budget) {
    const nearest = [...selected].sort(
      (a, b) =>
        pointDistance(triangleCenter(byFace.get(a).points), focus.center.point) -
        pointDistance(triangleCenter(byFace.get(b).points), focus.center.point),
    );
    selected.clear();
    selected.add(focus.center.face);
    for (const f of nearest) if (selected.size < budget) selected.add(f);
  }
  for (const t of sampleRegionTriangles(p, faces, budget))
    if (selected.size < budget && byFace.has(t.face)) selected.add(t.face);
  return { ...focus, triangles: [...selected].map((f) => byFace.get(f)) };
}
