// Draw a point probe's occlusion profile into the side-panel SVG.
export function drawProfile(svg, value) {
  svg.replaceChildren();
  const node = (tag, attrs, text) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
    svg.appendChild(el);
    return el;
  };
  if (!value.profile.length) {
    node(
      'text',
      { x: 124, y: 76, 'text-anchor': 'middle', fill: '#91a18f', 'font-size': 10 },
      '此點未量得倒凹',
    );
    return;
  }
  const points = value.profile.filter((p) => p.z !== null),
    z0 = value.projected[2];
  const minX = value.profile[0].t,
    maxX = value.profile.at(-1).t;
  const minZ = Math.min(z0, ...points.map((p) => p.z)),
    maxZ = Math.max(z0 + 0.15, ...points.map((p) => p.z));
  const x = (t) => 23 + ((t - minX) / (maxX - minX)) * 200,
    y = (z) => 119 - ((z - minZ) / (maxZ - minZ)) * 85;
  for (let i = 0; i < 4; i++)
    node('line', {
      x1: 22,
      y1: 35 + i * 28,
      x2: 225,
      y2: 35 + i * 28,
      stroke: '#e4eadd',
      'stroke-width': 0.7,
    });
  let path = '',
    drawing = false;
  for (const p of value.profile) {
    if (p.z === null) {
      drawing = false;
      continue;
    }
    path += `${drawing ? 'L' : 'M'}${x(p.t).toFixed(2)},${y(p.z).toFixed(2)} `;
    drawing = true;
  }
  node('path', { d: path, fill: 'none', stroke: '#769480', 'stroke-width': 1.5 });
  node('line', { x1: x(0), y1: y(z0), x2: x(value.depth), y2: y(z0), stroke: '#bd7b4e', 'stroke-width': 2 });
  node('circle', { cx: x(0), cy: y(z0), r: 3, fill: '#bd7b4e' });
  node('line', {
    x1: x(value.depth),
    y1: 28,
    x2: x(value.depth),
    y2: 122,
    stroke: '#bd7b4e',
    'stroke-dasharray': '3 3',
    'stroke-width': 0.7,
  });
  node(
    'text',
    { x: 124, y: 17, 'text-anchor': 'middle', fill: '#7d917a', 'font-size': 9 },
    '沿置入軸的遮擋包絡',
  );
  node(
    'text',
    { x: 124, y: 141, 'text-anchor': 'middle', fill: '#ad794e', 'font-size': 10 },
    `橫向倒凹 ≈ ${value.depth.toFixed(2)} mm`,
  );
}
