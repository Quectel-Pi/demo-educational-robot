export const LAYOUT_STORAGE_KEY = 'quectel-m2-layout';

// Store only ratios, independently of Blockly projects and language preferences.
export function parseLayout(source) {
  try {
    const data = JSON.parse(source);
    const ratio = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1
      ? Math.max(.1, Math.min(.9, value)) : null;
    return { columns: ratio(data?.columns), rows: ratio(data?.rows) };
  } catch { return { columns: null, rows: null }; }
}

export function constrainSize(size, total, firstMin, secondMin) {
  if (total <= 0) return 0;
  const scale = Math.min(1, total / (firstMin + secondMin));
  // Match persisted ratio bounds, including on ultrawide displays.
  const desired = Math.max(total * .1, Math.min(total * .9, size));
  return Math.max(firstMin * scale, Math.min(total - secondMin * scale, desired));
}

export function initializeLayout(root = document) {
  const studio = root.querySelector('.studio');
  const inspector = root.querySelector('.inspector');
  const columnHandle = root.getElementById('column-splitter');
  const rowHandle = root.getElementById('row-splitter');
  const reset = root.getElementById('reset-layout');
  const body = root.body;
  const controller = new AbortController();
  const { signal } = controller;
  let preferences;
  try { preferences = parseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY)); }
  catch { preferences = parseLayout(null); }
  let drag = null;
  let frame = 0;

  const pixels = (element, property) => {
    const value = getComputedStyle(element).getPropertyValue(property).trim();
    return parseFloat(value) * (value.endsWith('rem') ? parseFloat(getComputedStyle(root.documentElement).fontSize) : 1);
  };
  const axes = {
    columns: { element: studio, handle: columnHandle, first: studio.querySelector('.editor-panel'), minimums: ['--editor-min', '--inspector-min'], dimension: 'width', coordinate: 'clientX' },
    rows: { element: inspector, handle: rowHandle, first: inspector.querySelector('.code-panel'), minimums: ['--code-min', '--log-min'], dimension: 'height', coordinate: 'clientY' },
  };
  const available = (axis) => {
    const size = axis.element.getBoundingClientRect()[axis.dimension];
    const style = getComputedStyle(axis.element);
    const padding = axis.dimension === 'width' ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) : 0;
    return size - padding - pixels(studio, '--layout-gap');
  };
  const clamp = (axis, size, total) => constrainSize(size, total, ...axis.minimums.map((key) => pixels(axis.element, key)));
  const apply = () => {
    frame = 0;
    for (const [key, axis] of Object.entries(axes)) {
      if (getComputedStyle(axis.handle).display === 'none') continue;
      const total = available(axis);
      if (total <= 0) continue;
      if (preferences[key] !== null) {
        const first = clamp(axis, preferences[key] * total, total);
        const value = `${first}px var(--layout-gap) minmax(0, 1fr)`;
        if (axis.element.style.getPropertyValue(`--layout-${key}`) !== value) axis.element.style.setProperty(`--layout-${key}`, value);
      }
      const size = axis.first.getBoundingClientRect()[axis.dimension];
      axis.handle.setAttribute('aria-valuenow', String(Math.round(size / total * 100)));
      axis.handle.setAttribute('aria-valuemin', String(Math.round(clamp(axis, 0, total) / total * 100)));
      axis.handle.setAttribute('aria-valuemax', String(Math.round(clamp(axis, total, total) / total * 100)));
    }
    // createWorkspace already observes the Blockly container and calls svgResize.
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
  const save = () => { try { localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(preferences)); } catch { /* Dragging works without storage. */ } };
  const finish = (event) => {
    if (!drag || (event?.pointerId !== undefined && event.pointerId !== drag.id)) return;
    const { axis, id } = drag;
    drag = null;
    axis.handle.classList.remove('is-dragging');
    body.classList.remove('layout-dragging');
    body.style.removeProperty('--layout-cursor');
    if (axis.handle.hasPointerCapture(id)) axis.handle.releasePointerCapture(id);
    save();
  };
  for (const [key, axis] of Object.entries(axes)) {
    axis.handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      event.preventDefault();
      event.stopPropagation();
      axis.handle.setPointerCapture(event.pointerId);
      drag = { axis, key, id: event.pointerId, start: event[axis.coordinate], size: axis.first.getBoundingClientRect()[axis.dimension] };
      axis.handle.classList.add('is-dragging');
      body.classList.add('layout-dragging');
      body.style.setProperty('--layout-cursor', key === 'columns' ? 'col-resize' : 'row-resize');
    }, { signal });
    axis.handle.addEventListener('pointermove', (event) => {
      if (!drag || drag.id !== event.pointerId || drag.axis !== axis) return;
      if (!(event.buttons & 1)) { finish(event); return; }
      const total = available(axis);
      if (total > 0) preferences[key] = clamp(axis, drag.size + event[axis.coordinate] - drag.start, total) / total;
      schedule();
    }, { signal });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) axis.handle.addEventListener(type, finish, { signal });
    axis.handle.addEventListener('keydown', (event) => {
      const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
      if (!delta || (key === 'columns' ? !['ArrowLeft', 'ArrowRight'].includes(event.key) : !['ArrowUp', 'ArrowDown'].includes(event.key))) return;
      event.preventDefault();
      const total = available(axis);
      if (total <= 0) return;
      preferences[key] = clamp(axis, axis.first.getBoundingClientRect()[axis.dimension] + delta * total * .02, total) / total;
      schedule();
      save();
    }, { signal });
  }
  window.addEventListener('blur', () => finish(), { signal });
  window.addEventListener('resize', () => { finish(); schedule(); }, { signal });
  reset.addEventListener('click', () => {
    finish();
    preferences = parseLayout(null);
    studio.style.removeProperty('--layout-columns');
    inspector.style.removeProperty('--layout-rows');
    try { localStorage.removeItem(LAYOUT_STORAGE_KEY); } catch { /* Keep in-memory defaults. */ }
    schedule();
  }, { signal });
  const observer = new ResizeObserver(schedule);
  observer.observe(studio);
  observer.observe(inspector);
  // Tab changes resize the upper panel without changing the inspector itself.
  observer.observe(axes.rows.first);
  apply();
  return () => { finish(); controller.abort(); observer.disconnect(); cancelAnimationFrame(frame); };
}