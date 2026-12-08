import * as THREE from '../../vendor/three.module.js';
import { Events } from '../events.js';
import { surfaceTopology } from '../regions.js';
import { loopRoute, outlineRegion, vertexPoints, MAX_LOOP_POINTS } from '../surface-loop.js';
import { sampleRegion } from '../region-sampling.js';
import { KINDS, KIND_IDS, GUIDE_SUPPORT, CLEARANCE_LIMITS, isRequirement } from '../requirements.js';
import { GAUGES } from '../survey-display.js';
import { angleDegrees } from '../optimization.js';
import { initialSearchStart } from '../occlusal.js';
import { meshFingerprint } from '../case-file.js';
import { isValidSetting } from '../settings-schema.js';
import { saveFile } from '../ui/download.js';
import { viewerTask } from '../ui/page.js';
import { RegionSet, MAX_REGIONS, regionStatus, searchBlockReason, parseRegionFile } from './region-set.js';
import { RegionInput, MODES } from './region-input.js';
import { RegionLayers } from './region-layers.js';
import { SearchClient, SearchCancelled } from './search-client.js';
import { renderSearchResults } from './search-results.js';

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const MODE_HELP = {
  landmark: '⊕ 左鍵點選 · 左鍵拖曳旋轉',
  outline: '⊕ 左鍵點選邊界，點回起點完成 · 左鍵拖曳旋轉',
  navigate: '↔ 左鍵自由旋轉',
  paint: '✎ 左鍵塗選牙面',
  erase: '✎ 左鍵擦除標記',
};

