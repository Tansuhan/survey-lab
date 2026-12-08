// Preparation guide shell. Pure: no DOM, no 3D scene.
//
// The guide is a shell that seats on the unprepared teeth along the insertion direction and
// is cut by the guiding-plane cutting planes. Seated in the mouth, tooth that stands proud of
// a cut face is what has to be ground away.
//
// Built on a grid in the direction's own frame (x, y across, z along the withdrawal direction):
//   solid     the model with every undercut blocked out: everything under its highest
//             surface along z. A shell around this can always be seated and removed.
//   cover     the marked surface the shell should sit on
//   shell     points at least `gap` from the solid and at most `gap + thickness` from the
//             cover, minus what lies outside a cutting plane near its guiding plane
// Distances are exact along z. Across, the solid is sampled three times finer than the grid,
// because the fit beside a steep wall depends on where the wall's outline is: a shell that
// is half a cell too tight there would not seat. The mesh comes from marching tetrahedra
// and is closed.
import { makeBasis, projectPoint, unprojectPoint } from './analysis.js';
import { beyond as beyondCut } from './prep.js';

export const SHELL_LIMITS = Object.freeze({ maxCells: 9_000_000 });
// How much finer than the grid the blocked-out solid is sampled across the direction.
const FINE = 3;
const FAR = 1e12;

// Lower envelope of parabolas: d[q] = min over p of (q − p)² + f[p]. f may hold FAR.
function transform1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    do {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * (q - p));
      if (s <= z[k]) k--;
      else break;
    } while (k >= 0);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const t = q - v[k];
    d[q] = t * t + f[v[k]];
  }
}

// In place: field[x, y] = min over (x', y') of (x − x')² + (y − y')² + field[x', y'], in cells².
export function transform2d(field, nx, ny, scratch) {
  const { f, d, v, z } = scratch;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) f[x] = field[y * nx + x];
    transform1d(f, nx, d, v, z);
    for (let x = 0; x < nx; x++) field[y * nx + x] = d[x];
  }
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) f[y] = field[y * nx + x];
    transform1d(f, ny, d, v, z);
    for (let y = 0; y < ny; y++) field[y * nx + x] = d[y];
  }
}

// Points spread over a triangle no further apart than `spacing`, corners included.
function* trianglePoints(a, b, c, spacing) {
  const longest = Math.max(
      Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
      Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]),
      Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]),
    ),
    n = Math.max(1, Math.ceil(longest / spacing));
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n - i; j++) {
      const s = i / n,
        t = j / n,
        r = 1 - s - t;
      yield [r * a[0] + s * b[0] + t * c[0], r * a[1] + s * b[1] + t * c[1], r * a[2] + s * b[2] + t * c[2]];
    }
}

// The marked faces as a column map: for each grid column, the z range the surface covers.
function surfaceColumns(local, faces, grid) {
  const { nx, ny, cell, origin } = grid,
    low = new Float32Array(nx * ny).fill(Infinity),
    high = new Float32Array(nx * ny).fill(-Infinity);
  for (const f of faces) {
    const i = f * 9,
      corners = [0, 3, 6].map((o) => [local[i + o], local[i + o + 1], local[i + o + 2]]);
    for (const p of trianglePoints(...corners, cell * 0.5)) {
      const x = Math.round((p[0] - origin[0]) / cell),
        y = Math.round((p[1] - origin[1]) / cell);
      if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
      const j = y * nx + x;
      if (p[2] < low[j]) low[j] = p[2];
      if (p[2] > high[j]) high[j] = p[2];
    }
  }
  return { low, high };
}

