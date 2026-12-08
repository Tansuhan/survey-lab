// Survey Lab entry point: creates the modules and wires them to each other and to the page.
// The work itself lives in the modules; see README for the layout.
import { STLLoader } from '../vendor/STLLoader.js';
import { RegionPlanner } from './planner/region-planner.js';
import { CLICK_SLOP_PX } from './planner/region-input.js';
import { OcclusalGuide } from './occlusal-guide.js';
import { SurveySession } from './survey-session.js';
import { encodeCase } from './case-file.js';
import { CaseStorage } from './case-storage.js';
import { CaseAutosave } from './case/autosave.js';
import { EventBus, Events } from './events.js';
import { APP_VERSION } from './version.js';
import { Viewer } from './viewer/viewer.js';
import { SurveyLayers } from './viewer/survey-layers.js';
import { AnalysisClient } from './analysis/analysis-client.js';
import { WorkflowPanels, workflowStatus } from './workflow-panels.js';
import { controlState, applyControlState } from './ui/control-state.js';
import { toast, status, setCaseStatus, installFileDrop } from './ui/page.js';
import { installTips } from './ui/tips.js';
import { AnalysisFlow } from './app/analysis-flow.js';
import { CaseFlow } from './app/case-flow.js';
import { ChecklistFlow } from './app/checklist-flow.js';
import { PrepFlow } from './app/prep-flow.js';
import { ShellFlow } from './app/shell-flow.js';
import { isRequirement } from './requirements.js';
import { archViews } from './tilt.js';

const $ = (id) => document.getElementById(id);

let viewer;
try {
  viewer = new Viewer($('viewport'));
} catch (e) {
  $('status-text').textContent = '無法建立 WebGL 3D 檢視器';
  $('viewport').innerHTML =
    '<p style="padding:160px 30px;text-align:center">此瀏覽器無法啟用 WebGL。請使用支援硬體加速的 Chrome 或 Edge。</p>';
  throw e;
}

// The current case. Flows read and write it; nothing else holds case data.
const state = {
  mesh: null, // analysis mesh, centred, in mm; shows simulated guiding-plane preparation
  basePositions: null, // the analysis mesh as built, before any simulated preparation
  source: null, // the model as imported (BufferGeometry)
  sourceStl: null, // its original STL bytes, kept for the case file
  name: '',
  demo: true,
  offset: [0, 0, 0], // original centre of the scaled model
  scale: 1,
  direction: null, // evaluated withdrawal direction
  marker: null, // direction arrow geometry for that direction
  viewUp: null,
  depths: null, // per-vertex undercut depth of the last analysis
  stats: null,
  busy: false, // analysis running
  optimizing: false, // direction search running
  caseIO: false, // case file read or write running
  probe: null,
  probeId: 0,
  loadId: 0,
  triangles: 0,
};
const session = new SurveySession();
const caseStorage = new CaseStorage();
const events = new EventBus();

// A computation (analysis, direction search) or case file I/O is in progress.
const isBusy = () => state.busy || state.optimizing || state.caseIO;
// Nothing that changes the case may run: busy, or the insertion direction is locked.
const isFrozen = () => session.locked || isBusy();
const canExport = () => session.locked && session.hasAnalyzedFinalDirection() && !!state.stats && !isBusy();

// The shared context the flows work with. planner, guide and workflow are filled in below.
const app = {
  state,
  session,
  viewer,
  camera: viewer.camera,
  layers: new SurveyLayers(viewer.scene),
  analysis: new AnalysisClient(),
  loader: new STLLoader(),
  caseStorage,
  events,
  autosave: null,
  planner: null,
  guide: null,
  workflow: null,
  flows: {},
  isBusy,
  isFrozen,
  canExport,
  updateControls,
  clearPreset,
  viewDirection,
  toast,
  status,
  setCaseStatus,
};
const analysisFlow = (app.flows.analysis = new AnalysisFlow(app));
const caseFlow = (app.flows.case = new CaseFlow(app));
const checklist = (app.flows.checklist = new ChecklistFlow(app));
const prep = (app.flows.prep = new PrepFlow(app));
const shell = (app.flows.shell = new ShellFlow(app));
const autosave = (app.autosave = new CaseAutosave({
  storage: caseStorage,
  capture: () => encodeCase(caseFlow.capture()),
  canSave: () => !!state.source && !isBusy(),
  onStatus: setCaseStatus,
}));

