import { createVisionApi } from '../api/vision.js';
import { t } from '../i18n/index.js';
import { createPoller, fillColors, colorLabel, decodeImage, clearImage, number, frameTime, errorText } from './shared.js';
import { initializeCalibration } from './calibration.js';
import { initializeCameraControls } from './camera-controls.js';
import { initializeTiltTracking } from './tilt-tracking.js';
import { initializeBallFollow } from './ball-follow.js';
import { initializeInspectorTabs } from './inspector-tabs.js';
import { initializeUltrasonic } from './ultrasonic.js';
import { initializeLighting } from '../lighting/panel.js';
import { initializeBuzzer } from '../buzzer/panel.js';
import { ballRoiOverlay, ballRoiPanel, initializeBallRoi } from './ball-roi.js';
import { linePanel, lineFields } from './line-follow.js';

export function initializeVision({ api = createVisionApi(), root = document } = {}) {
  const $ = (id) => root.getElementById(id);
  const panel = $('camera-pane');
  panel.innerHTML = `<div class="vision-topbar"><div class="vision-toolbar"><button id="camera-on" class="button primary" data-i18n="vision.open"></button><button id="camera-off" class="button" data-i18n="vision.close"></button><button id="vision-retry" class="text-button" data-i18n="vision.retry"></button></div><label class="vision-mode"><span data-i18n="vision.mode"></span><select id="vision-mode"></select></label></div><div class="vision-body"><div class="vision-screen"><img id="vision-image" hidden>${ballRoiOverlay}<span id="vision-placeholder"></span></div><div class="vision-sidebar"><p id="vision-status" class="vision-message" role="status"></p><dl class="vision-metrics">${[['fps', 'vision.fps'], ['color', 'vision.detected'], ['present', 'vision.present'], ['center', 'vision.center'], ['area', 'vision.area'], ['radius', 'vision.radius'], ['errors', 'vision.errors'], ['frame', 'vision.frame']].map(([key, text]) => `<div><dt data-i18n="${text}"></dt><dd id="vision-${key}">—</dd></div>`).join('')}</dl><div class="vision-actions"><button id="open-calibration" class="button" data-i18n="vision.calibrate"></button><button id="open-camera-settings" class="button" data-i18n="vision.settings"></button></div>${ballRoiPanel}</div></div>`;
  let colors = {}, sample = { state: 'off', mode: 'all', enabled: false }, failure = null;
  let selected = 'python', busy = false, disposed = false, catalogRequest = null;
  let lineConfig;
  panel.querySelector('.vision-topbar').insertAdjacentHTML('beforeend', `<label class="vision-mode"><span data-i18n="line.task"></span><select id="vision-task"><option value="color" data-i18n="line.color"></option><option value="line" data-i18n="line.title"></option></select></label>`);
  panel.querySelector('.vision-sidebar').insertAdjacentHTML('beforeend', linePanel);
  const lifetime = new AbortController();
  const roi = initializeBallRoi({ root, signal: lifetime.signal });
  const listen = (element, type, fn) => element.addEventListener(type, fn, { signal: lifetime.signal });
  function applyColors(next) {
    colors = next;
    if (sample.mode !== 'all' && !colors[sample.mode]?.calibrated) sample = { ...sample, mode: 'all' };
    fillColors($('vision-mode'), colors, { selected: sample.mode, all: true });
  }
  async function loadColors() {
    if (!catalogRequest) catalogRequest = api.colors({ signal: lifetime.signal }).then((result) => { if (!disposed) applyColors(result); }).finally(() => { catalogRequest = null; });
    return catalogRequest;
  }
  const calibration = initializeCalibration({ api, getColors: () => colors, updateColors: applyColors, root });
  const controls = initializeCameraControls({ api, root });
  const tracking = initializeTiltTracking({ api, root, panel });
  const ballFollow = initializeBallFollow({ api, root, panel });
  const ultrasonic = initializeUltrasonic({ api, root });
  const lighting = initializeLighting({ api, root });
  const buzzer = initializeBuzzer({ api, root });
  function render() {
    const live = sample.state === 'streaming';
    const lineMode = sample.task === 'line';
    panel.dataset.task = lineMode ? 'line' : 'color';
    $('vision-task').value = panel.dataset.task;
    const line = sample.line_follow;
    $('line-panel').hidden = !lineMode;
    for (const id of ['line-start', 'line-stop', 'line-apply']) $(id).disabled = busy || (id !== 'line-stop' && !line);
    $('line-start').disabled ||= !sample.enabled || line?.active || line?.stop_status === 'unconfirmed';
    $('line-apply').disabled ||= line?.stop_status === 'unconfirmed';
    $('line-state').textContent = line ? [t(`line.state.${line.state}`), line.error,
      line.stop_status === 'unconfirmed' ? t('follow.unconfirmed') : null].filter(Boolean).join(' · ') : '—';
    $('line-valid').textContent = live && sample.line ? t(sample.line.valid ? 'vision.yes' : 'vision.no') : '—';
    const configKey = JSON.stringify(line?.config);
    if (line && configKey !== lineConfig) {
      for (const name of lineFields) $(`line-${name}`).value = line.config[name];
      lineConfig = configKey;
    }
    const found = live && sample.found;
    const status = failure ? failure.detail || errorText(failure) : live ? lineMode ? t('line.title')
      : t(found ? 'vision.found' : 'vision.lost', { color: colorLabel(sample.color, colors[sample.color]) })
      : t(`vision.${['off', 'opening', 'stale', 'error', 'disconnected'].includes(sample.state) ? sample.state : 'disconnected'}`);
    $('vision-status').textContent = !failure && lineMode && sample.message ? `${status}: ${sample.message}` : status;
    $('vision-status').dataset.state = failure ? 'disconnected' : sample.state;
    $('vision-placeholder').textContent = status;
    $('vision-placeholder').hidden = !$('vision-image').hidden;
    $('vision-image').alt = t('vision.previewAlt');
    $('vision-fps').textContent = live ? number(sample.fps) : '—';
    $('vision-color').textContent = found ? colorLabel(sample.color, colors[sample.color]) : '—';
    $('vision-present').textContent = live ? t(found ? 'vision.yes' : 'vision.no') : '—';
    $('vision-center').textContent = found ? `${number(sample.center_x)} / ${number(sample.center_y)} px` : '—';
    $('vision-area').textContent = found ? `${number(sample.area)} px²` : '—';
    $('vision-radius').textContent = found ? `${number(sample.radius)} px` : '—';
    $('vision-errors').textContent = found ? `${number(sample.error_x)} / ${number(sample.error_y)} px` : '—';
    $('vision-frame').textContent = live ? `${sample.sequence} / ${frameTime(sample.frame_timestamp)}` : '—';
    fillColors($('vision-mode'), colors, { selected: sample.mode, all: true });
    for (const id of ['camera-on', 'camera-off', 'vision-mode', 'vision-task', 'vision-retry']) $(id).disabled = busy;
    tracking.update(sample);
    ballFollow.update(sample);
  }
  function failed(error) {
    if (disposed) return;
    failure = error; sample = { state: 'disconnected', mode: sample.mode, task: sample.task };
    roi.update();
    clearImage($('vision-image')); render();
  }
  const poller = createPoller(async ({ signal, isCurrent }) => {
    const result = await (sample.enabled ? api.frame({ signal }) : api.status({ signal }));
    if (!isCurrent()) return;
    let image = null;
    if (result.state === 'streaming' && result.jpeg) image = await decodeImage(result.jpeg, 'jpeg');
    if (!isCurrent()) return;
    sample = result;
    if (!failure || !failure.command) failure = null;
    if (image) { image.id = 'vision-image'; image.dataset.sequence = String(result.sequence); $('vision-image').replaceWith(image); }
    else clearImage($('vision-image'));
    roi.update(result.task === 'line' ? undefined : result, image);
    render();
  }, { interval: 100, onError: failed });
  function syncPolling() {
    if (!disposed && selected === 'camera' && !root.hidden && !busy) poller.start();
    else { poller.stop(); roi.update(); }
    ultrasonic.setVisible(!disposed && selected === 'ultrasonic' && !root.hidden);
    lighting.setVisible(!disposed && selected === 'lighting' && !root.hidden);
    buzzer.setVisible(!disposed && selected === 'buzzer' && !root.hidden);
  }
  function selectTab(name) {
    selected = name;
    syncPolling();
    if (name === 'camera') void loadColors().catch((error) => { if (!disposed && selected === 'camera') failed(error); });
  }
  async function command(task) {
    if (busy) return;
    roi.update();
    busy = true; poller.stop(); failure = null; clearImage($('vision-image')); render();
    try { sample = await task(); }
    catch (error) { if (!disposed) { failure = error; failure.command = true; } }
    finally { busy = false; if (!disposed) { render(); syncPolling(); } }
  }
  initializeInspectorTabs({ root, onSelect: selectTab, signal: lifetime.signal });
  listen($('camera-on'), 'click', () => void command(() => api.camera(true)));
  listen($('camera-off'), 'click', () => void command(() => api.camera(false)));
  listen($('vision-mode'), 'change', () => { const mode = $('vision-mode').value; void command(() => api.mode(mode)); });
  listen($('vision-task'), 'change', () => { const task = $('vision-task').value; void command(() => api.visionTask(task)); });
  listen($('line-start'), 'click', () => void command(async () => { await api.lineFollow({ action: 'start' }); return api.status(); }));
  listen($('line-stop'), 'click', () => void command(async () => { await api.lineFollow({ action: 'stop' }); return api.status(); }));
  listen($('line-config'), 'submit', (event) => {
    event.preventDefault();
    const data = Object.fromEntries(lineFields.map((name) => [name, $(`line-${name}`).valueAsNumber]));
    void command(async () => { await api.lineFollow({ action: 'configure', ...data }); return api.status(); });
  });
  listen($('vision-retry'), 'click', () => void command(async () => { await loadColors(); return api.status(); }));
  listen($('open-calibration'), 'click', () => void calibration.open());
  listen($('open-camera-settings'), 'click', () => controls.open());
  listen(root, 'visibilitychange', syncPolling);
  roi.render();
  render();
  return {
    showCamera() { if (selected !== 'camera') $('tab-camera').click(); },
    lighting, buzzer,
    renderLanguage() { render(); roi.render(); calibration.renderLanguage(); controls.renderLanguage(); ultrasonic.renderLanguage(); lighting.renderLanguage(); buzzer.renderLanguage(); },
    dispose() { disposed = true; poller.stop(); lifetime.abort(); calibration.dispose(); controls.dispose(); tracking.dispose(); ballFollow.dispose(); ultrasonic.dispose(); lighting.dispose(); buzzer.dispose(); },
  };
}