// Highest surface of the whole model over the grid window: the blocked-out solid.
function heightField(local, grid) {
  const { nx, ny, cell, origin } = grid,
    height = new Float32Array(nx * ny).fill(-Infinity);
  for (let i = 0; i < local.length; i += 9) {
    const x0 = (local[i] - origin[0]) / cell,
      y0 = (local[i + 1] - origin[1]) / cell,
      x1 = (local[i + 3] - origin[0]) / cell,
      y1 = (local[i + 4] - origin[1]) / cell,
      x2 = (local[i + 6] - origin[0]) / cell,
      y2 = (local[i + 7] - origin[1]) / cell;
    const ix0 = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 1e-6)),
      ix1 = Math.min(nx - 1, Math.floor(Math.max(x0, x1, x2) + 1e-6)),
      iy0 = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 1e-6)),
      iy1 = Math.min(ny - 1, Math.floor(Math.max(y0, y1, y2) + 1e-6));
    if (ix0 > ix1 || iy0 > iy1) continue;
    const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(den) < 1e-12) continue;
    for (let y = iy0; y <= iy1; y++)
      for (let x = ix0; x <= ix1; x++) {
        const a = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / den,
          b = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / den,
          c = 1 - a - b;
        if (a < -1e-6 || b < -1e-6 || c < -1e-6) continue;
        const z = a * local[i + 2] + b * local[i + 5] + c * local[i + 8],
          j = y * nx + x;
        if (z > height[j]) height[j] = z;
      }
  }
  return height;
}

// The six tetrahedra of a cube around its 0–6 diagonal; neighbouring cubes share face diagonals.
const CORNERS = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];
const TETRAHEDRA = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
];

class TriangleList {
  constructor() {
    this.data = new Float32Array(1 << 16);
    this.length = 0;
  }
  // Adds a triangle unless two of its corners coincide (which leaves no hole: its remaining
  // edge runs both ways).
  push(a, b, c) {
    const same = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
    if (same(a, b) || same(b, c) || same(a, c)) return;
    if (this.length + 9 > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data.set(a, this.length);
    this.data.set(b, this.length + 3);
    this.data.set(c, this.length + 6);
    this.length += 9;
  }
}

// Whether the triangle through the midpoints of three tetrahedron edges (each a pair of cube
// corners) faces from the inner corners toward the outer ones. The winding of the real
// triangle, whose corners lie anywhere along the same edges, is the same; deciding it here,
// from the cube alone, keeps thin triangles from being wound by rounding error.
function facesOut(edges, inner, outer) {
  const mid = ([a, b]) => CORNERS[a].map((x, k) => (x + CORNERS[b][k]) / 2),
    centre = (corners) =>
      [0, 1, 2].map((k) => corners.reduce((s, c) => s + CORNERS[c][k], 0) / corners.length),
    [p, q, r] = edges.map(mid),
    u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]],
    v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]],
    normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
    from = centre(inner),
    to = centre(outer);
  return normal[0] * (to[0] - from[0]) + normal[1] * (to[1] - from[1]) + normal[2] * (to[2] - from[2]) > 0;
}

// Surface of { value < 0 } between two grid layers, by marching tetrahedra. Triangles are
// wound so their normals point out of the shell.
function marchLayer(lower, upper, nx, ny, k, triangles) {
  const values = new Float64Array(8),
    points = Array.from({ length: 8 }, () => [0, 0, 0]);
  const mix = ([a, b]) => {
    const t = values[a] / (values[a] - values[b]),
      p = points[a],
      q = points[b];
    return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2])];
  };
  const emit = (edges, inner, outer) => {
    const [a, b, c] = edges.map(mix);
    if (facesOut(edges, inner, outer)) triangles.push(a, b, c);
    else triangles.push(a, c, b);
  };
  for (let y = 0; y + 1 < ny; y++)
    for (let x = 0; x + 1 < nx; x++) {
      let inside = 0;
      for (let c = 0; c < 8; c++) {
        const [dx, dy, dz] = CORNERS[c],
          value = (dz ? upper : lower)[(y + dy) * nx + x + dx];
        values[c] = value;
        if (value < 0) inside++;
      }
      if (inside === 0 || inside === 8) continue;
      for (let c = 0; c < 8; c++) {
        points[c][0] = x + CORNERS[c][0];
        points[c][1] = y + CORNERS[c][1];
        points[c][2] = k + CORNERS[c][2];
      }
      for (const tetrahedron of TETRAHEDRA) {
        const inner = tetrahedron.filter((c) => values[c] < 0),
          outer = tetrahedron.filter((c) => values[c] >= 0);
        if (!inner.length || !outer.length) continue;
        // Every edge is named inner corner first, so a shared edge always gives the same point.
        if (inner.length === 1)
          emit(
            outer.map((o) => [inner[0], o]),
            inner,
            outer,
          );
        else if (outer.length === 1)
          emit(
            inner.map((i) => [i, outer[0]]),
            inner,
            outer,
          );
        else {
          const a = [inner[0], outer[0]],
            b = [inner[0], outer[1]],
            c = [inner[1], outer[1]],
            e = [inner[1], outer[0]];
          emit([a, b, c], inner, outer);
          emit([a, c, e], inner, outer);
        }
      }
    }
}

