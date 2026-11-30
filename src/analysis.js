// Directional block-out measurement. Pure functions shared by worker and tests.
// The +w axis points toward withdrawal/the camera; insertion is -w.
// H(x,y) is the highest triangle intersection along +w. At height z, the
// blocked footprint is H(x,y)>z. Depth is the shortest in-plane distance
// from the sample to that footprint's exterior (NOT distance along w).
export function makeBasis(direction) {
  const length = Math.hypot(...direction);
  if (!Number.isFinite(length) || length < 1e-10) throw new Error('置入軸無效');
  const w = direction.map((v) => v / length);
  const ref = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  let u = [ref[1] * w[2] - ref[2] * w[1], ref[2] * w[0] - ref[0] * w[2], ref[0] * w[1] - ref[1] * w[0]];
  const ul = Math.hypot(...u);
  u = u.map((v) => v / ul);
  const v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  return { u, v, w };
}
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function projectPoint(p, basis) {
  return [dot(p, basis.u), dot(p, basis.v), dot(p, basis.w)];
}
export function unprojectPoint(p, basis) {
  return [0, 1, 2].map((i) => p[0] * basis.u[i] + p[1] * basis.v[i] + p[2] * basis.w[i]);
}

export function rasterize(positions, direction, resolution = 768, onProgress = () => {}) {
  if (!positions.length || positions.length % 9) throw new Error('模型必須包含三角面');
  const basis = makeBasis(direction),
    xyz = new Float32Array(positions.length);
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    const p = projectPoint([positions[i], positions[i + 1], positions[i + 2]], basis);
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(p[a])) throw new Error('模型包含無效座標');
      xyz[i + a] = p[a];
      min[a] = Math.min(min[a], p[a]);
      max[a] = Math.max(max[a], p[a]);
    }
  }
  const span = Math.max(max[0] - min[0], max[1] - min[1]);
  if (span < 1e-7) throw new Error('模型尺寸為零，無法分析');
  const res = Math.max(64, Math.min(1280, Math.floor(resolution)));
  const cell = span / (res - 6),
    origin = [min[0] - 3 * cell, min[1] - 3 * cell];
  const nx = Math.ceil((max[0] - min[0]) / cell) + 7,
    ny = Math.ceil((max[1] - min[1]) / cell) + 7;
  const height = new Float32Array(nx * ny);
  height.fill(-Infinity);
  let degenerate = 0;
  for (let i = 0; i < xyz.length; i += 9) {
    const x0 = (xyz[i] - origin[0]) / cell,
      y0 = (xyz[i + 1] - origin[1]) / cell;
    const x1 = (xyz[i + 3] - origin[0]) / cell,
      y1 = (xyz[i + 4] - origin[1]) / cell;
    const x2 = (xyz[i + 6] - origin[0]) / cell,
      y2 = (xyz[i + 7] - origin[1]) / cell;
    const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(den) < 1e-10) {
      degenerate++;
      continue;
    }
    const ix0 = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 1e-6)),
      ix1 = Math.min(nx - 1, Math.floor(Math.max(x0, x1, x2) + 1e-6));
    const iy0 = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 1e-6)),
      iy1 = Math.min(ny - 1, Math.floor(Math.max(y0, y1, y2) + 1e-6));
    for (let y = iy0; y <= iy1; y++)
      for (let x = ix0; x <= ix1; x++) {
        const a = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / den;
        const b = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / den,
          c = 1 - a - b;
        if (a >= -1e-6 && b >= -1e-6 && c >= -1e-6) {
          const z = a * xyz[i + 2] + b * xyz[i + 5] + c * xyz[i + 8],
            j = y * nx + x;
          if (z > height[j]) height[j] = z;
        }
      }
    if (i % 27000 === 0) onProgress(5 + (20 * i) / xyz.length, '投影三角網格…');
  }
  return { basis, xyz, min, max, cell, nx, ny, origin, height, degenerate };
}

