import { GAUGES } from '../survey-display.js';
import {
  regionSpec,
  isRequirement,
  DEFAULT_KIND,
  DEFAULT_SUPPORT,
  DEFAULT_LIMIT_MM,
} from '../requirements.js';
import { validOutline } from '../surface-loop.js';

// The regions the user marks on the model: plain data, no DOM or 3D.
// Each region is { id, name, kind, targetMm, support, limitMm, color, faces: Set<faceIndex>, saved }.
// `kind` says what the region asks of the direction (see requirements.js); targetMm applies to
// retention, support to guiding planes and limitMm to clearance paths.
// `outline` is null, or the closed outline (anchors { point, face }, see surface-loop.js) that
// `faces` was made from; painting over such a region drops the outline.

export const MAX_REGIONS = 24;
export const DEFAULT_TARGET_MM = 0.254;
const MAX_UNDO = 12;
const PALETTE = ['#2689b0', '#ab5ba0', '#cf8730', '#34856d', '#7b6cca', '#bc6359', '#648b30', '#71859e'];
export const regionColor = (id) => PALETTE[(id - 1) % PALETTE.length];

// Guide-cover ranges are numbered on their own, G1, G2…, in the order they were added;
// everything else is R<id>.
const coverNumber = (region, regions) =>
  regions.filter((r) => r.kind === 'cover' && r.id <= region.id).length;
export const regionLabel = (region, regions) =>
  region.kind === 'cover' ? `G${coverNumber(region, regions)}` : `R${region.id}`;
const defaultName = (region, regions) =>
  region.kind === 'cover' ? `導板 ${coverNumber(region, regions)}` : `區域 ${region.id}`;
const AUTO_NAME = /^(區域|導板) \d+$/;

const sameFaces = (a, b) => a.size === b.size && [...a].every((f) => b.has(f));

export class RegionSet {
  constructor() {
    this.clearAll();
  }

  clearAll() {
    this.regions = [];
    this.active = null;
    this.nextId = 1;
    this.undo = [];
  }

  get(id) {
    return this.regions.find((r) => r.id === id);
  }

  selected() {
    return this.get(this.active);
  }

  // 'R3', or 'G1' for a guide-cover range; '' for an unknown id.
  label(id) {
    const region = this.get(id);
    return region ? regionLabel(region, this.regions) : '';
  }

  // Names that were never typed follow the numbering.
  #autoNames() {
    for (const region of this.regions)
      if (AUTO_NAME.test(region.name)) region.name = defaultName(region, this.regions);
  }

  // Adds an empty region and selects it; null once the limit is reached.
  add() {
    if (this.regions.length >= MAX_REGIONS) return null;
    const id = this.nextId++;
    const region = {
      id,
      name: `區域 ${id}`,
      kind: DEFAULT_KIND,
      targetMm: DEFAULT_TARGET_MM,
      support: DEFAULT_SUPPORT,
      limitMm: DEFAULT_LIMIT_MM,
      cut: null,
      outline: null,
      color: regionColor(id),
      faces: new Set(),
      saved: false,
    };
    this.regions.push(region);
    this.active = id;
    return region;
  }

  remove(id) {
    this.regions = this.regions.filter((r) => r.id !== id);
    this.undo = this.undo.filter((x) => x.id !== id);
    if (this.active === id) this.active = this.regions[0]?.id ?? null;
    this.#autoNames();
  }

  rename(id, name) {
    const region = this.get(id);
    region.name = name.trim() || defaultName(region, this.regions);
  }

  setTarget(id, targetMm) {
    const region = this.get(id);
    region.targetMm = targetMm;
    region.saved = false;
  }

  // Change kind, support or limitMm. Like a new target, the region must be saved again.
  setSpec(id, changes) {
    const region = this.get(id);
    Object.assign(region, regionSpec({ ...region, ...changes }));
    region.saved = false;
    this.#autoNames();
  }

  // Set or remove (null) the simulated preparation of a guiding plane. The marked faces are
  // unchanged, so the region stays saved.
  setCut(id, cut) {
    const region = this.get(id);
    region.cut = regionSpec({ ...region, cut }).cut;
  }

  markSaved(id) {
    this.get(id).saved = true;
  }

  // Add or remove faces from one region. Returns whether anything changed.
  brush(id, faces, mode) {
    const region = this.get(id);
    if (!region) return false;
    let changed = false;
    for (const face of faces)
      if (mode === 'erase') {
        if (region.faces.delete(face)) changed = true;
      } else if (!region.faces.has(face)) {
        region.faces.add(face);
        changed = true;
      }
    if (changed) {
      region.saved = false;
      // The faces no longer match the outline they came from.
      region.outline = null;
    }
    return changed;
  }

  // Records one undo step for an edit that started from `before` (and from `outline`), if it
  // changed anything.
  commitEdit(id, before, outline = null) {
    const region = this.get(id);
    if (!region || (sameFaces(region.faces, before) && region.outline === outline)) return;
    this.undo.push({ id, before, outline });
    if (this.undo.length > MAX_UNDO) this.undo.shift();
  }

  // Make a region the inside of a closed outline, as one undoable edit.
  setOutline(id, outline, faces) {
    const region = this.get(id);
    if (!region) return false;
    const before = region.faces,
      previous = region.outline;
    region.faces = new Set(faces);
    region.outline = outline.map((a) => ({ point: a.point.slice(), face: a.face }));
    region.saved = false;
    this.commitEdit(id, before, previous);
    return true;
  }

  // Clears the faces of a region as one undoable edit. Returns whether it had any.
  clearFaces(id) {
    const region = this.get(id);
    if (!region?.faces.size) return false;
    this.undo.push({ id, before: new Set(region.faces), outline: region.outline });
    region.faces.clear();
    region.outline = null;
    region.saved = false;
    return true;
  }

  // Reverts the latest edit. Returns whether there was one.
  undoLast() {
    const change = this.undo.pop();
    if (!change) return false;
    const region = this.get(change.id);
    if (region) {
      region.faces = change.before;
      region.outline = change.outline ?? null;
      region.saved = false;
    }
    return true;
  }

  // Replace all regions, e.g. from a case or a region file. Colours follow the ids.
  replace(regions, active = regions[0]?.id ?? null) {
    this.regions = regions.map((r) => ({
      ...r,
      ...regionSpec(r),
      outline: r.outline ?? null,
      color: regionColor(r.id),
      faces: new Set(r.faces),
    }));
    this.active = active;
    this.nextId = Math.max(0, ...this.regions.map((r) => r.id)) + 1;
    this.undo = [];
  }

  toJSON() {
    return this.regions.map((r) => ({ ...r, faces: [...r.faces] }));
  }
}