// Steps 3–4 of the workflow: mark the regions the design depends on (clasp tips, guiding
// planes, clearance paths), then search for an insertion direction that suits them. This class wires the pieces to the page:
//   RegionSet     the regions themselves (data, undo)
//   RegionInput   pointer and keyboard gestures on the canvas
//   RegionLayers  patches and contact markers in the scene
//   SearchClient  the search worker; renderSearchResults draws its candidates
//
// options: session, scene, camera, canvas, events, getMesh, getBusy, getLocked, isRegionStep,
// canExport, getOffset, getBasePositions, onApply(candidate), onLandmarkPick(point), onLandmarkEnd().
// getBasePositions returns the mesh without simulated preparation: the search and the mesh
// fingerprint use it, so they do not depend on cuts drawn for one direction.
export class RegionPlanner {
  constructor(options) {
    Object.assign(this, options);
    this.model = new RegionSet();
    this.result = null;
    this.applied = null;
    // { regionId, anchors } while the outline of a range is being clicked.
    this.outline = null;
    // { regionId, anchors, index, loop, … } while a corner of a finished outline is dragged.
    this.grab = null;
    // Finished outlines (the arrays themselves) → their route on the surface, for drawing.
    this.loops = new WeakMap();
    this.layers = new RegionLayers(this.scene, this.camera);
    this.search = new SearchClient();
    const cursor = el('div', 'brush-cursor');
    cursor.hidden = true;
    this.canvas.parentElement.appendChild(cursor);
    this.input = new RegionInput({
      canvas: this.canvas,
      camera: this.camera,
      cursor,
      model: this.model,
      host: {
        getBusy: () => this.getBusy(),
        getMesh: () => this.getMesh(),
        getLocked: () => this.getLocked?.(),
        hasInitial: () => !!this.session.initial,
        isRegionStep: () => this.isRegionStep?.(),
        onEdit: (region) => {
          this.invalidate();
          this.drawPatches();
          $(`region-count-${region.id}`).textContent = regionStatus(region);
          this.updateBusy();
        },
        onEditEnd: () => this.updateBusy(),
        onLandmarkPick: (point, face) =>
          this.outline ? this.#outlinePick(point, face) : this.onLandmarkPick?.(point),
        // Outlines are grabbed here; anything else on the canvas (the handles of a cutting
        // plane) is offered to the page through onCanGrab / onGrab.
        canGrab: (info) => !!this.#nearOutline(info) || !!this.onCanGrab?.(info),
        onGrab: (info) => this.#grabStart(info) || !!this.onGrab?.(info),
        onModeChange: (mode) => this.onModeChange?.(mode),
        onLandmarkDown: (info) => !this.outline && !!this.onLandmarkDown?.(info),
        onLandmarkMove: (info) => (this.grab ? this.#grabMove(info) : this.onLandmarkMove?.(info)),
        onLandmarkUp: () => (this.grab ? this.#grabEnd() : this.onLandmarkUp?.()),
        onLandmarkEnd: () => {
          this.#outlineEnd();
          this.onLandmarkEnd?.();
        },
      },
    });
    this.input.attach();
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute(
      'aria-label',
      '3D 模型：左鍵旋轉，Shift 精細旋轉，右鍵或中鍵平移，滾輪縮放；Alt 加左鍵塗抹，Alt 加右鍵擦除目前區域',
    );
    this.#bindControls();
    this.render();
  }

  get regions() {
    return this.model.regions;
  }
  get active() {
    return this.model.active;
  }
  get mode() {
    return this.input.mode;
  }

  #bindControls() {
    $('add-region').onclick = () => this.addRegion();
    $('add-cover').onclick = () => this.addRegion('cover');
    for (const id of ['outline-region', 'outline-cover']) $(id).onclick = () => this.toggleOutline();
    $('save-cover-region').onclick = () => this.saveCurrentRegion();
    $('undo-region').onclick = () => {
      if (this.getBusy() || !this.model.undoLast()) return;
      this.invalidate();
      this.render();
      this.drawPatches();
    };
    $('clear-region').onclick = () => {
      if (this.getBusy() || !this.model.clearFaces(this.active)) return;
      this.invalidate();
      this.render();
      this.drawPatches();
    };
    document
      .querySelectorAll('[data-region-mode]')
      .forEach((b) => (b.onclick = () => this.setMode(b.dataset.regionMode)));
    $('optimize-regions').onclick = () => this.startSearch();
    $('cancel-optimization').onclick = () => this.cancelSearch();
    for (const id of ['search-cone', 'search-tolerance', 'search-quality'])
      $(id).onchange = () => this.invalidate();
    $('save-regions').onclick = () => this.save();
    $('load-regions').onclick = () => $('region-file').click();
    $('region-file').onchange = (e) => this.load(e.target.files[0]);
    $('save-current-region').onclick = () => this.saveCurrentRegion();
  }

  selected() {
    return this.model.selected();
  }

  reset() {
    this.input.reset();
    this.grab = null;
    this.loopSource = null;
    this.cancelSearch(false);
    this.model.clearAll();
    this.result = null;
    this.applied = null;
    this.setMode('navigate');
    this.layers.clear();
    this.render();
  }

  // Regions or search settings changed: any search result no longer applies.
  invalidate() {
    this.result = null;
    this.applied = null;
    this.layers.clearContacts();
    this.renderResults();
    this.events.emit(Events.PLANNER_CHANGED);
  }

  // Adds a region of the given kind and selects it. Requirement regions start as retention.
  addRegion(kind = null) {
    if (this.getBusy() || this.regions.length >= MAX_REGIONS) return;
    if (!this.session.initial) {
      this.events.emit(Events.TOAST, '請先完成步驟 2 的零傾斜基準分析');
      return;
    }
    const region = this.model.add();
    if (!region) return;
    if (kind) this.model.setSpec(region.id, { kind });
    this.invalidate();
    this.setMode('navigate');
    this.render();
  }

  saveCurrentRegion() {
    if (this.getBusy() || !this.session.initial) return;
    this.input.finishStroke();
    const region = this.selected();
    if (!region?.faces.size) {
      this.events.emit(Events.TOAST, '請先在模型上畫出這個區域的範圍');
      return;
    }
    this.model.markSaved(region.id);
    this.setMode('navigate');
    this.render();
    this.events.emit(Events.PLANNER_CHANGED);
    this.events.emit(Events.STATUS, `${this.model.label(region.id)} 已儲存 · 保留目前視角`);
    if (!isRequirement(region)) {
      this.events.emit(Events.TOAST, `${this.model.label(region.id)} 覆蓋範圍已儲存。`);
      return;
    }
    const next =
      this.searchBlockReason() ||
      `全部 ${this.regions.filter(isRequirement).length} 個區域已儲存，可至步驟 4 評估方向。`;
    this.events.emit(Events.TOAST, `R${region.id} 已儲存。${next}`);
  }

  setMode(mode) {
    if (!MODES.includes(mode)) return;
    if (['paint', 'erase'].includes(mode) && !this.selected()) {
      if (!this.regions.length) {
        this.addRegion();
        if (!this.selected()) return;
      } else this.model.active = this.regions[0].id;
    }
    this.input.setMode(mode);
    document.querySelectorAll('[data-region-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.regionMode === mode);
      b.setAttribute('aria-pressed', String(b.dataset.regionMode === mode));
    });
    document.querySelector('.viewer-help>span').textContent =
      MODE_HELP[mode === 'landmark' && this.outline ? 'outline' : mode];
  }

