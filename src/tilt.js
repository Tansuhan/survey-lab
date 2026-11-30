// Tilt of a withdrawal direction relative to zero tilt (the occlusal plane normal),
// in the terms a surveyor uses: anterior/posterior tilt and lateral tilt. Pure functions.
//
// Convention (the cast tilts, the analysing rod stays vertical):
//   anterior tilt  = the front of the cast is lowered  → the direction leans posteriorly
//   right tilt     = the patient's right side is lowered → the direction leans to the left
// `plane` is the saved occlusal plane: { direction, anterior?, arch? }. `direction` points
// out of the occlusal surfaces (toward the viewer), like every withdrawal direction here.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => {
  const length = Math.hypot(...a);
  return length > 1e-10 ? a.map((x) => x / length) : null;
};
const degrees = (radians) => (radians * 180) / Math.PI;

export const ARCHES = Object.freeze(['upper', 'lower']);
export const TILT_WARNING_DEG = 10;

// The anterior direction for a point picked on the anterior midline: from the plane centre
// to the point, flattened into the occlusal plane. Throws when the point is over the centre.
export function anteriorFromPoint(plane, point) {
  const n = unit(plane.direction),
    offset = point.map((x, k) => x - plane.center[k]),
    flat = unit(offset.map((x, k) => x - dot(offset, n) * n[k]));
  if (!flat || Math.hypot(...offset) < 1e-6) throw new Error('請點選離牙弓中心較遠的前牙中線位置');
  return flat;
}

// { n, a, s } unit vectors: zero tilt, anterior, and the side that is the patient's right on a
// lower arch (their left on an upper arch). null when no anterior direction is saved.
export function archFrame(plane) {
  const n = plane?.direction && unit(plane.direction);
  if (!n || !plane.anterior) return null;
  const a = unit(plane.anterior.map((x, k) => x - dot(plane.anterior, n) * n[k]));
  return a ? { n, a, s: cross(a, n) } : null;
}

// totalDeg is always available; the two components need the arch frame, and naming the
// lateral side needs to know which arch it is.
export function tiltAngles(direction, plane) {
  const n = plane?.direction && unit(plane.direction),
    d = direction && unit(direction);
  if (!n || !d) return null;
  const cosine = Math.max(-1, Math.min(1, dot(d, n))),
    totalDeg = cosine > 1 - 1e-12 ? 0 : degrees(Math.acos(cosine)),
    frame = archFrame(plane);
  if (!frame || cosine <= 0) return { totalDeg, anteriorDeg: null, lateralDeg: null, lateralSide: null };
  const anteriorDeg = degrees(Math.atan2(-dot(d, frame.a), cosine)),
    side = degrees(Math.atan2(-dot(d, frame.s), cosine));
  const arch = ARCHES.includes(plane.arch) ? plane.arch : null;
  return {
    totalDeg,
    anteriorDeg,
    // Positive = the patient's right side is lowered, once the arch is known.
    lateralDeg: arch === 'upper' ? -side : side,
    lateralSide: arch ? 'patient' : 'unknown',
  };
}

// The withdrawal direction with the given anterior tilt and lateral tilt (same signs as
// tiltAngles). Needs the arch frame; the lateral sign assumes a lower arch unless told.
export function tiltDirection(plane, anteriorDeg, lateralDeg) {
  const frame = archFrame(plane);
  if (!frame) throw new Error('請先標定前牙方向');
  const side = plane.arch === 'upper' ? -lateralDeg : lateralDeg,
    ta = Math.tan((anteriorDeg * Math.PI) / 180),
    ts = Math.tan((side * Math.PI) / 180);
  return unit(frame.n.map((x, k) => x - ta * frame.a[k] - ts * frame.s[k]));
}

const amount = (deg) => Math.abs(deg).toFixed(1) + '°';

// Short text such as "前傾 3.0° · 右側傾 1.5°".
export function describeTilt(tilt) {
  if (!tilt) return '';
  if (tilt.totalDeg < 0.05) return '零傾斜';
  if (tilt.anteriorDeg === null) return `偏離零傾斜 ${tilt.totalDeg.toFixed(1)}°`;
  const parts = [];
  if (Math.abs(tilt.anteriorDeg) >= 0.05)
    parts.push(`${tilt.anteriorDeg > 0 ? '前傾' : '後傾'} ${amount(tilt.anteriorDeg)}`);
  if (Math.abs(tilt.lateralDeg) >= 0.05)
    parts.push(
      tilt.lateralSide === 'patient'
        ? `${tilt.lateralDeg > 0 ? '右側傾' : '左側傾'} ${amount(tilt.lateralDeg)}`
        : `側傾 ${amount(tilt.lateralDeg)}`,
    );
  return parts.join(' · ') || '零傾斜';
}

// Standard views of the arch, each as [direction toward the viewer, screen up]:
//   occlusal  looking at the occlusal surfaces, anterior teeth toward the top of the screen
//   front, right, left  from in front of the patient and from either side, crowns upright
// front, right and left need the anterior direction; right and left are the patient's own
// sides once the arch is known (a lower arch is assumed until then). Missing views are null.
export function archViews(plane) {
  const n = plane?.direction && unit(plane.direction);
  if (!n) return { occlusal: null, front: null, right: null, left: null };
  const frame = archFrame(plane);
  if (!frame) return { occlusal: [n, plane.up ?? [0, 0, 1]], front: null, right: null, left: null };
  const upper = plane.arch === 'upper',
    crowns = upper ? n.map((x) => -x) : n,
    right = upper ? frame.s.map((x) => -x) : frame.s;
  return {
    occlusal: [n, frame.a],
    front: [frame.a, crowns],
    right: [right, crowns],
    left: [right.map((x) => -x), crowns],
  };
}
