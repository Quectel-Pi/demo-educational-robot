import { createVisionApi } from './api/vision.js';
import { createPoller } from './vision/shared.js';

export function programId(source = globalThis.crypto) {
  if (typeof source.randomUUID === 'function') return source.randomUUID();
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function connectHardware({ update, disconnected, api = createVisionApi(), interval = 350 }) {
  let command = null, version = 0, pendingStart, heartbeatId;
  const poller = createPoller(async ({ signal, isCurrent }) => {
    const revision = version;
    const id = command ? undefined : heartbeatId;
    try {
      const state = await (id ? api.programHeartbeat(id, { signal }) : api.programStatus({ signal }));
      if (isCurrent() && !command && revision === version) {
        if (id && (!state.active || state.stopping)) heartbeatId = undefined;
        update(state);
      }
    } catch (error) {
      if (isCurrent() && !command && revision === version) {
        heartbeatId = undefined;
        disconnected(error);
      }
    }
  }, { interval });
  function perform(task) {
    version++;
    const previous = command;
    const next = (async () => {
      if (previous) { try { await previous; } catch { /* Stop is still needed. */ } }
      try { update(await task()); }
      catch (error) { disconnected(error); throw error; }
    })();
    command = next;
    return next.finally(() => { if (command === next) command = null; });
  }
  poller.start();
  return {
    run(program, id) {
      pendingStart = id;
      return perform(async () => {
        const state = await api.runProgram(program, id);
        if (state.active && pendingStart === id) heartbeatId = id;
        return state;
      }).finally(() => { if (pendingStart === id) pendingStart = undefined; });
    },
    stop: () => {
      const id = pendingStart ?? heartbeatId;
      pendingStart = heartbeatId = undefined;
      return perform(() => api.stopProgram(id));
    },
    dispose: () => { pendingStart = heartbeatId = undefined; poller.stop(); },
  };
}