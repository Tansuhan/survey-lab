// What each kind of marked region asks of the insertion direction, how it is measured on a
// direction's sampling grid, and how a reading is judged. Pure: no DOM, no 3D scene.
//
//   retention  a clasp tip: an undercut of the target depth at the marked spot
//   guide      a guiding plane: the marked band should be parallel to the path; the reading
//              is how much tooth must be removed to make it so
//   clearance  a path for a connector, approach arm or flange: the undercut to block out
//              must stay under a limit
//   cover      where the preparation guide shell sits (see shell.js). It asks nothing of the
//              direction: it is not measured, judged or searched for.
import { probe, dot } from './analysis.js';
import { triangleArea, triangleCenter } from './regions.js';
import { validCut } from './prep.js';

export const KINDS = Object.freeze({
  retention: { label: '固位端', hint: '牙鉤末端 1/3 可接觸的範圍；希望接觸的位置畫在中央。' },
  guide: {
    label: '導引面',
    hint: '預定修成導引面的牙面。要模擬修磨時，把整個面畫到牙齦緣，方向找到後在步驟 5 拉線定平面。',
  },
  clearance: { label: '通道／干擾', hint: '大連接體、小連接體、接近臂或翼緣會經過的牙面與組織。' },
  cover: {
    label: '導板覆蓋',
    hint: '修形導板要蓋住的牙面。不列入檢核。',
  },
});
// Kinds that ask something of the direction: these are measured, judged and searched for.
export const isRequirement = (region) => (region.kind ?? DEFAULT_KIND) !== 'cover';
export const KIND_IDS = Object.freeze(Object.keys(KINDS));
export const DEFAULT_KIND = 'retention';

// Recommended occluso-gingival height of a guiding plane, by the side it serves.
export const GUIDE_SUPPORT = Object.freeze({
  tooth: { label: '牙支持側', minMm: 2, maxMm: 4 },
  distal: { label: '遠伸側', minMm: 1.5, maxMm: 2 },
});
export const DEFAULT_SUPPORT = 'tooth';
// Reduction beyond this is taken to leave enamel.
export const GUIDE_REDUCTION_LIMIT_MM = 0.5;
// Under this a surface is treated as already parallel.
export const PARALLEL_MM = 0.05;

export const CLEARANCE_LIMITS = Object.freeze([0.25, 0.5, 1, 2]);
export const DEFAULT_LIMIT_MM = 1;

// The kind-specific fields of a region, with defaults for regions saved before kinds existed.
// A guiding plane may carry `cut`, its simulated preparation (see prep.js); other kinds never do.
// Throws on a value that is present but not allowed.
export function regionSpec(region) {
  const kind = region.kind ?? DEFAULT_KIND,
    support = region.support ?? DEFAULT_SUPPORT,
    limitMm = region.limitMm ?? DEFAULT_LIMIT_MM;
  if (!KIND_IDS.includes(kind) || !(support in GUIDE_SUPPORT) || !CLEARANCE_LIMITS.includes(limitMm))
    throw new Error('區域類型資料無效');
  return {
    kind,
    support,
    limitMm,
    cut: kind === 'guide' && region.cut != null ? validCut(region.cut) : null,
  };
}

const depthAt = (grid, point) => probe(grid, point, { includeProfile: false }).depth;

// Undercut over a marked surface for the grid's direction. `triangles` are { face, points }.
//   maxDepthMm    deepest undercut sampled (corners, centroid and edge midpoints)
//   heightMm      extent of the marked surface along the direction
//   meanAngleDeg  area-weighted mean angle between the surface and the direction
export function measureSurface(grid, triangles) {
  const w = grid.basis.w;
  let maxDepthMm = 0,
    low = Infinity,
    high = -Infinity,
    area = 0,
    angle = 0;
  for (const { points } of triangles) {
    const [a, b, c] = points,
      samples = [a, b, c, triangleCenter(points)];
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ])
      samples.push(p.map((x, k) => (x + q[k]) / 2));
    for (const p of samples) maxDepthMm = Math.max(maxDepthMm, depthAt(grid, p));
    for (const p of points) {
      const z = dot(p, w);
      low = Math.min(low, z);
      high = Math.max(high, z);
    }
    const u = b.map((x, k) => x - a[k]),
      v = c.map((x, k) => x - a[k]),
      normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
      length = Math.hypot(...normal),
      weight = triangleArea(points);
    if (length > 1e-12 && weight > 1e-12) {
      area += weight;
      angle += weight * Math.asin(Math.min(1, Math.abs(dot(normal, w)) / length));
    }
  }
  if (!Number.isFinite(low)) throw new Error('每個區域都需要有效的牙面標記');
  return {
    maxDepthMm,
    heightMm: high - low,
    meanAngleDeg: area ? (angle / area) * (180 / Math.PI) : 0,
  };
}

// A retention region with no undercut at zero tilt cannot gain real retention from tilting:
// the "undercut" a tilt shows there does not resist displacement at right angles to the
// occlusal plane. Such a region needs the tooth altered, not the direction.
export function lacksZeroUndercut(zeroMaxDepthMm, toleranceMm, cellMm = 0) {
  return zeroMaxDepthMm < Math.max(toleranceMm, cellMm);
}

const mm = (x) => x.toFixed(2) + ' mm';