function updateWorkflowStatus() {
  app.workflow?.updateStatus(
    workflowStatus({
      hasModel: !!state.source,
      demo: state.demo,
      session,
      regions: (app.planner?.regions || []).filter(isRequirement),
      guides: {
        total: (app.planner?.regions || []).filter((r) => r.kind === 'guide').length,
        cut: (app.planner?.regions || []).filter((r) => r.kind === 'guide' && r.cut).length,
      },
      search: app.planner?.result,
      applied: app.planner?.applied,
      analyzing: state.busy,
      optimizing: state.optimizing,
    }),
  );
}

function updateControls() {
  const cs = applyControlState(
    controlState({
      hasMesh: !!state.mesh,
      hasSource: !!state.source,
      busy: isBusy(),
      frozen: isFrozen(),
      locked: session.locked,
      canExport: canExport(),
      initial: session.initial,
      initialIsZero: session.initial ? session.initialIsZeroTilt() : undefined,
      hasFrame: !!session.occlusalPlane?.anterior,
      occlusalPlane: session.occlusalPlane,
      evaluationReady: !!session.evaluation?.ready,
      finalRecord: session.final,
      direction: state.direction,
      stats: state.stats,
      surveys: { initial: !!session.surveys.initial, evaluation: !!session.surveys.evaluation },
    }),
  );
  viewer.controls.enabled = cs.cameraEnabled;
  app.planner?.updateBusy();
  app.guide?.render();
  analysisFlow.updateDirectionText();
  prep.render();
  shell.sync();
  updateViewButtons();
  updateWorkflowStatus();
}

// View buttons. They appear as the workflow gives them meaning: nothing but "centre the model"
// in step 1; the occlusal view once the occlusal plane is saved; front and side views from
// step 3, once the anterior direction is known; the insertion-direction view from step 4.
const STEP = (section) => app.workflow?.panels.findIndex((panel) => panel.id === section) ?? 0;
function clearPreset() {
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.remove('active'));
}
// Show a direction without analysing it.
function preview(direction, up = viewer.up()) {
  clearPreset();
  viewer.setView(direction, up, false);
}
function updateViewButtons() {
  const step = STEP(app.workflow?.current),
    plane = session.occlusalPlane,
    views = archViews(plane);
  $('initial-view').hidden = !plane || step < 1;
  for (const button of document.querySelectorAll('[data-view]')) {
    button.hidden = !views[button.dataset.view] || step < 2;
    if (button.dataset.view !== 'front')
      // Without knowing the arch, the two sides cannot be named for the patient.
      button.textContent = plane?.arch
        ? { right: '右側', left: '左側' }[button.dataset.view]
        : { right: '側面 A', left: '側面 B' }[button.dataset.view];
  }
  $('direction-view').hidden = !state.direction || !session.evaluation?.ready || step < 3;
}
document.querySelectorAll('[data-view]').forEach(
  (button) =>
    (button.onclick = () => {
      const view = archViews(session.occlusalPlane)[button.dataset.view];
      if (!view || isBusy()) return;
      viewer.setView(...view, false);
      document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b === button));
      status(`${button.textContent}視角 · 目前分析方向不變`);
    }),
);
$('fit-view').onclick = () => {
  viewer.controls.recenter();
  status('模型已置中');
};
$('initial-view').onclick = () => {
  const view = archViews(session.occlusalPlane).occlusal;
  if (view && !isBusy()) {
    preview(...view);
    status('咬合面視角 · 目前分析方向不變');
    autosave.schedule();
  }
};
// Look along the evaluated insertion direction.
function viewDirection() {
  if (!state.direction || isBusy()) return;
  preview(state.direction, state.viewUp ?? viewer.up());
}
$('direction-view').onclick = () => {
  viewDirection();
  status('置入方向視角 · 目前分析方向不變');
  autosave.schedule();
};
viewer.controls.addEventListener('start', clearPreset);
viewer.controls.addEventListener('change', () => {
  analysisFlow.updateViewDifference();
  app.planner?.scheduleContactVisibility();
  app.guide?.updateView();
});
viewer.controls.addEventListener('end', () => autosave.schedule());

