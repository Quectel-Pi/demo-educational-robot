import Blockly from './blockly/core.js';
import { createWorkspace } from './blockly/workspace.js';
import { generatePython } from './blockly/python.js';
import { compileWorkspace } from './simulator/compiler.js';
import { Simulator, SimulationStopped } from './simulator/runtime.js';
import { downloadProject, loadProject, MAX_FILE_BYTES } from './project.js';
import { switchWorkspaceLanguage } from './blockly/locale.js';
import { t, message, formatMessage, errorMessage, getLanguage, setLanguage, readLanguage, persistLanguage, translatePage } from './i18n/index.js';
import './styles.css';
import { initializeLayout } from './layout.js';
import { initializeVision } from './vision/preview.js';
import { compileHardware } from './blockly/hardware.js';
import { connectHardware, programId } from './hardware-run.js';
import { courses } from '../examples/courses.js';
import { courseGuides } from '../examples/course-guides.js';

const $ = (id) => document.getElementById(id);
setLanguage(readLanguage());
translatePage();
const { workspace, dispose } = createWorkspace($('blockly-workspace'), () => !isBusy());
const disposeLayout = initializeLayout();
const vision = initializeVision();
let dirty = false;
let loading = true;
let importing = false;
let currentCourse = null;
let toastTimer;
let refreshTimer;
let lastHighlight = null;
let pythonCode = '';
let logCount = 0;
const logEntries = [];
let runStatus = message('status.ready');
let robotState = null;
let activeToast = null;
let remote = null, remoteUnknown = false, remoteCommand = false, runMode = 'M2';
let logRun, logSequence = 0, cameraEvent = 0;

function toast(value) {
  activeToast = value;
  $('toast').textContent = formatMessage(value);
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}
function appendLog(value, kind = 'system', localized = null) {
  const entry = { value: localized ?? value, kind, timestamp: new Date() };
  logEntries.push(entry);
  if (logEntries.length > 400) logEntries.shift();
  logCount++;
  const logs = $('logs');
  const atBottom = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 60;
  logs.querySelector('.log-empty')?.remove();
  logs.append(logRow(entry));
  while (logs.children.length > 400) logs.firstElementChild.remove();
  renderLogCount();
  if (atBottom) logs.scrollTop = logs.scrollHeight;
}
function logRow({ value, kind, timestamp }) {
  const row = document.createElement('div');
  row.className = `log-row log-${kind}`;
  const time = document.createElement('time');
  time.textContent = timestamp.toLocaleTimeString(getLanguage() === 'zh' ? 'zh-CN' : 'en-GB', { hour12: false });
  const text = document.createElement('span');
  text.textContent = formatMessage(value);
  row.append(time, text);
  return row;
}
function renderLogCount() {
  $('step-count').textContent = t('status.logs', { count: logCount });
}
function setStatus(value) {
  runStatus = value;
  $('run-status').hidden = value.key === 'hardware.unavailable';
  $('run-status').textContent = formatMessage(value);
}
function renderRobot() {
  $('run-mode').textContent = runMode;
  if (runMode === 'M2') {
    const motion = remote?.motion;
    $('robot-action').textContent = motion ? t(motionLabels[motion.op]) : t('hardware.chassis');
    $('robot-detail').textContent = remoteUnknown ? t('hardware.unavailable')
      : motion && remote?.stop_status !== 'unconfirmed' ? t(motion.mode === 'continuous' ? 'hardware.motionContinuous' : 'hardware.motionRemaining',
        { ...motion, remaining: motion.remaining?.toFixed(1) ?? '—' }) : t(`hardware.stop.${remote?.stop_status ?? 'not_sent'}`);
    document.querySelector('.robot-avatar').classList.toggle('moving', !!motion && !remoteUnknown);
    return;
  }
  $('robot-action').textContent = !robotState ? t('robot.ready') : robotState.idle ? t('robot.stopped') : t(robotState.motionKey);
  $('robot-detail').textContent = !robotState ? t('robot.waiting') : robotState.idle ? t('robot.idle') : t('robot.detail', robotState);
}
const motionLabels = {
  robot_forward: 'motion.forward', robot_backward: 'motion.backward', robot_strafe_left: 'motion.strafeLeft',
  robot_strafe_right: 'motion.strafeRight', robot_turn_left: 'motion.turnLeft', robot_turn_right: 'motion.turnRight',
};
function highlight(id) {
  if (id === lastHighlight) return;
  workspace.highlightBlock(id);
  lastHighlight = id;
}
const simulator = new Simulator({
  onLog: appendLog,
  onHighlight: highlight,
  onMotion(state) {
    robotState = state;
    renderRobot();
    document.querySelector('.robot-avatar').classList.toggle('moving', !state.idle);
  },
  onStep(steps) { setStatus(message('status.steps', { steps })); },
});

