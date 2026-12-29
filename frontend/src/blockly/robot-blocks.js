import Blockly from './core.js';
import { t } from '../i18n/index.js';

export const MOTIONS = Object.freeze({
  robot_forward: { labelKey: 'motion.forward', method: 'forward', icon: '↑' },
  robot_backward: { labelKey: 'motion.backward', method: 'backward', icon: '↓' },
  robot_strafe_left: { labelKey: 'motion.strafeLeft', method: 'strafe_left', icon: '←' },
  robot_strafe_right: { labelKey: 'motion.strafeRight', method: 'strafe_right', icon: '→' },
  robot_turn_left: { labelKey: 'motion.turnLeft', method: 'turn_left', icon: '↶' },
  robot_turn_right: { labelKey: 'motion.turnRight', method: 'turn_right', icon: '↷' },
});

function robotDefinitions() {
  return [
    ...Object.entries(MOTIONS).map(([type, motion]) => ({
      type,
      message0: t('block.motion', { icon: motion.icon, motion: t(motion.labelKey) }),
      args0: [
        { type: 'field_number', name: 'POWER', value: 50, min: 0, max: 100, precision: 1 },
      ],
      message1: t('block.motionDuration'),
      args1: [
        { type: 'field_number', name: 'SECONDS', value: 1, min: 0, max: 60, precision: 0.1 },
        { type: 'input_dummy', name: 'DURATION' },
      ],
      message2: '%1',
      args2: [{ type: 'input_end_row' }],
      message3: t('hardware.motionMode'),
      args3: [{ type: 'field_dropdown', name: 'MODE', options: [
        [t('hardware.timed'), 'TIMED'], [t('hardware.continuous'), 'CONTINUOUS'],
      ] }],
      inputsInline: true,
      previousStatement: null,
      nextStatement: null,
      style: 'robot_blocks',
      tooltip: t('block.motionTip', { motion: t(motion.labelKey) }),
    })),
    {
      type: 'robot_stop', message0: t('block.stop'), previousStatement: null, nextStatement: null,
      style: 'robot_blocks', tooltip: t('block.stopTip'),
    },
    {
      type: 'robot_wait', message0: t('block.wait'),
      args0: [{ type: 'input_value', name: 'SECONDS', check: 'Number' }], inputsInline: true,
      previousStatement: null, nextStatement: null, style: 'wait_blocks', tooltip: t('block.waitTip'),
    },
  ];
}

export function registerRobotBlocks() {
  for (const { type } of robotDefinitions()) {
    if (Blockly.Blocks[type]) continue;
    Blockly.common.defineBlocks({
      [type]: {
        init() {
          this.jsonInit(robotDefinitions().find((definition) => definition.type === type));
          if (Object.hasOwn(MOTIONS, type)) {
            const duration = this.getInput('DURATION');
            this.getField('MODE').setValidator((mode) => {
              duration.setVisible(mode === 'TIMED' && !this.isCollapsed());
              return mode;
            });
            const setCollapsed = this.setCollapsed.bind(this);
            this.setCollapsed = (collapsed) => {
              setCollapsed(collapsed);
              duration.setVisible(!collapsed && this.getFieldValue('MODE') === 'TIMED');
            };
          }
        },
      },
    });
  }
}