import { makeBasis, rasterize, probe, dot } from './analysis.js';
import { regionFocus, closestTrianglePoint, pointDistance, triangleCenter, triangleArea } from './regions.js';
import { isValidSetting } from './settings-schema.js';
import {
  regionSpec,
  measureSurface,
  lacksZeroUndercut,
  GUIDE_REDUCTION_LIMIT_MM,
  DEFAULT_LIMIT_MM,
} from './requirements.js';

export const SEARCH_METHOD = 'bounded-direction-search-requirements-v4';

export const angleDegrees = (a, b) => {
  const c = Math.max(-1, Math.min(1, dot(a, b)));
  return c > 1 - 1e-12 ? 0 : (Math.acos(c) * 180) / Math.PI;
};
function tilt(axis, degrees, azimuth) {
  const { u, v, w } = makeBasis(axis),
    a = (degrees * Math.PI) / 180;
  return w.map(
    (x, k) => x * Math.cos(a) + (u[k] * Math.cos(azimuth) + v[k] * Math.sin(azimuth)) * Math.sin(a),
  );
}
export function searchDirections(seed, cone) {
  const w = makeBasis(seed).w,
    out = [w];
  // Sample the neighbourhood of the initial survey axis densely as well as
  // the cone boundary; small useful corrections were between the old rings.
  for (const [degrees, n] of [
    [Math.min(1, cone * 0.1), 8],
    [cone * 0.25, 12],
    [cone * 0.5, 16],
    [cone, 24],
  ])
    for (let i = 0; i < n; i++) out.push(tilt(w, degrees, (2 * Math.PI * i) / n));
  return out;
}
const mix = (a, b, t) => a.map((x, k) => x + (b[k] - x) * t);
const measure = (grid, p) => probe(grid, p, { includeProfile: false }).depth;
const excess = (error, tolerance) => Math.max(0, error - tolerance);
const focused = (region) => {
  if (region.center && region.coreSamples) return region;
  const triangles = region.triangles.filter((t) => triangleArea(t.points) > 1e-12);
  return { ...region, triangles, ...regionFocus(triangles) };
};
const nearestSegment = (point, a, b) => {
  const d = b.map((x, k) => x - a[k]),
    length = dot(d, d);
  return mix(
    a,
    b,
    length
      ? Math.max(
          0,
          Math.min(
            1,
            dot(
              point.map((x, k) => x - a[k]),
              d,
            ) / length,
          ),
        )
      : 0,
  );
};
function compareContact(a, b, tolerance) {
  return (
    excess(a.errorMm, tolerance) - excess(b.errorMm, tolerance) ||
    a.centerDistanceMm - b.centerDistanceMm ||
    a.errorMm - b.errorMm
  );
}
export function bestRegionContact(grid, input, { refine = false, toleranceMm = 0.05 } = {}) {
  const region = focused(input),
    center = region.center.point,
    ranked = [];
  let best = null;
  const candidate = (point, depth, face) => ({
    regionId: region.id,
    face,
    point,
    depthMm: depth,
    targetMm: region.targetMm,
    errorMm: Math.abs(depth - region.targetMm),
    centerDistanceMm: pointDistance(point, center),
  });
  const update = (c) => {
    if (!best || compareContact(c, best, toleranceMm) < 0) best = c;
  };
  for (const triangle of region.triangles) {
    const depths = triangle.points.map((p) => measure(grid, p)),
      nearCenter = closestTrianglePoint(center, triangle.points),
      centroid = triangleCenter(triangle.points);
    const choices = triangle.points.map((p, i) => candidate(p, depths[i], triangle.face));
    choices.push(
      candidate(nearCenter, measure(grid, nearCenter), triangle.face),
      candidate(centroid, measure(grid, centroid), triangle.face),
    );
    // The closest point on each interpolated iso-segment can lie inside a
    // selected triangle, rather than being restricted to its mesh edges.
    for (const level of [region.targetMm, region.targetMm - toleranceMm, region.targetMm + toleranceMm]) {
      const hits = [];
      for (const [a, b] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ])
        if ((depths[a] - level) * (depths[b] - level) <= 0 && depths[a] !== depths[b])
          hits.push(
            mix(triangle.points[a], triangle.points[b], (level - depths[a]) / (depths[b] - depths[a])),
          );
      if (hits.length >= 2)
        choices.push(candidate(nearestSegment(center, hits[0], hits[1]), level, triangle.face));
    }
    choices.sort((a, b) => compareContact(a, b, toleranceMm));
    update(choices[0]);
    ranked.push({ triangle, depths, choices });
  }
  if (!best) throw new Error('每個區域都需要有效的牙面標記');
  if (refine) {
    best = null;
    // Actual measurements, including the central face, decide verified results.
    const shortlist = ranked
      .sort((a, b) => compareContact(a.choices[0], b.choices[0], toleranceMm))
      .slice(0, 12);
    const central = ranked.find((r) => r.triangle.face === region.center.face);
    if (central && !shortlist.includes(central)) shortlist.push(central);
    for (const { triangle, depths, choices } of shortlist) {
      for (const c of choices) update(candidate(c.point, measure(grid, c.point), c.face));
      for (const [a, b] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ])
        if ((depths[a] - region.targetMm) * (depths[b] - region.targetMm) < 0) {
          let lo = 0,
            hi = 1,
            dl = depths[a] - region.targetMm;
          for (let j = 0; j < 9; j++) {
            const t = (lo + hi) / 2,
              p = mix(triangle.points[a], triangle.points[b], t),
              d = measure(grid, p);
            update(candidate(p, d, triangle.face));
            if (Math.abs(d - region.targetMm) < 0.001) break;
            if ((d - region.targetMm) * dl > 0) {
              lo = t;
              dl = d - region.targetMm;
            } else hi = t;
          }
        }
    }
    // Move an attainable contact toward the actual region center, staying in
    // the same selected triangle. Check each step rather than assuming a
    // monotonic depth field or jumping across unpainted faces.
    if (best.errorMm <= toleranceMm) {
      const start = best,
        triangle = region.triangles.find((t) => t.face === start.face),
        nearCenter = closestTrianglePoint(center, triangle.points);
      for (let k = 1; k <= 16; k++) {
        const p = mix(start.point, nearCenter, k / 16);
        update(candidate(p, measure(grid, p), start.face));
      }
    }
  }
  const centerDepthMm = measure(grid, center),
    centerErrorMm = Math.abs(centerDepthMm - region.targetMm);
  let coreCoverage = 0,
    coreSquare = 0,
    coreExcessSquare = 0;
  for (const sample of region.coreSamples) {
    const error = Math.abs(measure(grid, sample.point) - region.targetMm);
    coreCoverage += sample.weight * (error <= toleranceMm ? 1 : 0);
    coreSquare += sample.weight * error * error;
    coreExcessSquare += sample.weight * excess(error, toleranceMm) ** 2;
  }
  return {
    ...best,
    centerPoint: center.slice(),
    centerFace: region.center.face,
    centerDepthMm,
    centerErrorMm,
    coreCoverage: Math.max(0, Math.min(1, coreCoverage)),
    coreRmsErrorMm: Math.sqrt(coreSquare),
    coreExcessMm: Math.sqrt(coreExcessSquare),
    centerOffset: best.centerDistanceMm / Math.max(region.focusRadiusMm, 1e-6),
  };
}
export function scoreContacts(contacts, toleranceMm) {
  // No retention regions (or none that count): nothing to miss.
  if (!contacts.length)
    return {
      maxErrorMm: 0,
      rmsErrorMm: 0,
      satisfied: 0,
      centerSatisfied: 0,
      maxCenterErrorMm: 0,
      rmsCenterErrorMm: 0,
      maxCoreExcessMm: 0,
      minCoreCoverage: 1,
      meanCoreCoverage: 1,
      maxCenterOffset: 0,
    };
  const score = {
    maxErrorMm: Math.max(...contacts.map((c) => c.errorMm)),
    rmsErrorMm: Math.sqrt(contacts.reduce((s, c) => s + c.errorMm * c.errorMm, 0) / contacts.length),
    satisfied: contacts.filter((c) => c.errorMm <= toleranceMm).length,
  };
  if (contacts.every((c) => Number.isFinite(c.centerErrorMm)))
    Object.assign(score, {
      centerSatisfied: contacts.filter((c) => c.centerErrorMm <= toleranceMm).length,
      maxCenterErrorMm: Math.max(...contacts.map((c) => c.centerErrorMm)),
      rmsCenterErrorMm: Math.sqrt(contacts.reduce((s, c) => s + c.centerErrorMm ** 2, 0) / contacts.length),
      maxCoreExcessMm: Math.max(...contacts.map((c) => c.coreExcessMm)),
      minCoreCoverage: Math.min(...contacts.map((c) => c.coreCoverage)),
      meanCoreCoverage: contacts.reduce((s, c) => s + c.coreCoverage, 0) / contacts.length,
      maxCenterOffset: Math.max(...contacts.map((c) => c.centerOffset)),
    });
  return score;
}
// Guiding planes and clearance paths, from their surface readings.
//   clearanceExcessMm  worst undercut beyond a clearance region's block-out limit
//   guideExcessMm      worst guiding-plane reduction beyond what enamel allows
//   guideReductionMm   total reduction over all guiding planes
export function scoreSurfaces(readings) {
  const score = { clearanceExcessMm: 0, guideExcessMm: 0, guideReductionMm: 0 };
  for (const r of readings)
    if (r.kind === 'clearance')
      score.clearanceExcessMm = Math.max(
        score.clearanceExcessMm,
        excess(r.maxDepthMm, r.limitMm ?? DEFAULT_LIMIT_MM),
      );
    else {
      score.guideExcessMm = Math.max(score.guideExcessMm, excess(r.maxDepthMm, GUIDE_REDUCTION_LIMIT_MM));
      score.guideReductionMm += r.maxDepthMm;
    }
  return score;
}
const micron = (x) => Math.round(x * 1000),
  percent = (x) => Math.round(x * 100),
  step = (x, size) => Math.round((x || 0) / size);
