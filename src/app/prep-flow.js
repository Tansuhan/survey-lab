import * as THREE from '../../vendor/three.module.js';
import {
  simulatePreparation,
  sectionOutline,
  pointOnCut,
  fractionOnCut,
  binarySTL,
  MAX_PLANE_POINTS,
  OFFSET_MIN_MM,
  OFFSET_MAX_MM,
  MIN_LIMIT_SPAN_MM,
  LIMIT_REACH_MM,
} from '../prep.js';
import { GUIDE_SUPPORT, GUIDE_REDUCTION_LIMIT_MM } from '../requirements.js';
import { exportBaseName } from '../case/exports.js';
import { saveFile } from '../ui/download.js';
import { disposeGroup } from '../viewer/dispose.js';
import { Events } from '../events.js';
import { viewerTask } from '../ui/page.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const PLANE_COLOR = 0x0e6b74;
// The handles on the edges of a cutting plane: how near a press must be, in pixels, and how
// much of its length the handle's axis must show on screen for a drag to be meaningful.
const HANDLE_REACH_PX = 14,
  HANDLE_MIN_FORESHORTENING = 0.3;
// A cutting plane with no limits is drawn this far past the marked region and the line.
const PLANE_MARGIN_Z_MM = 0.5,
  PLANE_MARGIN_S_MM = 0.8;
// Which limit bounds each one from the other side.
const OPPOSITE = { low: 'high', high: 'low', start: 'end', end: 'start' };
const SECTION_COLOR = 0xb97144;
// The section drawing: millimetres to pixels, and its size.
const SECTION_SCALE = 34,
  SECTION_W = 300,
  SECTION_H = 230,
  SECTION_X0 = SECTION_W * 0.62;

// Simulated guiding-plane preparation. The user draws a line on a guiding-plane region; the
// line and the evaluated direction give cutting planes (see prep.js); the model on screen
// and under analysis becomes the prepared model, so the checklist shows what the tooth would
// be like after grinding. The unprepared mesh stays in state.basePositions, and that is what
// case files, the mesh fingerprint and the direction search use.
// `app` is the shared context built in app.js.
export class PrepFlow {
  constructor(app) {
    this.app = app;
    this.cuts = new Map(); // region id → planes and what the cut does
    this.residuals = new Map(); // region id → undercut left in the region on the prepared model
    this.signature = '';
    this.picking = null; // { regionId, points } while a line is being drawn
    this.fraction = null; // where the section is taken along the line, 0–1; null = deepest cut
    // The prepared model changed in step 5 and has not been analysed since: the checklist and
    // the undercut under the planes wait for the 重新分析 button.
    this.stale = false;
    this.liveFrame = null;
    this.timer = null;
    this.showBefore = false; // show the model as it was before the simulated preparation
    this.before = null; // the mesh that shows it
    this.handles = []; // { regionId, key, point, axis } of the planes' edges, as drawn
    this.grab = null; // { regionId, key, x, y, value, ax, moved } while a handle is dragged
    this.handleState = ''; // what the drawn handles were drawn for
    this.group = new THREE.Group();
    app.viewer.scene.add(this.group);
  }

  get hasCuts() {
    return [...this.cuts.values()].some((c) => c.cutVertices > 0);
  }

  cutFor(regionId) {
    return this.cuts.get(regionId) ?? null;
  }

  // A new model: nothing is prepared.
  reset() {
    clearTimeout(this.timer);
    this.cuts.clear();
    this.residuals.clear();
    this.signature = '';
    this.picking = null;
    this.fraction = null;
    this.stale = false;
    this.showBefore = false;
    this.grab = null;
    this.handles = [];
    this.#dropBefore();
    disposeGroup(this.group);
    this.render();
  }

