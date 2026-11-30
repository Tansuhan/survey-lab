import { SEARCH_METHOD } from '../optimization.js';
import { MM_PER_INCH } from '../survey-display.js';
import { KINDS, GUIDE_REDUCTION_LIMIT_MM, DEFAULT_LIMIT_MM, PARALLEL_MM } from '../requirements.js';
import { tiltAngles, describeTilt, TILT_WARNING_DEG } from '../tilt.js';

const el = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
export const errorText = (value) => (value < 0.001 ? '<0.001' : value.toFixed(3));

// One line per marked region for a candidate: { regionId, kind, ok, text, note }.
// `excluded` holds the retention regions that have no undercut at zero tilt.
export function candidateRequirements(candidate, { toleranceMm, excluded = new Set() }) {
  const rows = candidate.contacts.map((c) => ({
    regionId: c.regionId,
    kind: 'retention',
    ok: !excluded.has(c.regionId) && c.errorMm <= toleranceMm,
    text: `${c.depthMm.toFixed(2)} ／目標 ${c.targetMm.toFixed(2)} mm`,
    note: excluded.has(c.regionId) ? '零傾斜無倒凹，需增建' : '',
  }));
  for (const s of candidate.surfaces ?? [])
    rows.push(
      s.kind === 'guide'
        ? {
            regionId: s.regionId,
            kind: s.kind,
            ok: s.maxDepthMm <= GUIDE_REDUCTION_LIMIT_MM,
            text: s.maxDepthMm <= PARALLEL_MM ? '已接近平行' : `需修磨 ${s.maxDepthMm.toFixed(2)} mm`,
            note: s.maxDepthMm > GUIDE_REDUCTION_LIMIT_MM ? `超過 ${GUIDE_REDUCTION_LIMIT_MM} mm` : '',
          }
        : {
            regionId: s.regionId,
            kind: s.kind,
            ok: s.maxDepthMm <= (s.limitMm ?? DEFAULT_LIMIT_MM),
            text: `需填補 ${s.maxDepthMm.toFixed(2)} ／上限 ${(s.limitMm ?? DEFAULT_LIMIT_MM).toFixed(2)} mm`,
            note: '',
          },
    );
  return rows.sort((a, b) => a.regionId - b.regionId);
}

// Fills `panel` with the search summary, the reference direction and one card per candidate.
// `applied` is the index of the applied candidate or null; onApply(index) applies one.
// `plane` is the saved occlusal plane, used to name each candidate's tilt.
export function renderSearchResults(panel, { result: r, regions, plane, applied, busy, onApply }) {
  panel.replaceChildren();
  if (!r) {
    panel.appendChild(el('p', 'hint', '搜尋後可比較並套用候選方向。'));
    return;
  }
  panel.appendChild(
    el('p', 'search-summary', `範圍 ±${r.coneDeg}° · 容許誤差 ±${r.toleranceMm.toFixed(3)} mm`),
  );
  const current = r.method === SEARCH_METHOD;
  if (!current)
    panel.appendChild(el('p', 'hint result-caution', '此為舊版搜尋結果，未檢核導引面與通道。請重新搜尋。'));
  if (r.candidates.some((c) => c.cellMm > r.toleranceMm))
    panel.appendChild(
      el('p', 'hint result-caution', '目前的精度不足以分辨設定的誤差，請檢查接觸位置並參閱詳細量測。'),
    );
  const context = {
    r,
    regions,
    plane,
    current,
    applied,
    busy,
    onApply,
    excluded: new Set(r.excludedRegionIds ?? []),
  };
  panel.appendChild(candidateCard(r.baseline, null, context));
  r.candidates.forEach((candidate, index) => panel.appendChild(candidateCard(candidate, index, context)));
  const calculation = el('details', 'technical-details search-calculation');
  calculation.appendChild(el('summary', '', '搜尋計算說明'));
  calculation.appendChild(
    el(
      'p',
      'hint',
      `${r.evaluations} 次方向評估 · ${(r.elapsedMs / 1000).toFixed(1)} 秒。有限角度內搜尋，不保證全域最佳。`,
    ),
  );
  if (current)
    calculation.appendChild(
      el(
        'p',
        'hint',
        '排序依序為：通道不超過上限、零傾斜下有倒凹的固位端達到目標、導引面修磨量最小、偏離零傾斜最小。零傾斜下沒有倒凹的固位端不參與排序。',
      ),
    );
  panel.appendChild(calculation);
}

