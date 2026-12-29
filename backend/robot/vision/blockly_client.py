"""Client used by Blockly Python programs executed on the M2, not in the browser."""

import atexit
from contextlib import contextmanager
from contextvars import ContextVar
import json
import math
import time
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener


class VisionError(RuntimeError):
    """The program must not proceed as if automatic following succeeded."""


class RequestRejected(VisionError):
    pass


_base = 'http://127.0.0.1:8765'
_http = build_opener(ProxyHandler({}))
_pending = False
_active_states = {'search', 'align', 'forward'}
_transport = ContextVar('blockly_vision_transport', default=None)


@contextmanager
def program_transport(request, sleep):
    token = _transport.set([request, sleep, False])
    try:
        yield
    finally:
        _transport.reset(token)


def follow_pending():
    transport = _transport.get()
    return transport[2] if transport is not None else _pending


def clear_follow_pending():
    _set_pending(False)


def _set_pending(value):
    global _pending
    transport = _transport.get()
    if transport is None:
        _pending = value
    else:
        transport[2] = value


def _sleep(seconds):
    transport = _transport.get()
    (transport[1] if transport is not None else time.sleep)(seconds)


def _request(path, data=None):
    transport = _transport.get()
    if transport is not None:
        return transport[0](path, data)
    request = Request(_base + path, None if data is None else json.dumps(data).encode(),
                      {} if data is None else {'Content-Type': 'application/json'})
    try:
        with _http.open(request, timeout=1) as response:
            result = json.load(response)
    except HTTPError as exc:
        if 400 <= exc.code < 500:
            raise RequestRejected(f'Vision request rejected: HTTP {exc.code}') from exc
        raise VisionError(f'Vision service failed: HTTP {exc.code}') from exc
    except (OSError, ValueError) as exc:
        raise VisionError('Vision service unavailable or response invalid') from exc
    if not isinstance(result, dict):
        raise VisionError('Invalid vision response')
    return result


def _follow(status):
    result = status.get('ball_follow')
    if not isinstance(result, dict) or type(result.get('active')) is not bool:
        raise VisionError('Follow status unavailable')
    return result


def _visible(status):
    return status.get('state') == 'streaming' and status.get('found') is True


def open_camera():
    _request('/api/camera', {'enabled': True})


def close_camera():
    if follow_pending():
        stop_follow()
    _request('/api/camera', {'enabled': False})


def set_color(color):
    _request('/api/mode', {'mode': color})


def start_follow():
    # Camera open and color selection can return before the first captured frame.
    deadline = time.monotonic() + 3
    status = _request('/api/status')
    if follow_pending():
        previous = _follow(status)
        if previous['active'] or previous.get('stop_status') != 'sent_unverified':
            raise VisionError('This program already started a follow task or its stop is unconfirmed')
        _set_pending(False)
    if status.get('task') == 'line':
        _request('/api/vision-task', {'task': 'color'})
        status = _request('/api/status')
    while status.get('state') == 'opening' and time.monotonic() < deadline:
        _sleep(.1)
        status = _request('/api/status')
    if not _visible(status):
        raise VisionError('Cannot start follow: no target in a fresh camera frame')
    follow = _follow(status)
    revision = follow.get('revision')
    if follow['active'] or type(revision) is not int:
        raise VisionError('Follow is already active or has no valid revision')
    try:
        _set_pending(True)  # A transport failure may happen after the server accepted Start.
        result = _request('/api/ball-follow', {'action': 'start', 'revision': revision})
        if result.get('active') is not True or result.get('state') not in _active_states:
            raise VisionError(f"Follow did not start: {result.get('state', 'unknown')}")
    except RequestRejected:
        _set_pending(False)  # Definitively rejected; do not stop another client's task.
        raise
    except VisionError:
        _stop_pending()
        raise


