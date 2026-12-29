import { LocalizedError } from '../i18n/index.js';
import { MOTIONS } from './robot-blocks.js';
import { sonarLightBlocks, sonarLightRgb } from './lighting-blocks.js';
import { channels, fromHex } from '../lighting/colors.js';
import { buzzerInputs } from '../buzzer/commands.js';
import { hasThreshold, sonarActions, sonarValues, tiltArgs, visionActions, visionValues, visionType } from './vision-blocks.js';
import { basic, basicInputs } from './basic.js';

const actions = new Map(Object.keys({ ...visionActions, ...sonarActions }).map((key) => [visionType(key), key]));
const values = new Map(Object.keys({ ...visionValues, ...sonarValues }).map((key) => [visionType(key), key]));
const unsupported = (block) => { throw new LocalizedError('hardware.unsupported', { type: block.type }); };

export function compileHardware(workspace) {
  let budget = 600;
  const definitions = new Map();
  const procedureKey = name => name.toLowerCase();
  for (const block of workspace.getTopBlocks(true)) {
    if (!block.isEnabled() || !['procedures_defnoreturn', 'procedures_defreturn'].includes(block.type)) continue;
    const [name, params, returns] = block.getProcedureDef();
    const key = procedureKey(name);
    if (definitions.has(key)) throw new LocalizedError('error.duplicateProcedure', { name });
    definitions.set(key, { block, params: block.getVarModels().map(m => m.getId()), count: params.length, returns });
  }
  const oneBased = workspace.options.oneBasedIndex !== false;
  function basicNode(block, depth) {
    const { type } = block;
    const opts = basic[type][0].map(name => block.getFieldValue(name));
    const args = basicInputs(type, block.itemCount_).map(([name, value]) => {
      const input = block.getInputTargetBlock(name);
      return !input?.isEnabled() && Array.isArray(value) ? emptyList(depth + 1) : expression(input, depth + 1, /^AT[12]?$/.test(name) ? Number(oneBased) : value);
    });
    return ['basic', type, opts, oneBased, ...args];
  }
  function callNode(block, depth, returns) {
    const name = block.getProcedureCall();
    const key = procedureKey(name);
    const def = definitions.get(key);
    if (!def || def.returns !== returns) throw new LocalizedError('error.unknownProcedure', { name });
    const args = block.inputList.filter(input => /^ARG\d+$/.test(input.name));
    if (args.length !== def.count) throw new LocalizedError('error.argumentCount', { name });
    return [returns ? 'call_value' : 'call', key, ...args.map(({ name }) => expression(block.getInputTargetBlock(name), depth + 1, null))];
  }
  function visit(depth) {
    if (--budget < 0 || depth > 30) throw new LocalizedError('hardware.limit');
  }
  function emptyList(depth) {
    visit(depth);
    return ['basic', 'lists_create_empty', [], oneBased];
  }
  function expression(block, depth, fallback = false) {
    visit(depth);
    if (!block?.isEnabled()) return ['literal', fallback];
    const get = (name, value) => expression(block.getInputTargetBlock(name), depth + 1, value);
    const field = (name) => block.getFieldValue(name);
    if (values.has(block.type)) {
      const key = values.get(block.type);
      return hasThreshold(key) ? [key, Number(field('MM'))] : [key];
    }
    if (Object.hasOwn(basic, block.type) && block.outputConnection) return basicNode(block, depth);
    switch (block.type) {
      case 'math_number': return ['literal', Number(field('NUM'))];
      case 'logic_boolean': return ['literal', field('BOOL') === 'TRUE'];
      case 'logic_null': return ['literal', null];
      case 'text': return ['literal', field('TEXT')];
      case 'text_join': return ['join', ...Array.from({ length: block.itemCount_ }, (_, i) => get(`ADD${i}`, ''))];
      case 'variables_get': return ['get', field('VAR')];
      case 'logic_negate': return ['not', get('BOOL')];
      case 'logic_compare': return ['compare', field('OP'), get('A', 0), get('B', 0)];
      case 'logic_operation': return ['logic', field('OP'), get('A'), get('B')];
      case 'logic_ternary': return ['ternary', get('IF'), get('THEN', null), get('ELSE', null)];
      case 'math_arithmetic':
        return ['math', field('OP'), get('A', 0), get('B', 0)];
      case 'math_single': case 'math_trig': return ['calc', field('OP'), get('NUM', 0)];
      case 'math_random_float': return ['calc', 'RANDOM'];
      case 'math_round': return ['calc', field('OP'), get('NUM', 0)];
      case 'math_minmax': return ['calc', field('OP'), get('A', 0), get('B', 0)];
      case 'math_modulo': return ['calc', 'MOD', get('DIVIDEND', 0), get('DIVISOR', 0)];
      case 'math_constrain': return ['calc', 'CLAMP', get('VALUE', 0), get('LOW', 0), get('HIGH', 1e9)];
      case 'math_random_int': return ['calc', 'RAND', get('FROM', 0), get('TO', 0)];
      case 'procedures_callreturn': return callNode(block, depth, true);
      default: return unsupported(block);
    }
  }
  function sequence(first, depth, inLoop = false, procedure = null) {
    const result = [];
    for (let block = first; block; block = block.getNextBlock()) {
      if (block.type === 'controls_flow_statements' && !inLoop &&
          (block.isEnabled() || block.getDisabledReasons().has('CONTROL_FLOW_NOT_IN_LOOP'))) {
        throw new LocalizedError('error.loopFlowContext');
      }
      if (block.type === 'procedures_ifreturn' && !procedure &&
          (block.isEnabled() || block.getDisabledReasons().has('UNPARENTED_IFRETURN'))) throw new LocalizedError('error.returnContext');
      if (!block.isEnabled()) continue;
      visit(depth);
      const type = block.type;
      const get = (name, value) => expression(block.getInputTargetBlock(name), depth + 1, value);
      const body = (name, nestedLoop = inLoop) => sequence(block.getInputTargetBlock(name), depth + 1, nestedLoop, procedure);
      const field = (name) => block.getFieldValue(name);
      if (Object.hasOwn(MOTIONS, type)) {
        result.push(field('MODE') === 'CONTINUOUS'
          ? [type, Number(field('POWER')), 0, 'continuous'] : [type, Number(field('POWER')), Number(field('SECONDS'))]);
      }
      else if (type === 'robot_stop') result.push([type]);
      else if (type === 'robot_wait') result.push([type, get('SECONDS', 1)]);
      else if (type === 'lighting_off') result.push(['rgb_off', field('TARGET')]);
      else if (type === 'lighting_color') result.push(['rgb_set', field('TARGET'),
        ...fromHex(field('COLOR')).map((value) => ['literal', value]), Number(field('BRIGHTNESS'))]);
      else if (type === 'lighting_rgb') result.push(['rgb_set', field('TARGET'), ...channels.map((name) => get(name, 0)), 100]);
      else if (sonarLightBlocks.includes(type)) result.push(['sonar_rgb', field('TARGET'), ...sonarLightRgb(type, field('COLOR'))]);
      else if (type.startsWith('buzzer_') && Object.hasOwn(buzzerInputs, type.slice(7))) {
        result.push([type, ...Object.entries(buzzerInputs[type.slice(7)]).map(([name, value]) => get(name, value))]);
      }
      else if (actions.has(type)) {
        const key = actions.get(type);
        result.push([key, ...(key === 'color' ? [field('COLOR')] : tiltArgs(key, field))]);
      }
      else if (type === 'text_print') result.push(['print', get('TEXT', '')]);
      else if (type === 'controls_repeat_ext') result.push(['repeat', get('TIMES', 0), body('DO', true)]);
      else if (type === 'controls_forever') result.push(['forever', body('DO', true)]);
      else if (type === 'controls_whileUntil') result.push([field('MODE') === 'UNTIL' ? 'until' : 'while', get('BOOL'), body('DO', true)]);
      else if (type === 'controls_for') result.push(['for', field('VAR'), get('FROM', 0), get('TO', 0), get('BY', 1), body('DO', true)]);
      else if (type === 'controls_forEach') {
        const list = block.getInputTargetBlock('LIST');
        result.push(['foreach', field('VAR'), list?.isEnabled() ? get('LIST') : emptyList(depth + 1), body('DO', true)]);
      }
      else if (type === 'controls_flow_statements') {
        result.push([field('FLOW') === 'BREAK' ? 'break' : 'continue']);
      }
      else if (type === 'variables_set') result.push(['set', field('VAR'), get('VALUE', 0)]);
      else if (type === 'math_change') result.push(['change', field('VAR'), get('DELTA', 0)]);
      else if (type === 'text_append') result.push(['append_text', field('VAR'), get('TEXT', '')]);
      else if (type === 'procedures_callnoreturn') result.push(callNode(block, depth, false));
      else if (type === 'procedures_ifreturn') {
        if (!procedure) throw new LocalizedError('error.returnContext');
        result.push(procedure.returns ? ['return_if', get('CONDITION'), get('VALUE', null)] : ['return_if', get('CONDITION')]);
      }
      else if (Object.hasOwn(basic, type) && !block.outputConnection) result.push(basicNode(block, depth));
      else if (type === 'controls_if') {
        let otherwise = body('ELSE');
        for (let i = block.elseifCount_; i >= 0; i--) otherwise = [['if', get(`IF${i}`), body(`DO${i}`), otherwise]];
        result.push(...otherwise);
      } else unsupported(block);
    }
    return result;
  }
  const tree = [...definitions].map(([key, def]) => {
    visit(0);
    if (def.count > 64 || key.length > 128 || new Set(def.params).size !== def.count) throw new LocalizedError('error.argumentCount', { name: key });
    budget -= def.count;
    return ['define', key, def.params, def.returns, sequence(def.block.getInputTargetBlock('STACK'), 1, false, def),
      ...(def.returns ? [expression(def.block.getInputTargetBlock('RETURN'), 1, null)] : [])];
  });
  for (const block of workspace.getTopBlocks(true)) {
    if (['procedures_defnoreturn', 'procedures_defreturn'].includes(block.type)) continue;
    if (block.outputConnection && block.isEnabled()) {
      visit(0);
      tree.push(['discard', expression(block, 1)]);
    } else tree.push(...sequence(block, 0));
  }
  if (new TextEncoder().encode(JSON.stringify({ id: '0'.repeat(36), program: tree })).length > 8192) {
    throw new LocalizedError('hardware.limit');
  }
  return tree;
}