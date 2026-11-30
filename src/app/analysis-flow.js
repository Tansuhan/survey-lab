import * as THREE from '../../vendor/three.module.js';
import { createDirectionMarker } from '../direction-export.js';
import { MM_PER_INCH, bandDescription } from '../survey-display.js';
import { AnalysisCancelled } from '../analysis/analysis-client.js';
import { drawProfile } from '../viewer/probe-panel.js';
import { directionSummary, legendState } from '../ui/control-state.js';
import { isValidSetting } from '../settings-schema.js';
import { tiltAngles, tiltDirection, describeTilt, TILT_WARNING_DEG } from '../tilt.js';

const $ = (id) => document.getElementById(id);
const NO_ANALYSIS_NOTE = '顯示精度不等於量測準確度。STL 尺寸、取樣格距與網格品質會影響結果。';

// Steps 2, 4 and 5 of the workflow: analysing an insertion direction, showing its results
// (heat map, survey lines, statistics, point probe) and locking the final direction.
// `app` is the shared context built in app.js; see there for its fields.
export class AnalysisFlow {
  constructor(app) {
    this.app = app;
  }

  // Forget the analysis results; with keepDirection the evaluated direction stays.
  resetResults({ keepDirection = false } = {}) {
    const { state, analysis, layers } = this.app;
    analysis.cancel();
    state.busy = false;
    state.depths = null;
    state.stats = null;
    this.clearProbe();
    if (!keepDirection) {
      state.direction = null;
      state.marker = null;
      state.viewUp = null;
      layers.clearArrow();
    }
    $('analysis-overlay').hidden = true;
    $('max-depth').textContent = '—';
    $('undercut-ratio').textContent = '—';
    $('grid-size').textContent = '—';
    this.updateContourVisibility();
    $('result-status').textContent = keepDirection ? '目前評估方向尚未完成分析' : '設定方向後顯示量測結果';
    $('precision-note').textContent = NO_ANALYSIS_NOTE;
    $('pick-help').textContent = '分析後點選量測';
    layers.clearHeat();
    this.app.flows.checklist?.clear();
    this.app.updateControls();
    this.app.autosave.schedule();
  }

  clearProbe() {
    const { state, layers } = this.app;
    state.probe = null;
    state.probeId++;
    layers.clearProbe();
    $('probe-empty').hidden = false;
    $('probe-result').hidden = true;
  }

  // Start analysing `direction` (a withdrawal vector). `up` is the camera up to restore with it.
  run(
    direction,
    { initial = false, replaceInitial = false, source = 'manual', up = this.app.viewer.up() } = {},
  ) {
    const { state, session, analysis, isFrozen, toast, status } = this.app;
    if (!state.mesh || isFrozen()) return;
    let request;
    try {
      request = session.beginAnalysis(Array.from(direction), up, { initial, replaceInitial, source });
    } catch (e) {
      toast(e.message);
      return;
    }
    this.app.planner?.directionChanged(direction);
    this.resetResults({ keepDirection: true });
    // Simulated guiding-plane cuts follow the direction, so the prepared model is rebuilt for it.
    this.app.flows.prep?.apply(request.direction);
    state.direction = request.direction.slice();
    state.viewUp = request.up.slice();
    this.updateArrow();
    this.updateDirectionText();
    state.busy = true;
    this.app.updateControls();
    $('analysis-overlay').hidden = false;
    $('analysis-progress').value = 0;
    $('analysis-message').textContent = '準備分析…';
    $('result-status').textContent = '正在分析目前評估方向';
    status('正在分析倒凹量…');
    const positions = state.mesh.geometry.getAttribute('position').array.slice();
    const onProgress = (progress) => {
      $('analysis-progress').value = progress;
      $('analysis-message').textContent = '分析倒凹量…';
    };
    const onResult = (data) => {
      if (!session.completeAnalysis(request, { survey: data.survey })) return;
      state.depths = data.depths;
      state.stats = data.stats;
      state.busy = false;
      if (initial) {
        this.app.planner.invalidate();
        this.app.guide.hideOverlay();
      }
      this.app.layers.setDepths(state.depths);
      this.buildContours();
      this.app.updateControls();
      this.app.autosave.schedule();
      $('analysis-overlay').hidden = true;
      this.applyHeat();
      this.showStats(
        data.stats,
        source === 'initial-comparison'
          ? '基準方向分析結果'
          : source === 'final-review'
            ? '最終方向分析結果'
            : '目前評估方向已分析',
        '小於約一格的倒凹可能被省略。單點檢查使用實際點選高度，可能與色階有少量差異。',
      );
      this.updateDirectionText();
      this.app.flows.checklist?.refresh();
      status(
        initial
          ? '分析完成，零傾斜基準已建立。'
          : source === 'initial-comparison'
            ? '已回到基準方向。'
            : '分析完成，可檢查目前評估方向。',
      );
      toast('分析完成，可檢查倒凹分布與接觸位置。');
    };
    // A cancelled or superseded analysis needs no cleanup: whoever cancelled it already reset.
    const onError = (e) => {
      if (e instanceof AnalysisCancelled) return;
      session.cancelAnalysis();
      this.resetResults({ keepDirection: true });
      if (e.crashed) {
        status('分析執行失敗');
        toast(e.message || '無法執行分析，請降低精細度後重試');
      } else {
        status('分析失敗 · ' + e.message);
        toast(e.message);
      }
    };
    analysis
      .analyze(
        { positions, direction: state.direction, resolution: Number($('quality').value) },
        { onProgress },
      )
      .then(onResult, onError);
  }

