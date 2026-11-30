import * as THREE from '../../vendor/three.module.js';

function clear(group) {
  for (const c of [...group.children]) {
    c.geometry?.dispose();
    c.material?.map?.dispose();
    c.material?.dispose();
    group.remove(c);
  }
}

// The planner's marks in the scene: painted region patches and the contact points (with
// R1, R2… labels) of an applied search candidate.
export class RegionLayers {
  constructor(scene, camera) {
    this.camera = camera;
    this.patches = new THREE.Group();
    this.contacts = new THREE.Group();
    this.outline = new THREE.Group();
    this.raycaster = new THREE.Raycaster();
    this.visibilityTimer = null;
    scene.add(this.patches, this.contacts, this.outline);
  }

  clear() {
    clear(this.patches);
    this.clearContacts();
    this.drawOutline([]);
  }

  // An outline being drawn: its route so far and its corners. The first corner is larger
  // because clicking it closes the outline.
  drawOutline(route = [], anchors = [], color = '#176a66', radius = 0.15) {
    clear(this.outline);
    addOutline(this.outline, route, anchors, color, radius, false, true);
  }

  // `positions` is the analysis mesh; each region's faces are copied out of it. A region made
  // from an outline shows that outline instead of a patch: `loops` maps its id to
  // { route, anchors } (points on the surface), and the selected one also shows its corners.
  drawPatches(regions, active, positions, loops = new Map(), radius = 0.15) {
    clear(this.patches);
    if (!positions) return;
    for (const r of regions) {
      const loop = loops.get(r.id);
      if (loop) {
        addOutline(
          this.patches,
          loop.route,
          r.id === active ? loop.anchors : [],
          r.color,
          radius,
          true,
          false,
        );
        continue;
      }
      const data = new Float32Array(r.faces.size * 9);
      let i = 0;
      for (const face of r.faces) {
        data.set(positions.subarray(face * 9, face * 9 + 9), i);
        i += 9;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data, 3));
      const material = new THREE.MeshBasicMaterial({
        color: r.color,
        transparent: true,
        opacity: r.id === active ? 0.42 : 0.26,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = 2;
      this.patches.add(mesh);
    }
  }

  clearContacts() {
    clearTimeout(this.visibilityTimer);
    clear(this.contacts);
  }

  showContacts(candidate, regions, mesh) {
    this.clearContacts();
    const radius = mesh.geometry.boundingSphere.radius;
    for (const c of candidate.contacts) {
      const region = regions.find((r) => r.id === c.regionId),
        color = region?.color || '#176a66';
      const point = new THREE.Mesh(
        new THREE.SphereGeometry(Math.max(0.1, radius * 0.01), 12, 8),
        new THREE.MeshBasicMaterial({ color }),
      );
      point.position.fromArray(c.point);
      point.renderOrder = 5;
      this.contacts.add(point);
      const label = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: new THREE.CanvasTexture(labelCanvas(`R${c.regionId}`, color)),
          depthTest: false,
          depthWrite: false,
        }),
      );
      label.position.fromArray(c.point);
      label.center.set(-0.1, -0.2);
      label.scale.set(radius * 0.2, radius * 0.1, 1);
      label.renderOrder = 6;
      this.contacts.add(label);
    }
    this.updateContactVisibility(mesh);
  }

  // While the camera moves, hide labels and re-check which are occluded once it settles.
  scheduleContactVisibility(getMesh) {
    if (!this.contacts.children.length) return;
    clearTimeout(this.visibilityTimer);
    for (const c of this.contacts.children) if (c.isSprite) c.visible = false;
    this.visibilityTimer = setTimeout(() => this.updateContactVisibility(getMesh()), 100);
  }

  // A label shows only when the model does not hide its contact point from the camera.
  updateContactVisibility(mesh) {
    if (!mesh) return;
    const distance = mesh.geometry.boundingSphere.radius * 4,
      back = this.camera.getWorldDirection(new THREE.Vector3()).negate();
    for (const label of this.contacts.children)
      if (label.isSprite) {
        this.raycaster.set(label.position.clone().addScaledVector(back, distance), back.clone().negate());
        const hit = this.raycaster.intersectObject(mesh)[0];
        label.visible = !hit || hit.distance >= distance - 0.02;
      }
  }
}

// A line along the surface, drawn as a thin square tube so that it has a width and the model
// hides the part behind it.
function tube(points, radius, closed) {
  const count = closed ? points.length : points.length - 1,
    data = [],
    a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    along = new THREE.Vector3(),
    u = new THREE.Vector3(),
    v = new THREE.Vector3(),
    corner = (centre, k) => {
      const su = k === 0 || k === 3 ? 1 : -1,
        sv = k < 2 ? 1 : -1;
      data.push(
        centre.x + (u.x * su + v.x * sv) * radius,
        centre.y + (u.y * su + v.y * sv) * radius,
        centre.z + (u.z * su + v.z * sv) * radius,
      );
    };
  for (let i = 0; i < count; i++) {
    a.fromArray(points[i]);
    b.fromArray(points[(i + 1) % points.length]);
    along.subVectors(b, a);
    if (along.lengthSq() < 1e-12) continue;
    along.normalize();
    u.set(1, 0, 0);
    if (Math.abs(along.x) > 0.9) u.set(0, 1, 0);
    u.cross(along).normalize();
    v.crossVectors(along, u);
    for (let k = 0; k < 4; k++) {
      const next = (k + 1) % 4;
      corner(a, k);
      corner(a, next);
      corner(b, next);
      corner(a, k);
      corner(b, next);
      corner(b, k);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data), 3));
  return geometry;
}

function addOutline(group, route, anchors, color, radius, closed, firstLarger) {
  const material = () => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
  if (route.length > 1) {
    const line = new THREE.Mesh(tube(route, radius * 0.5, closed), material());
    line.renderOrder = 3;
    group.add(line);
  }
  anchors.forEach((p, i) => {
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(firstLarger && !i ? radius * 1.7 : radius, 12, 8),
      material(),
    );
    dot.position.fromArray(p);
    dot.renderOrder = 3;
    group.add(dot);
  });
}

function labelCanvas(text, color) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 128, 64);
  ctx.fillStyle = 'white';
  ctx.font = 'bold 32px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 64, 32);
  return canvas;
}
