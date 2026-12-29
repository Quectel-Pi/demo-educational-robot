import { MOTIONS } from '../blockly/robot-blocks.js';
import { lightingBlocks, sonarLightBlocks } from '../blockly/lighting-blocks.js';
import { buzzerInputs } from '../buzzer/commands.js';
import { sonarActions, sonarValues, tiltArgs, visionActions, visionValues, visionType } from '../blockly/vision-blocks.js';
import Blockly from '../blockly/core.js';
import { LocalizedError } from '../i18n/index.js';
import { basic } from '../blockly/basic.js';

const EXPRESSIONS = new Set([
  'math_number', 'math_arithmetic', 'math_single', 'math_trig', 'math_round', 'math_modulo',
  'math_constrain', 'math_random_int', 'math_random_float', 'math_minmax', 'logic_compare', 'logic_operation',
  'logic_negate', 'logic_boolean', 'logic_null', 'logic_ternary', 'text', 'text_join',
  'text_length', 'text_isEmpty', 'variables_get', 'procedures_callreturn', visionType('detected_color'),
  ...Object.keys(basic).filter(type => !['timer_reset', 'lists_setIndex'].includes(type)),
]);
const STATEMENTS = new Set([
  ...Object.keys(MOTIONS), ...lightingBlocks, ...sonarLightBlocks, ...Object.keys(buzzerInputs).map((mode) => `buzzer_${mode}`),
  'robot_stop', 'robot_wait', 'controls_if', 'controls_repeat_ext',
  'controls_forever', 'controls_whileUntil', 'controls_for', 'controls_flow_statements', 'variables_set',
  'math_change', 'text_append', 'text_print', 'procedures_callnoreturn', 'procedures_ifreturn',
  'controls_forEach', 'timer_reset', 'lists_setIndex', 'lists_getIndex',
  ...['camera_open', 'camera_close', 'line_start', 'line_stop', 'scan_start', 'scan_stop', 'tilt_set'].map(visionType),
]);
const DEFINITIONS = new Set(['procedures_defnoreturn', 'procedures_defreturn']);
export const SUPPORTED_BLOCKS = new Set([...EXPRESSIONS, ...STATEMENTS, ...DEFINITIONS]);
export const HARDWARE_ONLY = new Set(Object.keys({ ...visionActions, ...visionValues, ...sonarActions, ...sonarValues })
  .map(visionType).filter((type) => !SUPPORTED_BLOCKS.has(type)));

