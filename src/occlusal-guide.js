import * as THREE from '../vendor/three.module.js';
import { Events } from './events.js';
import { estimateOcclusalDirection, planeFromLandmarks, initialSearchStart } from './occlusal.js';
import { angleDegrees } from './optimization.js';
import { anteriorFromPoint, ARCHES } from './tilt.js';

const $ = (id) => document.getElementById(id);
export class OcclusalGuide {
  constructor(options) {
    Object.assign(this, options);
    this.proposal = null;
    this.points = [];
    this.picking = false;
    // Picking the anterior midline point, which lets tilts be named anterior, posterior and lateral.
    this.pickingAnterior = false;
    this.showSaved = false;
    this.group = new THREE.Group();
    this.scene.add(this.group);
    $('estimate-occlusal').onclick = () => {
      if (this.getBusy()) return;
      try {
        this.stopPicking();
        this.proposal = estimateOcclusalDirection(
          this.getMesh().geometry.getAttribute('position').array,
          this.getView(),
        );
        this.points = [];
        this.showSaved = false;
        this.draw();
        this.render();
      } catch (e) {
        this.events.emit(Events.TOAST, e.message);
      }
    };
    $('pick-occlusal').onclick = () => {
      this.proposal = null;
      this.points = [];
      this.showSaved = false;
      this.pickingAnterior = false;
      this.picking = true;
      this.onMode('landmark');
      this.draw();
      this.render();
    };
    $('cancel-occlusal').onclick = () => this.stopPicking();
    $('flip-occlusal').onclick = () => {
      if (this.proposal) {
        this.proposal.direction = this.proposal.direction.map((x) => -x);
        this.draw();
        this.render();
      }
    };
    $('preview-occlusal').onclick = () => {
      if (this.proposal) {
        this.stopPicking();
        this.onPreview(this.proposal.direction);
        this.events.emit(Events.TOAST, '請確認方向，再按「保存咬合平面」。');
      }
    };
    $('save-occlusal').onclick = () => {
      if (this.proposal) this.savePlane(this.proposal);
    };
    $('save-view-plane').onclick = () =>
      this.savePlane({ method: 'view-reference', direction: this.getView(), center: [0, 0, 0] });
    $('return-plane').onclick = () => {
      const plane = this.session.occlusalPlane;
      if (plane) {
        this.stopPicking();
        this.proposal = null;
        this.showSaved = true;
        this.draw();
        this.render();
        this.onPreview(plane.direction, plane.up);
      }
    };
    $('hide-occlusal').onclick = () => this.hideOverlay();
    $('pick-anterior').onclick = () => {
      if (this.pickingAnterior) {
        this.stopPicking();
        return;
      }
      if (this.getBusy() || !this.session.occlusalPlane) return;
      this.stopPicking();
      this.pickingAnterior = true;
      this.onMode('landmark');
      this.render();
    };
    $('arch-select').onchange = () => {
      const arch = $('arch-select').value;
      try {
        this.session.setArchFrame({ arch: ARCHES.includes(arch) ? arch : null });
        this.events.emit(Events.SESSION_CHANGED);
      } catch (e) {
        this.events.emit(Events.TOAST, e.message);
      }
      this.render();
    };
    this.render();
  }
  get initial() {
    return this.session.initial;
  }
  savePlane(plane) {
    if (this.getBusy()) return;
    // The arch frame belongs to the model, not to one version of the plane.
    const previous = this.session.occlusalPlane;
    this.session.savePlane({ ...plane, anterior: previous?.anterior, arch: previous?.arch }, this.getUp());
    this.stopPicking();
    this.proposal = null;
    this.points = [];
    this.showSaved = true;
    this.onPreview(this.session.occlusalPlane.direction, this.session.occlusalPlane.up);
    this.draw();
    this.render();
    this.events.emit(Events.SESSION_CHANGED);
    this.events.emit(
      Events.TOAST,
      this.initial
        ? '咬合平面已更新；基準、評估與最終方向各自保留。'
        : '咬合平面已保存，可建立零傾斜基準並分析。',
    );
  }
  dispose() {
    for (const child of [...this.group.children]) {
      child.traverse((c) => {
        c.geometry?.dispose();
        c.material?.dispose();
      });
      this.group.remove(child);
    }
  }
  reset() {
    this.proposal = null;
    this.points = [];
    this.showSaved = false;
    this.stopPicking();
    this.dispose();
    this.render();
  }
  hideOverlay() {
    this.stopPicking();
    this.proposal = null;
    this.points = [];
    this.showSaved = false;
    this.dispose();
    this.render();
  }
  // Stop picking and return the planner to navigation.
  stopPicking() {
    if (this.cancelPicking()) this.onMode('navigate');
    this.render();
  }
  // Stop picking without changing the planner mode (the planner is already leaving it).
  // Unfinished points are dropped; a proposal or the saved plane is kept.
  cancelPicking() {
    if (this.pickingAnterior) {
      this.pickingAnterior = false;
      this.render();
      return true;
    }
    if (!this.picking) return false;
    this.picking = false;
    if (!this.proposal) {
      this.points = [];
      this.draw();
    }
    this.render();
    return true;
  }
  pick(point) {
    if (this.pickingAnterior) {
      try {
        this.session.setArchFrame({ anterior: anteriorFromPoint(this.session.occlusalPlane, point) });
        this.stopPicking();
        this.events.emit(Events.SESSION_CHANGED);
        this.events.emit(Events.TOAST, '已標定前牙方向，傾斜將以前後傾與側傾顯示。');
      } catch (e) {
        this.events.emit(Events.TOAST, e.message);
      }
      return;
    }
    if (!this.picking) return;
    this.points.push(point.slice());
    if (this.points.length === 3) {
      try {
        this.proposal = planeFromLandmarks(this.points, this.getView());
        this.stopPicking();
      } catch (e) {
        this.points = [];
        this.events.emit(Events.TOAST, e.message);
      }
    }
    this.draw();
    this.render();
  }
  capture() {
    return initialSearchStart(this.initial);
  }
  restore(value) {
    // Validate optional saved metadata independently from the region data.
    if (value)
      try {
        this.session.restoreInitial(initialSearchStart(value));
      } catch {}
    this.render();
    this.events.emit(Events.SESSION_CHANGED);
  }
  render() {
    const busy = this.getBusy(),
      mesh = this.getMesh();
    for (const id of ['estimate-occlusal', 'pick-occlusal', 'save-view-plane'])
      $(id).disabled = busy || !mesh;
    for (const id of ['preview-occlusal', 'flip-occlusal', 'save-occlusal'])
      $(id).disabled = busy || !this.proposal;
    $('return-plane').disabled = busy || !this.session.occlusalPlane;
    const plane = this.session.occlusalPlane;
    $('occlusal-saved').textContent = plane
      ? '咬合平面已保存。'
      : '請調整視角後標定，或展開輔助工具選取三點。';
    $('pick-anterior').textContent = this.pickingAnterior
      ? '取消點選'
      : plane?.anterior
        ? '重新點選前牙中線位置'
        : '點選前牙中線位置';
    $('arch-select').value = plane?.arch ?? '';
    $('arch-frame-status').textContent = this.pickingAnterior
      ? '請在模型上點選前牙中線（切緣或牙嵴中央）。'
      : !plane
        ? '請先保存咬合平面。'
        : !plane.anterior
          ? '尚未標定前牙方向；傾斜只會顯示偏離零傾斜的總角度。'
          : plane.arch
            ? '已標定前牙方向與上下顎。'
            : '已標定前牙方向；指定上下顎後才能判定左右側傾。';
    $('cancel-occlusal').hidden = !this.picking;
    $('occlusal-proposal').hidden = !this.proposal && !this.picking && !this.showSaved;
    $('occlusal-hint').textContent = this.picking
      ? `選取咬合參考點 ${this.points.length}/3：左右後牙及前方各一點。這些點獨立於固位區域。`
      : this.proposal
        ? this.proposal.method === 'surface-pca'
          ? `${this.proposal.ambiguous ? '形狀主軸不明確。' : '已估計幾何薄軸。'}${this.proposal.sideAmbiguous ? '正反面不明確，請檢查或翻轉。' : '正反向依目前視角選擇，請確認牙冠側。'}底座與缺牙可能影響估計，尚未辨認牙尖。`
          : '已建立三點咬合參考平面。請預覽方向並確認牙冠側，必要時翻轉。'
        : '顯示已保存的咬合參考平面。';
    this.updateView();
  }
  updateView() {
    const initial = this.initial,
      view = this.getView();
    $('initial-state').textContent = initial
      ? '在零傾斜基準周圍的角度範圍內搜尋；套用候選或調整傾斜不會更換基準。'
      : '請先完成步驟 2 的零傾斜基準分析。';
    $('initial-axis').textContent = initial
      ? `基準置入向量：${initial.direction.map((x) => (-x).toFixed(3)).join(' / ')}`
      : '';
    $('initial-view-status').textContent = initial
      ? `目前視角與基準方向相差 ${angleDegrees(initial.direction, view).toFixed(2)}°`
      : '尚未建立零傾斜基準';
  }
  draw() {
    this.dispose();
    const mesh = this.getMesh();
    if (!mesh) return;
    const radius = mesh.geometry.boundingSphere.radius;
    for (const point of this.points) {
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(Math.max(0.2, radius * 0.012), 12, 8),
        new THREE.MeshBasicMaterial({ color: '#ae7632' }),
      );
      marker.position.fromArray(point);
      this.group.add(marker);
    }
    const plane = this.proposal || (this.showSaved ? this.session.occlusalPlane : null);
    if (!plane) return;
    const { direction, center } = plane,
      normal = new THREE.Vector3(...direction),
      origin = new THREE.Vector3(...center);
    const ring = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(
        Array.from(
          { length: 96 },
          (_, i) =>
            new THREE.Vector3(
              Math.cos((i * Math.PI) / 48) * radius * 0.72,
              Math.sin((i * Math.PI) / 48) * radius * 0.72,
              0,
            ),
        ),
      ),
      new THREE.LineDashedMaterial({
        color: 0xb68037,
        dashSize: radius * 0.035,
        gapSize: radius * 0.02,
        depthTest: true,
      }),
    );
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    ring.position.copy(origin);
    ring.computeLineDistances();
    this.group.add(ring);
    const arrow = new THREE.ArrowHelper(
      normal.clone().negate(),
      origin.clone().addScaledVector(normal, radius),
      radius * 0.7,
      0xb68037,
      radius * 0.12,
      radius * 0.07,
    );
    this.group.add(arrow);
  }
}