function refreshCode() {
  clearTimeout(refreshTimer);
  $('block-count').textContent = t('status.blocks', { count: workspace.getAllBlocks(false).filter((block) => !block.isShadow()).length });
  try {
    pythonCode = generatePython(workspace);
    $('python-code').textContent = pythonCode;
    $('copy-code').disabled = false;
  } catch (error) {
    pythonCode = '';
    $('python-code').textContent = t('code.failed', { reason: errorMessage(error) });
    $('copy-code').disabled = true;
  }
}
function renderCourseGuide() {
  const pane = $('guide-pane');
  const scrollTop = pane.scrollTop;
  const text = (tag, value) => Object.assign(document.createElement(tag), { textContent: value });
  if (!currentCourse) { pane.replaceChildren(text('p', t('guide.empty'))); return; }
  const { id, names } = currentCourse;
  const { level, ...sections } = courseGuides[id];
  const locale = getLanguage();
  pane.replaceChildren(text('h2', `${id} ${names[locale]}`),
    text('p', t('guide.level', { level: t(`guide.level.${level}`) })),
    ...Object.entries(sections).map(([key, copy]) => {
      const section = document.createElement('section');
      section.append(text('h3', t(`guide.${key}`)), text('p', copy[locale === 'zh' ? 0 : 1]));
      return section;
    }));
  pane.scrollTop = scrollTop;
}
workspace.addChangeListener((event) => {
  if (event.isUiEvent || event.type === Blockly.Events.FINISHED_LOADING) return;
  if (!loading) dirty = true;
  if (currentCourse && event.type === Blockly.Events.BLOCK_DELETE && !workspace.getAllBlocks(false).length) {
    currentCourse = null;
    renderCourseGuide();
  }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshCode, 100);
});
refreshCode();
setTimeout(() => { loading = false; dirty = false; }, 0);

