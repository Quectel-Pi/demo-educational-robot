import Blockly from './core.js';
import { loops } from 'blockly/blocks';
import * as zhHans from 'blockly/msg/zh-hans';
import * as en from 'blockly/msg/en';
import { registerRobotBlocks } from './robot-blocks.js';
import { registerVisionBlocks } from './vision-blocks.js';
import { registerLightingBlocks } from './lighting-blocks.js';
import { registerBuzzerBlocks } from './buzzer-blocks.js';
import { createToolbox, starterProgram } from './toolbox.js';
import { getLanguage, setLanguage, t, translations } from '../i18n/index.js';

let procedureLabelsRegistered = false;
// Provenance is never serialized: imported or copied blocks are user content.
const starterTextKeys = new WeakMap();

function localizeStarterTexts(workspace, entries) {
  for (const [id, key] of entries) {
    const block = workspace.getBlockById(id);
    block.setFieldValue(t(key), 'TEXT');
    starterTextKeys.set(block, key);
    block.getField('TEXT').setValidator((value) => {
      if (value !== block.getFieldValue('TEXT')) starterTextKeys.delete(block);
      return value;
    });
  }
}

export function loadStarterProgram(workspace) {
  Blockly.serialization.workspaces.load(starterProgram, workspace);
  const first = workspace.getTopBlocks(false)[0];
  const last = first.getNextBlock().getNextBlock().getNextBlock();
  localizeStarterTexts(workspace, [
    [first.getInputTargetBlock('TEXT').id, 'starter.greeting'],
    [last.getInputTargetBlock('TEXT').id, 'starter.completed'],
  ]);
}

export function applyBlocklyLocale() {
  // English fallback prevents stale messages when a locale omits a Blockly key.
  Blockly.setLocale(en);
  if (getLanguage() === 'zh') Blockly.setLocale(zhHans);
  for (const key of Object.keys(translations.zh)) {
    if (key.startsWith('blockly.')) Blockly.Msg[key.slice(8)] = t(key);
  }
  if (!procedureLabelsRegistered) {
    const initConstant = Blockly.Blocks.math_constant.init;
    Blockly.Blocks.math_constant.init = function () {
      initConstant.call(this);
      const field = this.getField('CONSTANT');
      field.setOptions(field.getOptions().filter(([, value]) => value !== 'INFINITY'));
    };
    // These display-only fields have no independent Blockly message keys.
    for (const type of ['procedures_callnoreturn', 'procedures_callreturn', 'procedures_ifreturn']) {
      const methods = type === 'procedures_ifreturn' ? ['init', 'domToMutation', 'onchange'] : ['init'];
      for (const method of methods) {
        const original = Blockly.Blocks[type][method];
        Blockly.Blocks[type][method] = function (...args) {
          const result = original.apply(this, args);
          if (getLanguage() === 'zh') {
            if (type === 'procedures_ifreturn') {
              this.getInput('VALUE').fieldRow[0].setValue(t('procedure.thenReturn'));
            } else {
              this.getInput('TOPROW').insertFieldAt(0, t('procedure.callPrefix'));
            }
          }
          return result;
        };
      }
    }
    procedureLabelsRegistered = true;
  }
  registerRobotBlocks();
  registerVisionBlocks();
  registerLightingBlocks();
  registerBuzzerBlocks();
  for (const [type, key, style, output, args] of [
    ['timer_reset', 'timerReset', 'loop_blocks', null, []],
    ['timer_read', 'timerRead', 'loop_blocks', 'Number', []],
    ['text_contains', 'textContains', 'text_blocks', 'Boolean', [['TEXT', 'String'], ['FIND', 'String']]],
    ['text_from_number', 'textFromNumber', 'text_blocks', 'String', [['VALUE', 'Number']]],
    ['text_to_number', 'textToNumber', 'text_blocks', 'Number', [['VALUE', 'String']]],
  ]) {
    Blockly.Blocks[type] = { init() {
      this.jsonInit({ message0: t(`block.${key}`), style, args0: args.map(([name, check]) => ({ type: 'input_value', name, check })),
        ...(output ? { output } : { previousStatement: null, nextStatement: null }), inputsInline: true });
    } };
  }
  loops.loopTypes.add('controls_forever');
  Blockly.Blocks.controls_forever = { init() {
    this.jsonInit({ message0: t('block.forever'), message1: t('block.foreverBody'),
      args1: [{ type: 'input_statement', name: 'DO' }], previousStatement: null, nextStatement: null, style: 'loop_blocks' });
  } };
  Blockly.Blocks.math_minmax = { init() {
    this.jsonInit({ message0: t('block.minMax'), args0: [
      { type: 'field_dropdown', name: 'OP', options: [[t('block.maximum'), 'MAX'], [t('block.minimum'), 'MIN']] },
      { type: 'input_value', name: 'A', check: 'Number' }, { type: 'input_value', name: 'B', check: 'Number' },
    ], inputsInline: true, output: 'Number', style: 'math_blocks' });
  } };
}

