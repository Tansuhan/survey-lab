// Owns the analysis Web Worker. One worker serves one analysed direction: it runs the
// analysis, then keeps its sampling grid to answer point probes for that direction.
// Starting a new analysis, restoring a saved one, or cancelling discards the old worker.

export class AnalysisCancelled extends Error {
  constructor() {
    super('analysis cancelled');
    this.name = 'AnalysisCancelled';
  }
}

const defaultWorker = () => new Worker(new URL('../analysis-worker.js', import.meta.url), { type: 'module' });

export class AnalysisClient {
  constructor({ createWorker = defaultWorker } = {}) {
    this.createWorker = createWorker;
    this.worker = null;
    this.job = null;
    this.probes = new Map();
    this.nextProbe = 0;
  }

  get analyzing() {
    return !!this.job;
  }

  // Resolves with { depths, stats, survey }. Rejects with AnalysisCancelled if superseded or
  // cancelled, otherwise with an Error whose `crashed` flag tells a worker crash (true) from an
  // error the analysis reported (false). `positions` is transferred to the worker.
  analyze({ positions, direction, resolution }, { onProgress } = {}) {
    this.cancel();
    const worker = this.#spawn();
    return new Promise((resolve, reject) => {
      this.job = { resolve, reject, onProgress };
      worker.postMessage({ type: 'analyze', positions, direction, resolution }, [positions.buffer]);
    });
  }

  // Answer probes for an analysis loaded from a case, without re-running it.
  restore({ positions, direction, resolution }) {
    this.cancel();
    this.#spawn().postMessage({ type: 'restore', positions, direction, resolution }, [positions.buffer]);
  }

  // Resolves with the probe value, or null if there is no analysis or it was discarded first.
  probe(point) {
    if (!this.worker || this.job) return Promise.resolve(null);
    const requestId = ++this.nextProbe;
    return new Promise((resolve, reject) => {
      this.probes.set(requestId, { resolve, reject });
      this.worker.postMessage({ type: 'probe', point, requestId });
    });
  }

  // Resolves with the checklist readings (see requirement-readings.js), or null if there is no
  // analysis or it was discarded first. Rejects if the measurement fails.
  checklist({ regions, zeroDirection, toleranceMm }) {
    if (!this.worker || this.job) return Promise.resolve(null);
    const requestId = ++this.nextProbe;
    return new Promise((resolve, reject) => {
      this.probes.set(requestId, { resolve, reject });
      this.worker.postMessage({ type: 'checklist', regions, zeroDirection, toleranceMm, requestId });
    });
  }

  cancel() {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    const job = this.job;
    this.job = null;
    job?.reject(new AnalysisCancelled());
    for (const pending of this.probes.values()) pending.resolve(null);
    this.probes.clear();
  }

  #spawn() {
    const worker = this.createWorker();
    this.worker = worker;
    worker.onmessage = ({ data }) => this.#message(worker, data);
    worker.onerror = (e) => this.#fail(worker, e.message || '', true);
    return worker;
  }

  #message(worker, data) {
    if (worker !== this.worker) return;
    if (data.type === 'progress') this.job?.onProgress?.(data.progress, data.message);
    else if (data.type === 'result') {
      const job = this.job;
      this.job = null;
      job?.resolve({ depths: data.depths, stats: data.stats, survey: data.survey });
    } else if (data.type === 'probe' || data.type === 'checklist') {
      const pending = this.probes.get(data.requestId);
      this.probes.delete(data.requestId);
      pending?.resolve(data.value);
    } else if (data.type === 'error') this.#fail(worker, data.message || '', false, data.requestId);
  }

  // An error belongs to the running analysis if there is one, otherwise to pending probes.
  #fail(worker, message, crashed, requestId) {
    if (worker !== this.worker) return;
    const error = Object.assign(new Error(message), { crashed });
    if (crashed) {
      worker.terminate();
      this.worker = null;
    }
    if (this.job) {
      const job = this.job;
      this.job = null;
      job.reject(error);
    } else if (requestId !== undefined && !crashed) {
      // One request failed; the others are still being answered.
      this.probes.get(requestId)?.reject(error);
      this.probes.delete(requestId);
    } else {
      for (const pending of this.probes.values()) pending.reject(error);
      this.probes.clear();
    }
  }
}