function setRunning(running) {
  for (const id of ['run', 'load', 'clear', 'save']) $(id).disabled = running;
  $('load').disabled = running || importing;
  $('run-simulation').disabled = running;
  $('stop').disabled = !running && !(runMode === 'M2' && (remoteUnknown || remote?.stop_status === 'unconfirmed'
    || remote?.buzzer_stop_unconfirmed || remote?.line_stop_unconfirmed));
  document.querySelector('.workspace-wrap').classList.toggle('is-running', running);
  $('run-status').classList.toggle('running', running);
  setStatus(message(running ? 'status.running' : 'status.ready'));
}
const isBusy = () => simulator.running || remoteCommand || remote?.active;
for (const course of courses) {
  const { id, project } = course;
  workspace.registerButtonCallback(`course-${id}`, () => {
    if (isBusy() || importing) { toast(message('toast.courseBusy')); return; }
    if (workspace.getAllBlocks(false).length && !confirm(t('confirm.load'))) return;
    try { loadProject(workspace, JSON.stringify(project)); }
    catch (error) {
      appendLog(message('log.loadFailed', { reason: errorMessage(error) }), 'error');
      toast(message('toast.loadFailed'));
      return;
    }
    dirty = true;
    workspace.getToolbox().clearSelection();
    workspace.zoomToFit();
    refreshCode();
    currentCourse = course;
    renderCourseGuide();
    $('tab-guide').click();
    $('guide-pane').scrollTop = 0;
  });
}
function renderRemote() {
  if (runMode !== 'M2') return;
  setRunning(!!(remote?.active || remoteCommand));
  setStatus(message(remoteUnknown ? 'hardware.unavailable' : remote?.stopping ? 'status.stopping' : `hardware.${remote?.state ?? 'idle'}`));
  renderRobot();
}
const hardware = connectHardware({
  update(state) {
    remote = state;
    remoteUnknown = false;
    if (simulator.running && !state.active) return;
    if (!simulator.running && (state.active || state.id !== logRun || remoteCommand)) runMode = 'M2';
    if (state.id !== logRun) { logRun = state.id; logSequence = 0; }
    for (const entry of state.logs ?? []) {
      if (entry.seq <= logSequence) continue;
      logSequence = entry.seq;
      appendLog(`[M2] ${entry.text}`, state.state === 'error' ? 'error' : 'system');
    }
    if (state.camera_event !== cameraEvent) {
      cameraEvent = state.camera_event;
      if (cameraEvent > 0) vision.showCamera();
    }
    renderRemote();
  },
  disconnected() {
    remoteUnknown = true;
    renderRemote();
  },
});
$('run').addEventListener('click', async () => {
  if (isBusy()) return;
  let program;
  try { program = compileHardware(workspace); }
  catch (error) { appendLog(errorMessage(error), 'error'); toast(message('toast.preflight')); return; }
  if (!program.length) { toast(message('toast.empty')); return; }
  runMode = 'M2';
  remoteCommand = true;
  renderRemote();
  try { await hardware.run(program, programId()); }
  catch (error) { appendLog(`[M2] ${error.detail || formatMessage(errorMessage(error))}`, 'error'); }
  finally { remoteCommand = false; renderRemote(); }
});
$('run-simulation').addEventListener('click', async () => {
  if (isBusy()) return;
  runMode = 'SIM';
  renderRobot();
  refreshCode();
  let program;
  try { program = compileWorkspace(workspace); }
  catch (error) { appendLog(errorMessage(error), 'error'); toast(message('toast.preflight')); return; }
  if (!program.main.length) { toast(message('toast.empty')); return; }
  setRunning(true);
  let status = 'status.completed';
  try { await simulator.run(program); }
  catch (error) {
    const stopped = error instanceof SimulationStopped;
    status = stopped ? 'status.stopped' : 'status.error';
    appendLog(errorMessage(error), stopped ? 'warning' : 'error');
  } finally {
    setRunning(false);
    setStatus(message(status));
  }
});
$('stop').addEventListener('click', async () => {
  $('stop').disabled = true;
  setStatus(message('status.stopping'));
  if (runMode === 'SIM' && simulator.running) { simulator.stop(); return; }
  try { await hardware.stop(); }
  catch (error) { appendLog(`[M2] ${error.detail || formatMessage(errorMessage(error))}`, 'error'); }
  finally { renderRemote(); }
});
$('save').addEventListener('click', () => {
  try { downloadProject(workspace); dirty = false; toast(message('toast.saved')); }
  catch (error) { toast(message('toast.saveFailed', { reason: errorMessage(error) })); }
});
$('load').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file || isBusy() || importing) return;
  if (file.size > MAX_FILE_BYTES) { toast(message('toast.fileLimit')); return; }
  if (workspace.getAllBlocks(false).length && !confirm(t('confirm.load'))) return;
  importing = true;
  $('load').disabled = true;
  try {
    const text = await file.text();
    if (isBusy()) { toast(message('toast.stopFirst')); return; }
    loading = true;
    loadProject(workspace, text);
    currentCourse = null;
    renderCourseGuide();
    // Blockly change events are queued. Clear the dirty flag after their delivery.
    setTimeout(() => { loading = false; dirty = false; }, 0);
    refreshCode();
    workspace.zoomToFit();
    appendLog(message('log.loaded', { name: file.name }), 'system');
    toast(message('toast.loaded'));
  } catch (error) { loading = false; appendLog(message('log.loadFailed', { reason: errorMessage(error) }), 'error'); toast(message('toast.loadFailed')); }
  finally { importing = false; $('load').disabled = !!isBusy(); }
});
$('clear').addEventListener('click', () => {
  if (!workspace.getAllBlocks(false).length) return;
  if (!confirm(t('confirm.clear'))) return;
  Blockly.Events.setGroup(true);
  try { workspace.clear(); }
  finally { Blockly.Events.setGroup(false); }
  currentCourse = null;
  renderCourseGuide();
  refreshCode();
  toast(message('toast.cleared'));
});
$('reset-view').addEventListener('click', () => { workspace.zoomToFit(); workspace.scrollCenter(); });
$('clear-log').addEventListener('click', () => { $('logs').replaceChildren(); logEntries.length = 0; logCount = 0; renderLogCount(); });
$('copy-code').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(pythonCode); toast(message('toast.copied')); }
  catch { toast(message('toast.copyFailed')); }
});

function renderLanguage() {
  translatePage();
  vision.renderLanguage();
  renderCourseGuide();
  $('language-toggle').dataset.language = getLanguage();
  document.querySelector('.workspace-wrap').dataset.runningLabel = t('status.snapshot');
  setStatus(runStatus);
  renderRobot();
  renderLogCount();
  if (logEntries.length) {
    const scrollTop = $('logs').scrollTop;
    $('logs').replaceChildren(...logEntries.map(logRow));
    $('logs').scrollTop = scrollTop;
  }
  if (activeToast && !$('toast').hidden) $('toast').textContent = formatMessage(activeToast);
  refreshCode();
}
$('language-toggle').addEventListener('click', () => {
  const wasDirty = dirty;
  const wasLoading = loading;
  loading = true;
  clearTimeout(refreshTimer);
  try {
    switchWorkspaceLanguage(workspace, getLanguage() === 'zh' ? 'en' : 'zh');
    lastHighlight = null;
    renderLanguage();
    if (!persistLanguage()) toast(message('toast.storage'));
  } catch (error) {
    renderLanguage();
    toast(message('toast.languageFailed', { reason: errorMessage(error) }));
  } finally { loading = wasLoading; dirty = wasDirty; }
});
renderLanguage();
window.addEventListener('beforeunload', (event) => {
  if (!dirty && !simulator.running) return;
  event.preventDefault();
  event.returnValue = '';
});
window.addEventListener('pagehide', () => { hardware.dispose(); vision.dispose(); }, { once: true });
if (import.meta.hot) import.meta.hot.dispose(() => { hardware.dispose(); vision.dispose(); disposeLayout(); simulator.stop(); dispose(); });