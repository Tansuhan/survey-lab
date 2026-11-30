import * as THREE from '../../vendor/three.module.js';
import { BASE_COLOR } from '../survey-display.js';
import { createSurveyMaterial } from '../survey-material.js';
import { disposeGroup } from './dispose.js';

// What the analysis draws in the scene: the model mesh with its undercut heat map, the
// insertion-direction arrow, the survey lines and the probe marker.

const HEAT_STOPS = [BASE_COLOR, '#57bca9', '#e3cc69', '#e99952', '#cc6656'].map((c) => new THREE.Color(c));

// Per-vertex RGB for undercut depths: zero is the base colour, `max` and deeper the last stop.
export function heatColors(depths, max) {
  const out = new Float32Array(depths.length * 3),
    c = new THREE.Color();
  for (let i = 0; i < depths.length; i++) {
    const d = depths[i],
      t = Math.min(1, d / max) * 4,
      k = Math.min(3, Math.floor(t));
    if (d === 0) c.copy(HEAT_STOPS[0]);
    else c.copy(HEAT_STOPS[k]).lerp(HEAT_STOPS[k + 1], t - k);
    out[i * 3] = c.r;
    out[i * 3 + 1] = c.g;
    out[i * 3 + 2] = c.b;
  }
  return out;
}

// Survey line records, drawn over the model in this order.
const SURVEY_LINES = [
  ['initial', '#273330', 3],
  ['evaluation', '#a14379', 4],
];
const PROBE_COLOR = 0xb97144;

export class SurveyLayers {
  constructor(scene) {
    this.scene = scene;
    this.model = null;
    this.arrow = new THREE.Group();
    this.probe = new THREE.Group();
    this.lines = new THREE.Group();
    scene.add(this.arrow, this.probe, this.lines);
  }

  // Replace the model mesh, disposing the old one. Returns the new mesh.
  setModel(geometry) {
    if (this.model) {
      this.scene.remove(this.model);
      this.model.geometry.dispose();
      this.model.material.dispose();
    }
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('undercutDepth', new THREE.BufferAttribute(new Float32Array(count), 1));
    this.model = new THREE.Mesh(geometry, createSurveyMaterial());
    this.scene.add(this.model);
    return this.model;
  }

  // Per-vertex depths that the survey material classifies into bands.
  setDepths(depths) {
    this.model.geometry.setAttribute('undercutDepth', new THREE.BufferAttribute(depths, 1));
  }

  // Colour the model by depth, or show it plain while keeping the colours ready.
  paintHeat(depths, { enabled, bands, max }) {
    const material = this.model.material;
    material.vertexColors = enabled;
    material.color.set(enabled ? 0xffffff : BASE_COLOR);
    material.userData.bandMode.value = enabled && bands ? 1 : 0;
    material.needsUpdate = true;
    this.model.geometry.setAttribute('color', new THREE.BufferAttribute(heatColors(depths, max), 3));
  }

  clearHeat() {
    if (!this.model) return;
    const material = this.model.material;
    material.userData.bandMode.value = 0;
    material.vertexColors = false;
    material.color.set(BASE_COLOR);
    material.needsUpdate = true;
  }

  // `positions` are marker triangles in original model coordinates; `offset` is the model centre.
  setArrow(positions, offset) {
    this.clearArrow();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
    geometry.translate(-offset[0], -offset[1], -offset[2]);
    geometry.computeVertexNormals();
    const arrow = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ color: 0x367e70, roughness: 0.6, metalness: 0.05 }),
    );
    arrow.name = 'Insertion direction — tail to tip';
    this.arrow.add(arrow);
  }

  clearArrow() {
    disposeGroup(this.arrow);
  }

  // `surveys` maps a record name to line-segment positions, or null when it has none.
  setSurveyLines(surveys) {
    this.clearSurveyLines();
    for (const [record, color, order] of SURVEY_LINES) {
      const positions = surveys[record];
      if (!positions) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const material = new THREE.LineBasicMaterial({
        color,
        depthTest: true,
        depthWrite: false,
        toneMapped: false,
      });
      const line = new THREE.LineSegments(geometry, material);
      line.userData.record = record;
      line.renderOrder = order;
      this.lines.add(line);
    }
  }

  // `visible` maps a record name to whether its line shows.
  setSurveyVisibility(visible) {
    this.lines.children.forEach((line) => (line.visible = !!visible[line.userData.record]));
  }

  clearSurveyLines() {
    disposeGroup(this.lines);
  }

  // A dot at the probed point, plus the undercut gap to `endpoint` when there is one.
  showProbe(value, radius) {
    this.clearProbe();
    const material = new THREE.MeshBasicMaterial({ color: PROBE_COLOR, depthTest: false });
    const point = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12), material);
    point.position.fromArray(value.point);
    point.renderOrder = 10;
    this.probe.add(point);
    if (value.depth > 0) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(...value.point),
          new THREE.Vector3(...value.endpoint),
        ]),
        new THREE.LineBasicMaterial({ color: PROBE_COLOR, depthTest: false }),
      );
      line.renderOrder = 10;
      this.probe.add(line);
    }
  }

  clearProbe() {
    disposeGroup(this.probe);
  }
}
