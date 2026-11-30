import { zipStore } from './zip-store.js';

// File types a published Artifact may hand to the viewer; anything else goes inside a .zip.
const ARTIFACT_TYPES = new Set(['txt', 'json', 'md', 'csv', 'html', 'svg', 'pdf', 'zip', 'png', 'jpg']);

// Hand the viewer a file to save. `data` is anything a Blob accepts (ArrayBuffer, string, ...).
// On a plain web page this is a download link. Inside a published Artifact the page cannot
// start a download itself: the file goes through the viewer's own save prompt, and an STL or
// a case file is wrapped in a .zip because only common file types are let through.
// Resolves to the name the file was offered under, or null when the viewer declined.
export async function downloadFile(data, type, filename) {
  const downloads = await globalThis.claude?.use?.('downloads');
  if (!downloads) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  }
  const allowed = ARTIFACT_TYPES.has(filename.split('.').pop().toLowerCase()),
    name = allowed ? filename : `${filename}.zip`;
  try {
    await downloads.save({ filename: name, data: new Blob([allowed ? data : zipStore(filename, data)]) });
    return name;
  } catch (e) {
    if (e?.code === 'declined') return null;
    throw new Error(
      e?.code === 'rate_limited'
        ? '另一個儲存視窗還開著，請先處理後再試一次。'
        : '這個檢視環境無法儲存檔案。',
    );
  }
}

// downloadFile, then tell the user how it went: `done` when the file was offered, with the
// name it got when that differs. Never throws.
export async function saveFile(data, type, filename, toast, done) {
  try {
    const name = await downloadFile(data, type, filename);
    if (name === null) toast('已取消儲存。');
    else toast(name === filename ? done : `${done}檔案包在 ${name} 裡，解壓縮後使用。`);
    return name !== null;
  } catch (e) {
    toast(e.message || '儲存失敗');
    return false;
  }
}
