import * as THREE from '../../vendor/three.module.js';
import { simulatePreparation, binarySTL } from '../prep.js';
import { meshVolume } from '../shell.js';
import { numberSetting } from '../settings-schema.js';
import { exportBaseName } from '../case/exports.js';
import { saveFile } from '../ui/download.js';
import { disposeGroup } from '../viewer/dispose.js';

const $ = (id) => document.getElementById(id);
const createWorker = () => new Worker(new URL('../shell-worker.js', import.meta.url), { type: 'module' });

// The preparation guide: a printable shell over the marked cover regions, seated along the
// locked direction and cut by the guiding-plane cutting planes. It is built from the
// unprepared mesh, because it goes on the teeth before they are ground. Anything that
// changes the locked direction, the regions or the cuts discards it.
// `app` is the shared context built in app.js.
export class ShellFlow {
  constructor(app) {
    this.app = app;
    this.worker = null;
    this.result = null; // { positions, triangles, cellMm, sizeMm, volumeMm3, settings }
    this.signature = '';
    this.group = new THREE.Group();
    app.viewer.scene.add(this.group);
  }

  get building() {
    return !!this.worker;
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

  // What the shell was built from; a different value means it no longer matches the case.
  #signatureNow() {
    const { session } = this.app;
    return JSON.stringify([
      session.locked ? session.final?.direction : null,
      [...this.#cover(), ...this.#guides()].map((r) => {
        let sum = 0;
        for (const f of r.faces) sum = (sum + f) % 2147483647;
        return [r.id, r.kind, r.faces.size, sum, r.cut ?? null];
      }),
    ]);
  }

  // Why a guide cannot be built now, or '' when it can.
  blockReason() {
    const { session, state } = this.app;
    if (!state.mesh) return '請先載入模型。';
    if (!this.#cover().length)
      return session.locked
        ? '尚未畫出導板覆蓋範圍。請解除鎖定，在上方新增並儲存覆蓋範圍，再重新鎖定。'
        : '請先在上方新增覆蓋範圍，畫出導板要蓋住的牙面並儲存。';
    if (!session.locked) return '請先鎖定置入方向；導板依鎖定的方向產生。';
    return '';
  }

  // The case changed: drop a shell that no longer matches it.
  sync() {
    if (this.result && this.signature !== this.#signatureNow()) this.discard();
    else this.render();
  }

  discard() {
    this.cancel();
    this.result = null;
    this.signature = '';
    disposeGroup(this.group);
    this.render();
  }

  cancel() {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    this.render();
  }

  build() {
    const { state, session, toast, status } = this.app;
    const reason = this.blockReason();
    if (reason) {
      toast(reason);
      return;
    }
    this.cancel();
    const direction = session.exportDirection(),
      base = state.basePositions,
      guides = this.#guides(),
      // The cutting planes for the locked direction, on the unprepared mesh.
      { cuts } = simulatePreparation(base, guides, direction),
      settings = this.#settings(),
      signature = this.#signatureNow();
    const coverFaces = new Set();
    for (const region of this.#cover()) for (const f of region.faces) coverFaces.add(f);
    const worker = (this.worker = createWorker());
    const fail = (message) => {
      if (worker !== this.worker) return;
      this.cancel();
      toast(message || '導板產生失敗');
      status('導板未產生');
    };
    worker.onerror = (e) => fail(e.message);
    worker.onmessage = ({ data }) => {
      if (worker !== this.worker) return;
      if (data.type === 'progress') {
        $('shell-progress').value = data.progress;
        $('shell-message').textContent = data.message;
      } else if (data.type === 'error') fail(data.message);
      else if (data.type === 'result') {
        worker.terminate();
        this.worker = null;
        this.signature = signature;
        this.result = { ...data.result, volumeMm3: meshVolume(data.result.positions), settings };
        this.#show();
        this.render();
        status('導板已產生，可匯出 STL。');
        toast('導板已產生。請旋轉檢查切面與覆蓋範圍，再匯出。');
      }
    };
    const positions = base.slice();
    worker.postMessage(
      {
        positions,
        direction,
        coverFaces: [...coverFaces],
        cuts: guides.map((r) => ({ faces: [...r.faces], planes: cuts.get(r.id)?.planes ?? [] })),
        options: settings,
      },
      [positions.buffer],
    );
    $('shell-progress').value = 0;
    $('shell-message').textContent = '準備產生導板…';
    this.render();
    status('正在產生導板…');
  }

  #show() {
    disposeGroup(this.group);
    if (!this.result) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.result.positions, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color: 0x2f7fb8,
        roughness: 0.55,
        metalness: 0.05,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
      }),
    );
    mesh.name = 'Preparation guide shell';
    mesh.renderOrder = 7;
    this.group.add(mesh);
    this.group.visible = $('show-shell').checked;
  }

  export() {
    const { state, toast } = this.app;
    if (!this.result) return;
    const { thicknessMm, gapMm } = this.result.settings;
    saveFile(
      binarySTL(
        this.result.positions,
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
    const reason = this.blockReason(),
      busy = this.app.isBusy() || this.building;
    $('shell-build').disabled = !!reason || busy;
    $('shell-build').textContent = this.result ? '重新產生導板' : '產生導板';
    $('shell-readiness').textContent = this.building
      ? ''
      : reason ||
        (this.result
          ? ''
          : `將覆蓋 ${this.#cover().length} 個標記範圍，並以 ${this.#guides().length} 個導引面的修磨平面切割。`);
    $('shell-working').hidden = !this.building;
    $('shell-export').disabled = !this.result || this.building;
    $('shell-toggle').hidden = !this.result;
    const r = this.result;
    $('shell-summary').hidden = !r;
    if (r)
      $('shell-summary').textContent =
        `厚度 ${r.settings.thicknessMm.toFixed(2)} mm · 間隙 ${r.settings.gapMm.toFixed(2)} mm · 格距 ${r.cellMm.toFixed(3)} mm · ${r.triangles.toLocaleString()} 個三角面 · 體積 ${Math.round(r.volumeMm3).toLocaleString()} mm³` +
        (r.cellMm > r.settings.cellMm + 1e-6 ? '（覆蓋範圍較大，格距已自動放寬）' : '');
    for (const id of ['shell-thickness', 'shell-gap', 'shell-cell']) $(id).disabled = this.building;
  }

  bind() {
    $('shell-build').onclick = () => this.build();
    $('shell-cancel').onclick = () => this.cancel();
    $('shell-export').onclick = () => this.export();
    $('show-shell').onchange = () => (this.group.visible = $('show-shell').checked);
  }
}
