import { Vector3 } from '../../vendor/three.module.js';
import { decodeCase } from '../case-file.js';
import { upgradeSettings } from '../settings-schema.js';

// Reject meshes the viewer and analysis cannot handle. Disposes the geometry before throwing.
export function validateGeometry(g) {
  const pos = g.getAttribute('position');
  if (!pos || pos.count < 3 || pos.count % 3) {
    g.dispose();
    throw new Error('STL 沒有有效的三角網格');
  }
  if (pos.count > 6000000) {
    g.dispose();
    throw new Error('模型超過 200 萬三角面，請先降低網格密度');
  }
  for (const v of pos.array)
    if (!Number.isFinite(v)) {
      g.dispose();
      throw new Error('STL 含有無效座標');
    }
  g.computeBoundingSphere();
  if (!Number.isFinite(g.boundingSphere.radius) || g.boundingSphere.radius < 1e-6) {
    g.dispose();
    throw new Error('模型尺寸無效');
  }
}

// Decode a .rpdcase buffer and check that its embedded STL, saved centre and analysis
// mesh agree with each other. `parseSTL` turns the STL bytes into a BufferGeometry.
export function prepareCase(buffer, parseSTL) {
  const data = decodeCase(buffer),
    geometry = parseSTL(data.model.stl);
  validateGeometry(geometry);
  const scaled = geometry.clone();
  scaled.scale(data.model.scale, data.model.scale, data.model.scale);
  scaled.computeBoundingBox();
  const box = scaled.boundingBox,
    center = box.getCenter(new Vector3()),
    size = box.getSize(new Vector3()),
    tolerance = Math.max(size.length() * 1e-5, 1e-5);
  scaled.dispose();
  if (center.toArray().some((x, i) => Math.abs(x - data.model.offset[i]) > tolerance)) {
    geometry.dispose();
    throw new Error('案例原模型與座標中心不相符');
  }
  const min = box.min.toArray(),
    max = box.max.toArray(),
    offset = center.toArray();
  for (let i = 0; i < data.mesh.length; i++)
    if (
      data.mesh[i] + offset[i % 3] < min[i % 3] - tolerance ||
      data.mesh[i] + offset[i % 3] > max[i % 3] + tolerance
    ) {
      geometry.dispose();
      throw new Error('案例分析網格與原模型不相符');
    }
  // Settings from older versions are brought up to date here, once, for every loading path.
  return { data: { ...data, settings: upgradeSettings(data.settings, data.applicationVersion) }, geometry };
}