// Convert only registered, explicitly supported blocks into data. No source evaluation.
// The resulting tree is an immutable-in-practice snapshot, independent of later edits.
export function compileWorkspace(workspace) {
  if (workspace.getAllBlocks(false).length > 2000) throw new LocalizedError('error.blockLimit', { limit: 2000 });
  const procedures = new Map();
  const active = (block) => block && block.isEnabled();
  function node(block, depth = 0, context = { loop: 0, procedure: false }) {
    if (depth > 150) throw new LocalizedError('error.blockDepthLimit', { limit: 150 });
    const type = block.type;
    if (Object.hasOwn(MOTIONS, type) && block.getFieldValue('MODE') === 'CONTINUOUS') {
      throw new LocalizedError('hardware.continuousOnly');
    }
    if (HARDWARE_ONLY.has(type)) throw new LocalizedError('visionBlock.hardwareOnly');
    if (!SUPPORTED_BLOCKS.has(type)) throw new LocalizedError('error.unsupportedBlock', { type });
    const fields = Object.create(null);
    for (const input of block.inputList) {
      for (const field of input.fieldRow) if (field.name) fields[field.name] = field.getValue();
    }
    if (type === visionType('scan_start')) tiltArgs('scan_start', (name) => fields[name]);
    if (type === visionType('tilt_set')) tiltArgs('tilt_set', (name) => fields[name]);
    const result = { type, id: block.id, fields, inputs: Object.create(null), bodies: Object.create(null) };
    if (type === 'controls_flow_statements' && !context.loop) throw new LocalizedError('error.loopFlowContext');
    if (type === 'procedures_ifreturn' && !context.procedure) throw new LocalizedError('error.returnContext');
    const bodyContext = DEFINITIONS.has(type) ? { loop: 0, procedure: true }
      : ['controls_repeat_ext', 'controls_forever', 'controls_whileUntil', 'controls_for', 'controls_forEach'].includes(type)
        ? { ...context, loop: context.loop + 1 } : context;
    for (const input of block.inputList) {
      const child = block.getInputTargetBlock(input.name);
      if (input.type === Blockly.inputs.inputTypes.STATEMENT) result.bodies[input.name] = chain(child, depth + 1, bodyContext);
      else if (active(child)) result.inputs[input.name] = node(child, depth + 1, context);
    }
    if (type === 'text_join' || type === 'lists_create_with') result.itemCount = block.itemCount_;
    if (type === 'procedures_ifreturn') result.hasReturnValue = block.hasReturnValue_;
    if (type.startsWith('procedures_call')) {
      result.procedure = block.getProcedureCall().toLowerCase();
      result.argCount = block.inputList.filter(input => /^ARG\d+$/.test(input.name)).length;
    }
    return result;
  }
  function chain(first, depth, context) {
    const instructions = [];
    for (let block = first; block; block = block.getNextBlock()) {
      if (block.type === 'controls_flow_statements' && !context.loop &&
          (block.isEnabled() || block.getDisabledReasons().has('CONTROL_FLOW_NOT_IN_LOOP'))) {
        throw new LocalizedError('error.loopFlowContext');
      }
      if (block.type === 'procedures_ifreturn' && !context.procedure &&
          (block.isEnabled() || block.getDisabledReasons().has('UNPARENTED_IFRETURN'))) throw new LocalizedError('error.returnContext');
      if (!active(block)) continue;
      if (HARDWARE_ONLY.has(block.type)) throw new LocalizedError('visionBlock.hardwareOnly');
      if (!STATEMENTS.has(block.type)) throw new LocalizedError('error.invalidStatement', { type: block.type });
      instructions.push(node(block, depth, context));
    }
    return instructions;
  }
  const main = [];
  // Same ordered top-level stacks used by the Python generator (top-to-bottom).
  for (const block of workspace.getTopBlocks(true)) {
    if (block.type === 'controls_flow_statements' || block.type === 'procedures_ifreturn') {
      main.push(...chain(block, 0, { loop: 0, procedure: false }));
      continue;
    }
    if (!active(block)) continue;
    if (DEFINITIONS.has(block.type)) {
      const [name] = block.getProcedureDef();
      const key = name.toLowerCase();
      if (procedures.has(key)) throw new LocalizedError('error.duplicateProcedure', { name });
      const parameters = block.getVarModels().map((model) => model.getId());
      if (parameters.length > 64 || new Set(parameters).size !== parameters.length) throw new LocalizedError('error.argumentCount', { name });
      procedures.set(key, {
        ...node(block), name,
        parameters,
      });
    } else if (HARDWARE_ONLY.has(block.type)) throw new LocalizedError('visionBlock.hardwareOnly');
    else if (STATEMENTS.has(block.type) && !block.outputConnection) main.push(...chain(block, 0, { loop: 0, procedure: false }));
    else if (EXPRESSIONS.has(block.type)) main.push({ type: 'expression', id: block.id, value: node(block) });
    else throw new LocalizedError('error.unsupportedBlock', { type: block.type });
  }
  const validateCalls = (value) => {
    if (!value || typeof value !== 'object') return;
    if (value.procedure) {
      const def = procedures.get(value.procedure);
      if (!def || (def.type === 'procedures_defreturn') !== (value.type === 'procedures_callreturn')) throw new LocalizedError('error.unknownProcedure', { name: value.procedure });
      if (def.parameters.length !== value.argCount) throw new LocalizedError('error.argumentCount', { name: value.procedure });
    }
    for (const child of Object.values(value)) validateCalls(child);
  };
  validateCalls(main);
  for (const definition of procedures.values()) validateCalls(definition);
  return { main, procedures, oneBased: workspace.options.oneBasedIndex !== false, variables: workspace.getVariableMap().getAllVariables().map((model) => model.getId()) };
}