// Which controls are enabled, and what the status texts say, for a given app state.
// Pure: takes a snapshot, returns what to show. The caller writes it to the page.
//
// snapshot: {
//   hasMesh, hasSource, busy, frozen, locked, canExport,
//   initial, occlusalPlane, evaluationReady, finalRecord   (session records or null/bool)
//   initialIsZero   the reference direction is the zero tilt of the saved plane
//   hasFrame        the anterior direction is saved, so tilts can be named and set
//   direction (withdrawal vector or null), stats (or null),
//   surveys: { initial, evaluation }
// }

const insertion = (direction) => direction.map((x) => (-x).toFixed(3)).join(' / ');

export function controlState(s) {
  const { busy, frozen, locked } = s;
  const ready = !!s.evaluationReady;
  const disabled = {
    'set-direction': !s.hasMesh || frozen || (!s.initial && !s.occlusalPlane),
    'evaluate-view': !s.initial || frozen,
    'return-direction': !s.direction || busy,
    'flip-direction': !s.direction || frozen,
    reanalyze: !s.direction || frozen,
    'show-heat': !s.stats,
    'show-arrow': !s.direction,
    'show-initial-survey': !s.surveys.initial,
    'show-current-survey': !s.surveys.evaluation || !ready,
    'export-result': !s.canExport,
    'export-model': !s.hasSource || !s.canExport,
    'confirm-final': busy || !s.stats || !ready,
    'return-zero': !s.initial || frozen,
    'pick-anterior': !s.occlusalPlane || frozen,
    'arch-select': !s.occlusalPlane || busy,
    quality: frozen,
    'unit-scale': frozen || !s.hasSource,
    'file-input': frozen,
    'demo-button': frozen,
    'calibration-button': frozen,
    'load-case': frozen,
    'apply-scale': frozen || !s.hasSource,
    'reset-case': frozen || !s.hasSource,
    'restore-case': frozen,
    'save-case': busy || !s.hasSource,
    'initial-view': !s.occlusalPlane || busy,
    'fit-view': !s.hasMesh || busy,
  };
  const text = {
    'set-direction': !s.initial
      ? '建立零傾斜基準並分析'
      : s.initialIsZero === false
        ? '改以零傾斜為基準並分析'
        : '回到零傾斜並分析',
    'evaluation-hint': locked
      ? '置入方向已鎖定；解除鎖定後可調整。'
      : s.initial
        ? s.initialIsZero === false
          ? '目前的基準方向不是零傾斜（舊版案例，或咬合平面已更新）。改以零傾斜為基準會清除搜尋結果。'
          : '零傾斜基準已建立。可標記設計需求，或直接評估方向。'
        : '先保存咬合平面，再建立零傾斜基準。',
    'baseline-direction-text': s.initial ? `基準置入向量：${insertion(s.initial.direction)}` : '',
    'confirm-final': locked ? '解除置入方向鎖定' : '鎖定置入方向',
    'final-state': locked ? '置入方向已鎖定 · 可以匯出' : '置入方向未鎖定',
    'final-axis': s.finalRecord ? `上次鎖定置入向量：${insertion(s.finalRecord.direction)}` : '',
    'final-difference': locked
      ? '可旋轉觀察；更改模型、標記或分析方向前，請先解除鎖定。'
      : '完成目前方向分析後，鎖定即可匯出。案例進度可隨時存檔。',
  };
  const hidden = {
    'workflow-lock': !locked,
    'viewer-empty': s.hasMesh,
    'model-loaded': !s.hasSource,
  };
  return {
    disabled,
    text,
    hidden,
    pressed: { 'confirm-final': locked },
    // Elements found by selector rather than id.
    rotateDisabled: frozen || !ready,
    tiltDisabled: frozen || !ready || !s.hasFrame,
    viewPresetsDisabled: !s.hasMesh || busy,
    viewerChromeHidden: !s.hasMesh,
    cameraEnabled: s.hasMesh && !busy,
    lockedDrop: locked,
    finalConfirmed: locked,
    readyToExport: s.canExport,
  };
}

// Writes a controlState() result to the page. Returns it for the caller's own use.
export function applyControlState(cs, doc = document) {
  const $ = (id) => doc.getElementById(id);
  for (const [id, value] of Object.entries(cs.disabled)) $(id).disabled = value;
  for (const [id, value] of Object.entries(cs.text)) $(id).textContent = value;
  for (const [id, value] of Object.entries(cs.hidden)) $(id).hidden = value;
  for (const [id, value] of Object.entries(cs.pressed)) $(id).setAttribute('aria-pressed', String(value));
  $('drop-zone').classList.toggle('locked-drop', cs.lockedDrop);
  $('final-section').classList.toggle('confirmed', cs.finalConfirmed);
  $('export-model').classList.toggle('ready-to-export', cs.readyToExport);
  for (const selector of ['.view-presets', '.viewer-help'])
    doc.querySelector(selector).hidden = cs.viewerChromeHidden;
  doc.querySelectorAll('[data-rotate-axis]').forEach((b) => (b.disabled = cs.rotateDisabled));
  doc.querySelectorAll('[data-tilt-axis]').forEach((b) => (b.disabled = cs.tiltDisabled));
  doc.querySelectorAll('[data-view]').forEach((b) => (b.disabled = cs.viewPresetsDisabled));
  return cs;
}

// The "current evaluated direction" summary: heading and insertion components.
export function directionSummary({ direction, locked, evaluationReady }) {
  return {
    heading: direction
      ? `目前評估方向 · ${locked ? '已鎖定' : evaluationReady ? '已分析' : '待分析'}`
      : '目前評估方向 · 尚未分析',
    components: direction ? direction.map((v) => (-v).toFixed(3)) : ['—', '—', '—'],
  };
}

// Which keys the colour/line legend shows.
export function legendState({ heat, bands, initial, current }) {
  const lines = initial || current;
  return {
    hidden: !heat && !lines,
    title: heat
      ? bands
        ? '倒凹量分級'
        : '幾何倒凹量'
      : initial && current
        ? '析量線比較'
        : initial
          ? '基準析量線'
          : '目前析量線',
    unit: heat && !bands ? 'mm' : heat ? 'inch' : '',
    bandKeys: heat && bands,
    continuousKeys: heat && !bands,
    lineKeys: lines,
    initialKey: initial,
    currentKey: current,
    continuousControls: !bands,
  };
}
