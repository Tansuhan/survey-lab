// Simulated guiding-plane preparation. Pure: no DOM, no 3D scene.
//
// A guiding plane is ground parallel to the path of insertion. The user draws a line on the
// tooth as two or more points; each stretch of that line, swept along the insertion
// direction, is one cutting plane. Several stretches follow the curve of the tooth, e.g.
// from the distal surface round to the lingual one. Tooth standing outside a plane, within
// the marked region, is what the bur removes: its vertices are moved back onto the plane.
//
// The planes follow the direction: change the direction and the same points give new planes.
import { dot } from './analysis.js';

export const MIN_PLANE_POINTS = 2,
  MAX_PLANE_POINTS = 6,
  OFFSET_MIN_MM = -2,
  OFFSET_MAX_MM = 3;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  unit = (a) => {
    const length = Math.hypot(...a);
    return length > 1e-9 ? a.map((x) => x / length) : null;
  };
const finitePoint = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

// A stored cut: { points: [[x, y, z], …], offsetMm }. offsetMm moves the planes into the
// tooth (positive) or out of it (negative) from the drawn line. Returns a clean copy; throws
// when the value is not a usable cut.
export function validCut(cut) {
  if (
    !cut ||
    !Array.isArray(cut.points) ||
    cut.points.length < MIN_PLANE_POINTS ||
    cut.points.length > MAX_PLANE_POINTS ||
    !cut.points.every(finitePoint) ||
    !Number.isFinite(cut.offsetMm) ||
    cut.offsetMm < OFFSET_MIN_MM ||
    cut.offsetMm > OFFSET_MAX_MM
  )
    throw new Error('導引面修磨平面資料無效');
  return { points: cut.points.map((p) => p.slice()), offsetMm: cut.offsetMm };
}

// Area-weighted mean normal of the marked faces: which way is "out of the tooth".
export function regionNormal(positions, faces) {
  const sum = [0, 0, 0];
  for (const f of faces) {
    const i = f * 9,
      n = cross(
        [
          positions[i + 3] - positions[i],
          positions[i + 4] - positions[i + 1],
          positions[i + 5] - positions[i + 2],
        ],
        [
          positions[i + 6] - positions[i],
          positions[i + 7] - positions[i + 1],
          positions[i + 8] - positions[i + 2],
        ],
      );
    for (let k = 0; k < 3; k++) sum[k] += n[k];
  }
  return unit(sum) ?? [0, 0, 1];
}

// The cutting planes of a cut for one direction. Each is
//   { point, normal, along, start, lengthMm }
// `normal` is at right angles to the direction and points out of the tooth; `along` runs
// along the drawn line, also at right angles to the direction. Stretches that run along the
// direction itself define no plane and are skipped.
export function cutPlanes(cut, direction, outward) {
  const d = unit(direction),
    planes = [];
  for (let i = 0; i + 1 < cut.points.length; i++) {
    const a = cut.points[i],
      e = sub(cut.points[i + 1], a),
      flat = e.map((x, k) => x - dot(e, d) * d[k]),
      along = unit(flat);
    if (!along || Math.hypot(...flat) < 0.05) continue;
    let normal = unit(cross(along, d));
    if (dot(normal, outward) < 0) normal = normal.map((x) => -x);
    planes.push({
      point: a.map((x, k) => x - normal[k] * cut.offsetMm),
      normal,
      along,
      start: a.slice(),
      lengthMm: Math.hypot(...flat),
    });
  }
  if (!planes.length) throw new Error('兩點沿置入方向重疊，無法定出平面；請在牙面上橫向拉線');
  return planes;
}

// Distance by which a point stands outside a plane (positive = would be removed).
export const outside = (p, plane) => dot(sub(p, plane.point), plane.normal);

