import { t } from '../i18n/index.js';
import { errorText } from './shared.js';

const fields = [['kp', 0, 100], ['ki', 0, 100], ['kd', 0, 100], ['deadzone_px', 0, 1000], ['max_output', 1, 75],
  ['forward_output', 0, 75], ['max_forward_output', 0, 75]];

export function initializeBallFollow({ api, root, panel }) {
  const $ = (key) => root.getElementById(`ball-follow-${key}`);
  panel.insertAdjacentHTML('beforeend', `<details class="tilt-debug" id="ball-follow-panel"><summary data-i18n="follow.title"></summary>
    <div class="tilt-actions"><button type="button" class="button primary" id="ball-follow-start" data-i18n="follow.start"></button>
      <button type="button" class="button" id="ball-follow-stop" data-i18n="follow.stop"></button></div>
    <form class="tilt-actions" id="ball-follow-config">${fields.map(([key, min, max]) => `<label><span data-i18n="follow.${key}"></span><input id="ball-follow-${key}" type="number" min="${min}" max="${max}" step="any" required></label>`).join('')}
      <button class="button" data-i18n="follow.apply"></button></form>
    <p id="ball-follow-status" class="vision-message" role="status"></p>
    <dl class="tilt-metrics">${['error_x', 'output', 'forward', 'roi', 'stop_status'].map((key) => `<div><dt data-i18n="follow.${key}"></dt><dd id="ball-follow-${key}">—</dd></div>`).join('')}</dl></details>`);

  const lifetime = new AbortController();
  let state, busy = false, fault, configKey, cameraState, uncertainCommand = false, disconnectedSession = false;
  let previewError = null;
  function render() {
    const disconnected = cameraState === 'disconnected';
    const phase = state?.state === 'stopped' && state.roi?.reached ? 'arrived'
      : state?.state === 'forward' ? 'forwarding' : state?.state;
    const status = t(`follow.${phase ?? 'unavailable'}`);
    $('status').textContent = fault ? errorText(fault) : disconnected ? t('follow.unavailable')
      : state?.error ? `${status}: ${state.error}` : status;
    $('status').dataset.state = fault || disconnected || state?.error ? 'error' : '';
    const value = (n, digits, unit = '') => !disconnected && Number.isFinite(n) ? `${n.toFixed(digits)}${unit}` : '—';
    $('error_x').textContent = value(state?.active ? state.error_x : previewError, 3);
    $('output').textContent = uncertainCommand ? '—' : value(state?.output, 1, '%');
    $('forward').textContent = uncertainCommand ? '—' : value(state?.forward, 1, '%');
    $('roi').textContent = !disconnected && !uncertainCommand && state?.roi
      ? t(state.roi.reached ? 'follow.roiReached' : 'follow.roiProgress', state.roi) : '—';
    $('stop_status').textContent = uncertainCommand || disconnected ? t('follow.unconfirmed')
      : state ? t(`follow.${state.stop_status}`) : '—';
    $('start').disabled = busy || !state || state.active || uncertainCommand || cameraState !== 'streaming' || state.stop_status === 'unconfirmed';
    $('stop').disabled = busy || (!uncertainCommand && !state?.active && state?.stop_status !== 'unconfirmed' && !(disconnected && state));
    for (const element of $('config').elements) element.disabled = busy || !state || state.active || disconnected || uncertainCommand;
    const nextKey = JSON.stringify(state?.config);
    if (state && nextKey !== configKey) {
      for (const [key] of fields) $(key).value = state.config[key];
      configKey = nextKey;
    }
  }

  async function send(data) {
    if (busy) return;
    busy = true; fault = null; render();
    try {
      state = await api.ballFollow(data, { signal: lifetime.signal });
      if (data.action === 'stop') uncertainCommand = false;
    } catch (error) {
      if (lifetime.signal.aborted) return;
      fault = error;
      if (data.action === 'stop' || (data.action === 'start' && !(error.status >= 400 && error.status < 500))) uncertainCommand = true;
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) render();
    }
  }
  const listen = (key, event, fn) => $(key).addEventListener(event, fn, { signal: lifetime.signal });
  listen('start', 'click', () => void send({ action: 'start', revision: state.revision }));
  listen('stop', 'click', () => void send({ action: 'stop' }));
  listen('config', 'submit', (event) => {
    event.preventDefault();
    void send({ action: 'configure', ...Object.fromEntries(fields.map(([key]) => [key, $(key).valueAsNumber])) });
  });
  return {
    update(sample) {
      $('panel').hidden = sample.task === 'line';
      cameraState = sample.state;
      const { frame_width: width, center_x: x } = sample;
      previewError = cameraState === 'streaming' && sample.found && Number.isFinite(width) && width > 0
        && Number.isFinite(x) && x >= 0 && x <= width ? (width / 2 - x) / (width / 2) : null;
      const next = sample.ball_follow;
      if (!busy && next && (next.revision >= (state?.revision ?? -1) || cameraState === 'off' || disconnectedSession)) state = next;
      disconnectedSession = cameraState === 'disconnected' || (disconnectedSession && !next);
      render();
    },
    dispose() { lifetime.abort(); },
  };
}