  // Analyse the direction the camera looks back along.
  analyzeView(initial = false) {
    if (this.app.isFrozen()) return;
    this.app.planner?.setMode('navigate');
    this.run(this.app.viewer.viewDirection(), { initial, source: initial ? 'initial-analysis' : 'manual' });
  }

  compareInitial() {
    const { session, viewer, isFrozen } = this.app;
    if (!session.initial || isFrozen()) return;
    this.app.planner.setMode('navigate');
    viewer.setView(session.initial.direction, session.initial.up, false);
    this.run(session.initial.direction, { source: 'initial-comparison', up: session.initial.up });
  }

  cancel() {
    const { session, status } = this.app;
    if (session.locked) return;
    session.cancelAnalysis();
    this.resetResults({ keepDirection: true });
    status('分析已取消 · 基準方向與已鎖定方向保留');
  }

  toggleLock() {
    const { state, session, isBusy, toast, status } = this.app;
    if (isBusy() || !state.stats) return;
    try {
      if (session.locked) {
        session.unlockDirection();
        this.app.updateControls();
        this.app.autosave.schedule();
        status('已解除鎖定 · 可繼續調整方向');
        toast('已解除鎖定；重新鎖定後才能匯出。');
      } else {
        session.confirmEvaluation();
        this.app.planner.setMode('navigate');
        this.app.updateControls();
        this.app.autosave.schedule();
        status('置入方向已鎖定 · 可以匯出');
        toast('已鎖定目前置入方向。');
      }
    } catch (e) {
      toast(e.message);
    }
  }

  // Analyse zero tilt, the direction at right angles to the saved occlusal plane, and keep it
  // as the reference. If the reference is something else (an older case, or the plane was
  // saved again), zero tilt replaces it.
  analyzeZero() {
    const { session, viewer, isFrozen } = this.app;
    const plane = session.occlusalPlane;
    if (isFrozen()) return;
    if (!plane || session.initialIsZeroTilt()) {
      this.compareInitial();
      return;
    }
    this.app.planner.setMode('navigate');
    viewer.setView(plane.direction, plane.up, false);
    this.run(plane.direction, {
      initial: true,
      replaceInitial: !!session.initial,
      source: session.initial ? 'promoted-initial' : 'initial-analysis',
      up: plane.up,
    });
  }

  // Change the anterior or lateral tilt of the evaluated direction by `step` degrees and analyse it.
  adjustTilt(axis, step) {
    const { session, viewer, isFrozen, toast } = this.app;
    if (isFrozen() || !session.evaluation?.ready) return;
    const plane = session.occlusalPlane,
      tilt = tiltAngles(session.evaluation.direction, plane);
    if (!tilt || tilt.anteriorDeg === null) {
      toast('請先在步驟 2 標定前牙中線位置');
      return;
    }
    const anterior = tilt.anteriorDeg + (axis === 'anterior' ? step : 0),
      lateral = tilt.lateralDeg + (axis === 'lateral' ? step : 0);
    if (Math.abs(anterior) > 45 || Math.abs(lateral) > 45) {
      toast('傾斜角度請保持在 45° 以內');
      return;
    }
    const direction = tiltDirection(plane, anterior, lateral);
    this.app.clearPreset();
    this.app.planner.setMode('navigate');
    viewer.setView(direction, session.evaluation.up, false);
    this.run(direction, { source: 'tilt', up: viewer.up() });
  }

