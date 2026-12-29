"""Read and manage scalar V4L2 controls via the existing v4l2-ctl utility."""

import re
import subprocess
import threading

from .calibration import read_config, write_config


CONTROL = re.compile(r'^\s*([a-z0-9_]+)\s+(0x[\da-fA-F]+)\s+\((int|int64|bool|menu|intmenu|bitmask)\)\s*:\s*(.*)$')
OPTION = re.compile(r'^\s*(-?\d+):\s*(.+)$')
FIELD = re.compile(r'\b(min|max|step|default|value)=(-?\d+|0x[\da-fA-F]+)\b')
BLOCKED = {'inactive', 'read-only', 'write-only', 'disabled', 'grabbed'}
# V4L2 standard dependency selectors, not a list of supported device controls.
DEPENDENCIES = {
    'exposure_time_absolute': ('auto_exposure', 1),
    'exposure_absolute': ('exposure_auto', 1),
    'white_balance_temperature': ('white_balance_automatic', 0),
    'gain': ('gain_automatic', 0),
    'gain_absolute': ('gain_automatic', 0),
    'focus_absolute': ('focus_automatic_continuous', 0),
}


def parse_controls(text):
    controls, current = {}, None
    for line in text.splitlines():
        match = CONTROL.match(line)
        if match:
            name, code, kind, tail = match.groups()
            fields = {key: int(value, 16 if value.startswith('0x') else 10) for key, value in FIELD.findall(tail)}
            flags = re.search(r'\bflags=(.*)', tail)
            current = {'name': name, 'id': code, 'type': kind, **fields,
                       'flags': re.findall(r'[\w-]+', flags[1]) if flags else [], 'options': []}
            if kind == 'bool':
                current.update(min=0, max=1, step=1)
            if kind == 'bitmask':
                current.update(min=0, step=1)
            controls[name] = current
        elif current is not None and current['type'] in ('menu', 'intmenu') and (option := OPTION.match(line)):
            current['options'].append({'value': int(option[1]), 'label': option[2]})
        else:
            current = None
    return controls


class CameraControls:
    def __init__(self, device, profile_path):
        self.device = device
        self.profile_path = profile_path
        self.initial = None
        self.lock = threading.Lock()

    def _ctl(self, *args):
        try:
            proc = subprocess.run(['/usr/bin/v4l2-ctl', '--device', self.device, *args],
                                  capture_output=True, text=True, timeout=2, check=True,
                                  env={'LC_ALL': 'C', 'PATH': '/usr/bin:/bin'})
        except subprocess.CalledProcessError as exc:
            raise RuntimeError(exc.stderr.strip() or 'V4L2 控件操作失败') from exc
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise RuntimeError(f'无法访问 V4L2 控件：{exc}') from exc
        return proc.stdout

    def _query(self):
        controls = parse_controls(self._ctl('--list-ctrls-menu'))
        if self.initial is None:
            self.initial = self._values(controls, allow_inactive=True)
        return controls

    @staticmethod
    def _values(controls, field='value', allow_inactive=False):
        blocked = BLOCKED - {'inactive'} if allow_inactive else BLOCKED
        return {name: ctrl[field] for name, ctrl in controls.items()
                if field in ctrl and 'value' in ctrl and not blocked.intersection(ctrl['flags'])}

    @staticmethod
    def _validate(ctrl, value):
        if type(value) is not int:
            raise ValueError(f'{ctrl["name"]} 需要整数')
        if ctrl['type'] in ('menu', 'intmenu'):
            valid = any(option['value'] == value for option in ctrl['options'])
        elif ctrl['type'] == 'bitmask':
            valid = value >= 0 and 'max' in ctrl and not value & ~ctrl['max']
        else:
            low, high, step = ctrl.get('min'), ctrl.get('max'), max(ctrl.get('step', 1), 1)
            valid = low is not None and high is not None and low <= value <= high and (value-low) % step == 0
        if not valid:
            raise ValueError(f'{ctrl["name"]} 的值不在设备允许范围内')

    def _set(self, controls, name, value):
        ctrl = controls[name]
        self._validate(ctrl, value)
        if BLOCKED.intersection(ctrl['flags']):
            raise ValueError(f'{name} 当前不可修改，请先切换相应自动/手动模式')
        self._ctl(f'--set-ctrl={name}={value}')
        return self._query()

    def _apply(self, controls, targets):
        if not isinstance(targets, dict):
            raise ValueError('无效摄像头配置')
        skipped = [name for name in targets if name not in controls]
        pending = {name: value for name, value in targets.items() if name in controls}
        for name, value in pending.items():
            self._validate(controls[name], value)
        selectors = {selector for selector, _ in DEPENDENCIES.values()}
        # Restore currently editable dependent values before a selector can disable them.
        for name in list(pending):
            if name in DEPENDENCIES and not BLOCKED.intersection(controls[name]['flags']):
                if controls[name].get('value') != pending[name]:
                    controls = self._set(controls, name, pending[name])
        # A known dependent value may need temporary manual mode to restore its stored value.
        for name, (selector, manual) in DEPENDENCIES.items():
            if (name not in pending or selector not in pending or 'inactive' not in controls[name]['flags']
                    or controls[name].get('value') == pending[name]):
                continue
            previous = controls[selector].get('value')
            try:
                controls = self._set(controls, selector, manual)
                if not BLOCKED.intersection(controls[name]['flags']):
                    controls = self._set(controls, name, pending[name])
            finally:
                actual = self._query()
                if previous is not None and actual[selector].get('value') != previous:
                    self._set(actual, selector, previous)
                controls = self._query()
        # Set selectors first, then freshly query flags and apply active dependents.
        for name in sorted(pending, key=lambda n: not (n in selectors or 'update' in controls[n]['flags'])):
            ctrl, value = controls[name], pending[name]
            if ctrl.get('value') == value:
                continue
            if BLOCKED.intersection(ctrl['flags']):
                skipped.append(name)
            else:
                controls = self._set(controls, name, value)
        return controls, skipped

    def action(self, request=None):
        with self.lock:
            controls = self._query()
            action = request.get('action') if request is not None else 'query'
            skipped = []
            if action == 'set':
                name = request.get('name')
                if not isinstance(name, str) or name not in controls:
                    raise ValueError('设备未声明该控制项')
                controls = self._set(controls, name, request.get('value'))
            elif action == 'initial':
                controls, skipped = self._apply(controls, self.initial)
            elif action == 'defaults':
                controls, skipped = self._apply(controls, self._values(controls, 'default', allow_inactive=True))
            elif action == 'save':
                write_config(self.profile_path, {'device': self.device, 'values': self._values(controls)})
            elif action == 'load':
                profile = read_config(self.profile_path)
                if not isinstance(profile, dict) or profile.get('device') != self.device:
                    raise ValueError('保存的配置不属于当前摄像头')
                controls, skipped = self._apply(controls, profile.get('values'))
            elif action != 'query':
                raise ValueError('无效摄像头操作')
            return {'controls': list(controls.values()), 'saved': self.profile_path.is_file(), 'skipped': skipped}