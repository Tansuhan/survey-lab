import { makeBasis, projectPoint, unprojectPoint } from './analysis.js';

// A closed, solid arrow beside the model. All returned coordinates are in the
// original model coordinate system, scaled to mm (not viewer-centered).
// +w is withdrawal; the arrow's tail -> tip vector is insertion (-w).
export function createDirectionMarker(source, scale, withdrawalDirection) {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('模型尺寸換算無效');
  const position = source.getAttribute('position');
  if (!position?.count) throw new Error('請先匯入模型');
  const basis = makeBasis(withdrawalDirection),
    min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const worldMin = [Infinity, Infinity, Infinity],
    worldMax = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < position.count; i++) {
    const p = [position.getX(i) * scale, position.getY(i) * scale, position.getZ(i) * scale];
    if (!p.every(Number.isFinite)) throw new Error('模型包含無效座標');
    const q = projectPoint(p, basis);
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], q[a]);
      max[a] = Math.max(max[a], q[a]);
      worldMin[a] = Math.min(worldMin[a], p[a]);
      worldMax[a] = Math.max(worldMax[a], p[a]);
    }
  }
  const diagonal = Math.hypot(...worldMax.map((v, i) => v - worldMin[i]));
  if (!Number.isFinite(diagonal) || diagonal <= 0) throw new Error('模型尺寸無效');
  // Dimensions scale with the model, including very small imported models.
  const length = diagonal * 0.36,
    headLength = length * 0.28,
    shaftRadius = length * 0.035,
    headRadius = length * 0.11,
    gap = diagonal * 0.035;
  const centerV = (min[1] + max[1]) / 2,
    centerW = (min[2] + max[2]) / 2;
  const tailUVW = [max[0] + gap + headRadius, centerV, centerW + length / 2];
  const tail = unprojectPoint(tailUVW, basis),
    tip = unprojectPoint([tailUVW[0], tailUVW[1], tailUVW[2] - length], basis);
  const shaftLength = length - headLength,
    segments = 48,
    out = [];
  // (u, v, -w) is a left-handed frame. Reverse the local winding below.
  const point = (radius, axial, theta) =>
    unprojectPoint(
      [tailUVW[0] + radius * Math.cos(theta), tailUVW[1] + radius * Math.sin(theta), tailUVW[2] - axial],
      basis,
    );
  const tri = (a, b, c) => out.push(...a, ...c, ...b);
  for (let i = 0; i < segments; i++) {
    const t = (i * 2 * Math.PI) / segments,
      t1 = (((i + 1) % segments) * 2 * Math.PI) / segments;
    const a = point(shaftRadius, 0, t),
      b = point(shaftRadius, 0, t1);
    const c = point(shaftRadius, shaftLength, t1),
      d = point(shaftRadius, shaftLength, t);
    const e = point(headRadius, shaftLength, t),
      f = point(headRadius, shaftLength, t1);
    tri(tail, b, a); // tail cap
    tri(a, b, d);
    tri(b, c, d); // shaft
    tri(d, c, e);
    tri(c, f, e); // flat underside of the arrow head
    tri(e, f, tip); // cone
  }
  return {
    positions: new Float32Array(out),
    tail,
    tip,
    insertionDirection: basis.w.map((v) => -v),
    lengthMm: length,
    headRadiusMm: headRadius,
    shaftRadiusMm: shaftRadius,
    clearanceMm: gap,
  };
}

// Binary STL intentionally includes only original model faces and the marker.
// Visual heatmap colors, analysis subdivision, grids and probe lines are excluded.
export function exportDirectionSTL(source, scale, marker) {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('模型尺寸換算無效');
  const p = source.getAttribute('position'),
    indices = source.getIndex();
  const vertexCount = indices ? indices.count : p.count;
  if (vertexCount % 3 || !vertexCount || !marker?.positions?.length || marker.positions.length % 9)
    throw new Error('無法匯出：模型或方向指標不完整');
  const modelTriangles = vertexCount / 3,
    markerTriangles = marker.positions.length / 9,
    total = modelTriangles + markerTriangles;
  const buffer = new ArrayBuffer(84 + total * 50),
    view = new DataView(buffer);
  const header = new TextEncoder().encode(
    'RPD Survey Lab | mm | arrow tip = INSERTION | model + direction marker',
  );
  new Uint8Array(buffer, 0, Math.min(header.length, 80)).set(header.subarray(0, 80));
  view.setUint32(80, total, true);
  let offset = 84;
  const writeTriangle = (a, b, c) => {
    if (![...a, ...b, ...c].every((v) => Number.isFinite(v) && Math.abs(v) <= 3.402823466e38))
      throw new Error('座標超出 STL 可儲存範圍');
    const u = b.map((v, i) => v - a[i]),
      v = c.map((v, i) => v - a[i]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
      len = Math.hypot(...n);
    for (let k = 0; k < 3; k++) view.setFloat32(offset + k * 4, len ? n[k] / len : 0, true);
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) view.setFloat32(offset + 12 + (j * 3 + k) * 4, [a, b, c][j][k], true);
    offset += 50;
  };
  const vertex = (i) => {
    const j = indices ? indices.getX(i) : i;
    return [p.getX(j) * scale, p.getY(j) * scale, p.getZ(j) * scale];
  };
  for (let i = 0; i < vertexCount; i += 3) writeTriangle(vertex(i), vertex(i + 1), vertex(i + 2));
  const m = marker.positions;
  for (let i = 0; i < m.length; i += 9)
    writeTriangle(
      Array.from(m.subarray(i, i + 3)),
      Array.from(m.subarray(i + 3, i + 6)),
      Array.from(m.subarray(i + 6, i + 9)),
    );
  return { buffer, modelTriangles, markerTriangles };
}
