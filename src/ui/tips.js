// Explanations on demand. The fixed explanatory paragraphs of the page (.hint and .helper
// that never change) are taken out of the layout and attached to the control they explain;
// resting the pointer on that control for two seconds shows the text in a small box.
// Paragraphs that report state (they have an id or role="status") stay where they are.
const DELAY_MS = 2000;

const isStatic = (p) => !p.id && !p.hasAttribute('role');

// The control a paragraph explains: what stands before it, or after it when it comes first.
function targetOf(p) {
  let el = p.previousElementSibling;
  while (el && (el.matches('p, progress') || el.hidden)) el = el.previousElementSibling;
  if (el) return el;
  el = p.nextElementSibling;
  while (el && el.matches('p')) el = el.nextElementSibling;
  return el ?? p.parentElement;
}

export function installTips(root = document) {
  for (const p of [...root.querySelectorAll('p.hint, p.helper')].filter(isStatic)) {
    const target = targetOf(p),
      text = p.textContent.trim();
    if (!target || !text) continue;
    target.dataset.tip = target.dataset.tip ? `${target.dataset.tip}\n${text}` : text;
    if (!target.matches('button, summary, .button') && !target.querySelector('button, input, select'))
      target.classList.add('has-tip');
    p.remove();
  }
  const box = document.createElement('div');
  box.className = 'tip-box';
  box.setAttribute('role', 'tooltip');
  box.hidden = true;
  document.body.appendChild(box);
  let timer = null,
    current = null;
  const hide = () => {
    clearTimeout(timer);
    timer = null;
    current = null;
    box.hidden = true;
  };
  const show = (el) => {
    box.textContent = el.dataset.tip;
    box.hidden = false;
    const r = el.getBoundingClientRect(),
      b = box.getBoundingClientRect(),
      left = Math.min(Math.max(8, r.left), innerWidth - b.width - 8),
      below = r.bottom + 8,
      top = below + b.height > innerHeight - 8 ? Math.max(8, r.top - b.height - 8) : below;
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  };
  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (el === current) return;
    hide();
    if (!el || e.pointerType === 'touch') return;
    current = el;
    timer = setTimeout(() => current === el && el.isConnected && show(el), DELAY_MS);
  });
  for (const type of ['pointerdown', 'keydown', 'wheel', 'scroll'])
    document.addEventListener(type, hide, { capture: true, passive: true });
  document.addEventListener('pointerleave', hide);
}
