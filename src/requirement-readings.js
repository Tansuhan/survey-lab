// Readings for the requirement checklist: every marked region measured for the analysed
// direction and, when available, for zero tilt. Runs in the analysis worker.
import { bestRegionContact } from './optimization.js';
import { measureSurface, regionSpec } from './requirements.js';

function reading(grid, region, toleranceMm) {
  const surface = measureSurface(grid, region.triangles);
  if (region.kind !== 'retention') return surface;
  const contact = bestRegionContact(grid, region, { refine: true, toleranceMm });
  return {
    depthMm: contact.depthMm,
    errorMm: contact.errorMm,
    centerDepthMm: contact.centerDepthMm,
    point: contact.point,
    maxDepthMm: surface.maxDepthMm,
  };
}

// regions: sampled regions, { id, kind?, targetMm?, support?, limitMm?, triangles, ... }.
// Returns { cellMm, rows: [{ regionId, kind, support, limitMm, targetMm, current, zero }] }.
export function measureRequirements({ grid, zeroGrid = null, regions, toleranceMm }) {
  return {
    cellMm: grid.cell,
    rows: regions.map((input) => {
      const region = { ...input, ...regionSpec({ ...input, cut: null }) };
      return {
        regionId: region.id,
        kind: region.kind,
        support: region.support,
        limitMm: region.limitMm,
        targetMm: region.targetMm,
        current: reading(grid, region, toleranceMm),
        zero: zeroGrid ? reading(zeroGrid, region, toleranceMm) : null,
      };
    }),
  };
}