analysisFlow.bind();
caseFlow.bind();
prep.bind();
shell.bind();
installTips();
installFileDrop({
  onCase: (file) => caseFlow.loadCaseFile(file),
  onModel: (file) => caseFlow.loadFile(file),
});
// Any setting or view change is worth an autosave.
document
  .querySelectorAll(
    'input,select,[data-view],[data-rotate-axis],#initial-view,#fit-view,#return-direction,#return-plane',
  )
  .forEach((el) =>
    el.addEventListener(el.matches('input,select') ? 'change' : 'click', () => autosave.schedule()),
  );
document.addEventListener('visibilitychange', () => {
  if (document.hidden) autosave.flush();
});

// Subscribe before the planner exists, so nothing it reports while starting up is lost.
events.on(Events.TOAST, toast);
events.on(Events.STATUS, status);
events.on(Events.SESSION_CHANGED, () => {
  updateControls();
  checklist.schedule();
  autosave.schedule();
});
// Step badges may need updating, but no case data changed.
events.on(Events.PLANNER_REFRESHED, updateWorkflowStatus);
events.on(Events.PLANNER_CHANGED, () => {
  updateWorkflowStatus();
  prep.sync();
  shell.sync();
  checklist.schedule();
  autosave.schedule();
});
events.on(Events.SEARCH_BUSY, (busy) => {
  state.optimizing = busy;
  updateControls();
});

app.guide = new OcclusalGuide({
  session,
  scene: viewer.scene,
  getMesh: () => state.mesh,
  getBusy: isFrozen,
  getView: () => viewer.viewDirection(),
  getUp: () => viewer.up(),
  events,
  onPreview: (direction, up) => {
    app.planner.setMode('navigate');
    preview(direction, up);
  },
  // Point picking runs in the planner's landmark mode, which forwards the picked points.
  onMode: (mode) => app.planner.setMode(mode),
});
app.planner = new RegionPlanner({
  session,
  scene: viewer.scene,
  camera: viewer.camera,
  canvas: viewer.canvas,
  getMesh: () => state.mesh,
  getBusy: isFrozen,
  getLocked: () => session.locked,
  // Painting is for step 3 (design requirements) and step 6 (guide-cover ranges).
  isRegionStep: () => ['region-section', 'final-section'].includes(app.workflow?.current),
  canExport,
  getOffset: () => state.offset,
  getBasePositions: () => state.basePositions,
  // Landmark mode serves the occlusal plane, the anterior point and the guiding-plane line.
  onLandmarkPick: (point) => (prep.picking ? prep.pick(point) : app.guide.pick(point)),
  // While picking, a left click picks and a left drag still turns the view; the right
  // button turns it too, which helps where a drag on the tooth draws a line.
  onModeChange: (mode) => {
    viewer.controls.rightRotates = mode === 'landmark';
    viewer.controls.clickSlop = mode === 'landmark' ? CLICK_SLOP_PX : 0;
    $('pan-help').textContent = mode === 'landmark' ? '✥ 右鍵也可旋轉 · 中鍵平移' : '✥ 右鍵平移';
  },
  onLandmarkEnd: () => {
    prep.cancelPicking();
    app.guide.cancelPicking();
  },
  // The handles on a cutting plane's edges are dragged to set its height and width.
  onCanGrab: (info) => prep.canGrab(info),
  onGrab: (info) => prep.grabStart(info),
  onLandmarkMove: (info) => prep.grabMove(info),
  onLandmarkUp: () => prep.grabEnd(),
  events,
  onApply: (candidate) =>
    analysisFlow.run(candidate.direction, { source: 'search-candidate', up: session.initial.up }),
});
app.workflow = new WorkflowPanels({
  onChange: () => {
    app.planner.changeStep(app.workflow.current);
    prep.sync();
    updateViewButtons();
    // A cutting plane is drawn across the insertion direction, so step 5 starts looking along it.
    if (app.workflow.current === 'guide-section') viewDirection();
    autosave.schedule();
  },
});
$('workflow-lock').onclick = () => app.workflow.show('final-section');
document.querySelector('.app-version').textContent = `Survey Lab v${APP_VERSION} · 研究用原型`;

updateControls();
viewer.resize();
status('請讀取案例檔或匯入新模型，開始分析。');
caseFlow.initializeStorage();
viewer.start();
window.addEventListener('beforeunload', () => {
  autosave.flush();
  app.analysis.cancel();
  app.planner?.cancelSearch(false);
  shell.cancel();
  viewer.dispose();
});