// Every vertex of the marked faces, grouped with the coincident vertices of neighbouring
// faces (an STL repeats shared vertices), so a moved vertex takes its copies along and the
// surface stays closed. Returns arrays of vertex indices.
export function regionVertexGroups(positions, faces) {
  const marked = faces instanceof Set ? faces : new Set(faces),
    groups = new Map(),
    min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const key = (i) =>
    `${Math.round(positions[i * 3] * 1e4)},${Math.round(positions[i * 3 + 1] * 1e4)},${Math.round(positions[i * 3 + 2] * 1e4)}`;
  for (const f of marked)
    for (let v = 0; v < 3; v++) {
      const i = f * 3 + v,
        k = key(i);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], positions[i * 3 + a]);
        max[a] = Math.max(max[a], positions[i * 3 + a]);
      }
    }
  for (let i = 0, n = positions.length / 3; i < n; i++) {
    const x = positions[i * 3],
      y = positions[i * 3 + 1],
      z = positions[i * 3 + 2];
    if (x < min[0] || x > max[0] || y < min[1] || y > max[1] || z < min[2] || z > max[2]) continue;
    if (marked.has(Math.floor(i / 3))) continue;
    const group = groups.get(key(i));
    if (group) group.push(i);
  }
  return [...groups.values()];
}

// Applies one region's cut to `out` (a copy of `base`). Returns what the cut does:
//   maxCutMm      deepest reduction, and `maxPoint`, the original position of that vertex
//   heightMm      extent of the ground surface along the direction
//   widthMm       extent of the ground surface along the drawn line
//   cutVertices   how many distinct vertices moved
export function applyCut(base, out, faces, planes, direction) {
  const d = unit(direction),
    spans = planes.map(() => [Infinity, -Infinity]);
  let maxCutMm = 0,
    maxPoint = null,
    maxPlane = 0,
    low = Infinity,
    high = -Infinity,
    cutVertices = 0;
  for (const group of regionVertexGroups(base, faces)) {
    const i = group[0] * 3,
      p = [base[i], base[i + 1], base[i + 2]];
    let q = p,
      deepest = 0,
      owner = -1;
    // Two passes: moving onto one plane can leave the point just outside its neighbour.
    for (let pass = 0; pass < 2; pass++)
      planes.forEach((plane, k) => {
        const s = outside(q, plane);
        if (s <= 1e-6) return;
        q = q.map((x, a) => x - s * plane.normal[a]);
        if (s > deepest) {
          deepest = s;
          owner = k;
        }
      });
    if (owner < 0) continue;
    cutVertices++;
    for (const index of group) out.set(q, index * 3);
    const cut = Math.hypot(...sub(p, q)),
      z = dot(q, d),
      t = dot(q, planes[owner].along);
    low = Math.min(low, z);
    high = Math.max(high, z);
    spans[owner][0] = Math.min(spans[owner][0], t);
    spans[owner][1] = Math.max(spans[owner][1], t);
    if (cut > maxCutMm) {
      maxCutMm = cut;
      maxPoint = p;
      maxPlane = owner;
    }
  }
  return {
    maxCutMm,
    maxPoint,
    maxPlane,
    heightMm: cutVertices ? high - low : 0,
    widthMm: spans.reduce((s, [a, b]) => s + (b > a ? b - a : 0), 0),
    cutVertices,
  };
}

// The prepared model for one direction: `base` with every region's cut applied.
// regions: [{ id, faces, cut }]. Returns { positions, cuts: Map(id → { planes, …applyCut }) }.
// A region whose cut cannot make a plane for this direction is reported with `error`.
export function simulatePreparation(base, regions, direction) {
  const positions = base.slice(),
    cuts = new Map();
  for (const region of regions) {
    try {
      const planes = cutPlanes(region.cut, direction, regionNormal(base, region.faces));
      cuts.set(region.id, { planes, ...applyCut(base, positions, region.faces, planes, direction) });
    } catch (e) {
      cuts.set(region.id, {
        planes: [],
        error: e.message,
        maxCutMm: 0,
        heightMm: 0,
        widthMm: 0,
        cutVertices: 0,
      });
    }
  }
  return { positions, cuts };
}