// Builds the guide shell.
//   positions   the unprepared analysis mesh (triangles, mm)
//   direction   the locked withdrawal direction
//   coverFaces  faces the shell sits on
//   cuts        [{ faces, planes }] guiding planes with their cutting planes (see prep.js)
//   options     { thicknessMm, gapMm, cellMm, maxCells? }
// Returns { positions (closed triangle mesh, same coordinates as the input), cellMm, sizeMm,
// triangles }. cellMm may be coarser than asked when the covered area is large.
// Whether a point is inside a plane's window: the finite extent of a cut sized by hand,
// { t0, t1, z0, z1, depth } along the line, along the direction and out from the plane.
function inWindow(p, plane) {
  const w = plane.window,
    t =
      (p[0] - plane.start[0]) * plane.along[0] +
      (p[1] - plane.start[1]) * plane.along[1] +
      (p[2] - plane.start[2]) * plane.along[2],
    z = p[0] * plane.dir[0] + p[1] * plane.dir[1] + p[2] * plane.dir[2],
    out =
      (p[0] - plane.point[0]) * plane.normal[0] +
      (p[1] - plane.point[1]) * plane.normal[1] +
      (p[2] - plane.point[2]) * plane.normal[2];
  return t >= w.t0 && t <= w.t1 && z >= w.z0 && z <= w.z1 && out <= w.depth;
}

