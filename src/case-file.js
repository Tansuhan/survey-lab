import { SurveySession } from './survey-session.js';
import { GAUGES } from './survey-display.js';
import { SEARCH_METHOD } from './optimization.js';
import { SETTINGS, LATER_SETTINGS, isValidSetting } from './settings-schema.js';
import { regionSpec } from './requirements.js';
import { validOutline } from './surface-loop.js';

// Version 2 added region kinds and the arch frame of the occlusal plane. Version 1 files are
// still read: their regions are all retention regions.
export const CASE_VERSION = 2,
  READABLE_VERSIONS = [1, 2],
  CASE_ENGINE = 'directional-blockout-raster-v1/survey-v1';
export const MAX_CASE_BYTES = 512 * 1024 * 1024;
const MAGIC = 'RPDCASE1',
  HEADER = 24,
  MAX_COORDINATES = 18000000;
const enc = new TextEncoder(),
  dec = new TextDecoder('utf-8', { fatal: true }),
  align = (n) => Math.ceil(n / 4) * 4;
const fail = (message) => {
  throw new Error(message || '案例檔格式無效');
};
const finite = (x, min = -Infinity, max = Infinity) =>
  typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max;
const point = (p, n = 3) => Array.isArray(p) && p.length === n && p.every((x) => finite(x));
const table = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
  return i >>> 0;
});
// Indexed loops: iterating a large typed array with for...of is several times slower,
// and these run over the whole model on every autosave and load.
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0, n = bytes.length; i < n; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
export function meshFingerprint(a) {
  const u = new Uint32Array(a.buffer, a.byteOffset, a.length);
  let hash = 2166136261;
  for (let i = 0, n = u.length; i < n; i++) hash = Math.imul(hash ^ u[i], 16777619);
  return `${a.length}:${hash >>> 0}`;
}
function floats(a, { multiple = 1, max = MAX_COORDINATES, nonnegative = false } = {}) {
  if (
    !(a instanceof Float32Array) ||
    a.length > max ||
    a.length % multiple ||
    !a.every((x) => finite(x, nonnegative ? 0 : -Infinity))
  )
    fail('案例網格或分析數值無效');
  return a;
}
export function sourceSTL(positions) {
  floats(positions, { multiple: 9 });
  if (!positions.length) fail('案例沒有原模型');
  const buffer = new ArrayBuffer(84 + (positions.length / 9) * 50),
    v = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(enc.encode('RPD Survey Lab | original model | original STL units'));
  v.setUint32(80, positions.length / 9, true);
  for (let i = 0, offset = 84; i < positions.length; i += 9, offset += 50) {
    const ax = positions[i + 3] - positions[i],
      ay = positions[i + 4] - positions[i + 1],
      az = positions[i + 5] - positions[i + 2],
      bx = positions[i + 6] - positions[i],
      by = positions[i + 7] - positions[i + 1],
      bz = positions[i + 8] - positions[i + 2];
    const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx],
      len = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) v.setFloat32(offset + k * 4, n[k] / len, true);
    for (let k = 0; k < 9; k++) v.setFloat32(offset + 12 + k * 4, positions[i + k], true);
  }
  return buffer;
}

// Binary arrays preserve exact face ordering and floating-point coordinates.
// JSON contains only settings and small records, never base64 model data.
export function encodeCase(data) {
  const sections = [],
    chunks = [];
  const add = (name, value, type) => {
    if (value == null) return null;
    const bytes =
      value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    chunks.push(bytes);
    sections.push({ name, type, bytes: bytes.length, crc: crc32(bytes) });
    return name;
  };
  const metadata = {
    format: 'rpd-survey-case',
    version: CASE_VERSION,
    engine: CASE_ENGINE,
    applicationVersion: data.applicationVersion || '0.11.0',
    savedAt: new Date().toISOString(),
    model: { ...data.model, stl: add('original.stl', data.model.stl, 'u8') },
    mesh: add('analysis-mesh', data.mesh, 'f32'),
    meshFingerprint: meshFingerprint(data.mesh),
    session: data.session,
    surveys: Object.fromEntries(
      ['initial', 'evaluation', 'final'].map((k) => [k, add(`survey-${k}`, data.surveys[k], 'f32')]),
    ),
    analysis: { stats: data.analysis.stats, depths: add('depths', data.analysis.depths, 'f32') },
    planning: {
      ...data.planning,
      initialAnalysis: undefined,
      regions: data.planning.regions.map((r) => ({
        ...r,
        faces: add(`region-${r.id}`, Uint32Array.from(r.faces), 'u32'),
      })),
    },
    settings: data.settings,
    view: data.view,
    probePoint: data.probePoint ?? null,
    sections,
  };
  const json = enc.encode(JSON.stringify(metadata)),
    length = align(HEADER + json.length) + chunks.reduce((s, b) => s + align(b.length), 0);
  if (json.length > 16 * 1024 * 1024 || length > MAX_CASE_BYTES) fail('案例檔過大，請降低模型密度');
  const buffer = new ArrayBuffer(length),
    v = new DataView(buffer),
    out = new Uint8Array(buffer);
  out.set(enc.encode(MAGIC));
  v.setUint32(8, CASE_VERSION, true);
  v.setUint32(12, json.length, true);
  v.setUint32(16, crc32(json), true);
  v.setUint32(20, length, true);
  out.set(json, HEADER);
  let offset = align(HEADER + json.length);
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += align(chunk.length);
  }
  return buffer;
}

