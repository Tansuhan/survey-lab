import { buildShell } from './shell.js';
// One request per worker: build the guide shell and post it back.
self.onmessage = ({ data }) => {
  try {
    const result = buildShell(
      data.positions,
      data.direction,
      data.coverFaces,
      data.cuts,
      data.options,
      (progress, message) => self.postMessage({ type: 'progress', progress, message }),
    );
    self.postMessage({ type: 'result', result }, [result.positions.buffer]);
  } catch (e) {
    self.postMessage({ type: 'error', message: e.message || '導板產生失敗' });
  }
};