export function buildShell(positions, direction, coverFaces, cuts, options, progress = () => {}) {
  const { thicknessMm, gapMm } = options,
    reach = gapMm + thicknessMm,
    basis = makeBasis(direction),
    faces = [...coverFaces];
  if (!faces.length) throw new Error('請先標記導板覆蓋範圍');
  if (!(thicknessMm > 0) || !(gapMm >= 0)) throw new Error('導板厚度或間隙無效');
  const local = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const p = projectPoint([positions[i], positions[i + 1], positions[i + 2]], basis);
    local[i] = p[0];
    local[i + 1] = p[1];
    local[i + 2] = p[2];
  }
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (const f of faces)
    for (let v = 0; v < 9; v++) {
      const value = local[f * 9 + v];
      if (value < min[v % 3]) min[v % 3] = value;
      if (value > max[v % 3]) max[v % 3] = value;
    }
  // Room all round for the shell itself, plus two cells so the mesh closes inside the grid.
  let cell = options.cellMm;
  const size = (c) => [0, 1, 2].map((a) => Math.ceil((max[a] - min[a] + 2 * reach) / c) + 5);
  const maxCells = options.maxCells ?? SHELL_LIMITS.maxCells;
  while (size(cell).reduce((s, n) => s * n, 1) > maxCells) cell *= 1.15;
  const [nx, ny, nz] = size(cell),
    origin = min.map((value) => value - reach - 2 * cell),
    grid = { nx, ny, cell, origin };
  progress(5, '建立填補倒凹後的牙面…');
  const fine = { nx: (nx - 1) * FINE + 1, ny: (ny - 1) * FINE + 1, cell: cell / FINE, origin },
    height = heightField(local, fine),
    cover = surfaceColumns(local, faces, grid),
    guides = cuts
      .filter((c) => c.planes.length)
      .map((c) => ({ planes: c.planes, columns: surfaceColumns(local, c.faces, grid) }));
  // Cutting planes in grid coordinates: outside(p) = normal · p + offset, in mm.
  const toWorld = (x, y, z) =>
    unprojectPoint([origin[0] + x * cell, origin[1] + y * cell, origin[2] + z * cell], basis);
  const longest = Math.max(fine.nx, fine.ny),
    scratch = {
      f: new Float64Array(longest),
      d: new Float64Array(longest),
      v: new Int32Array(longest),
      z: new Float64Array(longest + 1),
    },
    solid = new Float64Array(fine.nx * fine.ny),
    covered = new Float64Array(nx * ny),
    near = guides.map(() => new Float64Array(nx * ny)),
    // Keep the cut local to its tooth: the shell elsewhere is left whole.
    cutReach = reach + 0.6,
    triangles = new TriangleList();
  let lower = new Float32Array(nx * ny),
    upper = new Float32Array(nx * ny);
  // Squared distance, in cells, from height z to a column's z range.
  const toRange = (z, low, high) => {
    if (!(high >= low)) return FAR;
    const gap = z > high ? z - high : z < low ? low - z : 0;
    return (gap / cell) ** 2;
  };
  for (let k = 0; k < nz; k++) {
    const z = origin[2] + k * cell;
    for (let j = 0; j < solid.length; j++)
      solid[j] = height[j] === -Infinity ? FAR : (Math.max(0, z - height[j]) / fine.cell) ** 2;
    for (let j = 0; j < nx * ny; j++) {
      covered[j] = toRange(z, cover.low[j], cover.high[j]);
      for (let g = 0; g < guides.length; g++)
        near[g][j] = toRange(z, guides[g].columns.low[j], guides[g].columns.high[j]);
    }
    transform2d(solid, fine.nx, fine.ny, scratch);
    transform2d(covered, nx, ny, scratch);
    for (const field of near) transform2d(field, nx, ny, scratch);
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const j = y * nx + x;
        // Negative inside the shell.
        const toSolid = Math.sqrt(solid[y * FINE * fine.nx + x * FINE]) * fine.cell;
        let value = Math.max(gapMm - toSolid, Math.sqrt(covered[j]) * cell - reach);
        if (value < 0 && guides.length) {
          const p = toWorld(x, y, k);
          for (let g = 0; g < guides.length; g++) {
            let beyond = -Infinity;
            // A cut sized by hand also removes the shell anywhere in its window, not only
            // near the marked faces: the window is what the user set the cut to.
            let windowed = -Infinity;
            for (const plane of guides[g].planes) {
              const out = beyondCut(p, plane);
              beyond = Math.max(beyond, out);
              if (plane.window && out > 0 && inWindow(p, plane)) windowed = Math.max(windowed, out);
            }
            // Removed where it is both outside a cutting plane and close to that guiding plane.
            value = Math.max(value, Math.min(beyond, cutReach - Math.sqrt(near[g][j]) * cell), windowed);
          }
        }
        // The outermost grid layers stay empty so the surface always closes.
        upper[j] = x === 0 || y === 0 || x === nx - 1 || y === ny - 1 || k === 0 || k === nz - 1 ? 1 : value;
      }
    if (k > 0) marchLayer(lower, upper, nx, ny, k - 1, triangles);
    [lower, upper] = [upper, lower];
    if (k % 8 === 0) progress(8 + (88 * k) / nz, '產生導板…');
  }
  if (!triangles.length) throw new Error('覆蓋範圍產生不出導板，請檢查標記範圍與厚度');
  // Grid coordinates back to the model's.
  const out = new Float32Array(triangles.length);
  for (let i = 0; i < triangles.length; i += 3)
    out.set(toWorld(triangles.data[i], triangles.data[i + 1], triangles.data[i + 2]), i);
  // The local frame may be left-handed relative to the model: keep the normals pointing out.
  const det =
    basis.u[0] * (basis.v[1] * basis.w[2] - basis.v[2] * basis.w[1]) -
    basis.u[1] * (basis.v[0] * basis.w[2] - basis.v[2] * basis.w[0]) +
    basis.u[2] * (basis.v[0] * basis.w[1] - basis.v[1] * basis.w[0]);
  if (det < 0)
    for (let i = 0; i < out.length; i += 9)
      for (let a = 0; a < 3; a++) [out[i + 3 + a], out[i + 6 + a]] = [out[i + 6 + a], out[i + 3 + a]];
  progress(100, '導板完成');
  return {
    positions: out,
    triangles: out.length / 9,
    cellMm: cell,
    sizeMm: [nx, ny, nz].map((n) => (n - 5) * cell),
  };
}

// Volume enclosed by a closed, outward-wound triangle mesh, in mm³. Negative when inside out.
export function meshVolume(positions) {
  let volume = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.subarray(i, i + 9);
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return volume / 6;
}
