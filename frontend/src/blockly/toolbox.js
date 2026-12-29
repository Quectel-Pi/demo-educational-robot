import { getLanguage, t } from '../i18n/index.js';
import { courses } from '../../examples/courses.js';
import { sonarActions, sonarValues, visionActions, visionValues, visionType } from './vision-blocks.js';
import { lightingBlocks, sonarLightBlocks } from './lighting-blocks.js';
import { channels } from '../lighting/colors.js';
import { buzzerColor } from './buzzer-blocks.js';
import { buzzerInputs } from '../buzzer/commands.js';

const block = (type, extra = {}) => ({ kind: 'block', type, ...extra });
const number = (value) => ({ shadow: { type: 'math_number', fields: { NUM: value } } });
const category = (key, colour, contents) => ({ kind: 'category', name: t(key), colour, contents });

export const createToolbox = () => ({
  kind: 'categoryToolbox',
  contents: [
    category('category.courses', '#197c72', courses.map(({ id, names }) => ({
      kind: 'button', text: `${id} ${names[getLanguage()]}`, callbackKey: `course-${id}`,
    }))),
    category('category.robot', '#197c72', [
      ...['robot_forward', 'robot_backward', 'robot_strafe_left', 'robot_strafe_right', 'robot_turn_left', 'robot_turn_right', 'robot_stop'].map((type) => block(type)),
    ]),
    category('visionBlock.category', '#326f96', [
      category('visionBlock.basic', '#326f96', Object.keys(visionActions).map((key) => block(visionType(key)))),
      category('visionBlock.advanced', '#326f96', Object.keys(visionValues).map((key) => block(visionType(key)))),
    ]),
    category('visionBlock.sensors', '#527647', [
      ...[...Object.keys(sonarActions), ...Object.keys(sonarValues)].map((key) => block(visionType(key))),
      ...sonarLightBlocks.map((type) => block(type)),
    ]),
    category('lighting.tab', '#8b518a', lightingBlocks.map((type) => block(type, type === 'lighting_rgb'
      ? { inputs: Object.fromEntries(channels.map((name) => [name, number(0)])) } : {}))),
    category('buzzer.tab', buzzerColor, Object.entries(buzzerInputs).map(([mode, defaults]) => block(`buzzer_${mode}`,
      { inputs: Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, number(value)])) }))),
    { kind: 'sep' },
    category('category.logic', '#5577b8', [
      block('controls_if'), block('controls_if', { extraState: { hasElse: true } }),
      block('controls_if', { extraState: { elseIfCount: 1, hasElse: true } }),
      ...['logic_compare', 'logic_operation', 'logic_negate', 'logic_boolean', 'logic_null', 'logic_ternary'].map((type) => block(type)),
    ]),
    category('category.loops', '#59994c', [
      block('controls_repeat_ext', { inputs: { TIMES: number(3) } }),
      block('controls_forever'),
      block('controls_whileUntil'),
      block('controls_whileUntil', { fields: { MODE: 'UNTIL' } }),
      block('controls_for', { inputs: { FROM: number(1), TO: number(5), BY: number(1) } }),
      block('robot_wait', { inputs: { SECONDS: number(1) } }),
      block('controls_flow_statements'),
      block('controls_flow_statements', { fields: { FLOW: 'CONTINUE' } }),
      block('controls_forEach'), block('timer_reset'), block('timer_read'),
    ]),
    category('category.math', '#7271bc', [
      block('math_number', { fields: { NUM: 10 } }), block('math_arithmetic'), block('math_single', { fields: { OP: 'ABS' } }), block('math_trig'),
      block('math_round'), block('math_modulo', { inputs: { DIVIDEND: number(10), DIVISOR: number(3) } }),
      block('math_minmax', { fields: { OP: 'MAX' }, inputs: { A: number(0), B: number(1) } }),
      block('math_minmax', { fields: { OP: 'MIN' }, inputs: { A: number(0), B: number(1) } }),
      block('math_constrain', { inputs: { VALUE: number(50), LOW: number(0), HIGH: number(100) } }),
      block('math_random_int', { inputs: { FROM: number(1), TO: number(10) } }), block('math_random_float'),
      block('math_number_property'), block('math_constant'),
    ]),
    category('category.text', '#b37842', ['text', 'text_join', 'text_append', 'text_length', 'text_isEmpty', 'text_print',
      'text_charAt', 'text_getSubstring', 'text_indexOf', 'text_contains', 'text_changeCase', 'text_trim',
      'text_from_number', 'text_to_number'].map((type) => block(type))),
    category('category.lists', '#745ba5', [
      ...['lists_create_empty', 'lists_create_with', 'lists_repeat', 'lists_length', 'lists_isEmpty', 'lists_getIndex', 'lists_setIndex'].map((type) => block(type)),
      block('lists_setIndex', { fields: { MODE: 'INSERT', WHERE: 'FROM_START' } }),
      block('lists_setIndex', { fields: { MODE: 'INSERT', WHERE: 'LAST' } }),
      block('lists_getIndex', { extraState: { isStatement: true }, fields: { MODE: 'REMOVE' } }),
      ...['lists_indexOf', 'lists_getSublist', 'lists_sort', 'lists_reverse'].map((type) => block(type)),
    ]),
    { kind: 'sep' },
    { kind: 'category', name: t('category.variables'), colour: '#b76485', custom: 'VARIABLE' },
    { kind: 'category', name: t('category.functions'), colour: '#9560ae', custom: 'PROCEDURE' },
  ],
});

export const starterProgram = {
  blocks: { languageVersion: 0, blocks: [{
    type: 'text_print', x: 42, y: 42,
    inputs: { TEXT: { shadow: { type: 'text', fields: { TEXT: '你好，M2！开始我的第一次探索。' } } } },
    next: { block: {
      type: 'controls_repeat_ext', inputs: {
        TIMES: { shadow: { type: 'math_number', fields: { NUM: 3 } } },
        DO: { block: { type: 'robot_forward', fields: { POWER: 50, SECONDS: 0.5 }, next: { block: {
          type: 'robot_turn_right', fields: { POWER: 40, SECONDS: 0.3 }, next: { block: { type: 'robot_wait', inputs: { SECONDS: number(0.2) } } },
        } } } },
      },
      next: { block: { type: 'robot_stop', next: { block: { type: 'text_print', inputs: { TEXT: { shadow: { type: 'text', fields: { TEXT: '探索完成，做得真棒！' } } } } } } } },
    } },
  }] },
};