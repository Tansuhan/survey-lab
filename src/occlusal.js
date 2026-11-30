import { dot, makeBasis } from './analysis.js';

const sub = (a, b) => a.map((x, k) => x - b[k]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const oriented = (axis, view) => (dot(axis, view) < 0 ? axis.map((x) => -x) : axis);
const validPoint = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

// Jacobi eigensolver for a symmetric 3x3 covariance matrix.
function eigenvectors(matrix) {
  const a = matrix.map((r) => r.slice()),
    v = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  for (let step = 0; step < 40; step++) {
    let p = 0,
      q = 1;
    for (const [i, j] of [
      [0, 2],
      [1, 2],
    ])
      if (Math.abs(a[i][j]) > Math.abs(a[p][q])) {
        p = i;
        q = j;
      }
    if (Math.abs(a[p][q]) < 1e-12 * Math.max(1, ...a.map((r, i) => Math.abs(r[i])))) break;
    const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]),
      c = Math.cos(theta),
      s = Math.sin(theta);
    const pp = a[p][p],
      qq = a[q][q],
      pq = a[p][q];
    a[p][p] = c * c * pp - 2 * s * c * pq + s * s * qq;
    a[q][q] = s * s * pp + 2 * s * c * pq + c * c * qq;
    a[p][q] = a[q][p] = 0;
    for (let k = 0; k < 3; k++) {
      if (k !== p && k !== q) {
        const kp = a[k][p],
          kq = a[k][q];
        a[k][p] = a[p][k] = c * kp - s * kq;
        a[k][q] = a[q][k] = s * kp + c * kq;
      }
      const vp = v[k][p],
        vq = v[k][q];
      v[k][p] = c * vp - s * vq;
      v[k][q] = s * vp + c * vq;
    }
  }
  return [0, 1, 2]
    .map((i) => ({ value: Math.max(0, a[i][i]), axis: v.map((r) => r[i]) }))
    .sort((a, b) => a.value - b.value);
}

// Exact triangle surface moments: area weighting avoids bias from dense STL
// tessellation. This estimates the thin axis of an arch, NOT anatomical cusps.
export function estimateOcclusalDirection(positions, view) {
  if (!positions.length || positions.length % 9) throw new Error('模型沒有有效三角面');
  const origin = Array.from(positions.subarray(0, 3)),
    sum = [0, 0, 0],
    second = Array.from({ length: 3 }, () => [0, 0, 0]);
  let area = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const points = [0, 3, 6].map((j) =>
      Array.from(positions.subarray(i + j, i + j + 3)).map((x, k) => x - origin[k]),
    );
    if (points.some((p) => !validPoint(p))) throw new Error('模型包含無效座標');
    const weight = Math.hypot(...cross(sub(points[1], points[0]), sub(points[2], points[0]))) / 2;
    if (weight < 1e-15) continue;
    area += weight;
    const total = [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k], 0));
    for (let k = 0; k < 3; k++) {
      sum[k] += (weight * total[k]) / 3;
      for (let j = 0; j < 3; j++)
        second[k][j] += (weight * (total[k] * total[j] + points.reduce((s, p) => s + p[k] * p[j], 0))) / 12;
    }
  }
  if (area < 1e-12) throw new Error('模型面積不足，請以目前視角指定方向');
  const center = sum.map((x) => x / area),
    eigen = eigenvectors(second.map((r, k) => r.map((x, j) => x / area - center[k] * center[j])));
  if (eigen[1].value < 1e-10) throw new Error('模型過於狹長，無法估計咬合方向');
  const direction = oriented(makeBasis(eigen[0].axis).w, makeBasis(view).w),
    ratio = eigen[0].value / eigen[1].value;
  return {
    method: 'surface-pca',
    direction,
    center: center.map((x, k) => x + origin[k]),
    axisRatio: ratio,
    ambiguous: ratio > 0.55,
    sideAmbiguous: Math.abs(dot(direction, makeBasis(view).w)) < 0.3,
  };
}

export function planeFromLandmarks(points, view) {
  if (points.length !== 3 || points.some((p) => !validPoint(p)))
    throw new Error('請選取三個有效的咬合參考點');
  const a = sub(points[1], points[0]),
    b = sub(points[2], points[0]),
    c = sub(points[2], points[1]);
  const normal = cross(a, b),
    area2 = Math.hypot(...normal),
    maxEdge = Math.max(Math.hypot(...a), Math.hypot(...b), Math.hypot(...c));
  if (maxEdge < 1e-6 || area2 / (maxEdge * maxEdge) < 0.03)
    throw new Error('三點太近或接近一直線，請重新選取分散的參考點');
  return {
    method: 'three-landmarks',
    direction: oriented(makeBasis(normal).w, makeBasis(view).w),
    center: [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k], 0) / 3),
    points: points.map((p) => p.slice()),
  };
}

export function initialSearchStart(initial) {
  if (!initial || !validPoint(initial.direction) || Math.hypot(...initial.direction) < 1e-10)
    throw new Error('請先以目前視角完成初步倒凹分析');
  return {
    direction: makeBasis(initial.direction).w,
    source: 'initial-analysis',
    up: validPoint(initial.up) ? makeBasis(initial.up).w : [0, 0, 1],
  };
}