// Squared Euclidean distance transform (separable lower envelope of parabolas).
// Finite sentinel avoids Infinity-Infinity at all-blocked scan lines.
function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    do {
      const vk = v[k];
      s = (f[q] + q * q - (f[vk] + vk * vk)) / (2 * (q - vk));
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
function distanceField(grid, threshold, scratch) {
  const { nx, ny, height } = grid,
    { f, d, v, z, temp, out } = scratch;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) f[x] = height[y * nx + x] > threshold ? 1e12 : 0;
    edt1d(f, nx, d, v, z);
    for (let x = 0; x < nx; x++) temp[y * nx + x] = d[x];
  }
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) f[y] = temp[y * nx + x];
    edt1d(f, ny, d, v, z);
    for (let y = 0; y < ny; y++) out[y * nx + x] = d[y];
  }
  return out;
}
function scratchFor(grid) {
  const n = Math.max(grid.nx, grid.ny),
    s = grid.nx * grid.ny;
  return {
    f: new Float64Array(n),
    d: new Float64Array(n),
    v: new Int32Array(n),
    z: new Float64Array(n + 1),
    temp: new Float32Array(s),
    out: new Float32Array(s),
  };
}
function gridSample(grid, array, x, y, root = false) {
  const gx = (x - grid.origin[0]) / grid.cell,
    gy = (y - grid.origin[1]) / grid.cell;
  const ix = Math.floor(gx),
    iy = Math.floor(gy),
    fx = gx - ix,
    fy = gy - iy;
  if (ix < 0 || iy < 0 || ix + 1 >= grid.nx || iy + 1 >= grid.ny) return root ? 0 : -Infinity;
  const ids = [
    iy * grid.nx + ix,
    iy * grid.nx + ix + 1,
    (iy + 1) * grid.nx + ix,
    (iy + 1) * grid.nx + ix + 1,
  ];
  const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    if (weights[k] < 1e-7) continue;
    const val = array[ids[k]];
    if (!Number.isFinite(val)) return root ? 0 : -Infinity;
    sum += weights[k] * (root ? Math.sqrt(val) : val);
  }
  return sum;
}
// Keep height-of-contour strokes on the withdrawal-visible surface; allow two
// cells for raster edge uncertainty. This is separate from the depth-zero mask.
export function isWithdrawalVisible(grid, worldPoint) {
  const p = projectPoint(worldPoint, grid.basis);
  return gridSample(grid, grid.height, p[0], p[1]) <= p[2] + 2 * grid.cell;
}
export function analyze(positions, direction, resolution = 768, onProgress = () => {}) {
  const started = performance.now(),
    grid = rasterize(positions, direction, resolution, onProgress);
  const { xyz, min, max, cell } = grid,
    count = xyz.length / 3,
    depths = new Float32Array(count);
  // Independent height sampling; report both lateral and axial discretization.
  const levels = Math.max(2, Math.min(192, Math.ceil((max[2] - min[2]) / cell) + 1));
  const zStep = (max[2] - min[2]) / (levels - 1) || cell,
    tolerance = cell * 0.35;
  const bins = Array.from({ length: levels }, () => []);
  for (let i = 0; i < count; i++) {
    const x = xyz[i * 3],
      y = xyz[i * 3 + 1],
      z = xyz[i * 3 + 2];
    if (gridSample(grid, grid.height, x, y) > z + tolerance) {
      // Round upward: a conservative approximation to the block-out footprint.
      bins[Math.min(levels - 1, Math.max(0, Math.ceil((z - min[2]) / zStep)))].push(i);
    }
  }
  const scratch = scratchFor(grid);
  let maxDepth = 0;
  for (let l = 0; l < levels; l++) {
    if (bins[l].length) {
      const field = distanceField(grid, min[2] + l * zStep + tolerance, scratch);
      for (const i of bins[l]) {
        // Half-cell correction measures to the sampled boundary, not free cell center.
        let dep = Math.max(0, (gridSample(grid, field, xyz[i * 3], xyz[i * 3 + 1], true) - 0.5) * cell);
        if (dep < cell * 0.75) dep = 0;
        depths[i] = dep;
        maxDepth = Math.max(maxDepth, dep);
      }
    }
    if (l % 4 === 0) onProgress(26 + (72 * l) / levels, '計算橫向倒凹距離…');
  }
  let area = 0,
    undercutArea = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i + 3] - positions[i],
      ay = positions[i + 4] - positions[i + 1],
      az = positions[i + 5] - positions[i + 2];
    const bx = positions[i + 6] - positions[i],
      by = positions[i + 7] - positions[i + 1],
      bz = positions[i + 8] - positions[i + 2];
    const a = 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    area += a;
    undercutArea += (a * ((depths[i / 3] > 0) + (depths[i / 3 + 1] > 0) + (depths[i / 3 + 2] > 0))) / 3;
  }
  onProgress(100, '分析完成');
  delete grid.xyz;
  return {
    grid,
    depths,
    stats: {
      maxDepth,
      area,
      undercutArea,
      ratio: area ? undercutArea / area : 0,
      cell,
      zStep,
      levels,
      elapsedMs: performance.now() - started,
      resolution,
      method: 'directional-blockout-raster-v1',
    },
  };
}