  // Each step works on its own kind of region: design requirements in step 3, guiding planes
  // in step 5, guide-cover ranges in step 6. Entering a step selects a region of that kind,
  // so painting there can never land in a region the step does not show.
  changeStep(section) {
    const fits = {
      'region-section': isRequirement,
      'guide-section': (r) => r.kind === 'guide',
      'final-section': (r) => r.kind === 'cover',
    }[section];
    // Choosing what to look at is allowed while the direction is locked.
    if (fits && !this.search.running) {
      const selected = this.selected();
      if (!selected || !fits(selected)) {
        const first = this.regions.find(fits);
        // Step 5 keeps the selection when there is no guiding plane; the others clear it.
        if (first || section !== 'guide-section') this.model.active = first?.id ?? null;
        this.render();
        this.drawPatches();
      }
    }
    this.input.changeStep();
    this.setMode('navigate');
  }

  searchBlockReason() {
    return searchBlockReason({
      locked: !!this.getLocked?.(),
      busy: this.getBusy(),
      hasInitial: !!this.session.initial,
      regions: this.regions,
    });
  }

  updateBusy() {
    const busy = this.getBusy(),
      selected = this.selected();
    document.querySelectorAll('[data-planner-control]').forEach((e) => (e.disabled = busy));
    $('add-region').disabled = busy || !this.session.initial || this.regions.length >= MAX_REGIONS;
    const reason = this.searchBlockReason();
    $('optimize-regions').disabled = !!reason;
    $('optimize-regions').title = reason || '在零傾斜基準周圍搜尋';
    $('search-readiness').textContent =
      reason || `全部 ${this.regions.filter(isRequirement).length} 個區域已儲存，可以開始搜尋。`;
    $('search-readiness').classList.toggle('search-ready', !reason);
    $('undo-region').disabled = busy || !this.model.undo.length;
    $('clear-region').disabled = busy || !selected?.faces.size;
    $('save-regions').disabled = !this.canExport?.() || !this.regions.length;
    $('load-regions').disabled = busy || !this.getMesh();
    const requirement = selected && isRequirement(selected) ? selected : null,
      cover = selected?.kind === 'cover' ? selected : null;
    $('save-current-region').disabled = busy || !this.session.initial || !requirement?.faces.size;
    $('save-current-region').textContent = requirement ? `儲存目前區域（R${this.active}）` : '儲存目前區域';
    $('add-cover').disabled = busy || !this.session.initial || this.regions.length >= MAX_REGIONS;
    const count = this.outline ? `完成圈選（${this.outline.anchors.length} 點）` : null;
    viewerTask(
      'outline',
      this.outline
        ? this.outline.anchors.length < 3
          ? `${this.model.label(this.outline.regionId)} 圈選：左鍵點選邊界（已選 ${this.outline.anchors.length} 點）· 拖曳可旋轉`
          : `${this.model.label(this.outline.regionId)} 圈選：繼續點，或點回起點完成`
        : '',
    );
    $('outline-region').disabled = busy || !requirement;
    $('outline-region').textContent = count ?? (requirement?.outline ? '重新圈選' : '圈選範圍');
    $('outline-cover').disabled = busy || !cover;
    $('outline-cover').textContent = count ?? (cover?.outline ? '重新圈選覆蓋範圍' : '圈選覆蓋範圍');
    $('save-cover-region').disabled = busy || !cover?.faces.size;
    $('save-cover-region').textContent = cover
      ? `儲存覆蓋範圍（${this.model.label(cover.id)}）`
      : '儲存覆蓋範圍';
    this.input.cursor.hidden = true;
    this.input.updateInputHint();
    this.events.emit(Events.PLANNER_REFRESHED);
  }

