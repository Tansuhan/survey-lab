import { makeBasis } from './analysis.js';
import { ARCHES } from './tilt.js';

const vector = (value) => {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite))
    throw new Error('方向資料無效');
  return makeBasis(value).w;
};
const snapshot = (value) => structuredClone(value);

// Four independent, model-scoped records. The camera is deliberately not a
// record: looking around must never change a surveyed or confirmed direction.
export class SurveySession {
  constructor() {
    this.sequence = 0;
    this.reset();
  }
  reset() {
    this.sequence++;
    this.locked = false;
    this.occlusalPlane = null;
    this.initial = null;
    this.evaluation = null;
    this.final = null;
    this.pending = null;
    this.surveys = { initial: null, evaluation: null, final: null };
  }
  requireUnlocked() {
    if (this.locked) throw new Error('置入方向已鎖定，請先解除鎖定');
  }
  savePlane(plane, up) {
    this.requireUnlocked();
    if (!Array.isArray(plane.center) || plane.center.length !== 3 || !plane.center.every(Number.isFinite))
      throw new Error('參考平面位置無效');
    const frame = {};
    // Optional: which way is anterior and which arch this is, for naming tilts.
    if (plane.anterior != null) frame.anterior = vector(plane.anterior);
    if (plane.arch != null) {
      if (!ARCHES.includes(plane.arch)) throw new Error('牙弓資料無效');
      frame.arch = plane.arch;
    }
    this.occlusalPlane = { ...snapshot(plane), direction: vector(plane.direction), up: vector(up), ...frame };
  }
  // Labels only: they name tilts and never change a surveyed direction, so a lock does not matter.
  setArchFrame({ anterior, arch }) {
    if (!this.occlusalPlane) throw new Error('請先標定並保存咬合平面');
    const plane = { ...this.occlusalPlane };
    if (anterior !== undefined) {
      if (anterior === null) delete plane.anterior;
      else plane.anterior = vector(anterior);
    }
    if (arch !== undefined) {
      if (arch === null) delete plane.arch;
      else if (!ARCHES.includes(arch)) throw new Error('牙弓資料無效');
      else plane.arch = arch;
    }
    this.occlusalPlane = plane;
  }
  // Whether the initial (reference) direction is the zero-tilt direction of the saved plane.
  initialIsZeroTilt() {
    return !!(
      this.initial &&
      this.occlusalPlane &&
      this.initial.direction.every((v, i) => Math.abs(v - this.occlusalPlane.direction[i]) < 1e-6)
    );
  }
  restoreInitial(value) {
    this.requireUnlocked();
    if (this.initial) return false;
    const record = {
      direction: vector(value.direction),
      up: vector(value.up || [0, 0, 1]),
      source: 'restored-initial',
    };
    this.initial = record;
    return true;
  }
  beginAnalysis(direction, up, { initial = false, replaceInitial = false, source = 'manual' } = {}) {
    this.requireUnlocked();
    if (initial && !this.occlusalPlane) throw new Error('請先標定並保存咬合平面');
    if (initial && this.initial && !replaceInitial)
      throw new Error('初始方向已固定；請使用「將此設為初始方向再次分析」或重設案例');
    if (!initial && !this.initial) throw new Error('請先完成初始方向分析');
    const request = { id: ++this.sequence, direction: vector(direction), up: vector(up), initial, source };
    this.pending = request;
    this.evaluation = { ...snapshot(request), ready: false };
    this.surveys.evaluation = null;
    return snapshot(request);
  }
  completeAnalysis(request, { survey = null } = {}) {
    if (!this.pending || request.id !== this.pending.id) return false;
    this.evaluation = { ...snapshot(this.pending), ready: true };
    if (this.pending.initial)
      this.initial = {
        direction: this.pending.direction.slice(),
        up: this.pending.up.slice(),
        source: 'initial-analysis',
      };
    this.surveys.evaluation = survey ? new Float32Array(survey) : null;
    if (this.initial?.direction.every((v, i) => Math.abs(v - this.pending.direction[i]) < 1e-9))
      this.surveys.initial = this.surveys.evaluation?.slice() ?? null;
    this.pending = null;
    return true;
  }
  cancelAnalysis() {
    if (this.locked) return;
    this.pending = null;
    if (this.evaluation) this.evaluation.ready = false;
  }
  toJSON() {
    return snapshot({
      occlusalPlane: this.occlusalPlane,
      initial: this.initial,
      evaluation: this.evaluation,
      final: this.final,
      locked: this.locked,
    });
  }
  restoreRecords(data) {
    if (!data || typeof data !== 'object') throw new Error('案例方向資料無效');
    const next = new SurveySession();
    if (data.occlusalPlane) {
      const plane = data.occlusalPlane;
      if (
        plane.points &&
        (!Array.isArray(plane.points) ||
          plane.points.length !== 3 ||
          plane.points.some((p) => !Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)))
      )
        throw new Error('案例咬合平面標記無效');
      next.savePlane(plane, plane.up);
    }
    for (const key of ['initial', 'evaluation', 'final']) {
      const value = data[key];
      if (value == null) continue;
      next[key] = {
        direction: vector(value.direction),
        up: vector(value.up),
        source: String(value.source || 'case-restored').slice(0, 80),
      };
      if (key !== 'initial') {
        if (typeof value.ready !== 'boolean') throw new Error('案例分析狀態無效');
        next[key].ready = value.ready;
      }
    }
    if ((next.final || next.evaluation?.ready) && !next.initial) throw new Error('案例缺少初始方向');
    if (next.final && !next.final.ready) throw new Error('案例最終方向尚未完成分析');
    if (data.locked !== undefined && typeof data.locked !== 'boolean') throw new Error('案例鎖定狀態無效');
    next.locked = data.locked === true;
    if (next.locked && !next.hasAnalyzedFinalDirection()) throw new Error('案例鎖定方向與目前分析不一致');
    this.reset();
    for (const key of ['occlusalPlane', 'initial', 'evaluation', 'final', 'locked']) this[key] = next[key];
  }
  hasAnalyzedFinalDirection() {
    return !!(
      this.final &&
      this.evaluation?.ready &&
      !this.pending &&
      this.final.direction.every((v, i) => Math.abs(v - this.evaluation.direction[i]) < 1e-9)
    );
  }
  confirmEvaluation() {
    if (!this.evaluation?.ready || this.pending) throw new Error('請先完成目前評估方向的分析');
    this.final = snapshot(this.evaluation);
    this.surveys.final = this.surveys.evaluation?.slice() ?? null;
    this.locked = true;
    return snapshot(this.final);
  }
  unlockDirection() {
    this.locked = false;
  }
  exportDirection() {
    if (!this.locked || !this.hasAnalyzedFinalDirection()) throw new Error('請先完成分析並鎖定目前置入方向');
    return this.final.direction.slice();
  }
}
