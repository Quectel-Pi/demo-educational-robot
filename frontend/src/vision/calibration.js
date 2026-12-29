import { t, message } from '../i18n/index.js';
import { createPoller, fillColors, validateBounds, imageCoordinates, decodeImage, clearImage } from './shared.js';

export function initializeCalibration({ api, getColors, updateColors, root = document }) {
  const dialog = root.createElement('dialog');
  dialog.className = 'vision-dialog';
  dialog.id = 'calibration-dialog';
  dialog.setAttribute('aria-labelledby', 'calibration-title');
  dialog.innerHTML = `
    <header class="panel-heading"><h2 id="calibration-title" data-i18n="vision.calibrate"></h2><div class="vision-actions"><button class="text-button" data-language data-i18n-aria="button.language">中文 / EN</button><button class="text-button" data-close data-i18n="vision.dismiss"></button></div></header>
    <div class="vision-dialog-body">
      <p class="vision-hint" data-i18n="vision.calibrationHint"></p>
      <div class="vision-form-row"><label><span data-i18n="vision.savedColors"></span><select id="cal-color"></select></label><button class="button" id="cal-load" data-i18n="vision.loadColors"></button></div>
      <div class="vision-form-row"><label><span data-i18n="vision.colorName"></span><input id="cal-name" autocomplete="off" maxlength="100"></label><label class="vision-check"><input id="cal-all" type="checkbox"><span data-i18n="vision.includeAll"></span></label></div>
      <div id="lab-inputs" class="lab-inputs"></div>
      <div class="vision-actions"><button class="button primary" id="cal-save" data-i18n="vision.saveColor"></button><button class="button" id="cal-cancel" data-i18n="vision.cancelEdits"></button><button class="button danger" id="cal-delete" data-i18n="vision.deleteColor"></button></div>
      <p id="cal-message" class="vision-message" role="status"></p><p id="cal-state" class="vision-hint" role="status"></p><p id="cal-sample" class="vision-hint" hidden></p>
      <div class="vision-image-pair"><figure id="cal-source"><figcaption data-i18n="vision.raw"></figcaption><div class="cal-image-box"><img id="cal-raw" hidden data-i18n-aria="vision.raw"></div></figure><figure><figcaption data-i18n="vision.mask"></figcaption><div class="cal-image-box"><img id="cal-mask" hidden data-i18n-aria="vision.mask"></div></figure></div>
    </div>`;
  root.body.append(dialog);
  const $ = (id) => dialog.querySelector(`#${id}`);
  const lifetime = new AbortController();
  const listen = (element, type, fn) => element.addEventListener(type, fn, { signal: lifetime.signal });
  let original = null, dirty = false, editing = false, picking = false, version = 0, session = 0;
  let note = null, state = message('vision.waiting'), sampled = null, displayed = null;
  let cleanup = Promise.resolve();
  const inputs = ['L', 'A', 'B'].map((channel) => ['minimum', 'maximum'].map((edge) => {
    const label = root.createElement('label');
    const text = root.createElement('span');
    text.dataset.i18nLab = `${channel}:${edge}`;
    const range = Object.assign(root.createElement('input'), { type: 'range', min: '0', max: '255', step: '1' });
    const numeric = Object.assign(root.createElement('input'), { type: 'number', min: '0', max: '255', step: '1' });
    range.dataset.channel = numeric.dataset.channel = channel;
    range.dataset.edge = numeric.dataset.edge = edge;
    label.append(text, range, numeric);
    $('lab-inputs').append(label);
    listen(range, 'input', () => { numeric.value = range.value; changed(); });
    listen(numeric, 'input', () => { if (numeric.value !== '' && numeric.checkValidity()) range.value = numeric.value; changed(); });
    return { range, numeric, text, channel, edge };
  }));
  const bounds = () => ({ min: inputs.map((pair) => pair[0].numeric.value === '' ? NaN : Number(pair[0].numeric.value)), max: inputs.map((pair) => pair[1].numeric.value === '' ? NaN : Number(pair[1].numeric.value)) });
  const valid = () => { const { min, max } = bounds(); return validateBounds(min, max); };
  function render() {
    fillColors($('cal-color'), getColors(), { selected: original ?? '', create: true });
    for (const pair of inputs) for (const input of pair) {
      const label = t(`vision.${input.edge}`, { channel: input.channel });
      input.text.textContent = label;
      input.range.setAttribute('aria-label', label);
      input.numeric.setAttribute('aria-label', `${label} (0–255)`);
      input.numeric.setAttribute('aria-invalid', String(!input.numeric.checkValidity() || input.numeric.value === '' || !valid()));
    }
    $('cal-message').textContent = note ? t(note.key, note.params) : '';
    $('cal-state').textContent = !valid() ? t('vision.boundsError') : state ? t(state.key, state.params) : '';
    $('cal-sample').hidden = !sampled;
    $('cal-sample').textContent = sampled ? t('vision.sampleValues', { ...sampled, lab: sampled.lab.join(', '), rgb: sampled.rgb.join(', ') }) : '';
    $('cal-delete').disabled = editing || original === null;
    $('cal-save').disabled = editing || !valid();
  }
  function changed() {
    dirty = true; version++;
    clearImage($('cal-mask'));
    render();
  }
  function setBounds(low, high) {
    inputs.forEach((pair, i) => pair.forEach(({ range, numeric }, j) => { range.value = numeric.value = String((j ? high : low)[i]); }));
    version++;
  }
  function loadEditor(name) {
    original = Object.hasOwn(getColors(), name) ? name : null;
    const entry = getColors()[original];
    $('cal-name').value = original ?? '';
    $('cal-all').checked = entry?.include_in_all ?? false;
    setBounds(entry?.min ?? [0, 0, 0], entry?.max ?? [255, 255, 255]);
    dirty = false; sampled = null;
    clearImage($('cal-mask'));
    render();
  }
  function clearImages() {
    clearImage($('cal-raw')); clearImage($('cal-mask')); displayed = null;
  }
  const poller = createPoller(async ({ signal, isCurrent }) => {
    if (editing || picking) return;
    const revision = version;
    const currentBounds = bounds();
    const usable = validateBounds(currentBounds.min, currentBounds.max);
    const result = await api.calibration(usable ? currentBounds : { raw_only: true }, { signal });
    if (!isCurrent() || revision !== version || editing || picking) return;
    if (result.state !== 'ready') { clearImages(); state = message('vision.waiting'); render(); return; }
    const [raw, mask] = await Promise.all([decodeImage(result.raw, 'jpeg'), usable && result.mask ? decodeImage(result.mask, 'png') : null]);
    if (!isCurrent() || revision !== version || editing || picking) return;
    if (!Number.isInteger(result.sequence) || result.width !== raw.naturalWidth || result.height !== raw.naturalHeight) throw new Error(t('vision.error.response'));
    raw.id = 'cal-raw'; raw.alt = t('vision.raw'); raw.dataset.sequence = String(result.sequence);
    $('cal-raw').replaceWith(raw);
    if (mask) { mask.id = 'cal-mask'; mask.alt = t('vision.mask'); $('cal-mask').replaceWith(mask); }
    else clearImage($('cal-mask'));
    displayed = { sequence: result.sequence, width: result.width, height: result.height };
    state = null; render();
  }, { interval: 120, onError(error) { clearImages(); state = message(error.key ?? 'vision.error.image', error.params); render(); } });

  async function edit(request, selected, key) {
    if (editing || picking) return;
    editing = true; version++;
    dialog.querySelectorAll('input, select, button:not([data-close])').forEach((input) => { input.disabled = true; });
    try {
      const colors = await api.updateColors(request);
      updateColors(colors);
      if (!dialog.open) return;
      loadEditor(selected); note = message(key);
    } catch (error) { note = message(error.key ?? 'vision.error.unavailable', error.params); }
    finally {
      editing = false;
      dialog.querySelectorAll('input, select, button').forEach((input) => { input.disabled = false; });
      render();
    }
  }
  const discard = () => !dirty || confirm(t('vision.discardConfirm'));
  listen($('cal-color'), 'change', () => {
    if (!editing && discard()) { loadEditor($('cal-color').value); note = null; }
    else $('cal-color').value = original ?? '';
    render();
  });
  listen($('cal-name'), 'input', () => { dirty = true; });
  listen($('cal-all'), 'change', () => { dirty = true; });
  listen($('cal-cancel'), 'click', () => { if (discard()) { loadEditor(original); note = message('vision.discarded'); render(); } });
  listen($('cal-load'), 'click', () => { if (discard()) void edit({ action: 'reload' }, original, 'vision.loaded'); });
  listen($('cal-delete'), 'click', () => {
    if (original !== null && confirm(t('vision.deleteConfirm', { name: original }))) void edit({ action: 'delete', name: original }, null, 'vision.deleted');
  });
  listen($('cal-save'), 'click', () => {
    const name = $('cal-name').value;
    const { min, max } = bounds();
    let error = null;
    if (!valid()) error = 'vision.boundsError';
    else if (!name || name !== name.trim() || name === 'all' || (name !== original && Object.hasOwn(getColors(), name))) error = 'vision.nameError';
    else if (min.every((v) => v === 0) && max.every((v) => v === 255)) error = 'vision.fullRangeError';
    if (error) { note = message(error); render(); return; }
    if (confirm(t('vision.saveConfirm', { name }))) void edit({ action: 'save', original, name, min, max, include_in_all: $('cal-all').checked }, name, 'vision.saved');
  });
  listen($('cal-source'), 'click', async (event) => {
    const image = $('cal-raw');
    if (event.target !== image || !displayed || editing || picking) return;
    const selected = { ...displayed };
    const point = imageCoordinates(image.getBoundingClientRect(), selected.width, selected.height, event.clientX, event.clientY);
    if (!point) return;
    picking = true;
    const revision = version, currentSession = session;
    try {
      const result = await api.sample({ sequence: selected.sequence, ...point });
      if (!dialog.open || currentSession !== session || revision !== version || editing) return;
      setBounds(result.min, result.max); dirty = true; sampled = result; note = message('vision.sampled');
      clearImage($('cal-mask'));
    } catch (error) {
      if (dialog.open && currentSession === session) note = message(error.key ?? 'vision.error.unavailable', error.params);
    } finally { picking = false; render(); }
  });
  function close() {
    if (editing) return;
    if (!discard()) return;
    dialog.close();
  }
  listen(dialog.querySelector('[data-close]'), 'click', close);
  listen(dialog.querySelector('[data-language]'), 'click', () => root.getElementById('language-toggle').click());
  listen(dialog, 'cancel', (event) => { event.preventDefault(); close(); });
  listen(dialog, 'close', () => {
    session++; poller.stop(); clearImages();
    // Let an aborted image request settle before sending stop; a quick reopen
    // waits for this cleanup, so the old session cannot stop the new one.
    cleanup = cleanup.catch(() => {}).then(async () => {
      await poller.whenIdle();
      if (!dialog.open) await api.calibration({ stop: true });
    }).catch(() => {});
  });
  loadEditor(null);
  return {
    async open() {
      if (dialog.open || editing) return;
      dialog.showModal(); session++; note = null; state = message('vision.waiting');
      loadEditor(null);
      const currentSession = session;
      await cleanup;
      try { updateColors(await api.colors()); }
      catch (error) { note = message(error.key ?? 'vision.error.unavailable', error.params); }
      if (!dialog.open || currentSession !== session) return;
      render(); poller.start();
    },
    renderLanguage() { render(); $('cal-raw').alt = t('vision.raw'); $('cal-mask').alt = t('vision.mask'); },
    dispose() { poller.stop(); lifetime.abort(); clearImages(); if (dialog.open) void api.calibration({ stop: true }).catch(() => {}); dialog.remove(); },
  };
}