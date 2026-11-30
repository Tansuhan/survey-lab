import { MM_PER_INCH } from '../survey-display.js';

// Model name without its .stl extension and with characters Windows forbids in file names replaced.
export function exportBaseName(name) {
  return name.replace(/\.stl$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

export const REPORT_LIMITATIONS = Object.freeze([
  'Approximate global directional block-out distance, not a validated clinical undercut gauge.',
  'Includes other teeth and the model base; no tooth segmentation.',
  'Lateral grid and axial level sampling may miss small features.',
  'Survey lines are mesh-based approximations.',
  'No framework collision simulation or clinical path optimization.',
]);

// The survey-analysis.json export. `direction` is the withdrawal direction (the analysis
// convention); the report also states the insertion direction, which is its opposite.
export function buildAnalysisReport({
  version,
  timestamp = new Date().toISOString(),
  locked,
  model,
  demo,
  scale,
  offset,
  direction,
  marker,
  display,
  planning,
  stats,
  probe,
}) {
  return {
    application: 'RPD Survey Lab',
    version,
    timestamp,
    directionLocked: locked,
    model,
    synthetic: demo,
    unitScaleMm: scale,
    originalCenterMm: offset,
    insertionDirection: direction.map((v) => -v),
    withdrawalDirection: direction,
    directionMarker: marker
      ? {
          tailOriginalMm: marker.tail,
          tipOriginalMm: marker.tip,
          lengthMm: marker.lengthMm,
          arrowTipMeaning: 'insertion',
        }
      : null,
    display: {
      colorMode: display.colorMode,
      heatVisible: display.heatVisible,
      continuousMaxMm: display.continuousMaxMm,
      surveyLines: {
        initialVisible: display.initialSurveyVisible,
        currentVisible: display.currentSurveyVisible,
        record: 'evaluation',
        method: 'averaged-normal-zero-with-visibility-filter-v1',
      },
    },
    planning,
    stats,
    probe: probe ? { ...probe, depthInch: probe.depth / MM_PER_INCH } : null,
    limitations: [...REPORT_LIMITATIONS],
  };
}