def wait_follow():
    if not follow_pending():
        raise VisionError('Start follow before waiting for completion')
    try:
        while True:
            status = _request('/api/status')
            follow = _follow(status)
            state = follow.get('state')
            if not follow['active'] and follow.get('stop_status') == 'sent_unverified':
                _set_pending(False)
                roi = follow.get('roi')
                if state == 'stopped' and isinstance(roi, dict) and roi.get('reached') is True:
                    return
            if not follow['active'] or state not in _active_states or status.get('state') != 'streaming':
                raise VisionError(f'Follow did not reach the stop region: {state}, camera={status.get("state")}')
            _sleep(.1)
    finally:
        _stop_pending()


def stop_follow():
    result = _request('/api/ball-follow', {'action': 'stop'})
    allowed = {'sent_unverified'} if follow_pending() else {'sent_unverified', 'not_sent'}
    if result.get('active') is not False or result.get('state') != 'stopped' or result.get('stop_status') not in allowed:
        raise VisionError('Zero-duty write not confirmed')
    _set_pending(False)


@atexit.register
def _stop_pending():
    if follow_pending():
        try:
            stop_follow()
        except VisionError:
            pass  # The transport may be down; a stop cannot be guaranteed here.


def _read():
    try:
        return _request('/api/status')
    except VisionError:
        if follow_pending():
            _stop_pending()
            raise
        return {}


def found():
    return _visible(_read())


def detected_color():
    status = _read()
    color = status.get('color')
    return color if _visible(status) and isinstance(color, str) and color and color != 'all' else 'none'


def _number(key):
    status = _read()
    value = status.get(key)
    return value if _visible(status) and type(value) in (float, int) and math.isfinite(value) else 0


def target_x():
    return _number('center_x')


def target_y():
    return _number('center_y')


def target_width():
    return _number('width')


def target_height():
    return _number('height')


def in_stop_region():
    status = _read()
    roi = status.get('ball_roi')
    return (_visible(status) and isinstance(roi, dict)
            and roi.get('position_ok') is True and roi.get('size_ok') is True)


def follow_state():
    status = _read()
    result = status.get('ball_follow')
    state = result.get('state') if isinstance(result, dict) else None
    return state if isinstance(state, str) else 'unavailable'


def set_sonar_light(target, r, g, b):
    return _request('/api/ultrasonic', {'action': 'light', 'target': target, 'rgb': [r, g, b]})


def start_sonar():
    _request('/api/ultrasonic', {'action': 'start'})


def stop_sonar():
    _request('/api/ultrasonic', {'action': 'stop'})


def start_find():
    result = _request('/api/tracking', {'action': 'start'})
    if result.get('active') is not True:
        raise VisionError('Find Object did not start, so check the initial tilt angle')


def stop_find():
    _request('/api/tracking', {'action': 'stop'})


def start_scan(start, end):
    result = _request('/api/tracking', {'action': 'scan_start', 'start': start, 'end': end})
    if result.get('active') is not True:
        raise VisionError(result.get('error') or 'Camera scan did not start')


def stop_scan():
    _request('/api/tracking', {'action': 'scan_stop'})


def set_camera_angle(angle):
    result = _request('/api/tracking', {'action': 'manual', 'angle': angle})
    if result.get('error'):
        raise VisionError(result['error'])


def start_line():
    result = _request('/api/line-follow', {'action': 'start'})
    if result.get('active') is not True:
        raise VisionError('Line following did not start')


def stop_line():
    result = _request('/api/line-follow', {'action': 'stop'})
    if result.get('stop_status') == 'unconfirmed':
        raise VisionError(result.get('error') or 'Motor stop unconfirmed')


def sonar_valid():
    return _request('/api/ultrasonic').get('valid') is True


def sonar_mm():
    sample = _request('/api/ultrasonic')
    if sample.get('valid') is not True:
        raise VisionError('No valid ultrasonic reading')
    return sample['distance_mm']


def wait_sonar():
    deadline = time.monotonic() + 3
    while not sonar_valid():
        if time.monotonic() >= deadline:
            raise VisionError('Timed out waiting for valid ultrasonic data')
        _sleep(.05)


def sonar_lt(threshold):
    return sonar_mm() < threshold


def sonar_gt(threshold):
    return sonar_mm() > threshold