// index === null draws the reference direction (zero tilt), which has no apply button.
function candidateCard(candidate, index, { r, regions, plane, current, applied, busy, onApply, excluded }) {
  const reference = index === null,
    card = el(
      'div',
      'candidate-card' +
        (reference ? ' reference' : '') +
        (applied === index && !reference ? ' applied' : ''),
    );
  const tilt = plane ? tiltAngles(candidate.direction, plane) : null,
    heading = reference
      ? `基準方向 · ${tilt ? describeTilt(tilt) : '偏轉 0.00°'}`
      : `候選 ${index + 1} · ${tilt ? describeTilt(tilt) : `偏轉 ${candidate.angleDeg.toFixed(2)}°`}`;
  card.appendChild(el('h3', '', heading));
  if (tilt && tilt.totalDeg > TILT_WARNING_DEG)
    card.appendChild(el('p', 'hint result-caution', `偏離零傾斜超過 ${TILT_WARNING_DEG}°。`));
  const rows = candidateRequirements(candidate, { toleranceMm: r.toleranceMm, excluded }),
    met = rows.filter((row) => row.ok).length;
  card.appendChild(
    el('p', 'candidate-score' + (met === rows.length ? ' all-met' : ''), `符合 ${met}/${rows.length} 項需求`),
  );
  const list = el('ul', 'candidate-requirements');
  for (const row of rows) {
    const region = regions.find((x) => x.id === row.regionId),
      item = el('li', row.ok ? 'met' : 'unmet');
    item.append(
      el('span', 'requirement-id', `R${row.regionId}`),
      el('span', 'requirement-kind', KINDS[row.kind].label),
      el('span', 'requirement-value', row.text),
    );
    if (row.note) item.appendChild(el('span', 'requirement-note', row.note));
    item.title = region?.name || '';
    list.appendChild(item);
  }
  card.appendChild(list);
  if (candidate.contacts.length) card.appendChild(contactDetails(candidate, index, { r, regions, current }));
  if (!reference) {
    const button = el('button', 'button secondary', applied === index ? '已套用此方向' : '套用方向與接觸點');
    button.dataset.plannerControl = '';
    button.disabled = busy;
    button.onclick = () => onApply(index);
    card.appendChild(button);
  }
  return card;
}

// The retention contacts in detail: contact depth, depth at the region centre, coverage.
function contactDetails(candidate, index, { r, regions, current }) {
  const central = current || Number.isFinite(candidate.maxCenterErrorMm);
  const details = el('details', 'technical-details candidate-measurements');
  details.appendChild(el('summary', '', '固位端詳細量測'));
  const table = el('table', 'contact-table');
  table.setAttribute('aria-label', `${index === null ? '基準方向' : `候選 ${index + 1}`} 倒凹量比較`);
  const head = el('tr');
  (central ? ['目標', '接觸 mm', '中心 mm'] : ['目標', '量測 mm', '誤差 mm']).forEach((s) => {
    const th = el('th', '', s);
    th.scope = 'col';
    head.appendChild(th);
  });
  table.appendChild(head);
  for (const c of candidate.contacts) {
    const row = el('tr', c.errorMm <= r.toleranceMm ? 'within' : 'outside');
    row.append(
      el('td', '', `R${c.regionId} · ${(c.targetMm / MM_PER_INCH).toFixed(2)}″`),
      el('td', '', c.depthMm.toFixed(3)),
      el(
        'td',
        central && c.centerErrorMm > r.toleranceMm ? 'central-outside' : '',
        central ? c.centerDepthMm.toFixed(3) : errorText(c.errorMm),
      ),
    );
    row.title = regions.find((x) => x.id === c.regionId)?.name || '';
    table.appendChild(row);
  }
  details.appendChild(table);
  details.appendChild(
    el(
      'p',
      'hint',
      `接觸點最大誤差 ${errorText(candidate.maxErrorMm)} mm · 驗證取樣間距 ${candidate.cellMm.toFixed(3)} mm`,
    ),
  );
  if (central)
    for (const c of candidate.contacts)
      details.appendChild(
        el(
          'p',
          c.centerErrorMm <= r.toleranceMm ? 'hint' : 'hint central-outside',
          `R${c.regionId} 中央區 ${(c.coreCoverage * 100).toFixed(0)}% 達標 · 接觸點距中心 ${c.centerDistanceMm.toFixed(2)} mm`,
        ),
      );
  if (candidate.cellMm > r.toleranceMm)
    details.appendChild(el('p', 'hint result-caution', '取樣間距大於容許誤差；顯示位數不代表實際準確度。'));
  return details;
}