export function refreshBlocklyChrome(workspace) {
  workspace.setInitialAriaContext();
  const svg = workspace.getParentSvg();
  // These controls are not recreated by workspaces.load and cache their labels.
  for (const [selector, key] of Object.entries({
    '.blocklyZoomIn': 'ZOOM_IN', '.blocklyZoomOut': 'ZOOM_OUT', '.blocklyZoomReset': 'RESET_ZOOM',
  })) svg.querySelector(selector)?.setAttribute('aria-label', Blockly.Msg[key]);
  svg.querySelector('.blocklyTrash')?.setAttribute('aria-label', workspace.trashcan?.hasContents() ? Blockly.Msg.OPEN_TRASH : Blockly.Msg.ARIA_LABEL_TRASH_EMPTY);
  const count = workspace.getTopBlocks(false).length;
  svg.querySelector('.blocklyWorkspaceSelectionRing')?.setAttribute('aria-label', count === 1 ? Blockly.Msg.WORKSPACE_LABEL_1_STACK : Blockly.Msg.WORKSPACE_LABEL_MANY_STACKS.replace('%1', String(count)));
}

// Recreate the blocks, not the application or WorkspaceSvg. Official serialization
// retains IDs, connections, variable models, procedure parameters and user text.
export function switchWorkspaceLanguage(workspace, language) {
  const previous = getLanguage();
  if (previous === language) return;
  if (workspace.rendered) Blockly.hideChaff();
  const state = Blockly.serialization.workspaces.save(workspace);
  const starterTexts = workspace.getAllBlocks(false)
    .filter((block) => starterTextKeys.has(block))
    .map((block) => [block.id, starterTextKeys.get(block)]);
  const view = { x: workspace.scrollX, y: workspace.scrollY, scale: workspace.scale };
  const selected = workspace.rendered ? Blockly.getSelected()?.id : null;
  Blockly.Events.disable();
  try {
    setLanguage(language);
    applyBlocklyLocale();
    if (workspace.rendered) workspace.updateToolbox(createToolbox());
    Blockly.serialization.workspaces.load(state, workspace);
    localizeStarterTexts(workspace, starterTexts);
  } catch (error) {
    setLanguage(previous);
    applyBlocklyLocale();
    if (workspace.rendered) workspace.updateToolbox(createToolbox());
    Blockly.serialization.workspaces.load(state, workspace);
    localizeStarterTexts(workspace, starterTexts);
    throw error;
  } finally {
    if (workspace.rendered) {
      workspace.setScale(view.scale);
      workspace.scroll(view.x, view.y);
      workspace.getBlockById(selected)?.select();
      refreshBlocklyChrome(workspace);
      Blockly.svgResize(workspace);
    }
    // Undo records hold old block instances/localized mutation UI. Do not retain
    // stale history after a serialization-based language change.
    workspace.clearUndo();
    Blockly.Events.enable();
  }
}