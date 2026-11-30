import { optimizeDirections } from './optimization.js';
self.onmessage = ({ data }) => {
  try {
    const result = optimizeDirections(data.positions, data.regions, data.settings, (progress, message) =>
      self.postMessage({ type: 'progress', progress, message }),
    );
    self.postMessage({ type: 'result', result });
  } catch (e) {
    self.postMessage({ type: 'error', message: e.message || '搜尋失敗' });
  }
};