  // The tilt of the evaluated direction, wherever it is shown.
  updateTilt() {
    const { state, session } = this.app;
    const plane = session.occlusalPlane,
      tilt = state.direction && plane ? tiltAngles(state.direction, plane) : null,
      text = tilt ? describeTilt(tilt) : '尚未分析',
      far = !!tilt && tilt.totalDeg > TILT_WARNING_DEG;
    $('tilt-readout').textContent = text;
    $('tilt-readout').classList.toggle('warning', far);
    $('checklist-tilt').textContent = text;
    $('viewer-tilt').textContent = text;
    $('viewer-tilt').hidden = !tilt;
    $('viewer-tilt').classList.toggle('warning', far);
    $('checklist-warning').hidden = !far;
    $('checklist-warning').textContent = far
      ? `偏離零傾斜超過 ${TILT_WARNING_DEG}°：咬合就位可能使牙鉤變形，建議先以修形或更換元件型式解決。`
      : '';
    $('tilt-hint').textContent = !plane
      ? ''
      : !plane.anterior
        ? '在步驟 2 標定前牙中線位置後，可用前後傾與側傾調整方向。'
        : !plane.arch
          ? '尚未指定上下顎，左右側傾暫以下顎判定。'
          : '';
  }

  // Step the evaluated direction about a screen axis and analyse it.
  rotateEvaluation(axis, sign) {
    const { session, viewer, isFrozen, toast } = this.app;
    if (isFrozen() || !session.evaluation?.ready) return;
    const degrees = Number($('rotation-step').value);
    if (!isValidSetting('rotationStep', degrees)) {
      toast('旋轉步進請輸入 0.01 至 180 度');
      return;
    }
    this.app.clearPreset();
    viewer.setView(session.evaluation.direction, session.evaluation.up, false);
    viewer.controls.rotate(axis, degrees * sign);
    this.analyzeView(false);
  }

  // Put back an analysis saved in a case, without re-running it.
  restore({ depths, stats, probePoint }) {
    const { state, session, layers, analysis } = this.app;
    state.direction = session.evaluation?.direction.slice() ?? null;
    state.viewUp = session.evaluation?.up.slice() ?? null;
    state.depths = depths;
    state.stats = stats;
    if (depths) layers.setDepths(depths);
    this.updateArrow();
    this.buildContours();
    this.applyHeat();
    this.updateDirectionText();
    if (!stats) return;
    this.showStats(stats, '目前評估方向已分析', '案例保留已完成的取樣結果。');
    // The worker only keeps the sampling grid, so point probes work again at once.
    const positions = state.mesh.geometry.getAttribute('position').array.slice();
    analysis.restore({ positions, direction: state.direction, resolution: stats.resolution });
    if (probePoint) this.requestProbe(probePoint);
    this.app.flows.checklist?.refresh();
  }

  showStats(stats, heading, note) {
    $('max-depth').textContent = stats.maxDepth.toFixed(2);
    $('undercut-ratio').textContent = (stats.ratio * 100).toFixed(1) + '%';
    $('grid-size').textContent = stats.cell.toFixed(3) + ' mm';
    $('result-status').textContent = heading;
    $('pick-help').textContent = '⊕ 點選牙面量測';
    $('precision-note').textContent =
      `平面格距 ${stats.cell.toFixed(3)} mm；軸向層距 ${stats.zStep.toFixed(3)} mm。${note}`;
  }

  updateArrow() {
    const { state, layers } = this.app;
    layers.clearArrow();
    state.marker = null;
    if (!state.direction || !state.source) return;
    state.marker = createDirectionMarker(state.source, state.scale, state.direction);
    layers.setArrow(state.marker.positions, state.offset);
    layers.arrow.visible = $('show-arrow').checked;
  }

  updateDirectionText() {
    const { state, session } = this.app;
    const summary = directionSummary({
      direction: state.direction,
      locked: session.locked,
      evaluationReady: !!session.evaluation?.ready,
    });
    const el = $('direction-state');
    el.classList.toggle('locked', session.locked);
    el.querySelector('strong').textContent = summary.heading;
    ['x', 'y', 'z'].forEach((axis, i) => ($('dir-' + axis).textContent = summary.components[i]));
    this.updateViewDifference();
    this.updateTilt();
  }

  updateViewDifference() {
    const { state, camera } = this.app;
    const el = $('view-difference');
    if (!el) return;
    if (!state.direction) {
      el.textContent = '分析後顯示視角與評估方向的偏差';
      return;
    }
    const back = camera.getWorldDirection(new THREE.Vector3()).negate();
    const cosine = THREE.MathUtils.clamp(back.dot(new THREE.Vector3(...state.direction)), -1, 1);
    el.textContent = `視角與目前評估相差 ${THREE.MathUtils.radToDeg(Math.acos(cosine)).toFixed(3)}°`;
  }

  buildContours() {
    this.app.layers.setSurveyLines(this.app.session.surveys);
    this.updateContourVisibility();
  }

