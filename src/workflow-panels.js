// Read progress from the saved records, independently from the current camera or panel.
export function workflowStatus({
  hasModel = false,
  demo = false,
  session = {},
  regions = [],
  guides = { total: 0, cut: 0 },
  search = null,
  applied = null,
  analyzing = false,
  optimizing = false,
} = {}) {
  const badge = (text, state, detail) => ({ text, state, detail });
  const saved = regions.filter((region) => region.saved && region.faces.size > 0).length;
  const initialComplete = !!(session.initial && session.surveys?.initial);
  const count = search?.candidates?.length || 0;
  const candidate = Number.isInteger(applied) ? search?.candidates?.[applied] : null;
  const appliedReady = !!(
    candidate &&
    session.evaluation?.ready &&
    candidate.direction.every((v, i) => Math.abs(v - session.evaluation.direction[i]) < 1e-6)
  );
  let initial = initialComplete
    ? badge('已完成', 'complete', '零傾斜基準已完成分析，保留為搜尋與比較基準。')
    : session.initial || session.occlusalPlane
      ? badge('待分析', 'pending', '已保存咬合平面，請建立零傾斜基準並分析。')
      : badge('待標定', 'pending', '尚未標定咬合平面及建立零傾斜基準。');
  if (session.pending?.initial)
    initial = badge('分析中', 'working', '正在分析零傾斜基準，完成後才會標示已完成。');
  let evaluation = badge('未搜尋', 'pending', '尚無搜尋候選；也可於此步調整前後傾與側傾。');
  if (optimizing) evaluation = badge('搜尋中', 'working', '正在零傾斜附近搜尋符合需求的方向。');
  else if (
    analyzing &&
    session.pending &&
    !session.pending.initial &&
    session.pending.source !== 'initial-comparison'
  )
    evaluation = badge('評估中', 'working', '正在分析目前評估方向，尚未鎖定為最終方向。');
  else if (appliedReady)
    evaluation = badge('已套用', 'complete', '候選方向已套用並完成分析；是否符合需求請看右側檢核表。');
  else if (candidate && !session.evaluation?.ready)
    evaluation = badge('待分析', 'attention', '已選擇候選，但目前評估尚未完成分析。');
  else if (count)
    evaluation = badge(`${count} 個候選`, 'available', '已有搜尋候選，請比較各項需求並選擇方向。');
  else if (
    session.evaluation?.ready &&
    !['initial-analysis', 'initial-comparison', 'promoted-initial'].includes(session.evaluation.source)
  )
    evaluation = badge('已評估', 'complete', '目前評估方向已完成分析；可繼續調整或前往鎖定。');
  return {
    'model-section': hasModel
      ? demo
        ? badge('示範模型', 'available', '目前載入示範模型，可改匯入自己的 STL 或案例。')
        : badge('已載入', 'complete', '案例模型已載入。')
      : badge('待載入', 'pending', '請讀取案例檔或匯入 STL。'),
    'direction-section': initial,
    'region-section': !regions.length
      ? badge('未標記', 'pending', '尚未標記設計需求；如不需要檢核，可直接評估並鎖定方向。')
      : badge(
          `${saved}/${regions.length} 已儲存`,
          saved === regions.length ? 'complete' : 'attention',
          saved === regions.length
            ? `全部 ${regions.length} 個區域均已儲存。`
            : `${regions.length - saved} 個區域尚未標記或儲存；搜尋前請逐區儲存。`,
        ),
    'search-section': evaluation,
    'guide-section': !guides.total
      ? badge('無導引面', 'pending', '尚未標記導引面；沒有要修的導引面可以略過此步。')
      : guides.cut === guides.total
        ? badge(`${guides.cut}/${guides.total} 已定平面`, 'complete', '每個導引面都有修磨平面。')
        : badge(
            `${guides.cut}/${guides.total} 已定平面`,
            guides.cut ? 'available' : 'pending',
            `${guides.total - guides.cut} 個導引面尚未拉線定平面。`,
          ),
    'final-section': session.locked
      ? badge('已鎖定', 'complete', '目前置入方向已鎖定，可以匯出模型與方向指標。')
      : badge('未鎖定', 'pending', '置入方向尚未鎖定；完整案例仍可隨時存檔。'),
  };
}

