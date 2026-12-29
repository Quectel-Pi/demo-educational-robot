import { LocalizedError } from '../i18n/index.js';

export class VisionApiError extends LocalizedError {
  constructor(key, status = 0, detail = '') {
    super(key);
    this.status = status;
    this.detail = detail; // Keep original device diagnostics without using them as HTML.
  }
}

export function createVisionApi({ fetchImpl = (...args) => fetch(...args), timeout = 2500 } = {}) {
  async function request(path, body, { signal, timeout: limit = timeout } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, limit);
    try {
      const response = await fetchImpl(`/api/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal, cache: 'no-store', credentials: 'same-origin',
      });
      let data;
      try { data = await response.json(); }
      catch { throw new VisionApiError('vision.error.response', response.status); }
      if (!response.ok) {
        const key = ({ 400: 'vision.error.invalid', 403: 'vision.error.forbidden', 409: 'vision.error.expired', 503: 'vision.error.device' })[response.status] ?? 'vision.error.unavailable';
        const error = new VisionApiError(key, response.status, data?.error ?? '');
        error.code = data?.code;
        throw error;
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new VisionApiError('vision.error.response');
      return data;
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (error instanceof VisionApiError) throw error;
      throw new VisionApiError(timedOut ? 'vision.error.timeout' : 'vision.error.unavailable');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  return {
    runProgram: (program, id, options) => request('program/run', { program, id }, options),
    stopProgram: (id, options) => request('program/stop', id ? { id } : {}, options),
    programHeartbeat: (id, options) => request('program/heartbeat', { id }, options),
    programStatus: (options) => request('program/status', undefined, options),
    status: (options) => request('status', undefined, options),
    frame: (options) => request('frame', undefined, options),
    colors: (options) => request('colors', undefined, options),
    camera: (enabled, options) => request('camera', { enabled }, options),
    mode: (mode, options) => request('mode', { mode }, options),
    visionTask: (task, options) => request('vision-task', { task }, options),
    lineFollow: (data, options) => request('line-follow', data, options),
    updateColors: (data, options) => request('colors', data, options),
    calibration: (data, options) => request('calibration', data, options),
    sample: (data, options) => request('calibration/sample', data, options),
    controls: (data, options) => request('camera/controls', data, { timeout: 10000, ...options }),
    tracking: (data, options) => request('tracking', data, options),
    ballFollow: (data, options) => request('ball-follow', data, options),
    ultrasonic: (data, options) => request('ultrasonic', data, options),
    lighting: (data, options) => request('lighting', data, options),
    buzzer: (data, options) => request('buzzer', data, options),
  };
}