import { EventDispatcher, Matrix4, Quaternion, Vector2, Vector3, MathUtils } from '../vendor/three.module.js';

const axes = { pitch: new Vector3(1, 0, 0), yaw: new Vector3(0, 1, 0), roll: new Vector3(0, 0, 1) };
const origin = new Vector3();

// Quaternion camera rotation about a fixed model-space pivot. Screen pan is an
// orthographic projection offset, so panning never moves the rotation pivot.
// Inputs are applied immediately; there is no velocity or damping state.
export class FreeRotationControls extends EventDispatcher {
  constructor(camera, domElement = null) {
    super();
    if (!camera.isOrthographicCamera) throw new Error('FreeRotationControls requires an orthographic camera');
    this.camera = camera;
    this.domElement = domElement;
    this.enabled = true;
    this.pivot = new Vector3();
    this.orientation = camera.quaternion.clone();
    this.distance = camera.position.length() || 100;
    this.pan = new Vector2();
    this.halfWidth = 40;
    this.halfHeight = 40;
    this.minZoom = 0.15;
    this.maxZoom = 35;
    this.degreesPerPixel = 0.35;
    // While the left button is busy picking points on the model, the right button rotates
    // instead of panning, so the far side of a tooth can still be reached.
    this.rightRotates = false;
    // A mouse drag shorter than this many pixels does nothing, so that a click meant to pick a
    // point does not nudge the view. 0 = every movement counts.
    this.clickSlop = 0;
    this.pointers = new Map();
    this.bindings = [];
    this.previousTouchAction = domElement?.style.touchAction;
    if (domElement) {
      const on = (name, fn, options) => {
        domElement.addEventListener(name, fn, options);
        this.bindings.push([name, fn, options]);
      };
      domElement.style.touchAction = 'none';
      on('pointerdown', (e) => this.pointerDown(e));
      on('pointermove', (e) => this.pointerMove(e));
      on('pointerup', (e) => this.pointerEnd(e));
      on('pointercancel', (e) => this.pointerEnd(e));
      on('lostpointercapture', (e) => this.pointerEnd(e));
      on(
        'wheel',
        (e) => {
          if (!this.enabled) return;
          e.preventDefault();
          this.dispatchEvent({ type: 'start' });
          const mode = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height() : 1;
          this.zoomBy(Math.exp(-e.deltaY * mode * 0.0015 * (e.shiftKey ? 0.2 : 1)));
          this.dispatchEvent({ type: 'end' });
        },
        { passive: false },
      );
      on('contextmenu', (e) => e.preventDefault());
    }
    this.sync();
  }
  height() {
    return Math.max(1, this.domElement?.clientHeight || 800);
  }
  width() {
    return Math.max(1, this.domElement?.clientWidth || 800);
  }
  setFrustum(halfWidth, halfHeight) {
    this.halfWidth = halfWidth;
    this.halfHeight = halfHeight;
    this.sync();
  }
  setView(direction, up = [0, 0, 1], { reset = true, distance = this.distance } = {}) {
    const back = new Vector3(...direction);
    if (!Number.isFinite(back.length()) || back.lengthSq() < 1e-20) throw new Error('檢視方向無效');
    back.normalize();
    const viewUp = new Vector3(...up).normalize();
    if (viewUp.lengthSq() < 1e-20 || Math.abs(back.dot(viewUp)) > 0.999999) {
      viewUp.set(0, 1, 0);
      if (Math.abs(back.dot(viewUp)) > 0.999999) viewUp.set(1, 0, 0);
    }
    this.orientation.setFromRotationMatrix(new Matrix4().lookAt(back, origin, viewUp)).normalize();
    this.distance = distance;
    if (reset) {
      this.pan.set(0, 0);
      this.camera.zoom = 1;
    }
    this.sync();
  }
  rotate(axis, degrees) {
    if (!axes[axis] || !Number.isFinite(degrees)) throw new Error('旋轉角度無效');
    this.orientation
      .multiply(new Quaternion().setFromAxisAngle(axes[axis], MathUtils.degToRad(degrees)))
      .normalize();
    this.sync();
  }
  rotatePixels(dx, dy, precise = false) {
    const speed = this.degreesPerPixel * (precise ? 0.1 : 1);
    // Rotation vector in current screen axes: reversible and independent of poles.
    const vector = new Vector3(-dy, -dx, 0),
      length = vector.length();
    if (!length) return;
    this.orientation
      .multiply(
        new Quaternion().setFromAxisAngle(vector.divideScalar(length), MathUtils.degToRad(length * speed)),
      )
      .normalize();
    this.sync();
  }
  panPixels(dx, dy) {
    this.pan.x -= (dx * (2 * this.halfWidth)) / (this.width() * this.camera.zoom);
    this.pan.y += (dy * (2 * this.halfHeight)) / (this.height() * this.camera.zoom);
    this.sync();
  }
  zoomBy(factor) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.camera.zoom = MathUtils.clamp(this.camera.zoom * factor, this.minZoom, this.maxZoom);
    this.sync();
  }
  recenter() {
    this.pan.set(0, 0);
    this.camera.zoom = 1;
    this.sync();
  }
  sync() {
    const camera = this.camera;
    camera.quaternion.copy(this.orientation);
    camera.position.copy(this.pivot).add(new Vector3(0, 0, this.distance).applyQuaternion(this.orientation));
    camera.up.set(0, 1, 0).applyQuaternion(this.orientation);
    camera.left = -this.halfWidth + this.pan.x;
    camera.right = this.halfWidth + this.pan.x;
    camera.top = this.halfHeight + this.pan.y;
    camera.bottom = -this.halfHeight + this.pan.y;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    this.dispatchEvent({ type: 'change' });
  }
  pointerDown(e) {
    if (!this.enabled || ![0, 1, 2].includes(e.button)) return;
    e.preventDefault();
    this.pointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      type: e.pointerType,
      button: e.button,
      held: e.pointerType !== 'touch' && this.clickSlop > 0,
    });
    this.domElement?.setPointerCapture?.(e.pointerId);
    this.dispatchEvent({ type: 'start' });
  }
  pointerMove(e) {
    const previous = this.pointers.get(e.pointerId);
    if (!previous) return;
    if (!this.enabled) {
      previous.x = e.clientX;
      previous.y = e.clientY;
      return;
    }
    e.preventDefault();
    if (previous.held) {
      if (Math.hypot(e.clientX - previous.x, e.clientY - previous.y) < this.clickSlop) return;
      // The drag starts here, without a jump.
      previous.held = false;
      previous.x = e.clientX;
      previous.y = e.clientY;
      return;
    }
    if (previous.type === 'touch' && this.pointers.size >= 2) {
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)[1];
      const oldDistance = Math.hypot(previous.x - other.x, previous.y - other.y);
      const newDistance = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      const dx = (e.clientX - previous.x) / 2,
        dy = (e.clientY - previous.y) / 2;
      if (oldDistance > 1 && newDistance > 1) this.zoomBy(newDistance / oldDistance);
      this.panPixels(dx, dy);
    } else {
      const dx = e.clientX - previous.x,
        dy = e.clientY - previous.y;
      const pans = previous.button === 1 || (previous.button === 2 && !this.rightRotates);
      if (pans || e.ctrlKey || e.metaKey) this.panPixels(dx, dy);
      else this.rotatePixels(dx, dy, e.shiftKey);
    }
    previous.x = e.clientX;
    previous.y = e.clientY;
  }
  pointerEnd(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.domElement?.hasPointerCapture?.(e.pointerId)) this.domElement.releasePointerCapture(e.pointerId);
    if (!this.pointers.size) this.dispatchEvent({ type: 'end' });
  }
  dispose() {
    for (const [name, fn, options] of this.bindings) this.domElement.removeEventListener(name, fn, options);
    for (const id of this.pointers.keys())
      if (this.domElement?.hasPointerCapture?.(id)) this.domElement.releasePointerCapture(id);
    this.pointers.clear();
    this.bindings = [];
    if (this.domElement) this.domElement.style.touchAction = this.previousTouchAction;
  }
}
