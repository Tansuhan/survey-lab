import * as THREE from '../../vendor/three.module.js';
import { refineGeometry } from '../models.js';

export const MAX_STL_BYTES = 100 * 1024 * 1024;

// Checks a chosen file before reading it. Throws with the message to show.
export function checkSTLFile(file) {
  if (!/\.stl$/i.test(file.name)) throw new Error('請選擇 .stl 格式的模型');
  if (file.size > MAX_STL_BYTES) throw new Error('檔案超過 100 MB，請先降低網格密度');
  if (file.size < 15) throw new Error('STL 檔案不完整');
}

// Parses STL bytes. A binary STL's face count is checked against its length first, so a
// damaged header cannot make the parser allocate huge arrays.
export function parseSTL(buffer, parse) {
  const ascii = new TextDecoder().decode(buffer.slice(0, 80)).trimStart().startsWith('solid');
  if (buffer.byteLength >= 84) {
    const count = new DataView(buffer).getUint32(80, true);
    if (!ascii && 84 + 50 * count > buffer.byteLength) throw new Error('二進位 STL 的面數與檔案長度不一致');
  }
  return parse(buffer);
}

// The analysis mesh for a source model: scaled to mm, centred on its bounding box, and
// refined so no edge is much longer than 1/85 of the model. A case supplies its saved
// analysis positions instead, so the restored mesh matches its saved results exactly.
// Returns { geometry, offset (the original centre), size }; `source` is left unchanged.
export function prepareModelGeometry(source, scale, analysisPositions = null) {
  let g = source.clone();
  g.scale(scale, scale, scale);
  g.computeBoundingBox();
  const box = g.boundingBox.clone(),
    center = box.getCenter(new THREE.Vector3()),
    size = box.getSize(new THREE.Vector3());
  g.translate(-center.x, -center.y, -center.z);
  if (analysisPositions) {
    g.dispose();
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(analysisPositions, 3));
  } else {
    const refineLength = Math.max(0.3, Math.max(size.x, size.y, size.z) / 85);
    g = refineGeometry(g, refineLength);
  }
  g.computeVertexNormals();
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return { geometry: g, offset: center.toArray(), size: size.toArray() };
}