// Local probe uses the actual picked height, without the heatmap's z bins.
export function probe(grid, worldPoint, { includeProfile = true } = {}) {
  const p = projectPoint(worldPoint, grid.basis),
    tol = grid.cell * 0.35;
  const h = gridSample(grid, grid.height, p[0], p[1]);
  if (h <= p[2] + tol)
    return { depth: 0, point: worldPoint, projected: p, endpoint: worldPoint, profile: [], cell: grid.cell };
  let best = Infinity,
    bestX = p[0],
    bestY = p[1];
  const cx = Math.floor((p[0] - grid.origin[0]) / grid.cell),
    cy = Math.floor((p[1] - grid.origin[1]) / grid.cell);
  const visit = (x, y) => {
    if (x < 0 || y < 0 || x >= grid.nx || y >= grid.ny) return;
    if (grid.height[y * grid.nx + x] > p[2] + tol) return;
    const px = grid.origin[0] + x * grid.cell,
      py = grid.origin[1] + y * grid.cell;
    const ds = (px - p[0]) ** 2 + (py - p[1]) ** 2;
    if (ds < best) {
      best = ds;
      bestX = px;
      bestY = py;
    }
  };
  // Expanding square rings find the same nearest free grid point as a full
  // scan. After ring r, every unvisited grid center is at least r*cell away.
  for (let r = 0; r <= Math.max(grid.nx, grid.ny); r++) {
    for (let x = cx - r; x <= cx + r; x++) {
      visit(x, cy - r);
      if (r) visit(x, cy + r);
    }
    for (let y = cy - r + 1; y < cy + r; y++) {
      visit(cx - r, y);
      if (r) visit(cx + r, y);
    }
    if (best <= (r * grid.cell) ** 2) break;
  }
  const dist = Math.sqrt(best),
    depth = Math.max(0, dist - grid.cell * 0.5),
    dx = (bestX - p[0]) / (dist || 1),
    dy = (bestY - p[1]) / (dist || 1);
  const endpoint = unprojectPoint([p[0] + dx * depth, p[1] + dy * depth, p[2]], grid.basis);
  const length = Math.max(depth * 1.8, grid.cell * 12),
    profile = [];
  for (let i = 0; includeProfile && i <= 80; i++) {
    const t = length * (i / 80 - 0.2);
    const z = gridSample(grid, grid.height, p[0] + dx * t, p[1] + dy * t);
    profile.push({ t, z: Number.isFinite(z) ? z : null });
  }
  return {
    depth: depth < grid.cell * 0.75 ? 0 : depth,
    point: worldPoint,
    projected: p,
    endpoint,
    profile,
    cell: grid.cell,
  };
}
