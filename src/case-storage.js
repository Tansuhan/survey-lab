// The most recent case is local to this browser and localhost origin.
// Case-file download remains available even if browser storage is unavailable.
export class CaseStorage {
  constructor() {
    this.db = null;
    this.opening = null;
  }
  async open() {
    if (this.db) return this.db;
    if (!this.opening)
      this.opening = new Promise((resolve, reject) => {
        if (!globalThis.indexedDB) {
          reject(new Error('此瀏覽器無法使用本機暫存'));
          return;
        }
        const request = indexedDB.open('rpd-survey-cases', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('cases');
        request.onsuccess = () => {
          this.db = request.result;
          this.db.onversionchange = () => {
            this.db.close();
            this.db = null;
            this.opening = null;
          };
          resolve(this.db);
        };
        request.onerror = () => reject(request.error || new Error('無法開啟本機暫存'));
        request.onblocked = () => reject(new Error('本機暫存忙碌，請先另存案例檔'));
      });
    return this.opening;
  }
  async read() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const r = db.transaction('cases', 'readonly').objectStore('cases').get('recent');
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => reject(r.error);
    });
  }
  async hasRecent() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const r = db.transaction('cases', 'readonly').objectStore('cases').count('recent');
      r.onsuccess = () => resolve(r.result > 0);
      r.onerror = () => reject(r.error);
    });
  }
  async write(buffer) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('cases', 'readwrite');
      tx.objectStore('cases').put(buffer, 'recent');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('本機暫存未完成'));
    });
  }
}