  #linesShown() {
    const { session } = this.app;
    return {
      initial: !!session.surveys.initial && $('show-initial-survey').checked,
      evaluation:
        !!session.evaluation?.ready && !!session.surveys.evaluation && $('show-current-survey').checked,
    };
  }

  updateContourVisibility() {
    this.app.layers.setSurveyVisibility(this.#linesShown());
    this.updateLegend();
  }

  updateLegend() {
    const lines = this.#linesShown();
    const legend = legendState({
      heat: !!this.app.state.stats && $('show-heat').checked,
      bands: $('color-mode').value === 'bands',
      initial: lines.initial,
      current: lines.evaluation,
    });
    $('legend').hidden = legend.hidden;
    $('legend-title').textContent = legend.title;
    $('legend-unit').textContent = legend.unit;
    $('band-legend').hidden = !legend.bandKeys;
    $('continuous-legend').hidden = !legend.continuousKeys;
    $('line-legend').hidden = !legend.lineKeys;
    $('initial-survey-key').hidden = !legend.initialKey;
    $('current-survey-key').hidden = !legend.currentKey;
    $('continuous-controls').hidden = !legend.continuousControls;
  }

  applyHeat() {
    const { state, layers } = this.app;
    this.updateLegend();
    if (!state.mesh || !state.depths) return;
    const max = Number($('color-max').value);
    layers.paintHeat(state.depths, {
      enabled: $('show-heat').checked,
      bands: $('color-mode').value === 'bands',
      max,
    });
    for (let i = 1; i <= 4; i++)
      $('tick-' + i).textContent = (i === 4 ? '≥' : '') + ((max * i) / 4).toFixed(2);
  }

  // Later requests and clearProbe() bump state.probeId, so a slow answer never overwrites a newer one.
  requestProbe(point) {
    const { state, analysis, toast } = this.app;
    const requestId = ++state.probeId;
    analysis.probe(point).then(
      (value) => {
        if (value && requestId === state.probeId) this.showProbe(value);
      },
      (e) => {
        if (requestId !== state.probeId) return;
        toast(e.crashed ? '單點量測無法執行，可重新分析目前方向後再試。' : '單點量測未完成：' + e.message);
      },
    );
  }

  showProbe(value) {
    const { state, layers, viewer } = this.app;
    state.probe = value;
    layers.showProbe(value, Math.max(viewer.radius * 0.008, 0.025));
    $('probe-empty').hidden = true;
    $('probe-result').hidden = false;
    $('point-depth').textContent = value.depth.toFixed(2);
    $('point-state').textContent =
      `${(value.depth / MM_PER_INCH).toFixed(4)} inch · ${bandDescription(value.depth)}`;
    drawProfile($('profile'), value);
    this.app.autosave.schedule();
  }

  // A click on the model probes the undercut at that point.
  tap(e) {
    const { state, viewer } = this.app;
    // Probing is read-only, so it stays available while the direction is locked.
    if (!state.stats || state.busy || state.optimizing || this.app.planner?.mode !== 'navigate') return;
    const hit = viewer.pick(e.clientX, e.clientY, state.mesh);
    if (hit) this.requestProbe(hit.point.toArray());
  }

  bind() {
    const { state, session, viewer } = this.app;
    $('set-direction').onclick = () => this.analyzeZero();
    $('return-zero').onclick = () => this.analyzeZero();
    document
      .querySelectorAll('[data-tilt-axis]')
      .forEach(
        (button) =>
          (button.onclick = () => this.adjustTilt(button.dataset.tiltAxis, Number(button.dataset.step))),
      );
    $('evaluate-view').onclick = () => this.analyzeView(false);
    $('reanalyze').onclick = () => {
      if (state.direction)
        this.run(state.direction, {
          initial: !session.initial,
          source: session.evaluation?.source,
          up: state.viewUp || viewer.up(),
        });
    };
    $('return-direction').onclick = () => {
      if (state.direction) viewer.setView(state.direction, state.viewUp || [0, 0, 1]);
    };
    $('flip-direction').onclick = () => {
      if (state.direction)
        this.run(
          state.direction.map((v) => -v),
          { initial: !session.initial, source: 'reversed' },
        );
    };
    $('cancel-analysis').onclick = () => this.cancel();
    $('quality').onchange = () => {
      if (state.stats) this.app.toast('取樣設定已變更。按「重新分析評估方向」套用。');
    };
    $('confirm-final').onclick = () => this.toggleLock();
    document
      .querySelectorAll('[data-rotate-axis]')
      .forEach(
        (button) =>
          (button.onclick = () =>
            this.rotateEvaluation(button.dataset.rotateAxis, Number(button.dataset.sign))),
      );
    for (const id of ['show-heat', 'color-max', 'color-mode']) $(id).onchange = () => this.applyHeat();
    $('show-arrow').onchange = () => (this.app.layers.arrow.visible = $('show-arrow').checked);
    for (const id of ['show-current-survey', 'show-initial-survey'])
      $(id).onchange = () => this.updateContourVisibility();
    viewer.onTap = (e) => this.tap(e);
  }
}
