import { demoGeometry, calibrationGeometry } from '../models.js';
import { createDirectionMarker, exportDirectionSTL } from '../direction-export.js';
import { encodeCase, sourceSTL, MAX_CASE_BYTES } from '../case-file.js';
import { APP_VERSION } from '../version.js';
import { validateGeometry, prepareCase } from '../case/case-load.js';
import { exportBaseName, buildAnalysisReport } from '../case/exports.js';
import { checkSTLFile, parseSTL, prepareModelGeometry } from '../case/model-geometry.js';
import { readSettings, applySettings, readDisplay } from '../ui/case-settings.js';
import { saveFile } from '../ui/download.js';
import { unzipStored } from '../ui/zip-store.js';

const $ = (id) => document.getElementById(id);

// Step 1 of the workflow and everything that replaces the whole case: loading a model,
// saving and loading .rpdcase files, restoring the autosave, and the final exports.
// `app` is the shared context built in app.js; see there for its fields.
export class CaseFlow {
  constructor(app) {
    this.app = app;
  }

  // Build the analysis mesh for the current source model, discarding all case progress.
  rebuildModel({ analysisPositions = null } = {}) {
    const { state, session, layers, viewer, flows } = this.app;
    session.reset();
    layers.clearSurveyLines();
    this.app.guide?.reset();
    this.app.planner?.reset();
    flows.analysis.resetResults();
    const { geometry, offset, size } = prepareModelGeometry(state.source, state.scale, analysisPositions);
    state.offset = offset;
    viewer.radius = geometry.boundingSphere.radius;
    state.triangles = geometry.getAttribute('position').count / 3;
    state.basePositions = geometry.getAttribute('position').array.slice();
    state.mesh = layers.setModel(geometry);
    flows.prep?.reset();
    flows.shell?.discard();
    $('model-name').textContent = state.name;
    $('model-name').title = state.name;
    $('model-meta').textContent = `${state.triangles.toLocaleString()} 個分析三角面`;
    $('dimensions').textContent = size.map((v) => v.toFixed(1)).join(' × ') + ' mm';
    $('viewer-tag').hidden = !state.demo;
    $('viewer-tag').textContent = state.name.includes('校驗') ? '尺寸校驗模型' : '合成示範 · 非患者模型';
    viewer.setView([0.5, -0.85, 1.12]);
    document
      .querySelectorAll('[data-view]')
      .forEach((b) => b.classList.toggle('active', b.dataset.view === 'iso'));
    this.app.updateControls();
    this.app.autosave.schedule();
    this.app.status('模型已就緒 · 請標定咬合平面');
  }

  installGeometry(g, name, demo = true, { scale = 1, analysisPositions = null, stl = null } = {}) {
    const { state } = this.app;
    validateGeometry(g);
    state.source?.dispose();
    state.source = g;
    state.sourceStl = stl;
    state.name = name;
    state.demo = demo;
    state.scale = scale;
    $('unit-scale').value = String(scale);
    this.rebuildModel({ analysisPositions });
  }

  async loadFile(file) {
    const { state, session, toast, status } = this.app;
    if (!file) return;
    if (session.locked) {
      toast('請先解除置入方向鎖定，再匯入新模型');
      return;
    }
    // Not isBusy(): importing a new STL may interrupt a running analysis (rebuildModel terminates it).
    if (state.caseIO || state.optimizing) {
      toast('請先完成目前讀取或取消方向搜尋');
      return;
    }
    const loadId = ++state.loadId;
    try {
      checkSTLFile(file);
      status('讀取 STL 模型…');
      const buffer = await file.arrayBuffer();
      if (loadId !== state.loadId) return;
      const geometry = parseSTL(buffer, (b) => this.app.loader.parse(b));
      this.installGeometry(geometry, file.name, false, { stl: buffer });
      $('model-settings').open = false;
      toast('模型已匯入，請確認尺寸後標定咬合平面。');
    } catch (e) {
      toast(e.message || '無法匯入 STL');
      status('匯入失敗 · ' + e.message);
    } finally {
      $('file-input').value = '';
    }
  }

  loadDemo() {
    if (this.app.isFrozen()) return;
    this.app.state.loadId++;
    this.installGeometry(demoGeometry(), '合成局部缺牙牙弓', true);
  }

  loadCalibration() {
    if (this.app.isFrozen()) return;
    this.app.state.loadId++;
    this.installGeometry(calibrationGeometry(), '1 mm 倒凹校驗模型', true);
    this.app.viewer.setView([0, 0, 1], [0, 1, 0]);
    this.app.toast('以頂視設定方向，再轉至側視：z=0 處的理論倒凹量為 1.00 mm。');
  }

