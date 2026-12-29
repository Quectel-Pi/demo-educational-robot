import { Order, pythonGenerator } from 'blockly/python';
import { MOTIONS } from './robot-blocks.js';
import { lightingBlocks, sonarLightBlocks, sonarLightRgb } from './lighting-blocks.js';
import { channels, fromHex } from '../lighting/colors.js';
import { buzzerInputs } from '../buzzer/commands.js';
import { hasThreshold, sonarActions, sonarValues, tiltArgs, visionActions, visionValues, visionType } from './vision-blocks.js';
import { t } from '../i18n/index.js';
import { registerBasicPython } from './python-basic.js';

const finishPython = pythonGenerator.finish;

export function registerPythonGenerators() {
  pythonGenerator.finish = function (code) {
    const finished = finishPython.call(this, code);
    // Match strings (including triple quotes and escaped newlines) and comments first.
    // Only unquoted blank lines may be compacted; preserve every nonblank line verbatim.
    return finished.replace(
      /#[^\r\n]*|('{3}|"{3})(?:\\[\s\S]|(?!\1)[^\\])*?\1|'(?:\\[\s\S]|[^'\\\r\n])*'|"(?:\\[\s\S]|[^"\\\r\n])*"|(?:^[ \t]*\r?\n)+(?:[ \t]+$)?|^[ \t]+$/gm,
      (part, _quote, offset) => {
        if (!/^[ \t\r\n]+$/.test(part)) return part;
        return offset === 0 || offset + part.length === finished.length ? '' : '\n';
      },
    );
  };
  pythonGenerator.addReservedWords('robot,time,re,_BlocklyDecimal,m2_vision,m2_lighting,_Lighting,m2_buzzer,_Buzzer');
  registerBasicPython(pythonGenerator);
  pythonGenerator.forBlock.controls_forever = (block, generator) =>
    `while True:\n${generator.addLoopTrap(generator.statementToCode(block, 'DO'), block) || generator.PASS}`;
  pythonGenerator.forBlock.math_minmax = (block, generator) => {
    const op = block.getFieldValue('OP') === 'MIN' ? 'min' : 'max';
    const args = ['A', 'B'].map((name) => generator.valueToCode(block, name, Order.NONE) || '0');
    return [`${op}(${args.join(', ')})`, Order.FUNCTION_CALL];
  };
  pythonGenerator.forBlock.math_random_int = (block, generator) => {
    generator.definitions_.import_random = 'import random';
    const randint = generator.provideFunction_('random_integer', `
def ${generator.FUNCTION_NAME_PLACEHOLDER_}(low, high):
  if low != int(low) or high != int(high) or low > high:
    raise ValueError('Random integer bounds must be ordered integers')
  return random.randint(int(low), int(high))
`);
    const args = ['FROM', 'TO'].map((name) => generator.valueToCode(block, name, Order.NONE) || '0');
    return [`${randint}(${args.join(', ')})`, Order.FUNCTION_CALL];
  };
  pythonGenerator.forBlock.controls_for = (block, generator) => {
    const range = generator.provideFunction_('count_inclusive', `
def ${generator.FUNCTION_NAME_PLACEHOLDER_}(start, end, step):
  if step == 0:
    raise ValueError('Loop step cannot be zero')
  step = abs(step) if start <= end else -abs(step)
  bound = min if step > 0 else max
  for index in range(int(abs((end - start) / step) + 1e-12) + 1):
    yield bound(start + index * step, end)
`);
    const name = generator.getVariableName(block.getFieldValue('VAR'));
    const args = ['FROM', 'TO', 'BY'].map((input, i) => generator.valueToCode(block, input, Order.NONE) || (i === 2 ? '1' : '0'));
    return `for ${name} in ${range}(${args.join(', ')}):\n${generator.addLoopTrap(generator.statementToCode(block, 'DO'), block) || generator.PASS}`;
  };
  function visionCall(generator, method, args = '') {
    generator.definitions_.import_m2_vision = 'from backend.robot.vision import blockly_client as m2_vision';
    return `m2_vision.${method}(${args})`;
  }
  for (const [key, method] of Object.entries({ ...visionActions, ...sonarActions })) {
    pythonGenerator.forBlock[visionType(key)] = (block, generator) => {
      const args = key === 'color' ? generator.quote_(block.getFieldValue('COLOR')) : tiltArgs(key, (name) => block.getFieldValue(name)).join(', ');
      return visionCall(generator, method, args) + '\n';
    };
  }
  for (const [key, [, method]] of Object.entries({ ...visionValues, ...sonarValues })) {
    pythonGenerator.forBlock[visionType(key)] = (block, generator) => [visionCall(generator, method,
      hasThreshold(key) ? String(Number(block.getFieldValue('MM'))) : ''), Order.FUNCTION_CALL];
  }
  for (const type of sonarLightBlocks) {
    pythonGenerator.forBlock[type] = (block, generator) => {
      const target = generator.quote_(block.getFieldValue('TARGET'));
      const rgb = sonarLightRgb(type, block.getFieldValue('COLOR'));
      return visionCall(generator, 'set_sonar_light', `${target}, ${rgb.join(', ')}`) + '\n';
    };
  }
  for (const [type, motion] of Object.entries(MOTIONS)) {
    pythonGenerator.forBlock[type] = (block, generator) => {
      generator.definitions_.robot_notice = t('code.robotNotice');
      const duration = block.getFieldValue('MODE') === 'CONTINUOUS' ? 'None' : Number(block.getFieldValue('SECONDS'));
      return `robot.${motion.method}(power=${Number(block.getFieldValue('POWER'))}, seconds=${duration})\n`;
    };
  }
  for (const type of lightingBlocks) {
    pythonGenerator.forBlock[type] = (block, generator) => {
      generator.definitions_.import_m2_lighting = 'from backend.robot.lighting import Lighting as _Lighting\nm2_lighting = _Lighting()';
      const target = generator.quote_(block.getFieldValue('TARGET'));
      const rgb = type === 'lighting_off' ? [0, 0, 0] : type === 'lighting_color' ? fromHex(block.getFieldValue('COLOR'))
        : channels.map((name) => generator.valueToCode(block, name, Order.NONE) || '0');
      const brightness = type === 'lighting_color' ? `, brightness=${block.getFieldValue('BRIGHTNESS')}` : '';
      return `m2_lighting.set_color(${target}, ${rgb.join(', ')}${brightness})\n`;
    };
  }
  pythonGenerator.forBlock.robot_stop = (_block, generator) => {
    generator.definitions_.robot_notice = t('code.robotNotice');
    return 'robot.stop()\n';
  };
  for (const [mode, defaults] of Object.entries(buzzerInputs)) {
    pythonGenerator.forBlock[`buzzer_${mode}`] = (block, generator) => {
      generator.definitions_.import_m2_buzzer = 'from backend.robot.buzzer import Buzzer as _Buzzer\nm2_buzzer = _Buzzer()';
      const fields = Object.entries(defaults).map(([name, value]) =>
        `, '${name}': ${generator.valueToCode(block, name, Order.NONE) || value}`);
      return `m2_buzzer.action({'action': '${mode}'${fields.join('')}})\n`;
    };
  }
  pythonGenerator.forBlock.robot_wait = (block, generator) => {
    generator.definitions_.import_time = 'import time';
    return `time.sleep(${generator.valueToCode(block, 'SECONDS', Order.NONE) || '1'})\n`;
  };
}

export function generatePython(workspace) {
  return t('code.header') + '\n\n' +
    (pythonGenerator.workspaceToCode(workspace) || t('code.empty') + '\n');
}