// A closed outline drawn on the model surface, and the faces it encloses. Pure functions.
//
// The outline is a list of anchors { point, face } clicked on the mesh. Each anchor snaps to
// the nearest corner of its face, consecutive anchors are joined by the shortest route along
// mesh edges, and the faces enclosed are those on the smaller side of the closed route. So
// the outline follows the surface round a tooth and does not depend on the view it was drawn in.
//
// `topology` is surfaceTopology(positions) of the same positions.

export const MIN_LOOP_POINTS = 3;
export const MAX_LOOP_POINTS = 64;
// A route that needs more vertices than this is not one tooth-sized outline.
const MAX_VISITED = 400000;

// null, or a checked copy of an outline: MIN…MAX anchors { point: [x, y, z], face }.
export function validOutline(outline, faceCount) {
  if (outline == null) return null;
  if (!Array.isArray(outline) || outline.length < MIN_LOOP_POINTS || outline.length > MAX_LOOP_POINTS)
    throw new Error('框線資料無效');
  return outline.map((a) => {
    if (
      !Array.isArray(a?.point) ||
      a.point.length !== 3 ||
      !a.point.every(Number.isFinite) ||
      !Number.isInteger(a.face) ||
      a.face < 0 ||
      a.face >= faceCount
    )
      throw new Error('框線資料無效');
    return { point: a.point.slice(), face: a.face };
  });
}

// Coordinates of the welded vertices, three per vertex; kept on the topology.
export function vertexPoints(topology, positions) {
  if (topology.points) return topology.points;
  const { faceVertices, incident } = topology,
    points = new Float32Array(incident.length * 3);
  for (let c = 0; c < faceVertices.length; c++) {
    const v = faceVertices[c] * 3;
    points[v] = positions[c * 3];
    points[v + 1] = positions[c * 3 + 1];
    points[v + 2] = positions[c * 3 + 2];
  }
  return (topology.points = points);
}

// The corner of `face` nearest to `point`, as a welded vertex.
export function nearestCorner(topology, positions, face, point) {
  const p = vertexPoints(topology, positions);
  let best = -1,
    distance = Infinity;
  for (let c = 0; c < 3; c++) {
    const v = topology.faceVertices[face * 3 + c],
      d = Math.hypot(p[v * 3] - point[0], p[v * 3 + 1] - point[1], p[v * 3 + 2] - point[2]);
    if (d < distance) {
      distance = d;
      best = v;
    }
  }
  return best;
}

// Shortest route along mesh edges between two welded vertices (A*), both ends included.
// null when they are not connected.
export function surfacePath(topology, positions, from, to) {
  if (from === to) return [from];
  const p = vertexPoints(topology, positions),
    { incident, faceVertices } = topology,
    length = (a, b) =>
      Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]),
    cost = new Map([[from, 0]]),
    previous = new Map(),
    // Binary heap of [estimate, vertex, cost so far].
    heap = [[length(from, to), from, 0]];
  const push = (item) => {
    let i = heap.push(item) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent][0] <= item[0]) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = item;
  };
  const pop = () => {
    const top = heap[0],
      last = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        let child = i * 2 + 1;
        if (child >= heap.length) break;
        if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
        if (heap[child][0] >= last[0]) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    return top;
  };
  let visited = 0;
  while (heap.length) {
    const [, v, g] = pop();
    if (g > cost.get(v)) continue;
    if (v === to) {
      const path = [to];
      while (path[path.length - 1] !== from) path.push(previous.get(path[path.length - 1]));
      return path.reverse();
    }
    if (++visited > MAX_VISITED) return null;
    for (const f of incident[v])
      for (let c = 0; c < 3; c++) {
        const u = faceVertices[f * 3 + c];
        if (u === v) continue;
        const next = g + length(v, u);
        if (next < (cost.get(u) ?? Infinity)) {
          cost.set(u, next);
          previous.set(u, v);
          push([next + length(u, to), u, next]);
        }
      }
  }
  return null;
}

