// Page-wide messages and file drag-and-drop.

const $ = (id) => document.getElementById(id);

let toastTimer;
// A short message that fades after a few seconds.
export function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4800);
}

// What the user is in the middle of on the model (drawing a line, outlining a range), shown
// over the viewer. Each source sets or clears ('') its own text; the first one set shows.
const tasks = new Map();
export function viewerTask(source, text) {
  if (text) tasks.set(source, text);
  else tasks.delete(source);
  const [current] = tasks.values();
  $('viewer-task').textContent = current ?? '';
  $('viewer-task').hidden = !current;
}

// The status bar under the viewer.
export function status(message) {
  $('status-text').textContent = message;
}

// The case storage line in step 1. kind: '', 'pending' or 'failed'.
export function setCaseStatus(message, kind = '') {
  $('case-status').textContent = message;
  $('case-status').className = 'case-status' + (kind ? ' ' + kind : '');
}

// Dropping a file anywhere on the page loads it: .rpdcase as a case, anything else as a model.
export function installFileDrop({ onCase, onModel }) {
  let depth = 0;
  const overlay = $('drag-overlay');
  document.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      depth++;
      overlay.hidden = false;
    }
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.hidden = true;
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    const file = e.dataTransfer.files[0];
    if (/\.rpdcase$/i.test(file?.name || '')) onCase(file);
    else onModel(file);
  });
}
