// The user settings a case file keeps, and the page controls they come from.
// `$` looks an element up by id; tests pass a stand-in.

import { numberSetting } from '../settings-schema.js';

const byId = (id) => document.getElementById(id);

// [element id, settings key]
const VALUES = [
  ['quality', 'quality'],
  ['rotation-step', 'rotationStep'],
  ['search-cone', 'searchCone'],
  ['search-tolerance', 'searchTolerance'],
  ['search-quality', 'searchQuality'],
  ['color-mode', 'colorMode'],
  ['color-max', 'colorMax'],
  ['shell-thickness', 'shellThickness'],
  ['shell-gap', 'shellGap'],
  ['shell-cell', 'shellCell'],
];
const CHECKS = [
  ['show-heat', 'showHeat'],
  ['show-arrow', 'showArrow'],
  ['show-initial-survey', 'showInitialSurvey'],
  ['show-current-survey', 'showCurrentSurvey'],
];

export function readSettings($ = byId) {
  // Free-typed numbers are saved as their default when out of range.
  return {
    quality: Number($('quality').value),
    rotationStep: numberSetting('rotationStep', $('rotation-step').value),
    searchCone: numberSetting('searchCone', $('search-cone').value),
    searchTolerance: numberSetting('searchTolerance', $('search-tolerance').value),
    searchQuality: $('search-quality').value,
    colorMode: $('color-mode').value,
    colorMax: Number($('color-max').value),
    shellThickness: numberSetting('shellThickness', $('shell-thickness').value),
    shellGap: numberSetting('shellGap', $('shell-gap').value),
    shellCell: Number($('shell-cell').value),
    showHeat: $('show-heat').checked,
    showArrow: $('show-arrow').checked,
    showInitialSurvey: $('show-initial-survey').checked,
    showFinalSurvey: false,
    showCurrentSurvey: $('show-current-survey').checked,
  };
}

// `settings` must be current (see upgradeSettings, applied when a case is loaded).
export function applySettings(settings, $ = byId) {
  for (const [id, key] of VALUES) $(id).value = String(settings[key]);
  for (const [id, key] of CHECKS) $(id).checked = settings[key];
}

// The display options an exported analysis report records.
export function readDisplay($ = byId) {
  return {
    colorMode: $('color-mode').value,
    heatVisible: $('show-heat').checked,
    continuousMaxMm: Number($('color-max').value),
    initialSurveyVisible: $('show-initial-survey').checked,
    currentSurveyVisible: $('show-current-survey').checked,
  };
}
