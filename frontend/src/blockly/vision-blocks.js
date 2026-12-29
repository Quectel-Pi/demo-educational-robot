import Blockly from './core.js';
import { LocalizedError, t } from '../i18n/index.js';

export const visionActions = {
  camera_open: 'open_camera', camera_close: 'close_camera', color: 'set_color',
  follow_start: 'start_follow', follow_wait: 'wait_follow', follow_stop: 'stop_follow',
  find_start: 'start_find', find_stop: 'stop_find',
  scan_start: 'start_scan', scan_stop: 'stop_scan', tilt_set: 'set_camera_angle',
  line_start: 'start_line', line_stop: 'stop_line',
};
export const visionValues = {
  found: ['Boolean', 'found'], x: ['Number', 'target_x'], y: ['Number', 'target_y'],
  detected_color: ['String', 'detected_color'],
  width: ['Number', 'target_width'], height: ['Number', 'target_height'],
  in_roi: ['Boolean', 'in_stop_region'], state: ['String', 'follow_state'],
};
export const visionType = (key) => `robot_vision_${key}`;
export const sonarActions = { sonar_start: 'start_sonar', sonar_stop: 'stop_sonar', sonar_wait: 'wait_sonar' };
export const sonarValues = { sonar_valid: ['Boolean', 'sonar_valid'], sonar_mm: ['Number', 'sonar_mm'],
  sonar_lt: ['Boolean', 'sonar_lt'], sonar_gt: ['Boolean', 'sonar_gt'] };
export const hasThreshold = (key) => key === 'sonar_lt' || key === 'sonar_gt';

const tiltFields = { scan_start: [['START', 60], ['END', 140]], tilt_set: [['ANGLE', 90]] };
export function tiltArgs(key, field) {
  const args = (tiltFields[key] ?? []).map(([name]) => field(name));
  if (args.some((angle) => !Number.isFinite(angle) || angle < 10 || angle > 160)
      || (key === 'scan_start' && args[0] >= args[1])) throw new LocalizedError('tilt.angleRange');
  return args;
}

export function registerVisionBlocks() {
  for (const key of [...Object.keys(visionActions), ...Object.keys(visionValues), ...Object.keys(sonarActions), ...Object.keys(sonarValues)]) {
    const type = visionType(key);
    if (Blockly.Blocks[type]) continue;
    Blockly.common.defineBlocks({ [type]: { init() {
      const output = (visionValues[key] ?? sonarValues[key])?.[0];
      this.jsonInit({
        type, message0: t(`visionBlock.${key}`), colour: '#326f96',
        ...(output ? { output } : { previousStatement: null, nextStatement: null }),
        ...(key === 'color' ? { args0: [{ type: 'field_input', name: 'COLOR', text: 'all' }], tooltip: t('visionBlock.colorTip') } : {}),
        ...(key === 'in_roi' ? { tooltip: t('visionBlock.roiTip') } : {}),
        ...(key === 'find_start' ? { tooltip: t('visionBlock.findTip') } : {}),
        ...(tiltFields[key] ? { args0: tiltFields[key].map(([name, value]) =>
          ({ type: 'field_number', name, value, min: 10, max: 160 })) } : {}),
        ...(hasThreshold(key) ? { args0: [{ type: 'field_number', name: 'MM', value: 200, min: 0, max: 100000 }] } : {}),
      });
    } } });
  }
}