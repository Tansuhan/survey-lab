// The user settings a case keeps: their allowed values and defaults, in one place.
// Case-file validation, the page controls and the input checks all read from here;
// tests/settings-schema.test.mjs checks that index.html offers the same values.

export const SETTINGS = Object.freeze({
  quality: { choices: [384, 768, 1280], default: 768 },
  rotationStep: { min: 0.01, max: 180, default: 0.1 },
  searchCone: { min: 1, max: 60, default: 10 },
  searchTolerance: { min: 0.005, max: 0.25, default: 0.05 },
  searchQuality: { choices: ['fast', 'fine'], default: 'fine' },
  colorMode: { choices: ['bands', 'continuous'], default: 'bands' },
  colorMax: { choices: [0.5, 1, 2, 5], default: 1 },
  // Preparation guide: wall thickness, clearance to the teeth, and grid spacing, in mm.
  shellThickness: { min: 1, max: 4, default: 2 },
  shellGap: { min: 0, max: 0.3, default: 0.08 },
  shellCell: { choices: [0.15, 0.1, 0.075], default: 0.1 },
});
// Settings added after cases were first saved; an older case gets their defaults.
export const LATER_SETTINGS = Object.freeze(['shellThickness', 'shellGap', 'shellCell']);

// Display toggles, all on by default.
export const TOGGLES = Object.freeze(['showHeat', 'showArrow', 'showInitialSurvey', 'showCurrentSurvey']);

export function isValidSetting(key, value) {
  const spec = SETTINGS[key];
  if (spec.choices) return spec.choices.includes(value);
  return Number.isFinite(value) && value >= spec.min && value <= spec.max;
}

// `value` as a number when it is a valid setting, otherwise the default.
export function numberSetting(key, value) {
  const n = Number(value);
  return isValidSetting(key, n) ? n : SETTINGS[key].default;
}

// Bring settings saved by an older version up to date. Returns a new object.
export function upgradeSettings(settings, applicationVersion) {
  const upgraded = { ...settings };
  // Toggles added after a case was saved start visible.
  for (const key of TOGGLES) if (typeof upgraded[key] !== 'boolean') upgraded[key] = true;
  // Version 0.13.0 hid the initial line unconditionally; restore the comparison on upgrade.
  if (applicationVersion === '0.13.0') upgraded.showInitialSurvey = true;
  return upgraded;
}