  applyScale() {
    if (this.app.isFrozen()) return;
    const scale = Number($('unit-scale').value);
    if (!Number.isFinite(scale) || scale < 0.0001 || scale > 1000) {
      this.app.toast('請輸入 0.0001 至 1000 之間的換算值');
      return;
    }
    this.app.state.scale = scale;
    this.rebuildModel();
    this.app.toast('尺寸已更新，請重新設定置入方向。');
  }

  resetCase() {
    const { state, isFrozen, status, toast } = this.app;
    if (isFrozen()) return;
    state.loadId++;
    state.scale = 1;
    $('unit-scale').value = '1';
    this.rebuildModel();
    status('案例已重設 · 回到模型剛匯入的狀態');
    toast('案例已重設，請重新標定咬合平面並建立零傾斜基準。');
  }

  // Everything a case file stores, from the current state of the app.
  capture() {
    const { state, session, viewer } = this.app;
    if (!state.sourceStl) state.sourceStl = sourceSTL(state.source.getAttribute('position').array);
    return {
      applicationVersion: APP_VERSION,
      model: {
        name: state.name,
        demo: state.demo,
        scale: state.scale,
        offset: state.offset.slice(),
        stl: state.sourceStl,
      },
      mesh: state.basePositions,
      session: session.toJSON(),
      surveys: session.surveys,
      analysis: { depths: state.depths, stats: state.stats },
      planning: { ...this.app.planner.toJSON(), active: this.app.planner.active },
      settings: readSettings(),
      view: {
        direction: viewer.viewDirection(),
        up: viewer.up(),
        pan: viewer.controls.pan.toArray(),
        zoom: viewer.camera.zoom,
        section: this.app.workflow.current,
        showPlane: this.app.guide.showSaved,
      },
      probePoint: state.probe?.point ?? null,
    };
  }

  // Replace the current case with a decoded one (see prepareCase).
  install({ data, geometry }) {
    const { session, viewer, flows } = this.app;
    const { planner, guide, workflow } = this.app;
    this.installGeometry(geometry, data.model.name, data.model.demo, {
      scale: data.model.scale,
      analysisPositions: data.mesh,
      stl: data.model.stl,
    });
    session.restoreRecords(data.session);
    session.surveys = data.surveys;
    applySettings(data.settings);
    planner.restoreCase(data.planning);
    // The saved analysis was made on the prepared model; rebuild it before restoring the results.
    flows.prep.apply(session.evaluation?.direction ?? null);
    flows.analysis.restore({ ...data.analysis, probePoint: data.probePoint });
    this.app.clearPreset();
    viewer.setView(data.view.direction, data.view.up);
    viewer.controls.pan.fromArray(data.view.pan);
    viewer.camera.zoom = data.view.zoom;
    viewer.controls.sync();
    guide.showSaved = data.view.showPlane === true;
    guide.draw();
    guide.render();
    if (!workflow.show(data.view.section, { focus: false })) workflow.show('model-section', { focus: false });
    planner.changeStep(workflow.current);
    this.app.updateControls();
    this.app.status('案例已讀取，可繼續分析。');
  }

