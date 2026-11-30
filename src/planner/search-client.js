// Runs the common-direction search in a Web Worker, one search at a time.

export class SearchCancelled extends Error {
  constructor() {
    super('search cancelled');
    this.name = 'SearchCancelled';
  }
}

const defaultWorker = () =>
  new Worker(new URL('../optimization-worker.js', import.meta.url), { type: 'module' });

export class SearchClient {
  constructor({ createWorker = defaultWorker } = {}) {
    this.createWorker = createWorker;
    this.worker = null;
    this.job = null;
  }

  get running() {
    return !!this.worker;
  }

  // Resolves with the worker's result. Rejects with SearchCancelled when cancelled, otherwise
  // with an Error whose `crashed` flag tells a worker crash from an error the search reported.
  // `positions` is transferred to the worker.
  run({ positions, regions, settings }, { onProgress } = {}) {
    this.cancel();
    const worker = this.createWorker();
    this.worker = worker;
    return new Promise((resolve, reject) => {
      this.job = { resolve, reject };
      worker.onmessage = ({ data }) => {
        if (this.worker !== worker) return;
        if (data.type === 'progress') onProgress?.(data.progress);
        else if (data.type === 'result') this.#settle((job) => job.resolve(data.result));
        else if (data.type === 'error')
          this.#settle((job) => job.reject(Object.assign(new Error(data.message), { crashed: false })));
      };
      worker.onerror = (e) => {
        if (this.worker !== worker) return;
        this.#settle((job) => job.reject(Object.assign(new Error(e.message || ''), { crashed: true })));
      };
      worker.postMessage({ positions, regions, settings }, [positions.buffer]);
    });
  }

  cancel() {
    this.#settle((job) => job.reject(new SearchCancelled()));
  }

  #settle(finish) {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    const job = this.job;
    this.job = null;
    finish(job);
  }
}
