export const lineFields = ['base_duty', 'turn_limit', 'kp', 'ki', 'kd'];
export const linePanel = `<section id="line-panel" hidden>
  <div class="tilt-actions"><button id="line-start" class="button primary" type="button" data-i18n="line.start"></button>
    <button id="line-stop" class="button" type="button" data-i18n="line.stop"></button></div>
  <dl class="tilt-metrics">${['state', 'valid'].map((key) =>
    `<div><dt data-i18n="line.${key}"></dt><dd id="line-${key}">—</dd></div>`).join('')}</dl>
  <form class="tilt-actions" id="line-config">${lineFields.map((key) =>
    `<label><span data-i18n="line.${key}"></span><input id="line-${key}" type="number" min="0" max="100" step="any" required></label>`).join('')}
    <button id="line-apply" class="button" data-i18n="line.apply"></button></form>
  <div id="tilt-line-manual" class="tilt-actions"></div></section>`;