// The route through all anchors in order, and back to the first when `closed`.
//   vertices  the welded vertices along the route (a closed route does not repeat its start)
//   starts    for each anchor, where its corner is in `vertices`
//   corners   the vertex each anchor snapped to
// null when two consecutive anchors are not connected.
export function loopRoute(topology, positions, anchors, closed = true) {
  const corners = anchors.map((a) => nearestCorner(topology, positions, a.face, a.point)),
    vertices = [],
    starts = [],
    // Dragging one anchor moves two segments; the others are reused.
    cache = (topology.routes ??= new Map());
  const count = closed ? corners.length : corners.length - 1;
  for (let i = 0; i < count; i++) {
    const from = corners[i],
      to = corners[(i + 1) % corners.length],
      key = from + '>' + to;
    let path = cache.get(key);
    if (path === undefined) {
      path = surfacePath(topology, positions, from, to);
      if (cache.size > 4000) cache.clear();
      cache.set(key, path);
    }
    if (!path) return null;
    starts.push(vertices.length);
    for (let k = 0; k < path.length - 1; k++) vertices.push(path[k]);
  }
  if (!closed && corners.length) {
    starts.push(vertices.length);
    vertices.push(corners[corners.length - 1]);
  }
  return { vertices, starts, corners };
}

// The faces enclosed by a closed route of welded vertices: the smaller of the two sides it
// separates. null when the route does not separate the surface (too few points, or doubled
// back on itself).
export function loopFaces(topology, vertices) {
  const { incident, faceVertices } = topology,
    vertexCount = incident.length,
    key = (a, b) => (a < b ? a * vertexCount + b : b * vertexCount + a),
    uses = new Map();
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i],
      b = vertices[(i + 1) % vertices.length];
    if (a !== b) uses.set(key(a, b), (uses.get(key(a, b)) ?? 0) + 1);
  }
  // An edge walked there and back is no boundary.
  const blocked = new Set();
  for (const [k, n] of uses) if (n % 2) blocked.add(k);
  if (blocked.size < 3) return null;
  const across = (a, b) => incident[a].filter((f) => [0, 1, 2].some((c) => faceVertices[f * 3 + c] === b));
  let seeds = null;
  for (let i = 0; i < vertices.length && !seeds; i++) {
    const a = vertices[i],
      b = vertices[(i + 1) % vertices.length];
    if (a === b || !blocked.has(key(a, b))) continue;
    const faces = across(a, b);
    if (faces.length === 2) seeds = faces;
  }
  if (!seeds) return null;
  // Grow both sides one face at a time; the side that runs out first is the smaller one.
  const side = new Int8Array(faceVertices.length / 3),
    queues = [[seeds[0]], [seeds[1]]],
    heads = [0, 0];
  side[seeds[0]] = 1;
  side[seeds[1]] = 2;
  for (;;)
    for (let s = 0; s < 2; s++) {
      if (heads[s] >= queues[s].length) return queues[s];
      const f = queues[s][heads[s]++];
      for (let c = 0; c < 3; c++) {
        const a = faceVertices[f * 3 + c],
          b = faceVertices[f * 3 + ((c + 1) % 3)];
        if (blocked.has(key(a, b))) continue;
        for (const g of across(a, b)) {
          if (g === f) continue;
          if (!side[g]) {
            side[g] = s + 1;
            queues[s].push(g);
          } else if (side[g] !== s + 1) return null;
        }
      }
    }
}

// Faces and route of a closed outline, or null when it encloses nothing.
export function outlineRegion(topology, positions, anchors) {
  if (anchors.length < MIN_LOOP_POINTS) return null;
  const route = loopRoute(topology, positions, anchors, true),
    faces = route && loopFaces(topology, route.vertices);
  return faces?.length ? { ...route, faces } : null;
}
