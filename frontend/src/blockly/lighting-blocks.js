import Blockly from './core.js';
import { t } from '../i18n/index.js';
import { channels, fromHex, targets } from '../lighting/colors.js';

export const lightingBlocks = ['lighting_color', 'lighting_rgb', 'lighting_off'];
export const sonarLightBlocks = ['sonar_light_on', 'sonar_light_color', 'sonar_light_off'];
export const sonarLightRgb = (type, color) => type === 'sonar_light_color' ? fromHex(color)
  : type === 'sonar_light_on' ? [255, 255, 255] : [0, 0, 0];

class ColorField extends Blockly.FieldTextInput {
  constructor() {
    super('#ff0000', (value) => /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null);
  }

  showEditor_() {
    const dropdown = Blockly.DropDownDiv;
    dropdown.hideWithoutAnimation();
    dropdown.clearContent();
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.value = this.getValue();
    picker.setAttribute('aria-label', t('lighting.color'));
    picker.addEventListener('change', () => this.setValue(picker.value));
    dropdown.getContentDiv().append(picker);
    dropdown.setColour('#fff', '#dfe9e9');
    dropdown.showPositionedByField(this);
    picker.focus();
  }
}

export function registerLightingBlocks() {
  for (const type of lightingBlocks) {
    Blockly.Blocks[type] = { init() {
      this.jsonInit({
        message0: t(`block.${type}`),
        args0: [{ type: 'field_dropdown', name: 'TARGET', options: Object.keys(targets).map((id) => [t(`lighting.light.${id}`), id]) },
          ...(type === 'lighting_color' ? [
            { type: 'field_number', name: 'BRIGHTNESS', value: 100, min: 0, max: 100, precision: 1 },
          ] : type === 'lighting_rgb' ? channels.map((name) => ({ type: 'input_value', name, check: 'Number' })) : [])],
        previousStatement: null, nextStatement: null, colour: '#8b518a', inputsInline: true,
      });
      if (type === 'lighting_color') this.appendDummyInput().appendField(new ColorField(), 'COLOR');
      if (type === 'lighting_rgb') this.setTooltip(t('lighting.range'));
    } };
  }
  for (const type of sonarLightBlocks) {
    Blockly.Blocks[type] = { init() {
      this.jsonInit({
        message0: t(`block.${type}`),
        args0: [{ type: 'field_dropdown', name: 'TARGET', options: ['all', '1', '2'].map((id) => [t(`lighting.light.${id}`), id]) }],
        previousStatement: null, nextStatement: null, colour: '#527647', inputsInline: true,
      });
      if (type === 'sonar_light_color') this.appendDummyInput().appendField(new ColorField(), 'COLOR');
    } };
  }
}