  // The region list: select, rename, delete and set the target undercut of each region.
  render() {
    // Design requirements are listed in step 3, guide-cover ranges in step 6.
    const list = $('region-list'),
      covers = $('cover-list'),
      requirements = this.regions.filter(isRequirement);
    list.replaceChildren();
    covers.replaceChildren();
    if (!requirements.length)
      list.appendChild(
        el('p', 'hint', '新增區域後，先選類型（固位端、導引面、通道／干擾），再在模型上塗選範圍。'),
      );
    for (const r of this.regions) (isRequirement(r) ? list : covers).appendChild(this.#regionRow(r));
    this.renderResults();
    this.updateBusy();
  }

  #regionRow(r) {
    const row = el('div', 'region-item' + (r.id === this.active ? ' active' : '')),
      head = el('div', 'region-row');
    row.style.setProperty('--region-color', r.color);
    const select = el('button', 'region-select', this.model.label(r.id));
    select.title = `選取 ${r.name}`;
    select.setAttribute('aria-pressed', String(r.id === this.active));
    select.dataset.plannerControl = '';
    select.onclick = () => this.select(r.id);
    const name = el('input');
    name.value = r.name;
    name.maxLength = 40;
    name.setAttribute('aria-label', `${this.model.label(r.id)} 名稱`);
    name.dataset.plannerControl = '';
    name.onchange = () => {
      this.model.rename(r.id, name.value);
      this.invalidate();
      this.setMode(this.mode);
      this.render();
    };
    const remove = el('button', 'region-remove', '×');
    remove.setAttribute('aria-label', `刪除區域 ${r.id}`);
    remove.dataset.plannerControl = '';
    remove.onclick = () => {
      this.model.remove(r.id);
      this.invalidate();
      if (!this.regions.length) this.setMode('navigate');
      this.render();
      this.drawPatches();
    };
    head.append(select, name, remove);
    // A labelled <select>; `apply` stores the chosen value.
    const choice = (label, options, value, apply) => {
      const field = el('select');
      field.setAttribute('aria-label', `區域 ${r.id} ${label}`);
      field.dataset.plannerControl = '';
      for (const [optionValue, text] of options) {
        const option = el('option', '', text);
        option.value = optionValue;
        field.appendChild(option);
      }
      field.value = value;
      field.onchange = () => {
        apply(field.value);
        this.invalidate();
        this.render();
      };
      return field;
    };
    const kind = choice(
      '類型',
      KIND_IDS.filter((id) => id !== 'cover').map((id) => [id, KINDS[id].label]),
      r.kind,
      (value) => this.model.setSpec(r.id, { kind: value }),
    );
    kind.classList.add('region-kind');
    const detail =
      r.kind === 'retention'
        ? choice(
            '目標倒凹',
            GAUGES.map((g) => [g.mm, `目標 ${g.mm.toFixed(2)} mm（${g.inch.toFixed(2)} inch）`]),
            r.targetMm,
            (value) => this.model.setTarget(r.id, Number(value)),
          )
        : r.kind === 'guide'
          ? choice(
              '導引面位置',
              Object.entries(GUIDE_SUPPORT).map(([id, s]) => [
                id,
                `${s.label} · 高 ${s.minMm}–${s.maxMm} mm`,
              ]),
              r.support,
              (value) => this.model.setSpec(r.id, { support: value }),
            )
          : r.kind === 'clearance'
            ? choice(
                '倒凹上限',
                CLEARANCE_LIMITS.map((limit) => [limit, `倒凹上限 ${limit.toFixed(2)} mm`]),
                r.limitMm,
                (value) => this.model.setSpec(r.id, { limitMm: Number(value) }),
              )
            : null;
    const fields = el('div', 'region-fields');
    // A guide-cover range has no kind to choose and no value to set.
    if (isRequirement(r)) fields.append(kind, ...(detail ? [detail] : []));
    const count = el('small', 'region-count', regionStatus(r));
    count.id = `region-count-${r.id}`;
    row.append(head, fields);
    if (r.id === this.active) row.appendChild(el('p', 'hint region-kind-hint', KINDS[r.kind].hint));
    row.appendChild(count);
    return row;
  }

