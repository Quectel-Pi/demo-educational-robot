import Blockly from './core.js';
import { t } from '../i18n/index.js';
import { buzzerInputs } from '../buzzer/commands.js';

export const buzzerColor = '#94642b';

export function registerBuzzerBlocks() {
  for (const [mode, defaults] of Object.entries(buzzerInputs)) {
    Blockly.Blocks[`buzzer_${mode}`] = { init() {
      this.jsonInit({
        message0: t(`block.buzzer_${mode}`),
        args0: Object.keys(defaults).map((name) => ({ type: 'input_value', name, check: 'Number' })),
        previousStatement: null, nextStatement: null, colour: buzzerColor, inputsInline: true,
        ...(mode === 'intermittent' ? { tooltip: t('buzzer.repeatHelp') } : {}),
      });
    } };
  }
}