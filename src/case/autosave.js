// Debounced autosave of the current case to local storage (IndexedDB via CaseStorage).
// A change calls schedule(); the case is written once changes have paused for `delay` ms.
// Leaving the page calls flush() to write at once. If a write fails, autosave turns itself
// off and says so, so the user knows to save a case file instead.
export class CaseAutosave {
  // capture(): ArrayBuffer of the encoded case. canSave(): there is a case and nothing is
  // computing. onStatus(message, kind): kind is '', 'pending' or 'failed'.
  constructor({ storage, capture, canSave, onStatus, delay = 1200, retry = 300, clock = () => new Date() }) {
    Object.assign(this, { storage, capture, canSave, onStatus, delay, retry, clock });
    this.ready = false;
    this.timer = null;
    this.writing = false;
    this.revision = 0;
  }

  schedule() {
    if (!this.ready || !this.canSave()) return;
    this.revision++;
    clearTimeout(this.timer);
    this.onStatus('有變更，準備本機暫存…', 'pending');
    this.timer = setTimeout(() => this.flush(), this.delay);
  }

  async flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.ready || !this.canSave()) return;
    if (this.writing) {
      this.timer = setTimeout(() => this.flush(), this.retry);
      return;
    }
    const revision = this.revision;
    this.writing = true;
    try {
      await this.storage.write(this.capture());
      // A change made during the write has scheduled another one; keep its pending status.
      if (revision === this.revision)
        this.onStatus(`已自動儲存 · ${this.clock().toLocaleTimeString('zh-TW', { hour12: false })}`, '');
    } catch {
      this.ready = false;
      this.onStatus('本機暫存不可用，請按「儲存案例檔」備份。', 'failed');
    } finally {
      this.writing = false;
    }
  }
}
