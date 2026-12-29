import { VisionApiError } from '../api/vision.js';
import { t } from '../i18n/index.js';
import { createPoller, errorText } from '../vision/shared.js';
import { buzzerInputs, simulatedCommand, validBuzzerCommand } from './commands.js';

export function initializeBuzzer({ api, root }) {
  const $ = (id) => root.getElementById(`buzzer-${id}`);
  const lifetime = new AbortController();
  const listen = (id, event, fn) => $(id).addEventListener(event, fn, { signal: lifetime.signal });
  let visible = false, busy = false;
  let commandStatus = 'unknown', sendError, stopError;

  function formCommand() {
    const action = $('mode').value;
    return { action, ...Object.fromEntries(Object.keys(buzzerInputs[action]).map((name) => [name, $(name).valueAsNumber])) };
  }

  function render() {
    $('pattern').hidden = $('mode').value === 'continuous';
    $('start').disabled = busy || !validBuzzerCommand(formCommand());
    $('stop').disabled = busy;
    const warning = stopError ? 'stop_unconfirmed' : commandStatus;
    $('error').textContent = [
      ['stop_unconfirmed', 'write_failed'].includes(warning) && t(`buzzer.status.${warning}`),
      sendError && t('buzzer.sendError', {
        reason: sendError.status === 409 ? [t('buzzer.conflict'), sendError.detail].filter(Boolean).join(' ') : sendError.detail || errorText(sendError),
      }),
    ].filter(Boolean).join('\n');
    $('error').hidden = !$('error').textContent;
  }

  function receive(result) {
    const { last_sent: command, status } = result;
    if (!['unknown', 'sent_unverified', 'stop_unconfirmed', 'write_failed'].includes(status)
        || (command !== null && (!command || !Object.hasOwn(buzzerInputs, command.mode)
          || !validBuzzerCommand({ ...command, action: command.mode })
          || simulatedCommand({ ...command, action: command.mode }).kind !== command.kind))) {
      throw new VisionApiError('vision.error.response');
    }
    commandStatus = status;
  }

  // Keep warnings from Blockly or other controllers, not the last-command display.
  const poller = createPoller(async ({ signal, isCurrent }) => {
    const result = await api.buzzer(undefined, { signal });
    if (isCurrent()) { receive(result); render(); }
  }, { interval: 400 });

  function syncPolling() {
    if (visible && !busy && !lifetime.signal.aborted) poller.start();
    else poller.stop();
  }

  async function send(data) {
    if (!visible || busy || !validBuzzerCommand(data)) return;
    sendError = null;
    busy = true;
    syncPolling(); render();
    try {
      const response = await api.buzzer(data, { signal: lifetime.signal });
      if (!lifetime.signal.aborted) { receive(response); stopError = false; }
    } catch (error) {
      sendError = error;
      stopError ||= data.action === 'stop' || error.code === 'stop_unconfirmed';
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) { render(); syncPolling(); }
    }
  }

  listen('mode', 'change', render);
  for (const name of Object.keys(buzzerInputs.intermittent)) listen(name, 'input', render);
  listen('form', 'submit', (event) => { event.preventDefault(); void send(formCommand()); });
  listen('stop', 'click', () => { void send({ action: 'stop' }); });
  render();

  return {
    setVisible(next) { visible = next; syncPolling(); },
    renderLanguage: render,
    dispose() { lifetime.abort(); poller.stop(); },
  };
}