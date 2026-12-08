import * as THREE from '../../vendor/three.module.js';
import { simulatePreparation, binarySTL } from '../prep.js';
import { meshVolume } from '../shell.js';
import { numberSetting } from '../settings-schema.js';
import { exportBaseName } from '../case/exports.js';
import { saveFile } from '../ui/download.js';
import { disposeGroup } from '../viewer/dispose.js';

const $ = (id) => document.getElementById(id);
// The window of a cut sized by hand: margins as drawn on screen (see prep-flow.js), and how
// far beyond the deepest cut plus the shell's own thickness the shell is removed.
const WINDOW_MARGIN_Z_MM = 0.5,
  WINDOW_MARGIN_S_MM = 0.8,
  WINDOW_DEPTH_MARGIN_MM = 2;
const createWorker = () => new Worker(new URL('../shell-worker.js', import.meta.url), { type: 'module' });

// The preparation guide: a printable shell over the marked cover regions, seated along the
// insertion direction. It is made in two stages, so that the guiding-plane cuts can be sized
// against it:
//   blank  the whole shell, uncut, for the evaluated direction. The direction need not be
//          locked yet: the cutting planes' height and width are adjusted with it on screen.
//   cut    the shell cut by the guiding-plane cutting planes, within their limits. Cutting
//          locks the direction, and the cut shell is what is exported.
// Both are built from the unprepared mesh, because the guide goes on the teeth before they
// are ground. A change of direction or cover regions discards both; a change of the cuts, or
// unlocking, discards the cut shell and shows the blank again.
// `app` is the shared context built in app.js.
export class ShellFlow {
  constructor(app) {
    this.app = app;
    this.worker = null;
    this.stage = null; // which stage the worker is building: 'blank' or 'cut'
    // Each: { positions, triangles, cellMm, sizeMm, volumeMm3, settings, signature }
    this.blank = null;
    this.cut = null;
    this.group = new THREE.Group();
    app.viewer.scene.add(this.group);
  }

  get building() {
    return !!this.worker;
  }

  // The shell on screen and for export: the cut one once it exists.
  get result() {
    return this.cut ?? this.blank;
  }