  // Marks case file I/O as running for the duration of `work`.
  async #withCaseIO(work) {
    const { state } = this.app;
    state.caseIO = true;
    this.app.updateControls();
    try {
      await work();
    } finally {
      state.caseIO = false;
      this.app.updateControls();
    }
  }

  async save() {
    const { state, isBusy, toast, status } = this.app;
    if (!state.source || isBusy()) return;
    await this.#withCaseIO(async () => {
      try {
        const saved = await saveFile(
          encodeCase(this.capture()),
          'application/octet-stream',
          exportBaseName(state.name) + '.rpdcase',
          toast,
          '案例檔已儲存，可讀回接續分析。',
        );
        if (saved) status('案例檔已儲存');
      } catch (e) {
        toast('案例儲存失敗：' + e.message);
      }
    });
  }

  // Refuses (with a message) while locked or busy, so loading never discards work silently.
  #canReplace(lockedMessage) {
    if (this.app.session.locked) {
      this.app.toast(lockedMessage);
      return false;
    }
    if (this.app.isBusy()) {
      this.app.toast('請先完成或取消目前計算');
      return false;
    }
    return true;
  }

  async loadCaseFile(file) {
    const { state, autosave, setCaseStatus, toast, status } = this.app;
    if (!file || !this.#canReplace('請先解除置入方向鎖定，再讀取其他案例')) return;
    const loadId = ++state.loadId;
    setCaseStatus('正在讀取完整案例…', 'pending');
    await this.#withCaseIO(async () => {
      try {
        if (file.size > MAX_CASE_BYTES) throw new Error('案例檔超過 512 MB');
        // A case saved from the published page arrives inside a .zip.
        const raw = await file.arrayBuffer(),
          buffer = unzipStored(raw)?.data ?? raw,
          prepared = prepareCase(buffer, (stl) => this.app.loader.parse(stl));
        if (loadId !== state.loadId) {
          prepared.geometry.dispose();
          return;
        }
        this.install(prepared);
        autosave.ready = true;
        toast('案例已讀取，可繼續分析。');
      } catch (e) {
        setCaseStatus('案例讀取失敗：' + e.message, 'failed');
        toast('案例讀取失敗：' + e.message);
        status('案例未載入 · 原有案例保留');
      } finally {
        $('case-file').value = '';
      }
    });
    autosave.schedule();
  }

  async restoreRecent() {
    const { state, autosave, caseStorage, setCaseStatus, toast } = this.app;
    if (!this.#canReplace('請先解除置入方向鎖定，再恢復暫存案例')) return;
    ++state.loadId;
    setCaseStatus('正在讀取上次暫存…', 'pending');
    await this.#withCaseIO(async () => {
      try {
        const buffer = await caseStorage.read();
        if (buffer) {
          this.install(prepareCase(buffer, (stl) => this.app.loader.parse(stl)));
          autosave.ready = true;
          setCaseStatus('已手動恢復上次暫存案例');
          toast('已恢復上次暫存案例。');
        } else {
          $('restore-case').hidden = true;
          setCaseStatus('目前沒有可恢復的暫存，請讀取案例檔或匯入新模型。');
        }
      } catch {
        setCaseStatus('本機暫存無法恢復，可按「讀取案例檔」載入備份。', 'failed');
        toast('暫存讀取失敗，原有案例保留。');
      }
    });
    autosave.schedule();
  }

  // Offer the autosave if there is one; it is never loaded without asking.
  async initializeStorage() {
    const { state, autosave, caseStorage, setCaseStatus } = this.app;
    try {
      // Check for a stored entry without loading its model or replacing it with an empty case.
      $('restore-case').hidden = !(await caseStorage.hasRecent());
      autosave.ready = true;
    } catch {
      autosave.ready = false;
      if (!state.source) setCaseStatus('可讀取案例檔或匯入新模型；本機暫存目前不可用。', 'failed');
    }
    this.app.updateControls();
  }

  exportModel() {
    const { state, session, canExport, toast, status } = this.app;
    if (!state.source || !canExport()) return;
    try {
      const finalMarker = createDirectionMarker(state.source, state.scale, session.exportDirection());
      const { buffer } = exportDirectionSTL(state.source, state.scale, finalMarker);
      saveFile(
        buffer,
        'model/stl',
        `${exportBaseName(state.name)}_insertion-mm.stl`,
        toast,
        '已匯出原模型＋已鎖定方向指標。箭頭尖端代表置入方向，單位為 mm。',
      ).then((saved) => saved && status('STL 已匯出，使用已鎖定方向。'));
    } catch (e) {
      toast(e.message || 'STL 匯出失敗');
    }
  }

  exportReport() {
    const { state, session, canExport } = this.app;
    if (!canExport()) return;
    const report = buildAnalysisReport({
      version: APP_VERSION,
      locked: session.locked,
      model: state.name,
      demo: state.demo,
      scale: state.scale,
      offset: state.offset,
      direction: state.direction,
      marker: state.marker,
      display: readDisplay(),
      planning: this.app.planner.toJSON(),
      stats: state.stats,
      probe: state.probe,
    });
    saveFile(
      JSON.stringify(report, null, 2),
      'application/json',
      'survey-analysis.json',
      this.app.toast,
      '分析摘要已匯出。',
    );
  }

  bind() {
    $('file-input').addEventListener('change', (e) => this.loadFile(e.target.files[0]));
    $('demo-button').onclick = () => this.loadDemo();
    $('calibration-button').onclick = () => this.loadCalibration();
    $('apply-scale').onclick = () => this.applyScale();
    $('reset-case').onclick = () => this.resetCase();
    $('restore-case').onclick = () => this.restoreRecent();
    $('save-case').onclick = () => this.save();
    $('load-case').onclick = () => $('case-file').click();
    $('case-file').onchange = (e) => this.loadCaseFile(e.target.files[0]);
    $('export-model').onclick = () => this.exportModel();
    $('export-result').onclick = () => this.exportReport();
  }
}
