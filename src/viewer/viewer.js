import * as THREE from '../../vendor/three.module.js';
import { FreeRotationControls } from '../free-rotation-controls.js';

// The 3D view: WebGL renderer, orthographic camera, lights and rotation controls.
// `radius` is the bounding radius of the current model; it sets the frustum and clip planes.
// The constructor throws if WebGL is unavailable.
export class Viewer {
  constructor(container) {
    this.container = container;
    this.radius = 30;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-40, 40, 40, -40, 0.01, 10000);
    this.camera.up.set(0, 0, 1);
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(0, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    this.renderer = renderer;
    this.canvas = renderer.domElement;
    container.appendChild(this.canvas);
    this.controls = new FreeRotationControls(this.camera, this.canvas);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9cae9f, 1.7));
    const light = new THREE.DirectionalLight(0xfff6e4, 2.0);
    light.position.set(-25, -35, 65);
    const fill = new THREE.DirectionalLight(0xe1f1ed, 0.7);
    fill.position.set(30, 20, 25);
    this.scene.add(light, fill);

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    // Called with the pointerup event of a left click that did not drag.
    this.onTap = null;
    this.#watchTaps();
    new ResizeObserver(() => this.resize()).observe(container);
  }

  // The direction the camera looks back along (from the model towards the viewer).
  viewDirection() {
    return this.camera.getWorldDirection(new THREE.Vector3()).negate().toArray();
  }

  up() {
    return this.camera.up.toArray();
  }

  resize() {
    const { width, height } = this.container.getBoundingClientRect(),
      aspect = width / Math.max(1, height);
    const extent = this.radius * 1.38;
    this.controls.setFrustum(aspect < 1 ? extent : extent * aspect, aspect < 1 ? extent / aspect : extent);
    this.renderer.setSize(width, height, false);
  }

  setView(vector, up = [0, 0, 1], reset = true) {
    this.camera.near = Math.max(0.001, this.radius / 1000);
    this.camera.far = this.radius * 50;
    this.controls.setView(vector, up, { reset, distance: this.radius * 3.5 });
    this.resize();
  }

  // The nearest intersection with `object` under a client-space point, if any.
  pick(clientX, clientY, object) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      (-(clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.intersectObject(object)[0];
  }

  start() {
    this.renderer.setAnimationLoop(() => this.renderer.render(this.scene, this.camera));
  }

  dispose() {
    this.controls.dispose();
  }

  #watchTaps() {
    let down = null;
    const moved = (e) => Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0) down = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (down && (e.pointerId !== down.id || moved(e))) down.moved = true;
    });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || e.button !== 0 || down.id !== e.pointerId) return;
      const dragged = down.moved || moved(e);
      down = null;
      if (!dragged) this.onTap?.(e);
    });
    this.canvas.addEventListener('pointercancel', () => (down = null));
  }
}
