import { t, getLanguage, errorMessage, formatMessage } from '../i18n/index.js';

// One request at a time even across stop → start while an abort is settling.
export function createPoller(task, { interval = 120, onError = () => {} } = {}) {
  let active = false, busy = false, revision = 0, timer, controller;
  let pending = Promise.resolve();
  const tick = () => {
    clearTimeout(timer);
    if (!active || busy) return;
    busy = true;
    const version = revision;
    controller = new AbortController();
    const isCurrent = () => active && version === revision;
    pending = (async () => {
      try { await task({ signal: controller.signal, isCurrent }); }
      catch (error) { if (isCurrent() && error.name !== 'AbortError') onError(error); }
      finally {
        busy = false;
        controller = null;
        if (active) timer = setTimeout(tick, version === revision ? interval : 0);
      }
    })();
  };
  return {
    start() { if (!active) { active = true; revision++; tick(); } },
    stop() { active = false; revision++; clearTimeout(timer); controller?.abort(); },
    whenIdle: () => pending,
  };
}

const defaults = { red: '红', green: '绿', blue: '蓝', yellow: '黄' };
export function colorLabel(name, entry = {}) {
  const label = entry.label ?? name;
  // Only translate the original built-in labels; never rename custom user text.
  return Object.hasOwn(defaults, name) && [name, defaults[name]].includes(label) ? t(`vision.color.${name}`) : label;
}
export function fillColors(select, colors, { selected = select.value, all = false, create = false } = {}) {
  const options = [];
  if (all) options.push(new Option(t('vision.all'), 'all'));
  if (create) options.push(new Option(t('vision.newColor'), ''));
  for (const [name, entry] of Object.entries(colors)) {
    if (!all || entry.calibrated) options.push(new Option(colorLabel(name, entry), name));
  }
  select.replaceChildren(...options);
  select.value = options.some((option) => option.value === selected) ? selected : all ? 'all' : '';
}
export function validateBounds(low, high) {
  return [low, high].every((side) => Array.isArray(side) && side.length === 3 && side.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))
    && low.every((v, i) => v <= high[i]);
}
export function imageCoordinates(rect, width, height, clientX, clientY) {
  if (![rect.width, rect.height, width, height].every((n) => Number.isFinite(n) && n > 0)) return null;
  const scale = Math.min(rect.width / width, rect.height / height);
  const x = Math.floor((clientX - rect.left - (rect.width - width * scale) / 2) / scale);
  const y = Math.floor((clientY - rect.top - (rect.height - height * scale) / 2) / scale);
  return x >= 0 && y >= 0 && x < width && y < height ? { x, y } : null;
}
export async function decodeImage(base64, mime) {
  if (typeof base64 !== 'string' || !base64) throw new Error(t('vision.error.image'));
  const image = new Image();
  image.src = `data:image/${mime};base64,${base64}`;
  await image.decode();
  return image;
}
export function clearImage(image) { image.hidden = true; image.removeAttribute('src'); delete image.dataset.sequence; }
export const number = (value) => typeof value === 'number' && Number.isFinite(value) ? value.toFixed(1) : '—';
export const errorText = (error) => formatMessage(errorMessage(error));
export const frameTime = (timestamp) => timestamp ? new Date(timestamp * 1000).toLocaleTimeString(getLanguage() === 'zh' ? 'zh-CN' : 'en-GB', { hour12: false }) : '—';