export function validatePlanning(data, positions) {
  if (!data || !Array.isArray(data.regions) || data.regions.length > 24) fail('案例區域資料無效');
  if (data.meshFingerprint && data.meshFingerprint !== meshFingerprint(positions))
    fail('案例標記與分析網格不相符');
  const ids = new Set(),
    faces = positions.length / 9;
  const regions = data.regions.map((r) => {
    if (
      !Number.isInteger(r.id) ||
      r.id < 1 ||
      r.id > 10000 ||
      ids.has(r.id) ||
      typeof r.name !== 'string' ||
      r.name.length > 40 ||
      !GAUGES.some((g) => g.mm === r.targetMm) ||
      typeof r.saved !== 'boolean' ||
      !(Array.isArray(r.faces) || r.faces instanceof Uint32Array) ||
      r.faces.length > faces
    )
      fail('案例標記區域無效');
    const mask = new Set(r.faces);
    if (mask.size !== r.faces.length || [...mask].some((f) => !Number.isInteger(f) || f < 0 || f >= faces))
      fail('案例區域面編號無效');
    ids.add(r.id);
    let spec, outline;
    try {
      spec = regionSpec(r);
      outline = validOutline(r.outline, faces);
    } catch {
      fail('案例標記區域無效');
    }
    // Regions saved before kinds existed are retention regions.
    return { ...r, ...spec, outline, faces: Uint32Array.from(mask) };
  });
  const retention = regions.filter((r) => r.kind === 'retention'),
    others = regions.filter((r) => r.kind === 'guide' || r.kind === 'clearance');
  let search = data.search ?? null;
  if (search) {
    if (
      !Array.isArray(search.candidates) ||
      !search.candidates.length ||
      search.candidates.length > 3 ||
      !finite(search.coneDeg, 1, 60) ||
      !finite(search.toleranceMm, 0.005, 0.25) ||
      !finite(search.evaluations, 1) ||
      !finite(search.elapsedMs, 0) ||
      !point(search.seed)
    )
      fail('案例搜尋結果無效');
    if (!search.searchStart || !point(search.searchStart.direction)) fail('案例搜尋基準無效');
    for (const candidate of [search.baseline, ...search.candidates]) {
      if (
        !candidate ||
        !point(candidate.direction) ||
        Math.abs(Math.hypot(...candidate.direction) - 1) > 1e-6 ||
        !finite(candidate.angleDeg, 0, 180) ||
        !finite(candidate.maxErrorMm, 0) ||
        !finite(candidate.rmsErrorMm, 0) ||
        !Number.isInteger(candidate.satisfied) ||
        candidate.satisfied < 0 ||
        candidate.satisfied > regions.length ||
        !finite(candidate.cellMm, Number.EPSILON) ||
        !Array.isArray(candidate.contacts) ||
        candidate.contacts.length !== retention.length
      )
        fail('案例候選方向無效');
      if (search.method === SEARCH_METHOD) {
        const seen = new Set();
        if (
          !Array.isArray(candidate.surfaces) ||
          candidate.surfaces.length !== others.length ||
          !finite(candidate.tiltDeg, 0, 180) ||
          ['clearanceExcessMm', 'guideExcessMm', 'guideReductionMm'].some((k) => !finite(candidate[k], 0))
        )
          fail('案例候選方向無效');
        for (const s of candidate.surfaces) {
          const region = others.find((r) => r.id === s.regionId);
          if (
            !region ||
            seen.has(s.regionId) ||
            s.kind !== region.kind ||
            ['maxDepthMm', 'heightMm', 'meanAngleDeg'].some((k) => !finite(s[k], 0))
          )
            fail('案例區域量測與標記區域不相符');
          seen.add(s.regionId);
        }
      }
      if (
        search.method === SEARCH_METHOD &&
        (!Number.isInteger(candidate.centerSatisfied) ||
          !finite(candidate.centerSatisfied, 0, regions.length) ||
          ['maxCenterErrorMm', 'rmsCenterErrorMm', 'maxCoreExcessMm', 'maxCenterOffset'].some(
            (k) => !finite(candidate[k], 0),
          ) ||
          ['minCoreCoverage', 'meanCoreCoverage'].some((k) => !finite(candidate[k], 0, 1)))
      )
        fail('案例中央區搜尋數值無效');
      const used = new Set();
      for (const c of candidate.contacts) {
        const region = retention.find((r) => r.id === c.regionId);
        if (
          !region ||
          used.has(c.regionId) ||
          !region.faces.includes(c.face) ||
          !point(c.point) ||
          c.targetMm !== region.targetMm ||
          !finite(c.depthMm, 0) ||
          !finite(c.errorMm, 0)
        )
          fail('案例接觸點與標記區域不相符');
        used.add(c.regionId);
        if (
          search.method === SEARCH_METHOD &&
          (!region.faces.includes(c.centerFace) ||
            !point(c.centerPoint) ||
            [
              'centerDepthMm',
              'centerErrorMm',
              'coreRmsErrorMm',
              'coreExcessMm',
              'centerOffset',
              'centerDistanceMm',
            ].some((k) => !finite(c[k], 0)) ||
            !finite(c.coreCoverage, 0, 1))
        )
          fail('案例牙面中心資料無效');
      }
    }
    if (
      search.method === SEARCH_METHOD &&
      (!point(search.zeroDirection) ||
        !Array.isArray(search.excludedRegionIds) ||
        search.excludedRegionIds.some((id) => !retention.some((r) => r.id === id)))
    )
      fail('案例搜尋基準無效');
    search = structuredClone(search);
  }
  const applied = data.appliedCandidate ?? null;
  if (
    applied !== null &&
    (!search || !Number.isInteger(applied) || applied < 0 || applied >= search.candidates.length)
  )
    fail('案例套用候選無效');
  const active = data.active ?? regions[0]?.id ?? null;
  if (active !== null && !ids.has(active)) fail('案例選取區域無效');
  return {
    version: 1,
    meshFingerprint: meshFingerprint(positions),
    regions,
    search,
    appliedCandidate: applied,
    active,
  };
}

