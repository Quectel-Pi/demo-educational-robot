import { VisionApiError } from '../api/vision.js';
import { t } from '../i18n/index.js';
import { createPoller, errorText } from '../vision/shared.js';
import { channels, fromHex, isChannel, scaleRgb, targets, toHex } from './colors.js';

const presets = { red: '#ff0000', green: '#00ff00', blue: '#0000ff', yellow: '#ffff00',
  cyan: '#00ffff', purple: '#800080', white: '#ffffff' };

export function initializeLighting({ api, root }) {
  const $ = (id) => root.getElementById(`lighting-${id}`);
  const lifetime = new AbortController();
  const listen = (id, event, fn) => $(id).addEventListener(event, fn, { signal: lifetime.signal });
  const inputs = channels.map($);
  const readRgb = () => inputs.map((input) => input.valueAsNumber);
  const brightness = () => Number($('brightness').value);
  let visible = false, busy = false;
  let sent = [null, null], readError, sendError;

  function swatch(element, rgb) {
    const color = rgb ? toHex(rgb) : '';
    element.style.setProperty('--swatch', color);
    element.textContent = color.toUpperCase() || t('lighting.unknown');
  }

  function render() {
    $('source').textContent = t('lighting.sent');
    sent.forEach((rgb, i) => swatch($(`state-${i + 1}`), rgb));
    const rgb = readRgb(), valid = rgb.every(isChannel);
    $('percent').textContent = `${brightness()}%`;
    swatch($('preview'), valid ? scaleRgb(rgb, brightness()) : null);
    $('apply').disabled = busy || !valid;
    $('off').disabled = $('off-all').disabled = busy;
    const error = sendError || readError;
    $('error').textContent = error
      ? t(sendError ? 'lighting.sendError' : 'lighting.readError', { reason: error.detail || errorText(error) }) : '';
    $('error').hidden = !$('error').textContent;
  }

  function receive({ last_sent: colors }) {
    if (!Array.isArray(colors) || colors.length !== 2 || !colors.every((rgb) => rgb === null
      || (Array.isArray(rgb) && rgb.length === 3 && rgb.every(isChannel)))) throw new VisionApiError('vision.error.response');
    sent = colors;
    readError = null;
  }

  const poller = createPoller(async ({ signal, isCurrent }) => {
    const result = await api.lighting(undefined, { signal });
    if (isCurrent()) { receive(result); render(); }
  }, { interval: 400, onError(error) { readError = error; render(); } });

  function syncPolling() {
    if (visible && !busy && !lifetime.signal.aborted) poller.start();
    else poller.stop();
  }

  async function send(pixels, level, offTarget) {
    if (!visible || busy) return;
    busy = true;
    sendError = null;
    syncPolling();
    render();
    try {
      const body = offTarget ? { action: 'off', target: offTarget } : { action: 'set', pixels, brightness: level };
      const response = await api.lighting(body, { signal: lifetime.signal });
      if (!lifetime.signal.aborted) receive(response);
    } catch (error) {
      sendError = error;
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) { render(); syncPolling(); }
    }
  }

  function editColor(hex) {
    $('color').value = hex;
    fromHex(hex).forEach((value, i) => { inputs[i].value = String(value); });
    render();
  }

  for (const [name, hex] of Object.entries(presets)) {
    const button = root.createElement('button');
    button.type = 'button';
    button.className = 'button lighting-swatch';
    button.style.setProperty('--swatch', hex);
    button.dataset.i18n = `lighting.${name}`;
    button.textContent = t(button.dataset.i18n);
    button.addEventListener('click', () => editColor(hex), { signal: lifetime.signal });
    $('presets').append(button);
  }
  listen('color', 'input', () => editColor($('color').value));
  listen('brightness', 'input', render);
  for (const name of channels) listen(name, 'input', () => {
    const rgb = readRgb();
    if (rgb.every(isChannel)) $('color').value = toHex(rgb);
    render();
  });
  listen('form', 'submit', (event) => {
    event.preventDefault();
    const rgb = readRgb();
    if (rgb.every(isChannel)) void send(targets[$('target').value].map((id) => [id, ...rgb]), brightness());
  });
  function off(target) { void send(targets[target].map((id) => [id, 0, 0, 0]), 100, target); }
  listen('off', 'click', () => off($('target').value));
  listen('off-all', 'click', () => off('all'));
  render();

  return {
    setVisible(next) { visible = next; syncPolling(); },
    renderLanguage: render,
    dispose() { lifetime.abort(); poller.stop(); },
  };
}