export function regionStatus(region) {
  return !region.faces.size ? '尚未塗選' : region.saved ? '已儲存' : '有變更，請儲存';
}

// Why a direction search cannot start yet, or '' when it can.
export function searchBlockReason({ locked, busy, hasInitial, regions }) {
  if (locked) return '置入方向已鎖定；解除鎖定後可重新搜尋。';
  if (busy) return '目前正在計算，完成或取消後可搜尋。';
  if (!hasInitial) return '請先完成步驟 2 的零傾斜基準分析。';
  // Guide-cover regions ask nothing of the direction, so they are not searched for.
  regions = regions.filter(isRequirement);
  if (!regions.length) return '請先在步驟 3 標記並儲存至少一個固位端、導引面或通道區域。';
  const empty = regions.filter((r) => !r.faces.size),
    unsaved = regions.filter((r) => r.faces.size && !r.saved),
    reasons = [];
  if (empty.length)
    reasons.push(`${empty.map((r) => `R${r.id}`).join('、')} 尚未畫入牙面範圍，請標記或刪除空白區域`);
  if (unsaved.length)
    reasons.push(
      `${unsaved.map((r) => `R${r.id}`).join('、')} 尚未儲存，請在步驟 3 逐區選取並按「儲存目前區域」`,
    );
  return reasons.join('；');
}

// Validates a saved region file against the current analysis mesh and returns its regions.
export function parseRegionFile(data, { fingerprint, faceCount }) {
  if (data?.version !== 1 || data.meshFingerprint !== fingerprint)
    throw new Error('標記檔與目前 STL 或尺寸不相符');
  if (!Array.isArray(data.regions) || data.regions.length > MAX_REGIONS) throw new Error('標記檔格式無效');
  const ids = new Set();
  return data.regions.map((r) => {
    if (
      !Number.isInteger(r.id) ||
      r.id < 1 ||
      r.id > 10000 ||
      ids.has(r.id) ||
      !GAUGES.some((g) => g.mm === r.targetMm) ||
      !Array.isArray(r.faces) ||
      r.faces.some((f) => !Number.isInteger(f) || f < 0 || f >= faceCount)
    )
      throw new Error('標記檔區域資料無效');
    ids.add(r.id);
    let spec, outline;
    try {
      spec = regionSpec(r);
      outline = validOutline(r.outline, faceCount);
    } catch {
      throw new Error('標記檔區域資料無效');
    }
    return {
      id: r.id,
      name: String(r.name || `區域 ${r.id}`).slice(0, 40),
      ...spec,
      targetMm: r.targetMm,
      faces: r.faces,
      outline,
      saved: r.saved !== false,
    };
  });
}