export function decodeCase(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < HEADER || buffer.byteLength > MAX_CASE_BYTES)
    fail('案例檔大小無效');
  const v = new DataView(buffer),
    bytes = new Uint8Array(buffer);
  if (dec.decode(bytes.subarray(0, 8)) !== MAGIC)
    fail('請選擇 .rpdcase 完整案例檔，STL 與區域 JSON 需使用各自的匯入功能');
  if (!READABLE_VERSIONS.includes(v.getUint32(8, true))) fail('案例格式版本不支援，請更新程式');
  const jsonLength = v.getUint32(12, true);
  if (
    jsonLength > 16 * 1024 * 1024 ||
    HEADER + jsonLength > buffer.byteLength ||
    v.getUint32(20, true) !== buffer.byteLength
  )
    fail('案例檔不完整');
  const json = bytes.subarray(HEADER, HEADER + jsonLength);
  if (crc32(json) !== v.getUint32(16, true)) fail('案例設定已損壞，請改用備份檔');
  let m;
  try {
    m = JSON.parse(dec.decode(json));
  } catch {
    fail('案例設定無法讀取');
  }
  if (
    m.format !== 'rpd-survey-case' ||
    m.version !== v.getUint32(8, true) ||
    m.engine !== CASE_ENGINE ||
    !Array.isArray(m.sections) ||
    m.sections.length > 20
  )
    fail('案例格式或分析版本不支援');
  const parts = new Map();
  let offset = align(HEADER + jsonLength);
  for (const s of m.sections) {
    if (
      typeof s.name !== 'string' ||
      parts.has(s.name) ||
      !['u8', 'u32', 'f32'].includes(s.type) ||
      !Number.isInteger(s.bytes) ||
      s.bytes < 0 ||
      offset + s.bytes > buffer.byteLength ||
      (s.type !== 'u8' && s.bytes % 4)
    )
      fail('案例資料區段無效');
    const a = bytes.subarray(offset, offset + s.bytes);
    if (crc32(a) !== s.crc) fail('案例模型或分析資料已損壞，請改用備份檔');
    parts.set(s.name, { type: s.type, buffer: buffer.slice(offset, offset + s.bytes) });
    offset += align(s.bytes);
  }
  if (offset !== buffer.byteLength) fail('案例檔長度不符');
  const get = (name, type, nullable = false) => {
    if (name === null && nullable) return null;
    const part = parts.get(name);
    if (!part || part.type !== type) fail('案例缺少必要資料');
    return type === 'f32'
      ? new Float32Array(part.buffer)
      : type === 'u32'
        ? new Uint32Array(part.buffer)
        : part.buffer;
  };
  const model = m.model;
  if (
    !model ||
    typeof model.name !== 'string' ||
    model.name.length > 255 ||
    typeof model.demo !== 'boolean' ||
    !finite(model.scale, 0.0001, 1000) ||
    !point(model.offset)
  )
    fail('案例模型資訊無效');
  const stl = get(model.stl, 'u8');
  if (stl.byteLength < 15 || stl.byteLength > 100 * 1024 * 1024) fail('案例 STL 大小無效');
  const mesh = floats(get(m.mesh, 'f32'), { multiple: 9 });
  if (!mesh.length || meshFingerprint(mesh) !== m.meshFingerprint) fail('案例分析網格不相符');
  const session = new SurveySession();
  session.restoreRecords(m.session);
  const surveys = {};
  for (const k of ['initial', 'evaluation', 'final']) {
    surveys[k] = get(m.surveys?.[k], 'f32', true);
    if (surveys[k]) floats(surveys[k], { multiple: 6, max: MAX_COORDINATES * 2 });
    if (surveys[k] && !session[k]) fail('案例析量線缺少對應方向');
  }
  const depths = get(m.analysis?.depths, 'f32', true),
    stats = m.analysis?.stats ?? null;
  if (depths) {
    floats(depths, { nonnegative: true });
    if (depths.length !== mesh.length / 3) fail('案例倒凹資料與網格不符');
  }
  if (!!depths !== !!stats || ((depths || stats) && !session.evaluation?.ready))
    fail('案例分析狀態與取樣資料不符');
  if (session.evaluation?.ready && (!depths || !stats || !surveys.evaluation))
    fail('案例目前評估的分析資料不完整');
  if (session.final && !surveys.final) fail('案例缺少最終析量線');
  if (stats) {
    for (const k of [
      'maxDepth',
      'area',
      'undercutArea',
      'ratio',
      'cell',
      'zStep',
      'levels',
      'elapsedMs',
      'resolution',
    ])
      if (!finite(stats[k], 0)) fail('案例分析統計無效');
    if (!isValidSetting('quality', stats.resolution) || stats.ratio > 1 || stats.cell <= 0)
      fail('案例取樣設定無效');
  }
  const s = m.settings && { ...m.settings };
  if (s) for (const key of LATER_SETTINGS) s[key] ??= SETTINGS[key].default;
  if (
    !s ||
    Object.keys(SETTINGS).some((key) => !isValidSetting(key, s[key])) ||
    ['showHeat', 'showArrow', 'showInitialSurvey', 'showFinalSurvey'].some((k) => typeof s[k] !== 'boolean')
  )
    fail('案例顯示設定無效');
  if (s.showCurrentSurvey !== undefined && typeof s.showCurrentSurvey !== 'boolean')
    fail('案例目前析量線設定無效');
  const view = m.view;
  if (
    !view ||
    !point(view.direction) ||
    !point(view.up) ||
    Math.hypot(...view.direction) < 1e-10 ||
    Math.hypot(...view.up) < 1e-10 ||
    !point(view.pan, 2) ||
    !finite(view.zoom, 0.15, 35)
  )
    fail('案例視角無效');
  if (m.probePoint !== null && !point(m.probePoint)) fail('案例量測位置無效');
  const planning = m.planning;
  if (!planning || !Array.isArray(planning.regions)) fail('案例區域資料不完整');
  const resolved = {
    ...planning,
    regions: planning.regions.map((r) => ({ ...r, faces: get(r.faces, 'u32') })),
  };
  return {
    applicationVersion: m.applicationVersion,
    savedAt: m.savedAt,
    model: { name: model.name, demo: model.demo, scale: model.scale, offset: model.offset.slice(), stl },
    mesh,
    session: session.toJSON(),
    surveys,
    analysis: { depths, stats },
    planning: validatePlanning(resolved, mesh),
    settings: structuredClone(s),
    view: structuredClone(view),
    probePoint: m.probePoint,
  };
}
