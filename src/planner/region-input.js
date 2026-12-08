import * as THREE from '../../vendor/three.module.js';
import { surfaceTopology, brushPatch } from '../regions.js';

const $ = (id) => document.getElementById(id);
export const BRUSH_RADIUS_MM = 0.5;
export const MODES = ['navigate', 'paint', 'erase', 'landmark'];
// How far the mouse may move between press and release and still count as a click.
export const CLICK_SLOP_PX = 5;

// Mouse and keyboard input on the 3D canvas for marking regions and picking landmarks.
//
// Its handlers listen in the capture phase, ahead of the camera controls and the point probe.
// A gesture it takes calls stopImmediatePropagation, so the camera never sees it; anything it
// leaves alone (plain drags, wheel, Ctrl/Meta, middle button) reaches the camera unchanged.
//
// Modes: 'navigate' (Alt+left paints, Alt+right erases the selected region), 'paint' and
// 'erase' (plain left drag edits), 'landmark' (a left click picks a point on the model; a
// left drag still turns the view, unless the host follows it as a drag of its own).
//
// host: {
//   getBusy(), getMesh(), getLocked?(), hasInitial(), isRegionStep?(),
//   onEdit(region)        faces of a region changed during a stroke
//   onEditEnd()           a stroke ended (the undo list may have changed)
//   onLandmarkPick(point, faceIndex), onLandmarkEnd()
//   onLandmarkDown?({ point, x, y })   a left press on the model in landmark mode; return true
//                                     to follow it as a drag instead of a pick
//   onModeChange?(mode)
//   canGrab?({ x, y })  whether a press here would be grabbed (shown by the cursor). The host
//                       decides in which workflow steps there is anything to grab.
//   onGrab?({ x, y })   a plain left press in navigate mode; return true to follow it as a
//                       drag (reported like a landmark drag) instead of turning the view
//   onLandmarkMove?({ x, y }), onLandmarkUp?()   the rest of that drag
// }
export class RegionInput {
  constructor({ canvas, camera, cursor, model, host }) {
    Object.assign(this, { canvas, camera, cursor, model, host });
    this.mode = 'navigate';
    this.topology = null;
    this.stroke = null;
    this.editPointer = null;
    this.landmarkPointer = null;
    this.landmarkClick = null;
    this.grabHover = false;
    this.landmarkDragging = false;
    this.pointerInside = false;
    this.altHeld = false;
    this.altCaptured = false;
    this.pointerPosition = null;
    this.navigationDragging = false;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
  }