// Judges one checklist row.
//   row: { kind, support?, limitMm?, targetMm?, current, zero }
//     retention readings: { depthMm, errorMm, maxDepthMm }
//     guide / clearance readings: { maxDepthMm, heightMm, meanAngleDeg }
//     `zero` may be null when zero tilt has not been measured.
// Returns { state: 'ok' | 'warn' | 'fail', value, zeroValue, advice }.
export function judgeRequirement(row, { toleranceMm, cellMm = 0 }) {
  const { current, zero } = row;
  if (row.kind === 'retention') {
    const value = `接觸點 ${mm(current.depthMm)} ／目標 ${mm(row.targetMm)}`,
      zeroValue = zero ? `零傾斜 ${mm(zero.depthMm)}` : '';
    if (zero && lacksZeroUndercut(zero.maxDepthMm, toleranceMm, cellMm))
      return {
        state: 'fail',
        value,
        zeroValue: '零傾斜無倒凹',
        advice: '零傾斜下沒有倒凹，傾斜得到的倒凹無法抵抗垂直脫位。以樹脂增建、磨出凹窩或牙冠建立。',
      };
    if (current.errorMm <= toleranceMm) return { state: 'ok', value, zeroValue, advice: '' };
    return current.depthMm < row.targetMm
      ? { state: 'warn', value, zeroValue, advice: '倒凹不足：調整傾斜，或以樹脂增建、磨出凹窩。' }
      : {
          state: 'warn',
          value,
          zeroValue,
          advice: '標記範圍內倒凹都過深：把牙鉤端留在較淺處（重畫範圍），或改用鍛造線。',
        };
  }
  if (row.kind === 'guide' && row.cut && !row.cut.error) {
    // A drawn cutting plane: judge the simulated preparation, measured on the prepared model.
    const range = GUIDE_SUPPORT[row.support ?? DEFAULT_SUPPORT],
      distal = (row.support ?? DEFAULT_SUPPORT) === 'distal',
      { maxCutMm, heightMm } = row.cut,
      value = `修磨 ${mm(maxCutMm)} · 導引面高 ${heightMm.toFixed(1)} mm`,
      zeroValue = `平面以下剩餘倒凹 ${mm(current.maxDepthMm)}`;
    if (!row.cut.cutVertices)
      return {
        state: 'warn',
        value: '平面沒有碰到牙面',
        zeroValue,
        advice: '把平面往牙齒內移，或重新拉線。',
      };
    if (maxCutMm > GUIDE_REDUCTION_LIMIT_MM)
      return {
        state: 'fail',
        value,
        zeroValue,
        advice: `修磨深度超過 ${GUIDE_REDUCTION_LIMIT_MM} mm，可能磨穿琺瑯質：把平面往外移、調整傾斜，或以牙冠建立導引面。`,
      };
    if (heightMm < range.minMm - 0.25 || heightMm > range.maxMm + 0.5)
      return {
        state: 'warn',
        value,
        zeroValue,
        advice: `${range.label}導引面建議高度 ${range.minMm}–${range.maxMm} mm：${heightMm < range.minMm ? '把平面往內移以增加高度' : '把平面往外移，或縮小標記範圍'}。`,
      };
    if (distal && current.maxDepthMm < 0.1)
      return {
        state: 'warn',
        value,
        zeroValue,
        advice: '遠伸側導引面下方需保留空間，讓基底下沉時鄰接板可以移動。',
      };
    return { state: 'ok', value, zeroValue, advice: '' };
  }
  if (row.kind === 'guide') {
    const range = GUIDE_SUPPORT[row.support ?? DEFAULT_SUPPORT],
      reduction = current.maxDepthMm,
      zeroValue = zero ? `零傾斜 ${mm(zero.maxDepthMm)}` : '',
      height = `標記高度 ${current.heightMm.toFixed(1)} mm`,
      value = reduction <= PARALLEL_MM ? `已接近平行 · ${height}` : `需修磨 ${mm(reduction)} · ${height}`;
    if (reduction > GUIDE_REDUCTION_LIMIT_MM)
      return {
        state: 'fail',
        value,
        zeroValue,
        advice: `修磨量超過 ${GUIDE_REDUCTION_LIMIT_MM} mm，可能磨穿琺瑯質：調整傾斜，或以牙冠建立導引面。`,
      };
    if (current.heightMm < range.minMm - 0.25 || current.heightMm > range.maxMm + 0.5)
      return {
        state: 'warn',
        value,
        zeroValue,
        advice: `${range.label}導引面建議高度 ${range.minMm}–${range.maxMm} mm，請調整標記範圍。`,
      };
    return { state: 'ok', value, zeroValue, advice: '' };
  }
  const limit = row.limitMm ?? DEFAULT_LIMIT_MM,
    value =
      current.maxDepthMm <= PARALLEL_MM
        ? `無倒凹 ／上限 ${mm(limit)}`
        : `需填補 ${mm(current.maxDepthMm)} ／上限 ${mm(limit)}`,
    zeroValue = zero ? `零傾斜 ${mm(zero.maxDepthMm)}` : '';
  return current.maxDepthMm <= limit
    ? { state: 'ok', value, zeroValue, advice: '' }
    : { state: 'fail', value, zeroValue, advice: '倒凹超過上限：修形、改設計避開，或調整傾斜。' };
}
