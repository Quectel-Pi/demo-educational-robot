import { t, translations, getLanguage, message } from '../i18n/index.js';

export const blockedFlags = ['inactive', 'read-only', 'write-only', 'disabled', 'grabbed'];
export function editableControl(control) { return control.value !== undefined && !control.flags.some((flag) => blockedFlags.includes(flag)); }
export function validControlValue(control, value) {
  if (!Number.isSafeInteger(value)) return false;
  if (['menu', 'intmenu'].includes(control.type)) return control.options.some((option) => option.value === value);
  if (control.type === 'bitmask') return value >= 0 && control.max !== undefined && (BigInt(value) & ~BigInt(control.max)) === 0n;
  return value >= control.min && value <= control.max && (value - control.min) % Math.max(control.step ?? 1, 1) === 0;
}
const label = (name) => Object.hasOwn(translations[getLanguage()], `vision.control.${name}`) ? t(`vision.control.${name}`) : name;
const menuKeys = { 'Manual Mode': 'manual', 'Aperture Priority Mode': 'aperture', 'Auto Mode': 'auto', Disabled: 'disabled' };

export function initializeCameraControls({ api, root = document }) {
  const dialog = root.createElement('dialog');
  dialog.className = 'vision-dialog'; dialog.id = 'camera-settings-dialog';
  dialog.setAttribute('aria-labelledby', 'camera-settings-title');
  dialog.innerHTML = `<header class="panel-heading"><h2 id="camera-settings-title" data-i18n="vision.settings"></h2><div class="vision-actions"><button class="text-button" data-language data-i18n-aria="button.language">中文 / EN</button><button class="text-button" data-close data-i18n="vision.dismiss"></button></div></header><div class="vision-dialog-body"><p class="vision-hint" data-i18n="vision.controlsHint"></p><div class="vision-actions">${[['query', 'vision.refresh'], ['initial', 'vision.controlsInitial'], ['defaults', 'vision.controlsDefaults'], ['save', 'vision.controlsSave'], ['load', 'vision.controlsLoad']].map(([key, text]) => `<button class="button" data-action="${key}" data-i18n="${text}"></button>`).join('')}</div><p id="controls-message" class="vision-message" role="status"></p><div id="control-list" class="control-list"></div></div>`;
  root.body.append(dialog);
  const lifetime = new AbortController();
  let data = null, busy = false, notice = null, skipped = [], generation = 0;
  const list = dialog.querySelector('#control-list');
  function render() {
    const old = new Map([...list.querySelectorAll('[data-control]')].map((input) => [input.dataset.control, input.type === 'checkbox' ? input.checked : input.value]));
    list.replaceChildren();
    for (const control of data?.controls ?? []) {
      const wrapper = root.createElement('label'); wrapper.className = 'camera-control';
      const title = root.createElement('span'); title.textContent = label(control.name);
      let input;
      if (['menu', 'intmenu'].includes(control.type)) {
        input = root.createElement('select');
        for (const option of control.options) input.add(new Option(menuKeys[option.label] ? t(`vision.menu.${menuKeys[option.label]}`) : option.label, String(option.value)));
      } else {
        input = root.createElement('input'); input.type = control.type === 'bool' ? 'checkbox' : 'number';
        if (input.type !== 'checkbox') {
          if (control.min !== undefined) input.min = String(control.min);
          if (control.max !== undefined) input.max = String(control.max);
          input.step = String(control.step || 1);
        }
      }
      input.dataset.control = control.name;
      if (input.type === 'checkbox') input.checked = control.value === 1;
      else input.value = String(control.value ?? '');
      if (old.has(control.name)) {
        if (input.type === 'checkbox') input.checked = old.get(control.name);
        else input.value = old.get(control.name);
      }
      input.disabled = busy || !editableControl(control);
      input.addEventListener('change', () => {
        const value = input.type === 'checkbox' ? Number(input.checked) : Number(input.value);
        if (input.value === '' || !input.checkValidity() || !validControlValue(control, value)) { notice = message('vision.controlInvalid'); renderNotice(); return; }
        void action('set', { name: control.name, value });
      });
      const details = root.createElement('small');
      details.textContent = t('vision.controlDetails', { value: control.value ?? '—', default: control.default ?? '—' }) + (!editableControl(control) ? ` · ${t('vision.controlInactive')}` : '');
      wrapper.append(title, input, details); list.append(wrapper);
    }
    if (data && !data.controls.length) list.textContent = t('vision.controlEmpty');
    dialog.querySelectorAll('[data-action]').forEach((button) => { button.disabled = busy || (button.dataset.action === 'load' && !data?.saved); });
    renderNotice();
  }
  function renderNotice() {
    dialog.querySelector('#controls-message').textContent = [notice ? t(notice.key, notice.params) : '', skipped.length ? t('vision.controlsSkipped', { names: skipped.map(label).join(', ') }) : ''].filter(Boolean).join(' ');
  }
  async function action(kind, fields = {}) {
    if (busy) return;
    busy = true; const version = generation; render();
    try {
      const result = await api.controls(kind === 'query' ? undefined : { action: kind, ...fields });
      if (version !== generation) return;
      data = result; skipped = result.skipped ?? [];
      // Discard drafts only after the backend has returned actual values.
      list.replaceChildren();
      notice = message(kind === 'save' ? 'vision.controlsSaved' : kind === 'set' ? 'vision.controlsActual' : 'vision.controlsRead', { value: result.controls.find((control) => control.name === fields.name)?.value ?? '—' });
    } catch (error) {
      if (version !== generation) return;
      notice = message(error.key ?? 'vision.error.unavailable', error.params);
      // Partial device operations may have succeeded. Always read actual values.
      try { data = await api.controls(); list.replaceChildren(); }
      catch { data = null; list.replaceChildren(); }
    } finally { busy = false; if (dialog.open) render(); }
  }
  for (const button of dialog.querySelectorAll('[data-action]')) button.addEventListener('click', () => {
    const kind = button.dataset.action;
    if (!['initial', 'defaults', 'load'].includes(kind) || confirm(t('vision.controlsConfirm'))) void action(kind);
  }, { signal: lifetime.signal });
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close(), { signal: lifetime.signal });
  dialog.querySelector('[data-language]').addEventListener('click', () => root.getElementById('language-toggle').click(), { signal: lifetime.signal });
  dialog.addEventListener('close', () => { generation++; }, { signal: lifetime.signal });
  return {
    open() { if (dialog.open || busy) return; generation++; data = null; list.replaceChildren(); dialog.showModal(); void action('query'); },
    renderLanguage: render,
    dispose() { generation++; lifetime.abort(); dialog.remove(); },
  };
}