  // Start outlining a range for the selected region, or finish the outline in progress.
  // Corners are clicked on the model and joined along the surface; clicking the first one
  // again, or this button, closes the outline. The region becomes what it encloses.
  toggleOutline() {
    if (this.outline) {
      this.#outlineFinish();
      return;
    }
    const region = this.selected();
    if (this.getBusy() || !region || !this.isRegionStep?.()) return;
    this.outline = { regionId: region.id, anchors: [], first: null };
    this.setMode('landmark');
    this.updateBusy();
  }

  #project(point) {
    const v = new THREE.Vector3(...point).project(this.camera),
      rect = this.canvas.getBoundingClientRect();
    return [((v.x + 1) / 2) * rect.width, ((1 - v.y) / 2) * rect.height];
  }

  // Face adjacency of the mesh without simulated preparation, which outlines are drawn on.
  #loopTopology() {
    const positions = this.getBasePositions?.();
    if (!positions) return null;
    if (this.loopSource !== positions) {
      this.loopSource = positions;
      this.loopTopo = surfaceTopology(positions);
    }
    return this.loopTopo;
  }

  // A route as points for drawing: { route, anchors, starts }.
  #loopPoints(route) {
    const p = vertexPoints(this.#loopTopology(), this.getBasePositions()),
      at = (v) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
    return { route: route.vertices.map(at), anchors: route.corners.map(at), starts: route.starts };
  }

  #route(anchors, closed) {
    const topology = this.#loopTopology();
    return topology ? loopRoute(topology, this.getBasePositions(), anchors, closed) : null;
  }

  // The outline a region was made from, as points for drawing; null when it has none.
  #regionLoop(region) {
    if (this.grab?.regionId === region.id) return this.grab.loop;
    if (!region.outline) return null;
    let loop = this.loops.get(region.outline);
    if (loop === undefined) {
      const route = this.#route(region.outline, true);
      loop = route ? this.#loopPoints(route) : null;
      this.loops.set(region.outline, loop);
    }
    return loop;
  }

  #markRadius() {
    return Math.max(0.12, (this.getMesh()?.geometry.boundingSphere.radius ?? 20) * 0.006);
  }

  #outlinePick(point, face) {
    const outline = this.outline,
      anchors = [...outline.anchors, { point: point.slice(), face }];
    // A click on the first corner closes the outline.
    if (outline.anchors.length >= 3) {
      const [x0, y0] = this.#project(outline.first),
        [x, y] = this.#project(point);
      if (Math.hypot(x - x0, y - y0) < 14) {
        this.#outlineFinish();
        return;
      }
    }
    if (anchors.length > MAX_LOOP_POINTS) {
      this.events.emit(Events.TOAST, `框線最多 ${MAX_LOOP_POINTS} 個點，請點回起點完成。`);
      return;
    }
    const route = this.#route(anchors, false);
    if (!route) {
      this.events.emit(Events.TOAST, '這一點和前一點不在相連的牙面上，請改點其他位置。');
      return;
    }
    outline.anchors = anchors;
    const loop = this.#loopPoints(route);
    outline.first = loop.anchors[0];
    this.layers.drawOutline(
      loop.route,
      loop.anchors,
      this.model.get(outline.regionId)?.color,
      this.#markRadius(),
    );
    this.updateBusy();
  }

  // Close the outline: the region becomes the faces it encloses, as one undoable edit.
  #outlineFinish() {
    const outline = this.outline,
      region = this.model.get(outline?.regionId),
      topology = this.#loopTopology();
    if (!outline) return;
    if (region && topology && outline.anchors.length >= 3) {
      const result = outlineRegion(topology, this.getBasePositions(), outline.anchors);
      if (!result) {
        // Stay in the outline so that more corners can be added.
        this.events.emit(Events.TOAST, '框線還沒有圍出範圍，請再多點幾個位置。');
        return;
      }
      this.model.setOutline(region.id, outline.anchors, result.faces);
      this.invalidate();
      this.events.emit(
        Events.STATUS,
        `${this.model.label(region.id)} 框線已完成 · ${outline.anchors.length} 個角點 · ${result.faces.length.toLocaleString()} 個三角面 · 可用左鍵拖曳框線修正`,
      );
    } else if (outline.anchors.length) this.events.emit(Events.TOAST, '圈選至少需要三個點；已取消。');
    this.setMode('navigate');
    this.render();
    this.drawPatches();
  }

  // Leaving landmark mode: drop an outline that was not closed.
  #outlineEnd() {
    if (!this.outline) return;
    this.outline = null;
    this.layers.drawOutline();
    this.updateBusy();
  }

  // What a press at (x, y) would grab on the selected region's outline, going by the screen
  // alone: a corner ({ insert: false, index }) or a place on the line ({ insert: true, index
  // into the route }). null when there is nothing near, or nothing may be changed.
  #nearOutline({ x, y }) {
    const region = this.selected();
    if (
      !region?.outline ||
      this.outline ||
      this.getBusy() ||
      this.getLocked?.() ||
      !this.session.initial ||
      this.isRegionStep?.() === false
    )
      return null;
    const loop = this.#regionLoop(region);
    if (!loop) return null;
    const rect = this.canvas.getBoundingClientRect(),
      nearest = (points, limit) => {
        let best = -1;
        points.forEach((p, i) => {
          const [sx, sy] = this.#project(p),
            d = Math.hypot(sx - (x - rect.left), sy - (y - rect.top));
          if (d < limit) {
            limit = d;
            best = i;
          }
        });
        return best;
      };
    let index = nearest(loop.anchors, 10);
    if (index >= 0) return { region, loop, rect, insert: false, index };
    index = nearest(loop.route, 8);
    if (index < 0 || region.outline.length >= MAX_LOOP_POINTS) return null;
    return { region, loop, rect, insert: true, index };
  }

  // A left press on the finished outline of the selected region grabs it: on a corner it
  // moves that corner, elsewhere on the line it adds a corner there and moves it.
  #grabStart({ x, y }) {
    const near = this.#nearOutline({ x, y });
    if (!near) return false;
    const { region, loop, rect, insert } = near;
    let { index } = near;
    const target = insert ? loop.route[index] : loop.anchors[index];
    if (insert) index = loop.starts.findLastIndex((start) => start <= index) + 1;
    // The line may be on the far side of the model: the surface under the pointer must be it.
    const hit = this.input.hit({ clientX: x, clientY: y }),
      mmPerPixel = (this.camera.top - this.camera.bottom) / this.camera.zoom / rect.height;
    if (!hit || hit.point.distanceTo(new THREE.Vector3(...target)) > 40 * mmPerPixel + 0.3) return false;
    const anchors = region.outline.map((a) => ({ point: a.point.slice(), face: a.face }));
    if (insert) anchors.splice(index, 0, { point: hit.point.toArray(), face: hit.faceIndex });
    this.grab = { regionId: region.id, anchors, index, loop, x, y, moved: false, frame: null };
    return true;
  }

  #grabUpdate() {
    const grab = this.grab,
      hit = this.input.hit({ clientX: grab.x, clientY: grab.y });
    if (!hit) return;
    const anchors = grab.anchors.slice();
    anchors[grab.index] = { point: hit.point.toArray(), face: hit.faceIndex };
    const route = this.#route(anchors, true);
    if (!route) return;
    grab.anchors = anchors;
    grab.loop = this.#loopPoints(route);
    this.drawPatches();
  }

  #grabMove({ x, y }) {
    const grab = this.grab;
    if (!grab.moved && Math.hypot(x - grab.x, y - grab.y) < 4) return;
    grab.moved = true;
    grab.x = x;
    grab.y = y;
    // Finding the surface under the pointer is slow on a large model: once per frame.
    grab.frame ??= requestAnimationFrame(() => {
      grab.frame = null;
      if (this.grab === grab) this.#grabUpdate();
    });
  }

  #grabEnd() {
    const grab = this.grab,
      region = this.model.get(grab?.regionId);
    if (!grab) return;
    if (grab.frame) cancelAnimationFrame(grab.frame);
    if (grab.moved && region) {
      this.#grabUpdate();
      const result = outlineRegion(this.#loopTopology(), this.getBasePositions(), grab.anchors);
      if (result) {
        this.model.setOutline(region.id, grab.anchors, result.faces);
        this.grab = null;
        this.invalidate();
        this.events.emit(
          Events.STATUS,
          `${this.model.label(region.id)} 框線已修正 · ${grab.anchors.length} 個角點 · ${result.faces.length.toLocaleString()} 個三角面`,
        );
      } else this.events.emit(Events.TOAST, '修正後的框線沒有圍出範圍；已還原。');
    }
    this.grab = null;
    this.render();
    this.drawPatches();
  }

  // Make a region the one that painting edits.
  select(id) {
    // Looking at another region is allowed while the direction is locked; only a running
    // computation holds it up.
    if (this.search.running || !this.model.get(id) || this.active === id) return;
    this.model.active = id;
    this.setMode('navigate');
    this.render();
    this.drawPatches();
    this.events.emit(Events.PLANNER_CHANGED);
  }

  drawPatches() {
    const loops = new Map();
    for (const region of this.regions) {
      const loop = this.#regionLoop(region);
      if (loop) loops.set(region.id, loop);
    }
    this.layers.drawPatches(
      this.regions,
      this.active,
      this.getMesh()?.geometry.getAttribute('position').array,
      loops,
      this.#markRadius(),
    );
  }

  startSearch() {
    const blocked = this.searchBlockReason();
    if (blocked) {
      this.events.emit(Events.TOAST, blocked);
      return;
    }
    let start;
    try {
      start = initialSearchStart(this.session.initial);
    } catch (e) {
      this.events.emit(Events.TOAST, e.message);
      return;
    }
    const coneDeg = Number($('search-cone').value),
      toleranceMm = Number($('search-tolerance').value);
    if (!isValidSetting('searchCone', coneDeg) || !isValidSetting('searchTolerance', toleranceMm)) {
      this.events.emit(Events.TOAST, '搜尋角度請填 1–60°；容許誤差請填 0.005–0.25 mm');
      return;
    }
    const positions = this.getBasePositions().slice();
    let regions;
    try {
      regions = this.regions.filter(isRequirement).map((r) => sampleRegion(positions, r));
    } catch (e) {
      this.events.emit(Events.TOAST, e.message || '區域取樣失敗，請重新標記牙面');
      return;
    }
    this.setMode('navigate');
    this.invalidate();
    const settings = {
      seed: start.direction,
      // Zero tilt is the saved occlusal plane; older cases may have another reference direction.
      zero: this.session.occlusalPlane?.direction ?? start.direction,
      coneDeg,
      toleranceMm,
      quality: $('search-quality').value,
    };
    const running = this.search.run({ positions, regions, settings }, { onProgress: showProgress });
    this.events.emit(Events.SEARCH_BUSY, true);
    $('optimization-progress').hidden = false;
    $('optimization-message').textContent = '準備搜尋…';
    $('optimization-bar').value = 0;
    running.then(
      (result) => {
        this.result = { ...result, searchStart: start };
        this.#searchEnded();
        this.renderResults();
        this.events.emit(Events.PLANNER_CHANGED);
        this.events.emit(Events.STATUS, '方向搜尋完成，可比較並套用候選。');
        $('optimization-results').scrollIntoView({ block: 'nearest' });
      },
      (e) => {
        // Whoever cancelled has already reset the controls.
        if (e instanceof SearchCancelled) return;
        this.#searchEnded();
        if (e.crashed) this.events.emit(Events.TOAST, e.message || '搜尋失敗');
        else {
          this.events.emit(Events.TOAST, e.message);
          this.events.emit(Events.STATUS, '搜尋未完成 · ' + e.message);
        }
      },
    );
  }

  #searchEnded() {
    this.events.emit(Events.SEARCH_BUSY, false);
    $('optimization-progress').hidden = true;
    this.updateBusy();
  }

  cancelSearch(announce = true) {
    if (!this.search.running) return;
    this.search.cancel();
    this.#searchEnded();
    if (announce) this.events.emit(Events.STATUS, '搜尋已取消 · 已標記區域保留');
  }

  // The evaluated direction moved away from the applied candidate: it is no longer applied.
  directionChanged(direction) {
    if (
      this.applied !== null &&
      this.result &&
      angleDegrees(direction, this.result.candidates[this.applied].direction) > 0.001
    ) {
      this.applied = null;
      this.layers.clearContacts();
      this.renderResults();
    }
  }

  renderResults() {
    renderSearchResults($('optimization-results'), {
      result: this.result,
      regions: this.regions,
      plane: this.session.occlusalPlane,
      applied: this.applied,
      busy: this.getBusy(),
      onApply: (index) => this.#apply(index),
    });
  }

  #apply(index) {
    if (this.getBusy()) return;
    const candidate = this.result.candidates[index];
    this.applied = index;
    this.setMode('navigate');
    this.layers.showContacts(candidate, this.regions, this.getMesh());
    this.onApply(candidate);
    this.renderResults();
    this.events.emit(Events.PLANNER_CHANGED);
  }

  scheduleContactVisibility() {
    this.layers.scheduleContactVisibility(() => this.getMesh());
  }

  fingerprint() {
    return meshFingerprint(this.getBasePositions());
  }

  restoreCase(data) {
    this.input.reset();
    this.model.replace(data.regions, data.active);
    this.result = data.search;
    this.applied = data.appliedCandidate;
    this.setMode('navigate');
    this.render();
    this.drawPatches();
    if (this.result && this.applied !== null)
      this.layers.showContacts(this.result.candidates[this.applied], this.regions, this.getMesh());
  }

  toJSON() {
    return {
      version: 1,
      meshFingerprint: this.getMesh() ? this.fingerprint() : null,
      coordinateSystem: 'centered-model-mm',
      originalCenterMm: this.getOffset(),
      initialAnalysis: this.session.initial,
      regions: this.model.toJSON(),
      search: this.result,
      appliedCandidate: this.applied,
    };
  }

  save() {
    if (!this.canExport?.()) return;
    saveFile(
      JSON.stringify(this.toJSON()),
      'application/json',
      'survey-regions.json',
      (message) => this.events.emit(Events.TOAST, message),
      '已儲存區域、目標與搜尋結果；可在同一 STL 與尺寸設定下讀回標記。',
    );
  }

  async load(file) {
    if (!file) return;
    const mesh = this.getMesh();
    try {
      if (file.size > 30 * 1024 * 1024) throw new Error('標記檔超過 30 MB');
      const data = JSON.parse(await file.text());
      if (mesh !== this.getMesh() || this.getBusy()) throw new Error('模型或工作狀態已改變，請重試');
      const regions = parseRegionFile(data, {
        fingerprint: this.fingerprint(),
        faceCount: mesh.geometry.getAttribute('position').count / 3,
      });
      this.model.replace(regions);
      this.invalidate();
      this.setMode('navigate');
      this.render();
      this.drawPatches();
      this.events.emit(
        Events.TOAST,
        this.session.initial
          ? '區域已讀回；基準方向保持不變，請重新搜尋。'
          : '區域已讀回。請先建立零傾斜基準，再開始搜尋。',
      );
    } catch (e) {
      this.events.emit(Events.TOAST, e.message || '無法讀取標記檔');
    } finally {
      $('region-file').value = '';
    }
  }
}

function showProgress(progress) {
  $('optimization-bar').value = progress;
  $('optimization-message').textContent = progress < 77 ? '搜尋方向…' : '確認候選的量測…';
}