  #cover() {
    return (this.app.planner?.regions ?? []).filter((r) => r.kind === 'cover' && r.faces.size && r.saved);
  }

  #guides() {
    return (this.app.planner?.regions ?? []).filter((r) => r.kind === 'guide' && r.cut && r.faces.size);
  }

  #settings() {
    return {
      thicknessMm: numberSetting('shellThickness', $('shell-thickness').value),
      gapMm: numberSetting('shellGap', $('shell-gap').value),
      cellMm: Number($('shell-cell').value),
    };
  }

  // The direction a shell would be built for: the evaluated one, which is also the locked one
  // while the lock holds.
  #direction() {
    const { state, session } = this.app;
    return session.evaluation?.ready && state.direction ? state.direction : null;
  }

  #facesKey(regions, withCut) {
    return regions.map((r) => {
      let sum = 0;
      for (const f of r.faces) sum = (sum + f) % 2147483647;
      return [r.id, r.kind, r.faces.size, sum, withCut ? (r.cut ?? null) : null];
    });
  }

  // What each stage was built from; a different value means it no longer matches the case.
  // The direction counts while it is being analysed again too (after a cutting plane moved),
  // so that a shell is not dropped for an analysis that leaves the direction as it was.
  #blankSignature() {
    return JSON.stringify([this.app.state.direction ?? null, this.#facesKey(this.#cover(), false)]);
  }

  #cutSignature() {
    return JSON.stringify([
      this.app.session.locked,
      this.app.state.direction ?? null,
      this.#facesKey([...this.#cover(), ...this.#guides()], true),
    ]);
  }

  // Why the uncut shell cannot be built now, or '' when it can.
  blockReason() {
    const { session, state } = this.app;
    if (!state.mesh) return '請先載入模型。';
    if (!this.#cover().length)
      return session.locked
        ? '尚未畫出導板覆蓋範圍。請解除鎖定，在上方新增並儲存覆蓋範圍。'
        : '請先在上方新增覆蓋範圍，畫出導板要蓋住的牙面並儲存。';
    if (!this.#direction()) return '請先在步驟 4 完成方向分析；導板依評估的方向產生。';
    return '';
  }

  // Why the shell cannot be cut now, or '' when it can.
  cutBlockReason() {
    const reason = this.blockReason();
    if (reason) return reason;
    if (!this.blank) return '請先產生導板（未切割），對照它調整切割面，再切割。';
    if (!this.#guides().length) return '沒有修磨平面可以切割。請在步驟 5 替導引面拉線定平面；不需要切割時，可直接匯出未切割的導板。';
    return '';
  }

  // The case changed: drop what no longer matches it.
  sync() {
    if (this.blank && this.blank.signature !== this.#blankSignature()) {
      this.discard();
      return;
    }
    if (this.cut && this.cut.signature !== this.#cutSignature()) {
      if (this.stage === 'cut') this.cancel();
      this.cut = null;
      this.#show();
    }
    this.render();
  }

  discard() {
    this.cancel();
    this.blank = null;
    this.cut = null;
    disposeGroup(this.group);
    this.render();
  }

  cancel() {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    this.stage = null;
    this.render();
  }

  // Build one stage: 'blank' (uncut) or 'cut'.
  build(stage = 'blank') {
    const { state, session, toast, status } = this.app;
    const reason = stage === 'cut' ? this.cutBlockReason() : this.blockReason();
    if (reason) {
      toast(reason);
      return;
    }
    this.cancel();
    const cutting = stage === 'cut';
    // Cutting fixes the direction the guide is made for.
    if (cutting && !session.locked) {
      try {
        session.confirmEvaluation();
      } catch (e) {
        toast(e.message);
        return;
      }
      this.app.planner.setMode('navigate');
      this.app.updateControls();
      this.app.autosave.schedule();
    }
    const direction = cutting ? session.exportDirection() : this.#direction().slice(),
      base = state.basePositions,
      guides = cutting ? this.#guides() : [],
      // The cutting planes for the direction, on the unprepared mesh.
      { cuts } = simulatePreparation(base, guides, direction),
      settings = this.#settings(),
      signature = cutting ? this.#cutSignature() : this.#blankSignature(),
      done = cutting ? '導板已切割' : '導板已產生（未切割）';
    const coverFaces = new Set();
    for (const region of this.#cover()) for (const f of region.faces) coverFaces.add(f);
    const worker = (this.worker = createWorker());
    this.stage = stage;
    const fail = (message) => {
      if (worker !== this.worker) return;
      this.cancel();
      toast(message || (cutting ? '導板切割失敗' : '導板產生失敗'));
      status(cutting ? '導板未切割' : '導板未產生');
    };
    worker.onerror = (e) => fail(e.message);
    worker.onmessage = ({ data }) => {
      if (worker !== this.worker) return;
      if (data.type === 'progress') {
        $('shell-progress').value = data.progress;
        $('shell-message').textContent = cutting ? '切割導板…' : data.message;
      } else if (data.type === 'error') fail(data.message);
      else if (data.type === 'result') {
        worker.terminate();
        this.worker = null;
        this.stage = null;
        const result = { ...data.result, volumeMm3: meshVolume(data.result.positions), settings, signature };
        if (cutting) this.cut = result;
        else {
          this.blank = result;
          this.cut = null;
        }
        this.#show();
        this.render();
        // The cutting planes get their handles once there is a shell to size them against.
        this.app.flows.prep?.draw();
        status(cutting ? `${done}，可匯出 STL。` : `${done}。`);
        toast(
          cutting
            ? '導板已切割，置入方向已鎖定。請旋轉檢查切面，再匯出導板與模擬修磨後的模型。'
            : this.#guides().length
              ? '導板已產生。拖曳青色平面四邊的白色圓點，對照導板調整修磨的高度與寬度。'
              : '導板已產生。請旋轉檢查覆蓋範圍。',
        );
      }
    };
    const positions = base.slice();
    worker.postMessage(
      {
        positions,
        direction,
        coverFaces: [...coverFaces],
        cuts: guides.map((r) => ({ faces: [...r.faces], planes: this.#windowed(r, cuts.get(r.id), direction, settings) })),
        options: settings,
      },
      [positions.buffer],
    );
    // The progress bar sits under the button that started the work.
    $(cutting ? 'shell-cut' : 'shell-build').after($('shell-working'));
    $('shell-progress').value = 0;
    $('shell-message').textContent = cutting ? '準備切割導板…' : '準備產生導板…';
    this.render();
    status(cutting ? '正在切割導板…' : '正在產生導板…');
  }

  // The cutting planes of a guiding plane, for the shell. A cut sized by hand carries its
  // window: the rectangle shown on screen (the limits, and the marked region's extent where
  // a side has none), and how far out from the plane the shell is removed.
  #windowed(region, cut, direction, settings) {
    const planes = cut?.planes ?? [];
    if (!region.cut.limits || !planes.length) return planes;
    const d = planes[0].dir,
      base = this.app.state.basePositions;
    let low = Infinity,
      high = -Infinity;
    for (const f of region.faces)
      for (let v = 0; v < 3; v++) {
        const i = f * 9 + v * 3,
          z = base[i] * d[0] + base[i + 1] * d[1] + base[i + 2] * d[2];
        low = Math.min(low, z);
        high = Math.max(high, z);
      }
    const total = planes.reduce((sum, plane) => sum + plane.lengthMm, 0);
    const depth = Math.max(0, cut.maxCutMm ?? 0) + settings.thicknessMm + settings.gapMm + WINDOW_DEPTH_MARGIN_MM;
    return planes.map((plane) => ({
      ...plane,
      window: {
        t0: Number.isFinite(plane.t0) ? plane.t0 : -WINDOW_MARGIN_S_MM - plane.before,
        t1: Number.isFinite(plane.t1) ? plane.t1 : total + WINDOW_MARGIN_S_MM - plane.before,
        z0: Number.isFinite(plane.z0) ? plane.z0 : low - WINDOW_MARGIN_Z_MM,
        z1: Number.isFinite(plane.z1) ? plane.z1 : high + WINDOW_MARGIN_Z_MM,
        depth,
      },
    }));
  }

  #show() {
    disposeGroup(this.group);
    const result = this.result;
    if (!result) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(result.positions, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color: 0xd23a3a,
        roughness: 0.55,
        metalness: 0.05,
        transparent: true,
        // The uncut shell is there to be looked through, at the cutting planes.
        opacity: this.cut ? 0.72 : 0.5,
        side: THREE.DoubleSide,
      }),
    );
    mesh.name = 'Preparation guide shell';
    mesh.renderOrder = 7;
    this.group.add(mesh);
    this.group.visible = $('show-shell').checked;
  }

  // Whether the shell on screen may be exported: the cut one, or the uncut one when there
  // is nothing to cut.
  #exportable() {
    if (this.building) return false;
    return !!this.cut || (!!this.blank && !this.#guides().length);
  }

  export() {
    const { state, toast } = this.app;
    if (!this.#exportable()) return;
    const result = this.result,
      { thicknessMm, gapMm } = result.settings;
    saveFile(
      binarySTL(
        result.positions,
        state.offset,
        `RPD Survey Lab | preparation guide | mm | thickness ${thicknessMm} gap ${gapMm}`,
      ),
      'model/stl',
      `${exportBaseName(state.name)}_guide-mm.stl`,
      toast,
      '已匯出導板 STL，單位為 mm，座標與原模型相同。',
    );
  }

  render() {
    const { session } = this.app,
      reason = this.blockReason(),
      cutReason = this.cutBlockReason(),
      busy = this.app.isBusy() || this.building,
      guides = this.#guides().length;
    $('shell-build').disabled = !!reason || busy;
    $('shell-build').textContent = this.blank ? '重新產生導板（未切割）' : '產生導板（未切割）';
    $('shell-readiness').textContent =
      this.building || this.blank ? '' : reason || `將覆蓋 ${this.#cover().length} 個標記範圍。`;
    $('shell-cut').disabled = !!cutReason || busy;
    $('shell-cut').textContent = this.cut ? '重新切割導板' : '切割導板';
    $('shell-cut-readiness').textContent = this.building
      ? ''
      : this.cut
        ? '導板已切割、方向已鎖定，可以匯出導板與模擬修磨後的模型。再調整切割面後需要重新切割。'
        : cutReason || `將以 ${guides} 個導引面的修磨平面切割，並鎖定置入方向。`;
    $('shell-adjust-hint').textContent = !guides
      ? '還沒有修磨平面。需要切割時，請先在步驟 5 替導引面拉線定平面。'
      : session.locked
        ? '拖曳青色平面四邊的白色圓點，調整修磨的高度與寬度。方向目前已鎖定，一開始拖曳就會自動解除鎖定；調好後再按「切割導板」。'
        : this.blank
          ? '拖曳青色平面四邊的白色圓點，調整修磨的高度與寬度；左右兩點管寬度，上下兩點管高度。轉動模型，從看得見平面正面的角度拖。放開後會自動重新分析，調好後按「切割導板」。'
          : '產生導板後，拖曳青色平面四邊的白色圓點，對照導板調整修磨的高度與寬度。';
    $('shell-working').hidden = !this.building;
    $('shell-export').disabled = !this.#exportable();
    $('shell-toggle').hidden = !this.result;
    const r = this.result;
    $('shell-summary').hidden = !r;
    if (r)
      $('shell-summary').textContent =
        `${this.cut ? '已切割' : '未切割'} · 厚度 ${r.settings.thicknessMm.toFixed(2)} mm · 間隙 ${r.settings.gapMm.toFixed(2)} mm · 格距 ${r.cellMm.toFixed(3)} mm · ${r.triangles.toLocaleString()} 個三角面 · 體積 ${Math.round(r.volumeMm3).toLocaleString()} mm³` +
        (r.cellMm > r.settings.cellMm + 1e-6 ? '（覆蓋範圍較大，格距已自動放寬）' : '');
    for (const id of ['shell-thickness', 'shell-gap', 'shell-cell']) $(id).disabled = this.building;
  }

  bind() {
    $('shell-build').onclick = () => this.build('blank');
    $('shell-cut').onclick = () => this.build('cut');
    $('shell-cancel').onclick = () => this.cancel();
    $('shell-export').onclick = () => this.export();
    // The export menu closes once something in it is chosen.
    $('export-menu').addEventListener('click', (e) => {
      if (e.target.closest('.export-items button')) $('export-menu').open = false;
    });
    $('show-shell').onchange = () => (this.group.visible = $('show-shell').checked);
  }
}
