// Display thresholds use exact inches, independent of mesh units or legend range.
export const MM_PER_INCH = 25.4;
export const GAUGES = Object.freeze([
  { inch: 0.01, mm: 0.254, color: '#287db2', fill: '#83bed2' },
  { inch: 0.02, mm: 0.508, color: '#bc7b16', fill: '#edd092' },
  { inch: 0.03, mm: 0.762, color: '#a14379', fill: '#d7a0bd' },
]);
export const BASE_COLOR = '#e1decf',
  SHALLOW_COLOR = '#d3e7e1';
export function depthBand(depth) {
  if (!(depth > 0)) return 0;
  return 1 + GAUGES.filter((g) => depth >= g.mm - 1e-7).length;
}
export function bandDescription(depth) {
  const band = depthBand(depth);
  return [
    '未量得倒凹',
    '低於 0.01 inch（0.254 mm）',
    '0.01–0.02 inch（0.254–0.508 mm）',
    '0.02–0.03 inch（0.508–0.762 mm）',
    '≥ 0.03 inch（0.762 mm）',
  ][band];
}

// Marching triangles on the original surface, not a projection-plane overlay.
// Equality is assigned to the high side; a plateau never creates three edges.
export function contourSegments(positions, values, level, accept = () => true) {
  const segments = [];
  for (let i = 0; i < positions.length; i += 9) {
    const points = [];
    for (const [a, b] of [
      [0, 1],
      [1, 2],
      [2, 0],
    ]) {
      const da = values[i / 3 + a] - level,
        db = values[i / 3 + b] - level;
      if (!Number.isFinite(da) || !Number.isFinite(db) || da >= 0 === db >= 0) continue;
      const t = da / (da - db),
        p = [];
      for (let k = 0; k < 3; k++)
        p.push(positions[i + a * 3 + k] + t * (positions[i + b * 3 + k] - positions[i + a * 3 + k]));
      points.push(p);
    }
    if (points.length !== 2) continue;
    const [a, b] = points;
    if (Math.hypot(...a.map((v, k) => v - b[k])) < 1e-9) continue;
    if (accept(a, b)) segments.push(...a, ...b);
  }
  return new Float32Array(segments);
}

// Approximate height-of-contour: zero of averaged geometric normal · withdrawal.
// Welding is only for normals; input triangles and original STL are untouched.
// Global reversed winding leaves the zero set unchanged. Mixed winding is noisy.
export function surveySegments(positions, direction, visible = () => true) {
  const normals = new Map(),
    keys = new Array(positions.length / 3);
  const keyAt = (i) => [0, 1, 2].map((k) => Math.round(positions[i + k] * 1e5)).join(',');
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i + 3] - positions[i],
      ay = positions[i + 4] - positions[i + 1],
      az = positions[i + 5] - positions[i + 2];
    const bx = positions[i + 6] - positions[i],
      by = positions[i + 7] - positions[i + 1],
      bz = positions[i + 8] - positions[i + 2];
    const normal = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    for (let v = 0; v < 3; v++) {
      const key = keyAt(i + v * 3);
      keys[i / 3 + v] = key;
      let sum = normals.get(key);
      if (!sum) {
        sum = [0, 0, 0];
        normals.set(key, sum);
      }
      for (let k = 0; k < 3; k++) sum[k] += normal[k];
    }
  }
  const values = new Float32Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const n = normals.get(keys[i]),
      length = Math.hypot(...n);
    const cosine = length ? n.reduce((s, v, k) => s + v * direction[k], 0) / length : 0;
    // Nearly axial flat walls should remain a plateau, not flickering strokes
    // caused by float-coordinate roundoff and nonconforming refinement edges.
    values[i] = Math.abs(cosine) < 1e-5 ? 0 : cosine;
  }
  return contourSegments(positions, values, 0, (a, b) => visible(a.map((v, k) => (v + b[k]) / 2)));
}
