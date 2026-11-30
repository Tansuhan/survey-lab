import { sampleRegion } from '../region-sampling.js';
import { KINDS, judgeRequirement, isRequirement } from '../requirements.js';
import { numberSetting } from '../settings-schema.js';

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const STATE_TEXT = { ok: '符合', warn: '需調整', fail: '不符合' };

// The requirement checklist in the right panel: every saved region measured for the
// evaluated direction and for zero tilt, judged, with what to do when it is not met.
// It follows the evaluated direction, so it is redrawn after each analysis and whenever
// the regions change. `app` is the shared context built in app.js.
export class ChecklistFlow {
  constructor(app) {
    this.app = app;
    this.requestId = 0;
    this.timer = null;
  }

  // Drop the readings: the evaluated direction is about to change or has no analysis.
  clear() {
    this.requestId++;
    clearTimeout(this.timer);
    this.#render(null);
  }

  // Regions change in bursts (every brush stroke); measure once they settle.
  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), 200);
  }

  refresh() {
    const { state, session, planner, analysis } = this.app;
    clearTimeout(this.timer);
    const requestId = ++this.requestId;
    // The planes moved since the last analysis: readings taken now would be of the old model.
    if (this.app.flows.prep?.stale) {
      this.#render(null, { stale: true });
      return;
    }
    const regions = (planner?.regions ?? []).filter((r) => isRequirement(r) && r.faces.size > 0 && r.saved);
    if (!state.mesh || !state.stats || state.busy || !session.evaluation?.ready || !regions.length) {
      this.#render(null);
      return;
    }
    const positions = state.mesh.geometry.getAttribute('position').array,
      toleranceMm = numberSetting('searchTolerance', $('search-tolerance').value);
    let sampled;
    try {
      sampled = regions.map((r) => sampleRegion(positions, r, 120));
    } catch {
      this.#render(null);
      return;
    }
    analysis
      .checklist({
        regions: sampled,
        zeroDirection: session.occlusalPlane?.direction ?? session.initial?.direction ?? null,
        toleranceMm,
      })
      .then(
        (value) => {
          if (requestId !== this.requestId) return;
          if (value) {
            // Guiding planes with a drawn cut are judged on the simulated preparation.
            for (const row of value.rows) row.cut = this.app.flows.prep?.cutFor(row.regionId) ?? null;
            this.app.flows.prep?.setResiduals(value.rows);
          }
          this.#render(value, { toleranceMm });
        },
        () => {
          if (requestId === this.requestId) this.#render(null, { failed: true });
        },
      );
  }

  #render(value, { toleranceMm = 0.05, failed = false, stale = false } = {}) {
    const planner = this.app.planner,
      all = (planner?.regions ?? []).filter(isRequirement),
      unsaved = all.filter((r) => !r.saved || !r.faces.size).length,
      list = $('checklist-rows');
    list.replaceChildren();
    const empty = $('checklist-empty'),
      summary = $('checklist-summary');
    summary.className = 'checklist-summary';
    if (!value) {
      summary.textContent = '';
      empty.hidden = false;
      empty.textContent = failed
        ? '檢核量測未完成，請重新分析目前方向。'
        : stale
          ? '修磨平面已變更。請在步驟 5 按「重新分析」，以修磨後的模型更新檢核。'
          : !all.length
            ? '在步驟 3 標記固位端、導引面與通道後，這裡會列出每一區是否符合，以及不符合時的處理方式。'
            : !this.app.state.stats
              ? '完成方向分析後顯示各區讀數。'
              : unsaved === all.length
                ? '區域儲存後才會列入檢核。'
                : '正在量測各區…';
      return;
    }
    empty.hidden = !unsaved;
    empty.textContent = unsaved ? `另有 ${unsaved} 個區域尚未儲存，未列入檢核。` : '';
    let met = 0;
    for (const row of value.rows) {
      const region = planner.model.get(row.regionId);
      if (!region) continue;
      const verdict = judgeRequirement(row, { toleranceMm, cellMm: value.cellMm });
      if (verdict.state === 'ok') met++;
      const item = el('div', `checklist-row ${verdict.state}`);
      item.setAttribute('role', 'listitem');
      item.style.setProperty('--region-color', region.color);
      const head = el('div', 'checklist-head');
      head.append(
        el('span', 'checklist-id', `R${region.id}`),
        el('span', 'checklist-name', `${KINDS[row.kind].label} · ${region.name}`),
        el('span', 'checklist-state', STATE_TEXT[verdict.state]),
      );
      item.append(head, el('p', 'checklist-value', verdict.value));
      if (verdict.zeroValue) item.appendChild(el('p', 'checklist-zero', verdict.zeroValue));
      if (verdict.advice) item.appendChild(el('p', 'checklist-advice', verdict.advice));
      item.onclick = () => {
        planner.select(region.id);
        // A guiding plane is judged across the insertion direction, so look along it.
        if (region.kind === 'guide') this.app.viewDirection();
      };
      list.appendChild(item);
    }
    summary.textContent = `符合 ${met}/${value.rows.length}`;
    summary.classList.toggle('all-met', met === value.rows.length);
  }
}