  #dropBefore() {
    if (!this.before) return;
    this.app.viewer.scene.remove(this.before);
    // The material belongs to the model.
    this.before.geometry.dispose();
    this.before = null;
  }

  // Show the model before or after the simulated preparation. Only what is drawn changes:
  // analysis, picking and export keep using the prepared model.
  setCompare(before) {
    this.showBefore = !!before && this.hasCuts;
    this.#syncCompare();
    this.render();
  }

  #syncCompare() {
    const { state, viewer } = this.app,
      model = state.mesh;
    if (!this.hasCuts) this.showBefore = false;
    if (this.before && (this.before.material !== model?.material || !this.showBefore)) this.#dropBefore();
    if (model) model.visible = !this.showBefore;
    if (!this.showBefore || !model || this.before) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(state.basePositions, 3));
    geometry.computeVertexNormals();
    this.before = new THREE.Mesh(geometry, model.material);
    // The colours are those of the latest analysis, whichever array holds them now.
    this.before.onBeforeRender = () => {
      const depths = model.geometry.getAttribute('undercutDepth');
      if (depths && geometry.getAttribute('undercutDepth') !== depths)
        geometry.setAttribute('undercutDepth', depths);
    };
    this.before.onBeforeRender();
    viewer.scene.add(this.before);
  }

  #regions() {
    return (this.app.planner?.regions ?? []).filter((r) => r.kind === 'guide' && r.cut && r.faces.size);
  }

  #signature(direction) {
    return JSON.stringify([
      direction,
      this.#regions().map((r) => {
        let sum = 0;
        for (const f of r.faces) sum = (sum + f) % 2147483647;
        return [r.id, r.faces.size, sum, r.cut];
      }),
    ]);
  }

  // Put the prepared model for `direction` on screen. Returns whether the mesh changed.
  apply(direction = this.app.state.direction) {
    const { state, planner } = this.app;
    if (!state.mesh || !state.basePositions) return false;
    const signature = direction ? this.#signature(direction) : '';
    if (signature === this.signature) return false;
    this.signature = signature;
    const regions = direction ? this.#regions() : [],
      { positions, cuts } = simulatePreparation(state.basePositions, regions, direction ?? [0, 0, 1]);
    this.cuts = cuts;
    for (const id of [...this.residuals.keys()]) if (!cuts.has(id)) this.residuals.delete(id);
    const geometry = state.mesh.geometry,
      attribute = geometry.getAttribute('position');
    attribute.array.set(positions);
    attribute.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    planner?.drawPatches();
    this.#syncCompare();
    this.draw();
    this.render();
    return true;
  }

  // Regions or cuts may have changed: update the prepared model and analyse it again.
  // In step 5 the planes are still being adjusted, so the analysis waits for the button;
  // anywhere else it follows by itself.
  sync() {
    // A handle is being dragged (step 6 has them too): analyse when it is let go.
    const adjusting = this.app.workflow?.current === 'guide-section' || !!this.grab;
    if (this.apply()) {
      if (adjusting) {
        this.stale = true;
        this.residuals.clear();
        this.render();
      } else this.#scheduleAnalysis();
    } else {
      if (this.stale && !adjusting) this.#scheduleAnalysis();
      this.draw();
      this.render();
    }
  }

  #scheduleAnalysis() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const { state, session, flows, isFrozen } = this.app;
      if (isFrozen() || !session.evaluation?.ready || !state.direction) return;
      this.stale = false;
      flows.analysis.run(state.direction, { source: 'prep', up: state.viewUp ?? undefined });
    }, 600);
  }

  // The checklist measured the prepared model: keep what is left under each plane.
  setResiduals(rows) {
    this.residuals.clear();
    // Measured before the planes last moved: not the prepared model on screen.
    if (this.stale) return;
    for (const row of rows)
      if (row.kind === 'guide') this.residuals.set(row.regionId, row.current.maxDepthMm);
    this.render();
  }

  #selected() {
    const region = this.app.planner?.selected();
    return region?.kind === 'guide' ? region : null;
  }

  #editable() {
    return !this.app.isFrozen() && !!this.app.session.evaluation?.ready && !!this.app.state.direction;
  }

  // Start or finish drawing the line of the selected guiding plane.
  togglePicking() {
    const { planner, toast } = this.app;
    if (this.picking) {
      this.stopPicking();
      return;
    }
    const region = this.#selected();
    if (!region || !this.#editable()) return;
    if (!region.faces.size) {
      toast('請先回步驟 3 畫出這個導引面的範圍');
      return;
    }
    this.app.viewDirection();
    this.picking = { regionId: region.id, points: [] };
    planner.setMode('landmark');
    this.draw();
    this.render();
  }

  // Leave picking and return the planner to navigation.
  stopPicking() {
    if (this.cancelPicking()) this.app.planner.setMode('navigate');
  }

  // Leave picking without changing the planner mode (the planner is already leaving it).
  cancelPicking() {
    if (!this.picking) return false;
    this.picking = null;
    this.draw();
    this.render();
    return true;
  }

  // A point picked on the model while drawing. The second point makes the first plane;
  // further points add stretches that follow the tooth round.
  pick(point) {
    const { planner, toast, events } = this.app;
    if (!this.picking) return;
    const region = planner.model.get(this.picking.regionId);
    if (!region) {
      this.stopPicking();
      return;
    }
    this.picking.points.push(point.slice());
    const points = this.picking.points;
    if (points.length >= 2) {
      try {
        // A new line starts with no limits: they are measured from the line.
        planner.model.setCut(region.id, { points, offsetMm: region.cut?.offsetMm ?? 0 });
        this.fraction = null;
        events.emit(Events.PLANNER_CHANGED);
      } catch (e) {
        points.pop();
        toast(e.message);
      }
    }
    if (points.length >= MAX_PLANE_POINTS) this.stopPicking();
    else {
      this.draw();
      this.render();
    }
  }

  // Move the plane in (positive) or out by a step.
  changeOffset(step) {
    const region = this.#selected();
    if (region?.cut) this.setOffset(region.cut.offsetMm + step);
  }

  // Put the plane at an offset. `live` is a slider on its way: the model and the section
  // follow at once, and the case is told when the slider is let go.
  setOffset(value, { live = false } = {}) {
    const region = this.#selected();
    if (!region?.cut || !this.#editable() || !Number.isFinite(value)) return;
    const offsetMm = Math.min(OFFSET_MAX_MM, Math.max(OFFSET_MIN_MM, Math.round(value * 100) / 100));
    if (offsetMm !== region.cut.offsetMm)
      this.app.planner.model.setCut(region.id, { ...region.cut, offsetMm });
    if (live) {
      // One update per frame is enough while the slider moves.
      this.liveFrame ??= requestAnimationFrame(() => {
        this.liveFrame = null;
        this.sync();
      });
      return;
    }
    this.app.events.emit(Events.PLANNER_CHANGED);
  }

  // Turn the selected plane about the line of sight, by `degrees` anticlockwise as seen on
  // screen: the drawn points go round their centre. Looking along the insertion direction
  // this swings the plane round the tooth; the plane stays parallel to the direction.
  rotate(degrees) {
    const region = this.#selected();
    if (!region?.cut || !this.#editable() || !Number.isFinite(degrees)) return;
    const { camera } = this.app.viewer,
      axis = camera.getWorldDirection(new THREE.Vector3()).negate(),
      points = region.cut.points.map((p) => new THREE.Vector3(...p)),
      centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length),
      angle = (degrees * Math.PI) / 180;
    this.app.planner.model.setCut(region.id, {
      ...region.cut,
      points: points.map((p) => p.sub(centre).applyAxisAngle(axis, angle).add(centre).toArray()),
    });
    this.fraction = null;
    this.app.events.emit(Events.PLANNER_CHANGED);
  }

  // Analyse the prepared model now, so that the checklist and the undercut left under the
  // planes are measured on it.
  analyse() {
    const { state, session, flows, isFrozen } = this.app;
    clearTimeout(this.timer);
    if (isFrozen() || state.busy || !session.evaluation?.ready || !state.direction) return;
    this.stale = false;
    flows.analysis.run(state.direction, { source: 'prep', up: state.viewUp ?? undefined });
  }

  removeCut() {
    const region = this.#selected();
    if (!region?.cut || !this.#editable()) return;
    this.stopPicking();
    this.app.planner.model.setCut(region.id, null);
    this.fraction = null;
    this.app.events.emit(Events.PLANNER_CHANGED);
  }

  // The extent of a region's cutting planes: how far they reach along the direction (low,
  // high: mm from the first point of the line) and along the line (start, end: mm from its
  // first point). The cut's own limits where it has them; otherwise the marked region's
  // height and the drawn line, with a margin.
  #frame(region, cut) {
    const { state } = this.app,
      d = new THREE.Vector3(...state.direction).normalize().toArray(),
      dotD = (p) => p[0] * d[0] + p[1] * d[1] + p[2] * d[2],
      zero = dotD(region.cut.points[0]),
      total = cut.planes.reduce((s, p) => s + p.lengthMm, 0),
      limits = region.cut.limits ?? {},
      base = state.basePositions;
    let low = Infinity,
      high = -Infinity;
    for (const f of region.faces)
      for (let v = 0; v < 3; v++) {
        const i = f * 9 + v * 3,
          z = base[i] * d[0] + base[i + 1] * d[1] + base[i + 2] * d[2];
        low = Math.min(low, z);
        high = Math.max(high, z);
      }
    return {
      d,
      zero,
      total,
      planes: cut.planes,
      low: limits.lowMm ?? low - PLANE_MARGIN_Z_MM - zero,
      high: limits.highMm ?? high + PLANE_MARGIN_Z_MM - zero,
      start: limits.startMm ?? -PLANE_MARGIN_S_MM,
      end: limits.endMm ?? total + PLANE_MARGIN_S_MM,
    };
  }

  // The point of a plane at `t` mm along it and `z` mm (frame height) along the direction.
  #planePoint(frame, plane, t, z) {
    const { d, zero } = frame,
      h = zero + z - (plane.point[0] * d[0] + plane.point[1] * d[1] + plane.point[2] * d[2]);
    return plane.point.map((x, k) => x + plane.along[k] * t + d[k] * h);
  }

  // The stretch of the line that holds distance `s` along it.
  #planeAt(frame, s) {
    return frame.planes.find((p) => s <= p.before + p.lengthMm) ?? frame.planes.at(-1);
  }

  // Where a point of the model is on screen, in client pixels.
  #screen(point) {
    const { camera, canvas } = this.app.viewer,
      v = new THREE.Vector3(...point).project(camera),
      rect = canvas.getBoundingClientRect();
    return [rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height];
  }

  // Handles are offered in step 6, on every guiding plane, where they are sized against the
  // uncut guide shell. Step 5 places and turns the planes; it does not size them.
  #limitsEditable() {
    const step = this.app.workflow?.current;
    if (this.picking) return false;
    return step === 'final-section' && (this.#editable() || this.#lockedButAdjustable());
  }

  // In step 6 a locked direction does not hide the handles: pressing one releases the lock,
  // so the planes can be sized against the guide shell without hunting for the unlock button.
  #lockedButAdjustable() {
    const { session, isBusy, state } = this.app;
    return session.locked && !isBusy() && !!session.evaluation?.ready && !!state.direction;
  }

  #handleStateNow() {
    return `${this.#limitsEditable()}|${this.app.workflow?.current}|${this.app.planner?.active}`;
  }

  // The handle a press at client (x, y) would take, with its axis on screen (pixels per mm).
  // A handle whose axis points at the viewer cannot be dragged from this view.
  #handleAt({ x, y }) {
    if (!this.#limitsEditable() || !this.group.visible) return null;
    const { camera, canvas } = this.app.viewer,
      pixelsPerMm = (canvas.getBoundingClientRect().height * camera.zoom) / (camera.top - camera.bottom);
    let best = null,
      reach = HANDLE_REACH_PX;
    for (const handle of this.handles) {
      const [sx, sy] = this.#screen(handle.point),
        [ex, ey] = this.#screen(handle.point.map((v, k) => v + handle.axis[k])),
        ax = [ex - sx, ey - sy],
        distance = Math.hypot(sx - x, sy - y);
      if (distance > reach || Math.hypot(...ax) < pixelsPerMm * HANDLE_MIN_FORESHORTENING) continue;
      reach = distance;
      best = { handle, ax };
    }
    return best;
  }

  canGrab(info) {
    return !!this.#handleAt(info);
  }

  // A press on a handle: follow it as a drag of that edge of the plane.
  grabStart({ x, y }) {
    const near = this.#handleAt({ x, y }),
      region = near && this.app.planner.model.get(near.handle.regionId),
      cut = region?.cut ? this.cuts.get(region.id) : null;
    if (!near || !cut?.planes.length) return false;
    if (this.app.session.locked) {
      this.app.session.unlockDirection();
      this.app.updateControls();
      this.app.autosave.schedule();
      this.app.status('已解除鎖定以調整切割面 · 調好後請重新切割導板');
      this.app.toast('已自動解除鎖定以調整切割面；調好後請重新切割導板。');
    }
    const { key } = near.handle;
    this.grab = { regionId: region.id, key, x, y, value: this.#frame(region, cut)[key], ax: near.ax, moved: false };
    return true;
  }

  grabMove({ x, y }) {
    const grab = this.grab,
      region = grab && this.app.planner.model.get(grab.regionId),
      cut = region?.cut ? this.cuts.get(region.id) : null;
    if (!grab || !cut?.planes.length || !this.#limitsEditable()) return;
    if (!grab.moved && Math.hypot(x - grab.x, y - grab.y) < 3) return;
    grab.moved = true;
    const { ax, key } = grab,
      moved = ((x - grab.x) * ax[0] + (y - grab.y) * ax[1]) / (ax[0] * ax[0] + ax[1] * ax[1]),
      other = this.#frame(region, cut)[OPPOSITE[key]],
      // An edge stops short of the opposite one.
      bounded =
        key === 'low' || key === 'start'
          ? Math.min(grab.value + moved, other - MIN_LIMIT_SPAN_MM)
          : Math.max(grab.value + moved, other + MIN_LIMIT_SPAN_MM),
      value = Math.round(Math.max(-LIMIT_REACH_MM, Math.min(LIMIT_REACH_MM, bounded)) * 100) / 100,
      limits = { lowMm: null, highMm: null, startMm: null, endMm: null, ...region.cut.limits };
    if (limits[`${key}Mm`] === value) return;
    limits[`${key}Mm`] = value;
    try {
      this.app.planner.model.setCut(region.id, { ...region.cut, limits });
    } catch {
      return;
    }
    // The model and the numbers follow at once; the case is told when the handle is let go.
    this.liveFrame ??= requestAnimationFrame(() => {
      this.liveFrame = null;
      this.sync();
    });
  }

  grabEnd() {
    const moved = this.grab?.moved;
    this.grab = null;
    if (this.liveFrame) {
      cancelAnimationFrame(this.liveFrame);
      this.liveFrame = null;
    }
    if (moved) this.app.events.emit(Events.PLANNER_CHANGED);
  }

  // Back to the full height of the marked region and the full width the plane reaches.
  // Every guiding plane that has limits loses them.
  resetLimits() {
    const limited = this.#limited();
    if (!limited.length || !this.#editable()) return;
    for (const region of limited) {
      const { limits, ...cut } = region.cut;
      this.app.planner.model.setCut(region.id, cut);
    }
    this.app.events.emit(Events.PLANNER_CHANGED);
  }

  #limited() {
    return (this.app.planner?.regions ?? []).filter((r) => r.kind === 'guide' && r.cut?.limits);
  }

  exportPrepared() {
    const { state, canExport, toast } = this.app;
    if (!canExport() || !this.hasCuts) return;
    const positions = state.mesh.geometry.getAttribute('position').array;
    saveFile(
      binarySTL(positions, state.offset, 'RPD Survey Lab | simulated guiding plane preparation | mm'),
      'model/stl',
      `${exportBaseName(state.name)}_prepared-mm.stl`,
      toast,
      '已匯出模擬修磨後的模型，單位為 mm。',
    );
  }

  // The cutting planes and the points of the line, in the scene.
  draw() {
    disposeGroup(this.group);
    this.handles = [];
    this.handleState = this.#handleStateNow();
    const { state, planner, viewer } = this.app,
      finalStep = this.app.workflow?.current === 'final-section';
    if (!state.mesh) return;
    const marker = Math.max(0.12, viewer.radius * 0.006),
      dot = (point, color) => {
        const mesh = new THREE.Mesh(
          new THREE.SphereGeometry(marker, 12, 8),
          new THREE.MeshBasicMaterial({ color, depthTest: false }),
        );
        mesh.position.fromArray(point);
        mesh.renderOrder = 8;
        this.group.add(mesh);
      };
    for (const point of this.picking?.points ?? []) dot(point, 0xb97144);
    if (!state.direction) return;
    const d = new THREE.Vector3(...state.direction).normalize();
    for (const region of this.#regions()) {
      const cut = this.cuts.get(region.id);
      if (!cut?.planes.length) continue;
      const active = region.id === planner.active;
      // The planes span the marked region's height and the drawn line, or the cut's limits.
      const frame = this.#frame(region, cut),
        last = cut.planes.length - 1;
      for (const [index, plane] of cut.planes.entries()) {
        // The first and last stretches run on past the ends of the line.
        const from = Math.max(frame.start, index === 0 ? -Infinity : plane.before) - plane.before,
          to = Math.min(frame.end, index === last ? Infinity : plane.before + plane.lengthMm) - plane.before;
        if (!(to > from)) continue;
        const corner = (t, z) => new THREE.Vector3(...this.#planePoint(frame, plane, t, z)),
          a = corner(from, frame.low),
          b = corner(to, frame.low),
          c = corner(to, frame.high),
          e = corner(from, frame.high);
        const geometry = new THREE.BufferGeometry().setFromPoints([a, b, c, a, c, e]);
        const quad = new THREE.Mesh(
          geometry,
          new THREE.MeshBasicMaterial({
            color: PLANE_COLOR,
            transparent: true,
            opacity: active ? 0.28 : 0.12,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        );
        quad.renderOrder = 3;
        this.group.add(quad);
        const edge = new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints([a, b, c, e]),
          new THREE.LineBasicMaterial({
            color: PLANE_COLOR,
            transparent: true,
            opacity: active || finalStep ? 0.9 : 0.4,
            // In step 6 the outline shows through the guide shell.
            depthTest: !finalStep,
          }),
        );
        edge.renderOrder = finalStep ? 8 : 4;
        this.group.add(edge);
      }
      if (active && !this.picking) for (const point of region.cut.points) dot(point, PLANE_COLOR);
      // Handles on the four edges: drag one to set where the cut stops.
      if ((active || finalStep) && !cut.error && this.#limitsEditable()) {
        const middleS = (frame.start + frame.end) / 2,
          middleZ = (frame.low + frame.high) / 2,
          add = (key, s, z, axis) => {
            const plane = this.#planeAt(frame, s),
              point = this.#planePoint(frame, plane, s - plane.before, z);
            this.handles.push({ regionId: region.id, key, point, axis: axis ?? plane.along });
            for (const [radius, color, order] of [
              [marker * 2.1, PLANE_COLOR, 9],
              [marker * 1.4, 0xffffff, 10],
            ]) {
              const mesh = new THREE.Mesh(
                new THREE.SphereGeometry(radius, 16, 10),
                // Transparent, so that it is drawn after (on top of) the guide shell.
                new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true }),
              );
              mesh.position.fromArray(point);
              mesh.renderOrder = order;
              this.group.add(mesh);
            }
          };
        add('low', middleS, frame.low, frame.d);
        add('high', middleS, frame.high, frame.d);
        add('start', frame.start, middleZ);
        add('end', frame.end, middleZ);
      }
      // Where the section drawing in the right panel is taken: the same window, in the model.
      const section =
        active && !this.picking && !cut.error && this.app.workflow?.current === 'guide-section'
          ? this.#section(cut)
          : null;
      if (section) {
        const centre = new THREE.Vector3(...section.at),
          n = new THREE.Vector3(...section.plane.normal),
          corner = (x, y) => centre.clone().addScaledVector(n, x).addScaledVector(d, y),
          left = -SECTION_X0 / SECTION_SCALE,
          right = (SECTION_W - SECTION_X0) / SECTION_SCALE,
          half = SECTION_H / 2 / SECTION_SCALE,
          corners = [corner(left, -half), corner(right, -half), corner(right, half), corner(left, half)],
          quad = (opacity, depthTest) => {
            const mesh = new THREE.Mesh(
              new THREE.BufferGeometry().setFromPoints([
                corners[0],
                corners[1],
                corners[2],
                corners[0],
                corners[2],
                corners[3],
              ]),
              new THREE.MeshBasicMaterial({
                color: SECTION_COLOR,
                transparent: true,
                opacity,
                side: THREE.DoubleSide,
                depthWrite: false,
                depthTest,
              }),
            );
            mesh.renderOrder = 5;
            this.group.add(mesh);
          };
        // Clearly outside the tooth, faintly through it.
        quad(0.3, true);
        quad(0.1, false);
        const edge = new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints(corners),
          new THREE.LineBasicMaterial({ color: SECTION_COLOR, depthTest: false }),
        );
        edge.renderOrder = 6;
        this.group.add(edge);
      }
    }
  }

  // Where the section is taken: `fraction` along the line, the plane stretch there, and the
  // point the drawing is centred on. By default it passes through the deepest cut.
  #section(cut) {
    const d = this.app.state.direction;
    if (!cut?.planes.length || !d) return null;
    const fraction =
        this.fraction ?? (cut.maxPoint ? fractionOnCut(cut.planes, cut.maxPlane, cut.maxPoint) : 0.5),
      { plane, point } = pointOnCut(cut.planes, fraction),
      // Centre on the height of the deepest cut, or of the line.
      origin = cut.maxPoint ?? point,
      height = origin.reduce((s, x, k) => s + (x - point[k]) * d[k], 0);
    return { fraction, plane, at: point.map((x, k) => x + d[k] * height) };
  }

  // The panel for the selected guiding plane: controls, numbers and the section drawing.
  // Step 5's list of guiding planes, its controls for the selected one, and the numbers and
  // section drawing in the right panel.
  render() {
    // Locking, a step change or a computation shows or hides the handles.
    if (this.handleState !== this.#handleStateNow()) this.draw();
    const region = this.#selected(),
      planner = this.app.planner,
      guides = (planner?.regions ?? []).filter((r) => r.kind === 'guide'),
      list = $('prep-list');
    list.replaceChildren();
    if (!guides.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = '還沒有導引面。請回步驟 3 新增「導引面」區域，把要修的牙面畫到牙齦緣並儲存。';
      list.appendChild(empty);
    }
    for (const guide of guides) {
      const item = document.createElement('button'),
        cut = guide.cut ? this.cuts.get(guide.id) : null,
        state = document.createElement('small');
      item.className = 'prep-item' + (guide.id === region?.id ? ' active' : '');
      item.style.setProperty('--region-color', guide.color);
      item.setAttribute('aria-pressed', String(guide.id === region?.id));
      item.disabled = this.app.isBusy();
      const id = document.createElement('strong'),
        name = document.createElement('span');
      id.textContent = `R${guide.id}`;
      name.textContent = guide.name;
      state.textContent = !guide.faces.size
        ? '尚未畫範圍'
        : !guide.cut
          ? '尚未拉線'
          : cut?.error
            ? '平面無法建立'
            : cut?.cutVertices
              ? `修磨 ${cut.maxCutMm.toFixed(2)} mm · 高 ${cut.heightMm.toFixed(1)} mm`
              : '平面沒有碰到牙面';
      state.className = guide.cut && cut?.cutVertices ? '' : 'todo';
      item.append(id, name, state);
      item.onclick = () => {
        planner.select(guide.id);
        // The line is drawn across the insertion direction, so look along it.
        this.app.viewDirection();
      };
      list.appendChild(item);
    }
    const limited = this.#limited();
    $('prep-limits-reset').disabled = !this.#editable() || !limited.length;
    $('prep-limits-value').textContent = limited.length
      ? `已手動設定高寬：${limited.map((r) => `R${r.id}`).join('、')}`
      : '高度與寬度：依標記範圍';
    $('prep-controls').hidden = !region;
    $('prep-section').hidden = !region;
    $('export-prepared').hidden = !this.hasCuts;
    $('export-prepared').disabled = !this.app.canExport() || !this.hasCuts;
    $('prep-compare').hidden = !this.hasCuts;
    document.querySelectorAll('[data-prep-view]').forEach((b) => {
      const on = (b.dataset.prepView === 'before') === this.showBefore;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    if (!region) {
      viewerTask('prep', '');
      return;
    }
    const editable = this.#editable(),
      cut = region.cut ? this.cuts.get(region.id) : null,
      picking = this.picking?.regionId === region.id;
    $('prep-target').textContent = `R${region.id} · ${region.name}`;
    $('prep-pick').disabled = !editable && !picking;
    $('prep-pick').textContent = picking ? '完成拉線' : region.cut ? '重新拉線' : '拉線定平面';
    $('prep-remove').disabled = !editable || !region.cut;
    document.querySelectorAll('[data-prep-rotate]').forEach((b) => (b.disabled = !editable || !region.cut));
    document.querySelectorAll('[data-prep-offset]').forEach((b) => (b.disabled = !editable || !region.cut));
    const offset = $('prep-offset-slider');
    offset.disabled = !editable || !region.cut;
    if (document.activeElement !== offset || !region.cut) offset.value = String(region.cut?.offsetMm ?? 0);
    $('prep-analyse').disabled = !this.stale || !editable || this.app.state.busy;
    $('prep-analyse-hint').textContent = this.stale
      ? '平面已變更：截面與修磨深度已更新；按「重新分析」後，右欄檢核表與平面以下剩餘倒凹才會更新。'
      : this.app.state.busy
        ? '正在分析修磨後的模型…'
        : '檢核表已是目前修磨平面的結果。';
    $('prep-offset-value').textContent = region.cut
      ? `${region.cut.offsetMm > 0 ? '內移 ' : region.cut.offsetMm < 0 ? '外移 ' : ''}${Math.abs(region.cut.offsetMm).toFixed(2)} mm`
      : '—';
    // One instruction at a time: what to press or click next.
    const points = this.picking?.points.length ?? 0,
      step = picking
        ? points === 0
          ? '① 在要修的牙面上點第一點：修磨面的一端。按住左鍵拖曳可以旋轉視角。'
          : points === 1
            ? '② 再點第二點：同一個面的另一端。兩點的連線就是修磨平面；看不到時先拖曳旋轉再點。'
            : `③ 平面已建立（青色）。要順著牙面繞過線角可以繼續點（最多 ${MAX_PLANE_POINTS} 點）；不需要就按「完成拉線」。`
        : this.app.state.busy
          ? '正在重新分析修磨後的模型，請稍候。'
          : !this.app.session.evaluation?.ready
            ? '請先在步驟 4 完成方向分析，才能拉線。'
            : this.app.session.locked
              ? '方向已鎖定，只能查看；要調整請先到步驟 6 解除鎖定。'
              : !region.faces.size
                ? '這個導引面還沒有畫範圍，請回步驟 3 畫出要修的牙面。'
                : !region.cut
                  ? '① 按「拉線定平面」，然後在要修的牙面上點兩點。畫面已轉到置入方向，從這個角度看，兩點的連線就是修磨平面的位置。'
                  : cut?.error
                    ? `${cut.error}`
                    : !cut?.cutVertices
                      ? '平面還沒碰到牙面。把「平面深度」滑桿往右拉（往牙齒內移），直到下方出現修磨深度。'
                      : '④ 拉「平面深度」滑桿移動平面（「外／內」按鈕每次 0.05 mm）。「平面旋轉」的按鈕以目前視角為軸轉動平面：從置入方向看，就是讓平面繞著牙面轉向。修磨的高度與寬度到步驟 6 對照導板再調。下方的截面圖、最大修磨深度、導引面高度與寬度會立即更新，數字變紅或黃表示不合適。調好後按「重新分析」更新右欄檢核表。';
    $('prep-hint').textContent = step;
    viewerTask(
      'prep',
      picking
        ? points === 0
          ? `R${region.id} 拉線：點第一點 · 拖曳可旋轉`
          : points === 1
            ? `R${region.id} 拉線：點第二點 · 拖曳可旋轉`
            : `R${region.id} 拉線：繼續點，或按「完成拉線」`
        : '',
    );
    const range = GUIDE_SUPPORT[region.support],
      residual = this.residuals.get(region.id),
      has = !!cut && !cut.error,
      set = (id, text, state = '') => {
        $(id).textContent = text;
        $(id).className = state;
      };
    set(
      'prep-max-cut',
      has ? `${cut.maxCutMm.toFixed(2)} mm` : '—',
      has && cut.maxCutMm > GUIDE_REDUCTION_LIMIT_MM ? 'fail' : '',
    );
    set(
      'prep-height',
      has && cut.cutVertices ? `${cut.heightMm.toFixed(1)} mm` : '—',
      has && cut.cutVertices && (cut.heightMm < range.minMm - 0.25 || cut.heightMm > range.maxMm + 0.5)
        ? 'warn'
        : '',
    );
    $('prep-height-range').textContent = `建議 ${range.minMm}–${range.maxMm} mm`;
    set('prep-width', has && cut.cutVertices ? `${cut.widthMm.toFixed(1)} mm` : '—');
    set(
      'prep-residual',
      has && this.stale
        ? '待重新分析'
        : has && residual !== undefined
          ? `${residual.toFixed(2)} mm`
          : has
            ? '分析中…'
            : '—',
    );
    const slider = $('prep-section-position');
    slider.disabled = !has;
    this.#drawSection(region, has ? cut : null);
  }

  // Section through the tooth at right angles to the cutting plane: the plane is the vertical
  // line, the insertion direction points down the page, and what is ground away is shaded.
  #drawSection(region, cut) {
    const svg = $('prep-section-view');
    svg.replaceChildren();
    const node = (tag, attrs, text) => {
      const el = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      if (text !== undefined) el.textContent = text;
      svg.appendChild(el);
      return el;
    };
    const W = SECTION_W,
      H = SECTION_H;
    if (!cut || !this.app.state.direction) {
      node('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'section-empty' }, '拉線後顯示截面');
      return;
    }
    const { state } = this.app,
      { fraction, plane, at } = this.#section(cut),
      d = state.direction,
      segments = sectionOutline(state.basePositions, region.faces, plane, d, at, 8),
      // The limits of the cut, as heights in this drawing; nothing is ground beyond them.
      dir = plane.dir ?? d,
      zAt = at[0] * dir[0] + at[1] * dir[1] + at[2] * dir[2],
      tAt = at.reduce((s, x, k) => s + (x - plane.start[k]) * plane.along[k], 0),
      inWidth = tAt >= (plane.t0 ?? -Infinity) && tAt <= (plane.t1 ?? Infinity),
      yLow = (plane.z0 ?? -Infinity) - zAt,
      yHigh = (plane.z1 ?? Infinity) - zAt,
      // The part of a segment between the height limits, if any.
      within = (s) => {
        const [lo, hi] = s.y1 <= s.y2 ? [s, { x1: s.x2, y1: s.y2 }] : [{ x1: s.x2, y1: s.y2 }, s],
          a = Math.max(lo.y1, yLow),
          b = Math.min(hi.y1, yHigh);
        if (!inWidth || a > b) return null;
        const xAt = (y) => (hi.y1 === lo.y1 ? lo.x1 : lo.x1 + ((hi.x1 - lo.x1) * (y - lo.y1)) / (hi.y1 - lo.y1));
        return { x1: xAt(a), y1: a, x2: hi.y1 === lo.y1 ? hi.x1 : xAt(b), y2: b };
      };
    $('prep-section-position').value = String(Math.round(fraction * 100));
    const scale = SECTION_SCALE,
      x0 = SECTION_X0,
      y0 = H * 0.5,
      X = (x) => x0 + x * scale,
      Y = (y) => y0 - y * scale;
    node('rect', { x: 0, y: 0, width: X(0), height: H, class: 'section-tooth-side' });
    for (const s of segments) {
      // What stands outside the plane within the marked region and the cut's limits is
      // ground away.
      const cutPart = s.marked ? within(s) : null;
      if (cutPart && (cutPart.x1 > 0 || cutPart.x2 > 0)) {
        const clip = (xa, ya, xb, yb) => (xa > 0 ? [xa, ya] : [0, ya + ((0 - xa) / (xb - xa)) * (yb - ya)]),
          [ax, ay] = clip(cutPart.x1, cutPart.y1, cutPart.x2, cutPart.y2),
          [bx, by] = clip(cutPart.x2, cutPart.y2, cutPart.x1, cutPart.y1);
        node('polygon', {
          points: `${X(0)},${Y(ay)} ${X(ax)},${Y(ay)} ${X(bx)},${Y(by)} ${X(0)},${Y(by)}`,
          class: 'section-removed',
        });
      }
      node('line', {
        x1: X(s.x1),
        y1: Y(s.y1),
        x2: X(s.x2),
        y2: Y(s.y2),
        class: s.marked ? 'section-marked' : 'section-outline',
      });
    }
    // The plane is drawn as far as it cuts.
    if (inWidth)
      node('line', {
        x1: X(0),
        y1: Math.max(8, Math.min(H - 26, Y(yHigh))),
        x2: X(0),
        y2: Math.min(H - 26, Math.max(8, Y(yLow))),
        class: 'section-plane',
      });
    else node('text', { x: W / 2, y: 34, 'text-anchor': 'middle', class: 'section-label' }, '此截面在修磨寬度之外');
    // 1 mm scale bar and the direction of insertion.
    node('line', { x1: 14, y1: H - 14, x2: 14 + scale, y2: H - 14, class: 'section-scale' });
    node('text', { x: 14 + scale / 2, y: H - 18, 'text-anchor': 'middle', class: 'section-label' }, '1 mm');
    node('text', { x: X(0) + 6, y: H - 32, class: 'section-label accent' }, '修磨平面');
    node('text', { x: W - 8, y: H - 10, 'text-anchor': 'end', class: 'section-label' }, '↓ 置入方向');
    node('text', { x: 10, y: 18, class: 'section-label removed' }, `最大修磨 ${cut.maxCutMm.toFixed(2)} mm`);
  }

  bind() {
    $('prep-pick').onclick = () => this.togglePicking();
    $('prep-remove').onclick = () => this.removeCut();
    $('prep-limits-reset').onclick = () => this.resetLimits();
    // The cutting planes, their handles and the line points can be hidden from the 3D view.
    $('show-cut-planes').onchange = () => (this.group.visible = $('show-cut-planes').checked);
    document
      .querySelectorAll('[data-prep-rotate]')
      .forEach((b) => (b.onclick = () => this.rotate(Number(b.dataset.prepRotate))));
    document
      .querySelectorAll('[data-prep-offset]')
      .forEach((b) => (b.onclick = () => this.changeOffset(Number(b.dataset.prepOffset))));
    $('prep-section-position').oninput = () => {
      this.fraction = Number($('prep-section-position').value) / 100;
      this.draw();
      this.render();
    };
    $('export-prepared').onclick = () => this.exportPrepared();
    const offset = $('prep-offset-slider');
    offset.min = String(OFFSET_MIN_MM);
    offset.max = String(OFFSET_MAX_MM);
    offset.oninput = () => this.setOffset(Number(offset.value), { live: true });
    offset.onchange = () => this.setOffset(Number(offset.value));
    $('prep-analyse').onclick = () => this.analyse();
    document
      .querySelectorAll('[data-prep-view]')
      .forEach((b) => (b.onclick = () => this.setCompare(b.dataset.prepView === 'before')));
  }
}
