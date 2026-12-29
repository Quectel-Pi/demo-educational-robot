import { t } from '../i18n/index.js';
import { errorText, number } from './shared.js';

const fields = [['kp', 0, 100], ['ki', 0, 100], ['kd', 0, 100], ['deadzone_px', 0, 1000], ['max_speed_deg_s', 1, 180]];
const metrics = ['ballY', 'centerY', 'errorY', 'output', 'target', 'limit'];

function plot(canvas, samples, key, min, max, zero = false) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const y = (value) => 6 + (max - value) * (height - 12) / (max - min);
  ctx.clearRect(0, 0, width, height);
  if (zero) {
    ctx.strokeStyle = '#789097'; ctx.fillStyle = '#385461';
    ctx.beginPath(); ctx.moveTo(20, y(0)); ctx.lineTo(width, y(0)); ctx.stroke();
    ctx.fillText('0', 5, y(0) + 3);
  }
  if (samples.length < 2) return;
  const end = samples.at(-1).time, start = Math.min(end - 1000, samples[0].time);
  ctx.strokeStyle = '#16877c'; ctx.lineWidth = 2; ctx.beginPath();
  let connected = false;
  for (const sample of samples) {
    if (!Number.isFinite(sample[key])) { connected = false; continue; }
    const x = 20 + (width - 21) * (sample.time - start) / (end - start);
    if (connected) ctx.lineTo(x, y(sample[key])); else ctx.moveTo(x, y(sample[key]));
    connected = true;
  }
  ctx.stroke();
}

