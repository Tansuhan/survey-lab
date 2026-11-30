import * as THREE from '../vendor/three.module.js';
import { GAUGES, BASE_COLOR, SHALLOW_COLOR } from './survey-display.js';

export function createSurveyMaterial() {
  const material = new THREE.MeshStandardMaterial({
    color: BASE_COLOR,
    roughness: 0.67,
    metalness: 0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const bandMode = { value: 0 };
  material.userData.bandMode = bandMode;
  const color = (hex) =>
    'vec3(' +
    new THREE.Color(hex)
      .toArray()
      .map((n) => n.toFixed(8))
      .join(',') +
    ')';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.surveyBandMode = bandMode;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      '#include <common>\nattribute float undercutDepth;\nvarying float vUndercutDepth;',
    );
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\nvUndercutDepth = undercutDepth;',
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      '#include <common>\nuniform float surveyBandMode;\nvarying float vUndercutDepth;',
    );
    // Classify interpolated physical depth per fragment. Interpolating vertex
    // colors would blur boundaries and disagree with the contour geometry.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      if (surveyBandMode > 0.5) {
        vec3 band = ${color(BASE_COLOR)};
        if (vUndercutDepth > 0.0000001) band = ${color(SHALLOW_COLOR)};
        ${GAUGES.map((g) => `if (vUndercutDepth >= ${g.mm.toFixed(3)} - 0.0000001) band = ${color(g.fill)};`).join('\n')}
        diffuseColor.rgb = band;
      }`,
    );
  };
  material.customProgramCacheKey = () => 'survey-bands-v1';
  return material;
}