// The outline of the model in a section through `at` that contains the direction and is at
// right angles to the cutting plane, so the plane shows as a vertical line at x = 0.
// Returns segments { x1, y1, x2, y2, marked }: x is the distance outside the plane, y the
// height along the direction above `at`. Only faces within `radiusMm` of `at` are cut.
export function sectionOutline(positions, faces, plane, direction, at, radiusMm = 7) {
  const d = unit(direction),
    marked = faces instanceof Set ? faces : new Set(faces),
    segments = [],
    r2 = radiusMm * radiusMm;
  for (let f = 0, n = positions.length / 9; f < n; f++) {
    const i = f * 9,
      dx = positions[i] - at[0],
      dy = positions[i + 1] - at[1],
      dz = positions[i + 2] - at[2];
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    const points = [0, 3, 6].map((o) => [positions[i + o], positions[i + o + 1], positions[i + o + 2]]),
      // A vertex a rounding error away from the section counts as on it; otherwise a section
      // that runs exactly along a seam of the mesh would find nothing to cut.
      side = points.map((p) => {
        const s = dot(sub(p, at), plane.along);
        return Math.abs(s) < 1e-9 ? 0 : s;
      }),
      hits = [];
    for (const [a, b] of [
      [0, 1],
      [1, 2],
      [2, 0],
    ]) {
      if (side[a] >= 0 === side[b] >= 0) continue;
      const t = side[a] / (side[a] - side[b]),
        p = points[a].map((x, k) => x + t * (points[b][k] - x));
      hits.push([outside(p, plane), dot(sub(p, at), d)]);
    }
    if (hits.length === 2)
      segments.push({
        x1: hits[0][0],
        y1: hits[0][1],
        x2: hits[1][0],
        y2: hits[1][1],
        marked: marked.has(f),
      });
  }
  return segments;
}

// The point on a cut's drawn line at a fraction (0–1) of its length, with the plane it lies on.
export function pointOnCut(planes, fraction) {
  const total = planes.reduce((s, p) => s + p.lengthMm, 0);
  let remaining = Math.max(0, Math.min(1, fraction)) * total;
  for (const [index, plane] of planes.entries()) {
    if (remaining <= plane.lengthMm || index === planes.length - 1)
      return {
        plane,
        index,
        point: plane.start.map((x, k) => x + plane.along[k] * Math.min(remaining, plane.lengthMm)),
      };
    remaining -= plane.lengthMm;
  }
  return null;
}

// Where along the drawn line (0–1) a point lies, measured on one plane.
export function fractionOnCut(planes, index, point) {
  const total = planes.reduce((s, p) => s + p.lengthMm, 0),
    before = planes.slice(0, index).reduce((s, p) => s + p.lengthMm, 0),
    plane = planes[index],
    t = Math.max(0, Math.min(plane.lengthMm, dot(sub(point, plane.start), plane.along)));
  return total ? (before + t) / total : 0;
}

// A binary STL of `positions` (triangles, mm), moved by `offset`.
export function binarySTL(positions, offset = [0, 0, 0], title = 'RPD Survey Lab') {
  const count = positions.length / 9,
    buffer = new ArrayBuffer(84 + count * 50),
    view = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(new TextEncoder().encode(title).subarray(0, 80));
  view.setUint32(80, count, true);
  for (let f = 0, at = 84; f < count; f++, at += 50) {
    const i = f * 9,
      n = unit(
        cross(
          [
            positions[i + 3] - positions[i],
            positions[i + 4] - positions[i + 1],
            positions[i + 5] - positions[i + 2],
          ],
          [
            positions[i + 6] - positions[i],
            positions[i + 7] - positions[i + 1],
            positions[i + 8] - positions[i + 2],
          ],
        ),
      ) ?? [0, 0, 0];
    for (let k = 0; k < 3; k++) view.setFloat32(at + k * 4, n[k], true);
    for (let k = 0; k < 9; k++) view.setFloat32(at + 12 + k * 4, positions[i + k] + offset[k % 3], true);
  }
  return buffer;
}
