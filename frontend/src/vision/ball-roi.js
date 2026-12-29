import { t } from '../i18n/index.js';
import { number } from './shared.js';

const fields = { size: [206, 1], sizeTolerance: [15, 0] };
const frames = 2;
const metrics = ['center', 'box', 'edge', 'dx', 'dy', 'ds'];

export const ballRoiOverlay = `<svg id="ball-roi-overlay" class="ball-roi-overlay" preserveAspectRatio="xMidYMid meet" aria-hidden="true" hidden><rect id="ball-roi-square" vector-effect="non-scaling-stroke"/></svg>`;
export const ballRoiPanel = `<fieldset class="ball-roi-panel"><legend data-i18n="roi.title"></legend><div class="ball-roi-fields">${Object.entries(fields).map(([key, [value, min, max]]) => `<label><span data-i18n="roi.${key}"></span><input id="ball-roi-${key}" type="number" step="1" min="${min}" ${max ? `max="${max}"` : ''} value="${value}"></label>`).join('')}</div><dl class="vision-metrics">${metrics.map((key) => `<div><dt data-i18n="roi.${key}"></dt><dd id="ball-roi-${key}">—</dd></div>`).join('')}</dl><p id="ball-roi-status" class="ball-roi-status" role="status"></p></fieldset>`;

export function initializeBallRoi({ root, signal }) {
  const $ = (key) => root.getElementById(`ball-roi-${key}`);
  const settings = Object.fromEntries(Object.entries(fields).map(([key, [value]]) => [key, value]));
  let frame = null, count = 0;

  const edge = () => settings.size;
  const isDefault = () => settings.size === fields.size[0] && settings.sizeTolerance === fields.sizeTolerance[0];
  const px = (...values) => `${values.map(number).join(' / ')} px`;
  function assess() {
    const sample = frame?.sample;
    const values = sample && [sample.center_x, sample.center_y, sample.width, sample.height];
    if (!sample?.found || !values.every(Number.isFinite) || sample.width <= 0 || sample.height <= 0
      || sample.center_x < 0 || sample.center_x > frame.width || sample.center_y < 0 || sample.center_y > frame.height) return null;
    const backend = sample.ball_roi;
    if (typeof backend?.position_ok === 'boolean' && typeof backend.size_ok === 'boolean'
      && isDefault()) {
      return { values, ...backend };
    }
    const dx = sample.center_x - frame.width / 2;
    const dy = sample.center_y - frame.height / 2;
    const ds = Math.max(sample.width, sample.height) - edge();
    const reasons = [];
    if (Math.abs(dx) > edge() / 2) reasons.push(dx < 0 ? 'left' : 'right');
    if (Math.abs(dy) > edge() / 2) reasons.push(dy < 0 ? 'up' : 'down');
    const position_ok = reasons.length === 0;
    const size_ok = ds >= -settings.sizeTolerance;
    if (!size_ok) reasons.push('small');
    return { values, dx, dy, ds, position_ok, size_ok, reasons };
  }
  function render() {
    const size = edge();
    $('overlay').toggleAttribute('hidden', !frame);
    if (frame) {
      $('overlay').setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`);
      for (const [key, value] of Object.entries({ x: (frame.width - size) / 2, y: (frame.height - size) / 2, width: size, height: size })) {
        $('square').setAttribute(key, value);
      }
    }
    const result = assess();
    const values = result?.values ?? [];
    $('center').textContent = values.length ? px(...values.slice(0, 2)) : '—';
    $('box').textContent = values.length ? px(...values.slice(2)) : '—';
    $('edge').textContent = px(size);
    for (const key of ['dx', 'dy', 'ds']) $(key).textContent = result ? px(result[key]) : '—';
    const reached = count >= frames;
    const follow = frame?.sample.ball_follow;
    const messages = !result ? [t(frame?.sample.found ? 'roi.unavailable' : 'roi.lost')]
      : [
          result.position_ok ? t('roi.positionOk') : result.reasons.filter((key) => key !== 'small').map((key) => t(`roi.${key}`)).join(' · '),
          t(result.size_ok ? 'roi.sizeOk' : 'roi.small'),
          ...(result.position_ok && result.size_ok ? [t('roi.both'), t(reached ? 'roi.confirmed' : 'roi.confirming', { count, total: frames })] : []),
        ];
    if (follow?.state === 'stopped' && follow.roi?.reached) messages.push(t('roi.backendStopped'));
    else if (follow?.state === 'forward' && follow.roi) messages.push(t('roi.backendProgress', follow.roi));
    const text = messages.join(' · ');
    if ($('status').textContent !== text) $('status').textContent = text;
    $('status').dataset.entered = String(reached);
    $('overlay').dataset.entered = String(reached);
  }

  for (const [key, [, min, max = Infinity]] of Object.entries(fields)) {
    const input = $(key);
    const valid = () => Number.isInteger(input.valueAsNumber) && input.valueAsNumber >= min && input.valueAsNumber <= max;
    input.addEventListener('input', () => {
      if (!valid() || input.valueAsNumber === settings[key]) return;
      settings[key] = input.valueAsNumber;
      count = 0;
      render();
    }, { signal });
    input.addEventListener('blur', () => { if (!valid()) input.value = settings[key]; }, { signal });
  }

  return {
    update(sample, image) {
      const width = image?.naturalWidth, height = image?.naturalHeight;
      if (sample?.state !== 'streaming' || !width || !height || !Number.isInteger(sample.sequence)) {
        frame = null; count = 0; render(); return;
      }
      const previous = frame?.sample;
      const duplicate = previous?.sequence === sample.sequence && previous.frame_timestamp === sample.frame_timestamp;
      if (width !== frame?.width || height !== frame?.height || previous?.mode !== sample.mode || previous?.color !== sample.color
        || (!duplicate && sample.sequence !== previous?.sequence + 1)) count = 0;
      frame = { width, height, sample };
      const result = assess();
      if (!result || result.reasons.length) count = 0;
      else if (isDefault() && typeof sample.ball_roi?.position_ok === 'boolean' && Number.isInteger(sample.ball_roi_streak)) {
        count = Math.min(sample.ball_roi_streak, frames);
      } else if (!duplicate) count = Math.min(count + 1, frames);
      render();
    },
    render,
  };
}