export function initializeTiltTracking({ api, root, panel }) {
  const $ = (id) => root.getElementById(`tilt-${id}`);
  panel.insertAdjacentHTML('beforeend', `<details class="tilt-debug" id="tilt-debug"><summary data-i18n="tilt.title"></summary>
    <p class="vision-hint" data-i18n="tilt.hint"></p>
    <div class="tilt-actions"><button type="button" class="button primary" id="tilt-start" data-i18n="tilt.start"></button>
      <button type="button" class="button" id="tilt-stop" data-i18n="tilt.stop"></button>
      <form id="tilt-manual"><label><span data-i18n="tilt.initial"></span><input id="tilt-angle" type="number" min="10" max="160" step="any" value="90" required></label>
        <button class="button" data-i18n="tilt.send"></button></form></div>
    <form class="tilt-actions" id="tilt-scan">
      <label><span data-i18n="tilt.scanFrom"></span><input id="tilt-scan-from" type="number" min="10" max="160" step="any" value="60" required></label>
      <label><span data-i18n="tilt.scanTo"></span><input id="tilt-scan-to" type="number" min="10" max="160" step="any" value="140" required></label>
      <button class="button" data-i18n="tilt.scanStart"></button>
      <button type="button" class="button" id="tilt-scan-stop" data-i18n="tilt.scanStop"></button></form>
    <form class="tilt-actions" id="tilt-config">${fields.map(([key, min, max]) => `<label><span data-i18n="tilt.${key}"></span><input id="tilt-${key}" type="number" min="${min}" max="${max}" step="any" required></label>`).join('')}
      <button class="button" data-i18n="tilt.apply"></button></form>
    <p id="tilt-status" class="vision-message" role="status"></p>
    <dl class="tilt-metrics">${metrics.map((key) => `<div><dt data-i18n="tilt.${key === 'limit' ? 'limitLabel' : key}"></dt><dd id="tilt-${key}"></dd></div>`).join('')}</dl>
    <div class="tilt-plots"><figure><figcaption data-i18n="tilt.errorPlot"></figcaption><canvas id="tilt-errorPlot" width="300" height="84"></canvas></figure>
      <figure><figcaption data-i18n="tilt.anglePlot"></figcaption><canvas id="tilt-anglePlot" width="300" height="84"></canvas></figure></div></details>`);
  root.getElementById('vision-image').insertAdjacentHTML('afterend', `<svg id="tilt-overlay" class="tilt-overlay" aria-hidden="true" style="display:none">
    <rect fill="#45d3bd" fill-opacity=".16"/><path fill="none" stroke="#45d3bd" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`);
  const lifetime = new AbortController();
  let sample = {}, tracking = null, busy = false, fault = null, configKey = '', plotKey = '', scanKey = '';
  const history = [];

  function render() {
    const live = sample.state === 'streaming';
    const image = root.getElementById('vision-image');
    const height = live ? image.naturalHeight || sample.camera?.height : null;
    const width = live ? image.naturalWidth || sample.camera?.width : null;
    const error = live && sample.found ? sample.error_y : null;
    const unit = (value, units) => Number.isFinite(value) ? `${number(value)} ${units}` : '—';
    const status = tracking ? `${t(`tilt.${tracking.state}`)}${tracking.error ? `: ${tracking.error}` : ''}` : t('tilt.unavailable');
    $('status').textContent = !fault ? status : ['needsInitial', 'manualBlocked', 'angleRange'].includes(fault.code)
      ? t(`tilt.${fault.code}`) : errorText(fault);
    $('status').dataset.state = fault || tracking?.error ? 'error' : '';
    $('ballY').textContent = unit(error == null ? null : sample.center_y, 'px');
    $('centerY').textContent = unit(height ? height / 2 : null, 'px');
    $('errorY').textContent = unit(error, 'px');
    $('output').textContent = unit(tracking?.output, '°/s');
    $('target').textContent = unit(tracking?.target_angle, '°');
    $('limit').textContent = tracking ? t(`tilt.${tracking.limit}`) : '—';
    $('start').disabled = busy || !tracking || tracking.active;
    $('stop').disabled = busy || !tracking?.active || tracking.mode === 'scan';
    for (const input of $('scan').elements) input.disabled = busy || !tracking || tracking.active;
    $('scan-stop').disabled = busy || !tracking?.active || tracking.mode !== 'scan';
    const rangeKey = tracking?.scan_range?.join('/');
    if (rangeKey && rangeKey !== scanKey) {
      [$('scan-from').value, $('scan-to').value] = tracking.scan_range;
      scanKey = rangeKey;
    }
    const lineMode = sample.task === 'line';
    const manual = $('manual');
    const target = lineMode ? $('line-manual') : $('start').parentElement;
    if (manual.parentElement !== target) {
      target.append(manual);
      if (lineMode) target.append($('status'));
      else $('config').after($('status'));
    }
    $('debug').hidden = lineMode;
    for (const input of manual.elements) input.disabled = busy || !tracking || tracking.active
      || lineMode && (!sample.line_follow || sample.line_follow.active || sample.line_follow.stop_status === 'unconfirmed');
    for (const input of $('config').elements) input.disabled = busy || !tracking;
    const key = JSON.stringify(tracking?.config ?? null);
    if (tracking && key !== configKey) {
      for (const [field] of fields) $(field).value = tracking.config[field];
      configKey = key;
    }
    const overlay = $('overlay');
    const imageVisible = !image.hidden;
    overlay.style.display = !lineMode && height && width && tracking && imageVisible ? '' : 'none';
    if (height && width && tracking) {
      const center = height / 2, band = Math.min(center, tracking.config.deadzone_px);
      overlay.setAttribute('viewBox', `0 0 ${width} ${height}`);
      const rect = overlay.querySelector('rect');
      rect.setAttribute('y', center - band); rect.setAttribute('height', 2 * band); rect.setAttribute('width', width);
      overlay.querySelector('path').setAttribute('d', `M0 ${center}H${width} M0 ${center - band}H${width} M0 ${center + band}H${width}`);
    }
    const nextPlotKey = `${sample.state}/${sample.sequence}/${tracking?.revision}/${tracking?.state}`;
    if (tracking && nextPlotKey !== plotKey) {
      history.push({ time: performance.now(), error, angle: tracking.target_angle });
      if (history.length > 180) history.shift();
      plotKey = nextPlotKey;
    }
    const range = Math.max(10, ...history.map(({ error: value }) => Math.abs(value ?? 0)));
    plot($('errorPlot'), history, 'error', -range, range, true);
    plot($('anglePlot'), history, 'angle', 10, 160);
  }

  async function send(data) {
    if (busy) return;
    busy = true; fault = null; render();
    try { tracking = await api.tracking(data, { signal: lifetime.signal }); }
    catch (error) {
      if (!lifetime.signal.aborted) fault = error;
    } finally { busy = false; if (!lifetime.signal.aborted) render(); }
  }
  const listen = (id, event, fn) => $(id).addEventListener(event, fn, { signal: lifetime.signal });
  function start(action) {
    const from = $('scan-from'), to = $('scan-to');
    if (!from.reportValidity() || !to.reportValidity()) return;
    if (from.valueAsNumber >= to.valueAsNumber) {
      fault = { code: 'angleRange' }; render(); return;
    }
    void send({ action, start: from.valueAsNumber, end: to.valueAsNumber,
      ...(action === 'scan_start' ? { remember: true } : {}) });
  }
  listen('start', 'click', () => start('start'));
  listen('stop', 'click', () => void send({ action: 'stop' }));
  listen('scan', 'submit', (event) => { event.preventDefault(); start('scan_start'); });
  listen('scan-stop', 'click', () => void send({ action: 'scan_stop' }));
  listen('manual', 'submit', (event) => { event.preventDefault(); void send({ action: 'manual', angle: $('angle').valueAsNumber }); });
  listen('config', 'submit', (event) => {
    event.preventDefault(); void send({ action: 'configure', ...Object.fromEntries(fields.map(([key]) => [key, $(key).valueAsNumber])) });
  });
  return {
    update(next) { sample = next; if (!busy && next.tracking) tracking = next.tracking; render(); },
    dispose() { lifetime.abort(); },
  };
}