// Order of concern, following the survey sequence:
//   1. clearance paths stay under their block-out limit
//   2. every retention region that has an undercut at zero tilt reaches its target
//   3. guiding planes stay within enamel, then need the least total reduction
//   4. the smallest tilt away from zero
//   5. fine differences in how central and how well covered the contacts are
// `ranked`, when present, is the retention score without the regions that have no undercut
// at zero tilt: tilting must not be credited with creating their retention.
export function compareCandidates(a, b, toleranceMm) {
  const ra = a.ranked ?? a,
    rb = b.ranked ?? b,
    tilt = (c) => c.tiltDeg ?? c.angleDeg;
  return (
    micron(a.clearanceExcessMm || 0) - micron(b.clearanceExcessMm || 0) ||
    Number(ra.maxErrorMm > toleranceMm) - Number(rb.maxErrorMm > toleranceMm) ||
    micron(excess(ra.maxErrorMm, toleranceMm)) - micron(excess(rb.maxErrorMm, toleranceMm)) ||
    step(a.guideExcessMm, 0.01) - step(b.guideExcessMm, 0.01) ||
    Number(ra.maxCenterErrorMm > toleranceMm) - Number(rb.maxCenterErrorMm > toleranceMm) ||
    micron(excess(ra.maxCenterErrorMm, toleranceMm)) - micron(excess(rb.maxCenterErrorMm, toleranceMm)) ||
    step(a.guideReductionMm, 0.02) - step(b.guideReductionMm, 0.02) ||
    Math.round(tilt(a)) - Math.round(tilt(b)) ||
    micron(ra.maxCoreExcessMm) - micron(rb.maxCoreExcessMm) ||
    percent(rb.minCoreCoverage) - percent(ra.minCoreCoverage) ||
    percent(rb.meanCoreCoverage) - percent(ra.meanCoreCoverage) ||
    micron(ra.maxCenterErrorMm) - micron(rb.maxCenterErrorMm) ||
    micron(ra.rmsCenterErrorMm) - micron(rb.rmsCenterErrorMm) ||
    percent(ra.maxCenterOffset) - percent(rb.maxCenterOffset) ||
    micron(ra.maxErrorMm) - micron(rb.maxErrorMm) ||
    micron(ra.rmsErrorMm) - micron(rb.rmsErrorMm) ||
    tilt(a) - tilt(b)
  );
}
function diverse(candidates, count, separation = 2) {
  const out = [];
  for (const candidate of candidates)
    if (!out.some((c) => angleDegrees(c.direction, candidate.direction) < separation)) {
      out.push(candidate);
      if (out.length === count) break;
    }
  return out;
}
// regions: { id, kind?, targetMm?, limitMm?, triangles, ... }; see requirements.js for the kinds.
// settings.zero is the zero-tilt direction (the occlusal plane normal); it defaults to the seed.
export function optimizeDirections(
  positions,
  regions,
  { seed, zero = seed, coneDeg = 15, toleranceMm = 0.05, quality = 'fine' } = {},
  progress = () => {},
) {
  if (!regions.length || regions.some((r) => !r.triangles?.length))
    throw new Error('請為每個區域標記牙面並指定目標');
  const specs = new Map(regions.map((r) => [r.id, regionSpec(r)]));
  const kindOf = (r) => specs.get(r.id).kind;
  if (
    regions.some(
      (r) => kindOf(r) === 'retention' && ![0.254, 0.508, 0.762].some((x) => Math.abs(x - r.targetMm) < 1e-9),
    )
  )
    throw new Error('請為每個區域標記牙面並指定目標');
  if (!isValidSetting('searchCone', coneDeg) || !isValidSetting('searchTolerance', toleranceMm))
    throw new Error('搜尋角度或容許誤差無效');
  const started = performance.now(),
    axis = makeBasis(seed).w,
    zeroAxis = makeBasis(zero).w,
    resolution = quality === 'fine' ? 384 : 256,
    verifyResolution = quality === 'fine' ? 1280 : 768;
  const retention = regions.filter((r) => kindOf(r) === 'retention').map(focused),
    surfaces = regions
      .filter((r) => kindOf(r) !== 'retention')
      .map((r) => ({
        ...r,
        ...specs.get(r.id),
        triangles: r.triangles.filter((t) => triangleArea(t.points) > 1e-12),
      }));
  if (surfaces.some((r) => !r.triangles.length)) throw new Error('每個區域都需要有效的牙面標記');
  // Retention regions with no undercut at zero tilt are reported but do not steer the search.
  const zeroGrid = rasterize(positions, zeroAxis, verifyResolution),
    excluded = new Set(
      retention
        .filter((r) =>
          lacksZeroUndercut(measureSurface(zeroGrid, r.triangles).maxDepthMm, toleranceMm, zeroGrid.cell),
        )
        .map((r) => r.id),
    );
  const compare = (a, b) => compareCandidates(a, b, toleranceMm);
  const coarse = [],
    cache = new Set();
  let evaluations = 0;
  const evaluate = (direction, verify = false) => {
    const grid = rasterize(positions, direction, verify ? verifyResolution : resolution);
    const contacts = retention.map((r) => bestRegionContact(grid, r, { refine: verify, toleranceMm }));
    const readings = surfaces.map((r) => ({
      regionId: r.id,
      kind: r.kind,
      ...(r.kind === 'clearance' ? { limitMm: r.limitMm } : {}),
      ...measureSurface(grid, r.triangles),
    }));
    evaluations++;
    return {
      direction,
      contacts,
      surfaces: readings,
      ...scoreContacts(contacts, toleranceMm),
      ...(excluded.size
        ? {
            ranked: scoreContacts(
              contacts.filter((c) => !excluded.has(c.regionId)),
              toleranceMm,
            ),
          }
        : {}),
      ...scoreSurfaces(readings),
      angleDeg: angleDegrees(axis, direction),
      tiltDeg: angleDegrees(zeroAxis, direction),
      cellMm: grid.cell,
      verified: verify,
    };
  };
  const add = (direction) => {
    if (angleDegrees(axis, direction) > coneDeg + 1e-6) return;
    const key = direction.map((x) => x.toFixed(6)).join(',');
    if (cache.has(key)) return;
    cache.add(key);
    coarse.push(evaluate(direction));
    progress(Math.min(75, (coarse.length / 109) * 75), `搜尋共同方向 · 已計算 ${coarse.length} 個方向`);
  };
  for (const direction of searchDirections(axis, coneDeg)) add(direction);
  for (const fraction of [0.25, 0.125]) {
    const seeds = diverse([...coarse].sort(compare), 3, Math.max(1, coneDeg / 6));
    for (const candidate of seeds)
      for (let k = 0; k < 8; k++) add(tilt(candidate.direction, coneDeg * fraction, (k * Math.PI) / 4));
  }
  const finalists = diverse([...coarse].sort(compare), 8, Math.max(0.5, coneDeg / 8));
  // Always verify the unmodified reference so an apparent coarse improvement
  // cannot hide a better starting direction.
  if (!finalists.some((c) => c.angleDeg < 1e-6)) finalists.push(coarse[0]);
  const verified = finalists.map((c, i) => {
    progress(77 + (22 * i) / finalists.length, `精細驗證接觸點 · ${i + 1} / ${finalists.length}`);
    return evaluate(c.direction, true);
  });
  const baseline = verified.find((c) => c.angleDeg < 1e-6) || verified.at(-1);
  verified.sort(compare);
  return {
    candidates: verified.slice(0, 3),
    baseline,
    seed: axis,
    coneDeg,
    toleranceMm,
    quality,
    resolution,
    verifyResolution,
    evaluations,
    zeroDirection: zeroAxis,
    excludedRegionIds: [...excluded],
    sampledTriangles: retention.map((r) => ({
      regionId: r.id,
      count: r.triangles.length,
      center: r.center.point,
      coreSamples: r.coreSamples.length,
    })),
    elapsedMs: performance.now() - started,
    method: SEARCH_METHOD,
  };
}