// Navigation owns panel visibility only; the model, camera and analysis stay mounted.
export class WorkflowPanels {
  constructor({ root = document, onChange = () => {} } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.current = null;
    this.scrollPositions = new Map();
    this.buttons = [...root.querySelectorAll('[data-section]')];
    this.labels = this.buttons.map(
      (button) => button.querySelector('.stage-name')?.textContent.trim() || button.textContent.trim(),
    );
    this.panels = this.buttons.map((button) => root.getElementById(button.dataset.section));
    this.content = root.getElementById('workflow-content');
    this.previous = root.getElementById('workflow-previous');
    this.next = root.getElementById('workflow-next');
    this.position = root.getElementById('workflow-position');
    for (const [index, button] of this.buttons.entries()) {
      const panel = this.panels[index],
        heading = panel.querySelector('h2');
      heading.id = panel.id + '-title';
      heading.tabIndex = -1;
      panel.setAttribute('aria-labelledby', heading.id);
      button.setAttribute('aria-controls', panel.id);
      button.addEventListener('click', () => this.show(panel.id));
    }
    this.previous.addEventListener('click', () => this.move(-1));
    this.next.addEventListener('click', () => this.move(1));
    this.show(this.buttons[0].dataset.section, { focus: false, notify: false });
  }
  move(offset) {
    const index = this.panels.findIndex((panel) => panel.id === this.current) + offset;
    if (index >= 0 && index < this.panels.length) this.show(this.panels[index].id);
  }
  updateStatus(progress) {
    for (const [index, button] of this.buttons.entries()) {
      const status = progress[button.dataset.section],
        label = button.querySelector('.stage-status');
      if (!status || !label) continue;
      const symbol = status.state === 'attention' ? '!' : '';
      if (label.textContent !== symbol) label.textContent = symbol;
      button.dataset.status = status.state;
      button.title = `${status.text}：${status.detail}`;
      button.setAttribute('aria-label', `${this.labels[index]}，${status.text}`);
    }
  }
  show(section, { focus = true, notify = true } = {}) {
    const index = this.panels.findIndex((panel) => panel.id === section);
    if (index < 0) return false;
    const previous = this.current,
      changed = previous !== section;
    if (changed && previous) this.scrollPositions.set(previous, this.content.scrollTop);
    this.current = section;
    for (const [i, panel] of this.panels.entries()) {
      const selected = i === index;
      panel.hidden = !selected;
      panel.inert = !selected;
      this.buttons[i].classList.toggle('current', selected);
      if (selected) this.buttons[i].setAttribute('aria-current', 'step');
      else this.buttons[i].removeAttribute('aria-current');
    }
    this.previous.disabled = index === 0;
    this.next.disabled = index === this.panels.length - 1;
    this.position.textContent = `${index + 1} / ${this.panels.length}`;
    this.previous.title = index > 0 ? this.labels[index - 1] : '';
    this.next.title = index + 1 < this.buttons.length ? this.labels[index + 1] : '';
    if (focus) this.panels[index].querySelector('h2').focus({ preventScroll: true });
    if (changed) this.content.scrollTop = this.scrollPositions.get(section) || 0;
    // Keep an overflowed narrow-screen navigation's selected button in view.
    const button = this.buttons[index],
      strip = button.parentElement;
    if (strip && strip.clientWidth > 0) {
      if (button.offsetLeft < strip.scrollLeft) strip.scrollLeft = button.offsetLeft;
      else if (button.offsetLeft + button.offsetWidth > strip.scrollLeft + strip.clientWidth)
        strip.scrollLeft = button.offsetLeft + button.offsetWidth - strip.clientWidth;
    }
    if (changed && notify) this.onChange(section, previous);
    return true;
  }
}
