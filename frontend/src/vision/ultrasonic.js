import { getLanguage, t } from '../i18n/index.js';
import { VisionApiError } from '../api/vision.js';
import { createPoller, errorText } from './shared.js';
import { fromHex, toHex } from '../lighting/colors.js';

const STALE_SECONDS = 0.6; // Match the backend's ultrasonic sample expiry.
const states = ['idle', 'measuring', 'stopped', 'error'];
const hasTimestamp = (value) => Number.isFinite(value);
const hasSequence = (value) => Number.isSafeInteger(value) && value >= 0;
const canMeasure = (sample) => sample?.active === true && sample.state === 'measuring';

function distanceOf(sample) {
  return canMeasure(sample) && sample.valid === true && hasTimestamp(sample.timestamp) && hasSequence(sample.sequence)
    && Number.isFinite(sample.distance_mm) && sample.distance_mm >= 0 ? sample.distance_mm : null;
}

export function initializeUltrasonic({ root, api, interval = 200, now = () => performance.now() / 1000 }) {
  const $ = (id) => root.getElementById(`ultrasonic-${id}`);
  const lifetime = new AbortController();
  let visible = false, busy = false, current = null, failure = null, commandFailure = null;
  let lightFailure = null;
  let sampleTime = null, expiryTimer;

  function text(id, value) {
    const element = $(id);
    if (element.textContent !== value) element.textContent = value;
  }

  function render() {
    const time = now();
    const locale = getLanguage() === 'zh' ? 'zh-CN' : 'en-GB';
    const format = (value) => value.toLocaleString(locale, { maximumFractionDigits: 1 });
    const age = sampleTime === null ? null : Math.max(0, time - sampleTime);
    const fresh = canMeasure(current) && age !== null && age < STALE_SECONDS;
    clearTimeout(expiryTimer);
    if (visible && fresh) expiryTimer = setTimeout(render, Math.ceil((STALE_SECONDS - age) * 1000));
    const mm = fresh ? distanceOf({ ...current, timestamp: sampleTime }) : null;
    const state = busy ? 'sending' : failure ? 'disconnected' : current?.state ?? 'connecting';
    text('status', t(`ultrasonic.${state}`));
    $('status').dataset.state = state;
    const error = commandFailure ? t('ultrasonic.commandFailed', { reason: errorText(commandFailure) })
      : (failure?.detail || (failure && errorText(failure)) || current?.error || '');
    $('error').hidden = !error;
    text('error', error);
    text('distance', mm === null ? '--' : `${(mm / 10).toFixed(1)} cm`);
    text('mm', mm === null ? '--' : `${mm} mm`);
    text('validity', current?.state === 'error' ? t('ultrasonic.error')
      : fresh ? t('ultrasonic.valid') : '—');
    text('reading-status', canMeasure(current)
      ? t(mm !== null ? 'ultrasonic.valid' : age !== null ? 'ultrasonic.invalid' : 'ultrasonic.waiting') : '—');
    text('rate', Number.isFinite(current?.fps) ? `${format(current.fps)} Hz` : '—');
    text('time', fresh ? t('ultrasonic.age', { ms: Math.round(age * 1000) }) : '--');
    $('start').disabled = busy || !current || current.active;
    $('stop').disabled = busy || !current?.active;
    $('retry').disabled = busy;
    for (const id of ['light-on', 'light-apply', 'light-off']) $(id).disabled = busy || !current;
    for (const id of [1, 2]) {
      const rgb = current?.light_last_sent?.[id - 1];
      text(`light-${id}`, rgb ? toHex(rgb) : '—');
    }
    $('light-error').hidden = !lightFailure;
    text('light-error', lightFailure ? t('ultrasonic.lightFailed', { reason: lightFailure.detail || errorText(lightFailure) }) : '');
  }

  function update(sample) {
    if (typeof sample?.active !== 'boolean' || !states.includes(sample.state)) throw new VisionApiError('vision.error.response');
    current = sample;
    failure = null;
    sampleTime = canMeasure(sample) && Number.isFinite(sample.age_s) && sample.age_s >= 0 ? now() - sample.age_s : null;
    render();
  }

  const poller = createPoller(async ({ signal, isCurrent }) => {
    const result = await api.ultrasonic(undefined, { signal, timeout: 1000 });
    if (isCurrent()) update(result);
  }, { interval, onError(error) {
    current = null;
    failure = error;
    render();
  } });

  function syncPolling() {
    if (visible && !busy && !lifetime.signal.aborted) poller.start();
    else poller.stop();
  }

  async function command(action, rgb) {
    const light = action === 'light';
    if (!visible || busy || !current || (!light && current.active === (action === 'start'))) return;
    const data = light ? { action, target: $('light-target').value, rgb } : { action };
    busy = true;
    syncPolling();
    if (light) lightFailure = null;
    else commandFailure = null;
    render();
    try {
      // Do not race a GET that is still settling after it was aborted.
      await poller.whenIdle();
      if (lifetime.signal.aborted) return;
      const sample = await api.ultrasonic(data, { signal: lifetime.signal });
      if (visible && !lifetime.signal.aborted) update(sample);
    } catch (error) {
      if (!lifetime.signal.aborted) {
        if (light) lightFailure = error;
        else commandFailure = error;
      }
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) { render(); syncPolling(); }
    }
  }

  const listen = (id, listener) => $(id).addEventListener('click', listener, { signal: lifetime.signal });
  listen('start', () => void command('start'));
  listen('stop', () => void command('stop'));
  listen('light-on', () => void command('light', [255, 255, 255]));
  listen('light-apply', () => void command('light', fromHex($('light-color').value)));
  listen('light-off', () => void command('light', [0, 0, 0]));
  listen('retry', () => {
    if (!visible || busy) return;
    current = failure = commandFailure = null;
    poller.stop();
    render();
    syncPolling();
  });

  render();
  return {
    setVisible(next) {
      if (visible === next || lifetime.signal.aborted) return;
      visible = next;
      if (!visible) { clearTimeout(expiryTimer); current = failure = null; }
      else render();
      syncPolling();
    },
    renderLanguage: render,
    dispose() { clearTimeout(expiryTimer); lifetime.abort(); poller.stop(); },
  };
}