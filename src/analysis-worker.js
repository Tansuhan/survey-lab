import { analyze, probe, isWithdrawalVisible, rasterize } from './analysis.js';
import { surveySegments } from './survey-display.js';
import { measureRequirements } from './requirement-readings.js';
// `result` holds the sampling grid of the analysed direction. `source` keeps the mesh so the
// grid can be rebuilt after a restore and so zero tilt can be measured for the checklist.
let result = null,
  source = null,
  zero = null;
function currentGrid() {
  if (!result && source?.restoredDirection) {
    result = { grid: rasterize(source.positions, source.restoredDirection, source.resolution) };
    delete result.grid.xyz;
  }
  return result?.grid ?? null;
}
// The zero-tilt grid is kept between checklist requests; it only depends on the mesh.
function zeroGrid(direction) {
  const key = direction.join(',');
  if (zero?.key !== key) {
    const grid = rasterize(source.positions, direction, source.resolution);
    delete grid.xyz;
    zero = { key, grid };
  }
  return zero.grid;
}
self.onmessage = ({ data }) => {
  try {
    if (data.type === 'restore') {
      result = null;
      zero = null;
      source = { positions: data.positions, resolution: data.resolution, restoredDirection: data.direction };
    } else if (data.type === 'analyze') {
      zero = null;
      source = { positions: data.positions, resolution: data.resolution };
      const started = performance.now();
      result = analyze(data.positions, data.direction, data.resolution, (progress, message) =>
        self.postMessage({ type: 'progress', progress: progress * 0.95, message }),
      );
      self.postMessage({ type: 'progress', progress: 99, message: '建立析量線…' });
      const survey = surveySegments(data.positions, result.grid.basis.w, (p) =>
        isWithdrawalVisible(result.grid, p),
      );
      result.stats.elapsedMs = performance.now() - started;
      self.postMessage({ type: 'result', depths: result.depths, stats: result.stats, survey }, [
        result.depths.buffer,
        survey.buffer,
      ]);
    } else if (data.type === 'probe') {
      const grid = currentGrid();
      if (grid)
        self.postMessage({ type: 'probe', requestId: data.requestId, value: probe(grid, data.point) });
    } else if (data.type === 'checklist') {
      const grid = currentGrid();
      if (!grid) return;
      // The analysed direction may itself be zero tilt; then one grid serves both readings.
      const same =
        data.zeroDirection && data.zeroDirection.every((x, k) => Math.abs(x - grid.basis.w[k]) < 1e-9);
      self.postMessage({
        type: 'checklist',
        requestId: data.requestId,
        value: measureRequirements({
          grid,
          zeroGrid: data.zeroDirection ? (same ? grid : zeroGrid(data.zeroDirection)) : null,
          regions: data.regions,
          toleranceMm: data.toleranceMm,
        }),
      });
    }
  } catch (e) {
    self.postMessage({ type: 'error', requestId: data.requestId, message: e.message || '分析失敗' });
  }
};