  attach(win = window, doc = document) {
    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', (e) => this.pointerDown(e), true);
    canvas.addEventListener('pointermove', (e) => this.pointerMove(e), true);
    canvas.addEventListener('pointerup', (e) => this.pointerEnd(e), true);
    canvas.addEventListener('pointercancel', (e) => this.pointerEnd(e), true);
    canvas.addEventListener('pointerenter', (e) => {
      this.pointerInside = true;
      this.updatePointerHint(e);
    });
    canvas.addEventListener('pointerleave', () => {
      this.pointerInside = false;
      this.cursor.hidden = true;
      this.updateInputHint();
    });
    canvas.addEventListener('lostpointercapture', (e) => this.finishStroke(e.pointerId));
    win.addEventListener('keydown', (e) => this.keyDown(e), true);
    win.addEventListener('keyup', (e) => this.keyUp(e), true);
    for (const name of ['pointerup', 'pointercancel'])
      win.addEventListener(
        name,
        (e) => {
          if (e.target !== canvas && this.editPointer?.id === e.pointerId) this.pointerEnd(e);
        },
        true,
      );
    win.addEventListener('blur', () => this.cancelEditing());
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) this.cancelEditing();
    });
  }

  // A new mesh: drop its face adjacency and any gesture in progress.
  reset() {
    this.cancelEditing();
    this.landmarkPointer = null;
    this.topology = null;
    this.stroke = null;
  }

  setMode(mode) {
    // Leaving landmark mode ends occlusal point picking.
    if (this.mode === 'landmark' && mode !== 'landmark') this.host.onLandmarkEnd?.();
    this.finishStroke();
    this.mode = mode;
    this.host.onModeChange?.(mode);
    this.cursor.hidden = true;
    this.updateInputHint();
  }

  // Leaving the workflow step: finish any stroke (keeping its draft) and release pointers.
  changeStep() {
    this.cancelEditing();
    const id = this.landmarkPointer;
    this.landmarkPointer = null;
    if (id != null && this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
  }

  regionEditingEnabled() {
    return this.host.isRegionStep?.() !== false;
  }

  canShortcut() {
    return (
      this.regionEditingEnabled() &&
      this.mode !== 'landmark' &&
      this.host.hasInitial() &&
      !!this.model.selected() &&
      !this.host.getBusy()
    );
  }

  updateInputHint() {
    const editing =
      this.stroke?.mode ||
      (this.pointerInside && this.altHeld && !this.navigationDragging && this.canShortcut() ? 'paint' : null);
    this.canvas.style.cursor =
      this.mode === 'landmark' || editing || this.mode !== 'navigate'
        ? 'crosshair'
        : this.grabHover
          ? 'move'
          : 'grab';
    const active = this.model.active;
    const hint = this.host.getLocked?.()
      ? '方向已鎖定 · 可旋轉觀察'
      : this.mode === 'landmark'
        ? '左鍵點選 · 左鍵拖曳旋轉'
        : !this.regionEditingEnabled()
          ? '區域標記請至步驟 3'
          : this.editPointer && !this.stroke
            ? '放開滑鼠後繼續'
            : this.stroke
              ? `${this.stroke.mode === 'erase' ? '擦除' : '塗抹'} ${this.model.label(this.stroke.id)} · 放開即結束`
              : this.model.selected()
                ? `${this.model.label(active)} · Alt＋左鍵塗抹／右鍵擦除`
                : 'Alt＋左鍵塗抹／右鍵擦除';
    if ($('region-mode-hint').textContent !== hint) $('region-mode-hint').textContent = hint;
    this.cursor.classList.toggle('erasing', editing === 'erase' || (!editing && this.mode === 'erase'));
    if (!editing && !['paint', 'erase'].includes(this.mode)) this.cursor.hidden = true;
  }

  keyDown(e) {
    if (
      e.key !== 'Alt' ||
      e.ctrlKey ||
      e.metaKey ||
      !this.pointerInside ||
      !this.canShortcut() ||
      e.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')
    )
      return;
    e.preventDefault();
    this.altHeld = true;
    this.altCaptured = true;
    this.updateInputHint();
    this.showBrush();
  }

  keyUp(e) {
    if (e.key !== 'Alt' || e.altKey) return;
    if (this.altCaptured) e.preventDefault();
    this.altCaptured = false;
    this.altHeld = false;
    // Keep owning this pointer until mouse-up, so releasing Alt mid-stroke can
    // never turn the remaining drag into camera movement or a point probe.
    if (this.editPointer?.temporary) this.finishStroke(this.editPointer.id, true);
    this.cursor.hidden = true;
    this.updateInputHint();
  }

  cancelEditing() {
    this.finishStroke();
    const id = this.editPointer?.id;
    this.editPointer = null;
    if (id !== undefined && this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
    this.altHeld = false;
    this.altCaptured = false;
    this.pointerInside = false;
    this.pointerPosition = null;
    this.navigationDragging = false;
    this.cursor.hidden = true;
    this.updateInputHint();
  }

  updatePointerHint(e) {
    this.pointerPosition = [e.clientX, e.clientY];
    this.altHeld = !!e.altKey && !e.ctrlKey && !e.metaKey;
    this.updateInputHint();
    this.showBrush();
  }

  // The brush outline follows the pointer whenever a click would edit.
  showBrush() {
    if (
      this.navigationDragging ||
      !this.pointerInside ||
      !this.pointerPosition ||
      this.host.getBusy() ||
      this.mode === 'landmark' ||
      (!this.stroke && !(['paint', 'erase'].includes(this.mode) || (this.altHeld && this.canShortcut()))) ||
      (this.editPointer && !this.stroke)
    ) {
      this.cursor.hidden = true;
      return;
    }
    const rect = this.canvas.getBoundingClientRect(),
      diameter =
        (BRUSH_RADIUS_MM * 2 * rect.height * this.camera.zoom) / (this.camera.top - this.camera.bottom);
    Object.assign(this.cursor.style, {
      width: diameter + 'px',
      height: diameter + 'px',
      left: this.pointerPosition[0] - rect.left + 'px',
      top: this.pointerPosition[1] - rect.top + 'px',
      borderColor: this.model.selected()?.color || '#367e70',
    });
    this.cursor.hidden = false;
  }

  hit(e) {
    const mesh = this.host.getMesh();
    if (!mesh) return null;
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      (-(e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.intersectObject(mesh)[0] || null;
  }

  pointerDown(e) {
    if (this.host.getBusy()) return;
    if (this.mode === 'landmark') {
      // Only the left button picks; the others are left to the camera.
      if (e.button !== 0) return;
      const hit = this.hit(e),
        dragging =
          !!hit && !!this.host.onLandmarkDown?.({ point: hit.point.toArray(), x: e.clientX, y: e.clientY });
      if (!dragging) {
        // The camera gets this press too: dragging turns the view as usual, and only a
        // release without a drag picks the point.
        this.landmarkClick = { id: e.pointerId, x: e.clientX, y: e.clientY, hit };
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      this.landmarkPointer = e.pointerId;
      this.landmarkDragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (this.editPointer && !this.canvas.hasPointerCapture(this.editPointer.id)) {
      this.finishStroke();
      this.editPointer = null;
    }
    if (this.editPointer) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const temporary = e.pointerType !== 'touch' && e.altKey && !e.ctrlKey && !e.metaKey && this.canShortcut();
    const mode = temporary
      ? e.button === 0
        ? 'paint'
        : e.button === 2
          ? 'erase'
          : null
      : this.regionEditingEnabled() &&
          !e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.shiftKey &&
          e.button === 0 &&
          ['paint', 'erase'].includes(this.mode)
        ? this.mode
        : null;
    if (
      !mode &&
      this.mode === 'navigate' &&
      e.button === 0 &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      this.host.onGrab?.({ x: e.clientX, y: e.clientY })
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.landmarkPointer = e.pointerId;
      this.landmarkDragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (!mode) {
      this.navigationDragging = true;
      this.cursor.hidden = true;
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    this.editPointer = { id: e.pointerId, button: e.button, temporary };
    this.altCaptured ||= temporary;
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(e.pointerId);
    this.pointerInside = true;
    this.updatePointerHint(e);
    const region = this.model.selected(),
      hit = this.hit(e);
    if (!region || !hit) return;
    if (!this.topology)
      this.topology = surfaceTopology(this.host.getMesh().geometry.getAttribute('position').array);
    this.stroke = {
      id: region.id,
      pointerId: e.pointerId,
      mode,
      before: new Set(region.faces),
      outline: region.outline,
      last: [e.clientX, e.clientY],
    };
    this.paint(hit);
    this.updateInputHint();
    this.showBrush();
  }

  pointerMove(e) {
    if (this.landmarkPointer === e.pointerId && this.landmarkDragging) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.host.onLandmarkMove?.({ x: e.clientX, y: e.clientY });
      return;
    }
    // Over something a press would grab, the cursor says so before the button goes down.
    if (this.mode === 'navigate' && !e.buttons && this.host.canGrab)
      this.grabHover = !!this.host.canGrab({ x: e.clientX, y: e.clientY });
    const click = this.landmarkClick;
    // Once the pointer has left the press point it is a drag of the view, wherever it ends.
    if (click?.id === e.pointerId && Math.hypot(e.clientX - click.x, e.clientY - click.y) >= CLICK_SLOP_PX)
      click.moved = true;
    this.updatePointerHint(e);
    if (this.editPointer?.id !== e.pointerId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const released = e.buttons !== undefined && !(e.buttons & (this.editPointer.button === 2 ? 2 : 1));
    if (released || (this.editPointer.temporary && !e.altKey) || this.host.getBusy()) {
      this.finishStroke(e.pointerId, true);
      this.cursor.hidden = true;
      this.updateInputHint();
      return;
    }
    if (!this.stroke) return;
    const [x, y] = this.stroke.last;
    if (Math.hypot(e.clientX - x, e.clientY - y) < 3) return;
    this.stroke.last = [e.clientX, e.clientY];
    const hit = this.hit(e);
    if (hit) this.paint(hit);
    this.showBrush();
  }

  paint(hit) {
    const region = this.model.get(this.stroke?.id);
    if (!region) return;
    const faces = brushPatch(this.topology, hit.faceIndex, hit.point.toArray(), BRUSH_RADIUS_MM);
    if (this.model.brush(region.id, faces, this.stroke.mode)) this.host.onEdit?.(region);
  }

  pointerEnd(e) {
    this.navigationDragging = false;
    const click = this.landmarkClick;
    if (click?.id === e.pointerId) {
      this.landmarkClick = null;
      if (
        e.type !== 'pointercancel' &&
        this.mode === 'landmark' &&
        !click.moved &&
        Math.hypot(e.clientX - click.x, e.clientY - click.y) < CLICK_SLOP_PX
      ) {
        // A click: keep it from the point probe, and let the camera drop the pointer.
        e.preventDefault();
        e.stopImmediatePropagation();
        if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
        if (click.hit) this.host.onLandmarkPick?.(click.hit.point.toArray(), click.hit.faceIndex);
      }
      return;
    }
    if (this.landmarkPointer === e.pointerId) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.landmarkPointer = null;
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      if (this.landmarkDragging) {
        this.landmarkDragging = false;
        this.host.onLandmarkUp?.();
      }
      return;
    }
    if (this.editPointer?.id === e.pointerId) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.finishStroke(e.pointerId);
      this.editPointer = null;
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      this.cursor.hidden = true;
      this.updateInputHint();
    }
  }

  // Ends the stroke of `pointerId` as one undo step. keepCapture: keep owning the pointer
  // until mouse-up, so the rest of the drag is still swallowed.
  finishStroke(pointerId = this.stroke?.pointerId, keepCapture = false) {
    if (!this.stroke || this.stroke.pointerId !== pointerId) return;
    const stroke = this.stroke;
    this.stroke = null;
    this.model.commitEdit(stroke.id, stroke.before, stroke.outline);
    if (!keepCapture && this.canvas.hasPointerCapture(pointerId))
      this.canvas.releasePointerCapture(pointerId);
    this.host.onEditEnd?.();
  }
}
