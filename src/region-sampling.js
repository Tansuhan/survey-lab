// Turns a marked region into the sampled surface that the direction search and the
// requirement checklist measure. Pure.
import { sampleCenteredRegion, sampleRegionTriangles } from './regions.js';
import { regionSpec } from './requirements.js';

// Retention regions keep their centre and central samples (the clasp tip belongs there).
// Guiding planes and clearance paths are judged over their whole surface, so they only
// need an even sample of it.
export function sampleRegion(positions, region, limit = 80) {
  const { kind, support, limitMm } = regionSpec(region),
    spec = { kind, support, limitMm },
    base = { id: region.id, ...spec, targetMm: region.targetMm };
  if (spec.kind === 'retention') return { ...base, ...sampleCenteredRegion(positions, region.faces, limit) };
  return { ...base, triangles: sampleRegionTriangles(positions, region.faces, limit) };
}
