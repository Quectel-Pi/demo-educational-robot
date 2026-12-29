"""Bounded Blockly execution. JSON instructions are not Python source."""

from collections import deque
from itertools import chain
import math
import operator
import random
from threading import Event, Lock, RLock, Thread
import time

from .gimbal.tracking import scan_bounds, tilt_angle
from .vision import blockly_client as vision
from .lighting import TARGETS
from .program_basic import basic_value, check_lists, validate_basic

MOTIONS = {
    'robot_forward': (1, 1, 1, 1), 'robot_backward': (-1, -1, -1, -1),
    'robot_strafe_left': (-1, 1, 1, -1), 'robot_strafe_right': (1, -1, -1, 1),
    'robot_turn_left': (-1, 1, -1, 1), 'robot_turn_right': (1, -1, 1, -1),
}
VISION_ACTIONS = {
    'camera_open': vision.open_camera, 'camera_close': vision.close_camera,
    'color': vision.set_color, 'follow_start': vision.start_follow,
    'follow_wait': vision.wait_follow, 'follow_stop': vision.stop_follow,
    'find_start': vision.start_find, 'find_stop': vision.stop_find,
    'scan_start': vision.start_scan, 'scan_stop': vision.stop_scan, 'tilt_set': vision.set_camera_angle,
    'line_start': vision.start_line, 'line_stop': vision.stop_line,
}
VISION_VALUES = {
    'found': vision.found, 'detected_color': vision.detected_color, 'x': vision.target_x, 'y': vision.target_y,
    'width': vision.target_width, 'height': vision.target_height, 'in_roi': vision.in_stop_region,
    'state': vision.follow_state,
}
LOOP_IO = MOTIONS.keys() | VISION_ACTIONS.keys() | {
    'robot_stop', 'sonar_start', 'sonar_stop', 'sonar_rgb', 'rgb_set', 'rgb_off',
    'buzzer_intermittent', 'buzzer_continuous', 'buzzer_stop',
}
COMPARE = dict(EQ=operator.eq, NEQ=operator.ne, LT=operator.lt, LTE=operator.le, GT=operator.gt, GTE=operator.ge)
MATH = dict(ADD=operator.add, MINUS=operator.sub, MULTIPLY=operator.mul, DIVIDE=operator.truediv, POWER=math.pow)
CALC = {
    'ABS': abs, 'ROUND': round, 'ROUNDUP': math.ceil, 'ROUNDDOWN': math.floor,
    'MIN': min, 'MAX': max, 'MOD': operator.mod, 'CLAMP': lambda x, low, high: min(max(x, low), high),
    'ROOT': math.sqrt, 'NEG': operator.neg, 'LN': math.log, 'LOG10': math.log10,
    'EXP': math.exp, 'POW10': lambda n: math.pow(10, n), 'RANDOM': random.random,
    'SIN': lambda n: math.sin(math.radians(n)), 'COS': lambda n: math.cos(math.radians(n)),
    'TAN': lambda n: math.tan(math.radians(n)), 'ASIN': lambda n: math.degrees(math.asin(n)),
    'ACOS': lambda n: math.degrees(math.acos(n)), 'ATAN': lambda n: math.degrees(math.atan(n)),
}
CALC_ARITY = dict(ABS=1, ROUND=1, ROUNDUP=1, ROUNDDOWN=1, MIN=2, MAX=2, MOD=2, CLAMP=3, RAND=2)
CALC_ARITY.update({op: 1 for op in ('ROOT', 'NEG', 'LN', 'LOG10', 'EXP', 'POW10', 'SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN')}, RANDOM=0)


def number(value, lower=-1e9, upper=1e9):
    if type(value) not in (int, float) or not lower <= value <= upper:
        raise ValueError(f'Expected a number in [{lower}, {upper}]')
    return value


def choice(value, options):
    if not isinstance(value, str) or value not in options:
        raise ValueError('Unsupported operator or mode')


def variable(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        raise ValueError('Invalid variable ID')


def validate(tree):
    remaining = 600
    definitions = {}
    if not isinstance(tree, list) or not tree or len(tree) > remaining:
        raise ValueError('Program is empty or oversized')
    for node in tree:
        if not isinstance(node, list) or not node or node[0] != 'define':
            continue
        if len(node) not in (5, 6):
            raise ValueError('Invalid function definition')
        _, name, params, returns, *_ = node
        variable(name)
        if (type(returns) is not bool or len(node) != 5 + returns or not isinstance(params, list)
                or len(params) > 64 or name in definitions):
            raise ValueError('Invalid or duplicate function definition')
        for param in params:
            variable(param)
        if len(set(params)) != len(params):
            raise ValueError('Duplicate function parameter')
        definitions[name] = (len(params), returns)

    def schema(node, statement, depth, in_loop=False, procedure=None):
        nonlocal remaining
        remaining -= 1
        if remaining < 0 or depth > 30 or not isinstance(node, list) or not node or not isinstance(node[0], str):
            raise ValueError('Invalid or oversized Blockly instruction tree')
        op, *args = node
        def exact(count):
            if len(args) != count:
                raise ValueError(f'Invalid arguments for {op}')
        def expr(index):
            schema(args[index], False, depth + 1)
        def body(index, nested_loop=in_loop):
            sequence(args[index], depth + 1, nested_loop, procedure)
        if op == 'basic':
            validate_basic(args, statement)
            for index in range(3, len(args)):
                expr(index)
        elif op in {'call', 'call_value'}:
            if not args or statement != (op == 'call'):
                raise ValueError('Invalid function call context')
            variable(args[0])
            if definitions.get(args[0]) != (len(args) - 1, op == 'call_value'):
                raise ValueError('Undefined function or incorrect argument count')
            for index in range(1, len(args)):
                expr(index)
        elif statement:
            if op in MOTIONS:
                if len(args) == 3:
                    choice(args[2], {'continuous'})
                else:
                    exact(2)
                number(args[0], 0, 100)
                number(args[1], 0, 60)
            elif op == 'robot_wait':
                exact(1)
                if isinstance(args[0], list):
                    expr(0)
                else:
                    number(args[0], 0, 60)  # Legacy numeric AST.
            elif op in {'break', 'continue'}:
                exact(0)
                if not in_loop:
                    raise ValueError(f'{op} is only allowed inside a loop')
            elif op == 'rgb_set':
                exact(5); choice(args[0], TARGETS)
                for index in (1, 2, 3):
                    expr(index)
                if type(args[4]) is not int or not 0 <= args[4] <= 100:
                    raise ValueError('Invalid RGB brightness')
            elif op == 'rgb_off':
                exact(1); choice(args[0], TARGETS)
            elif op == 'sonar_rgb':
                exact(4); choice(args[0], TARGETS)
                if any(type(value) is not int or not 0 <= value <= 255 for value in args[1:]):
                    raise ValueError('Invalid ultrasonic RGB channels')
            elif op in {'buzzer_intermittent', 'buzzer_continuous', 'buzzer_stop'}:
                exact({'buzzer_intermittent': 4, 'buzzer_continuous': 1, 'buzzer_stop': 0}[op])
                for index in range(len(args)):
                    expr(index)
            elif op == 'sonar_wait':
                exact(0)
            elif op == 'color':
                exact(1)
                if not isinstance(args[0], str) or not 1 <= len(args[0]) <= 64:
                    raise ValueError('Invalid color ID')
            elif op == 'scan_start':
                exact(2); scan_bounds(*args)
            elif op == 'tilt_set':
                exact(1); tilt_angle(args[0])
            elif op in {'robot_stop', 'sonar_start', 'sonar_stop'} or op in VISION_ACTIONS:
                exact(0)
            elif op in {'print', 'discard'}:
                exact(1); expr(0)
            elif op in {'repeat', 'while', 'until'}:
                exact(2); expr(0); body(1, True)
            elif op == 'forever':
                exact(1); body(0, True)
            elif op == 'if':
                exact(3); expr(0); body(1); body(2)
            elif op == 'for':
                exact(5); variable(args[0]); expr(1); expr(2); expr(3); body(4, True)
            elif op == 'foreach':
                exact(3); variable(args[0]); expr(1); body(2, True)
            elif op in {'set', 'change', 'append_text'}:
                exact(2); variable(args[0]); expr(1)
            elif op == 'return_if':
                if procedure is None:
                    raise ValueError('Return is only allowed in a function')
                exact(2 if procedure else 1); expr(0)
                if procedure:
                    expr(1)
            else:
                raise ValueError(f'Unsupported hardware statement: {op}')
        elif op == 'literal':
            exact(1)
            value = args[0]
            if type(value) in (float, int):
                number(value)
            elif value is not None and type(value) is not bool and not (isinstance(value, str) and len(value) <= 256):
                raise ValueError('Unsupported literal')
        elif op in {'compare', 'math', 'logic'}:
            exact(3); choice(args[0], {'compare': COMPARE, 'math': MATH, 'logic': {'AND', 'OR'}}[op]); expr(1); expr(2)
        elif op == 'not':
            exact(1); expr(0)
        elif op == 'ternary':
            exact(3); expr(0); expr(1); expr(2)
        elif op == 'calc':
            if not args:
                raise ValueError('Missing math operator')
            choice(args[0], CALC_ARITY)
            exact(CALC_ARITY[args[0]] + 1)
            for index in range(1, len(args)):
                expr(index)
        elif op == 'join':
            for index in range(len(args)):
                expr(index)
        elif op == 'get':
            exact(1); variable(args[0])
        elif op in VISION_VALUES or op in {'sonar_valid', 'sonar_mm'}:
            exact(0)
        elif op in {'sonar_lt', 'sonar_gt'}:
            exact(1); number(args[0], 0, 100000)
        else:
            raise ValueError(f'Unsupported hardware expression: {op}')

    def sequence(nodes, depth, in_loop=False, procedure=None):
        if not isinstance(nodes, list):
            raise ValueError('Expected a Blockly statement list')
        for node in nodes:
            schema(node, True, depth, in_loop, procedure)

    for node in tree:
        if isinstance(node, list) and node and node[0] == 'define':
            remaining -= 1 + len(node[2])
            if remaining < 0:
                raise ValueError('Oversized function definitions')
            sequence(node[4], 1, procedure=node[3])
            if node[3]:
                schema(node[5], False, 1)
        else:
            schema(node, True, 0)


class Cancelled(Exception):
    pass


class FunctionReturn(Exception):
    def __init__(self, value):
        self.value = value


class ProgramConflict(RuntimeError):
    pass


class Program:
    continuous_limit = 10.0
    client_limit = 5.0
    step_limit = 4000
    program_limit = 120.0
    loop_interval = .05
    loop_io_interval = .025

    def __init__(self, follow, sonar, make_chassis, camera, mode, read_vision, tracking=None, *, lighting=None, buzzer=None,
                 line=None, line_action=None, switch_task=None, control_lock=None):
        self.follow, self.sonar, self.make_chassis = follow, sonar, make_chassis
        self.camera, self.mode, self.read_vision = camera, mode, read_vision
        self.tracking = tracking
        self.lighting, self.buzzer = lighting, buzzer
        self.line, self.line_action, self.switch_task = line, line_action, switch_task
        self.control_lock = control_lock if control_lock is not None else RLock()
        self.task_owner = None
        self.lock, self.cancel = Lock(), Event()
        self.motion_lock = RLock()
        self.worker = self.chassis = self.motion = self.error = None
        self.state, self.id, self.log_id = 'idle', None, 0
        self.logs = deque(maxlen=80)
        self.used_ids = deque(maxlen=128)
        self.camera_event = 0
        self.stop_status = 'not_sent'
        self.buzzer_stop_unconfirmed = False
        self.line_stop_unconfirmed = False
        self.closed = False

    @property
    def active(self):
        return self.state in {'starting', 'running'}

    def snapshot(self):
        with self.lock:
            return self._snapshot()

    def _snapshot(self):
        motion = self.motion
        if motion and motion['mode'] == 'timed':
            motion = {**motion, 'remaining': max(0, self.motion_deadline - time.monotonic())}
        return dict(state=self.state, id=self.id, active=self.active, stopping=self.cancel.is_set() and self.active,
                    error=self.error, motion=motion, camera_event=self.camera_event,
                    stop_status=self.stop_status, buzzer_stop_unconfirmed=self.buzzer_stop_unconfirmed,
                    line_stop_unconfirmed=self.line_stop_unconfirmed, logs=list(self.logs))

    def _log(self, text):
        with self.lock:
            self.log_id += 1
            self.logs.append({'seq': self.log_id, 'text': str(text)[:256]})

    def run(self, tree, request_id):
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 64:
            raise ValueError('Invalid program request ID')
        validate(tree)
        with self.control_lock, self.follow.lock, self.lock:
            if self.closed or self.active or self.follow.active or self.stop_status == 'unconfirmed' or self.follow.stop_status == 'unconfirmed':
                raise ProgramConflict('Controller busy or motor stop unconfirmed')
            line = self.line.owned(self.task_owner) if self.line is not None else None
            if line and line['stop_status'] == 'unconfirmed':
                raise ProgramConflict('Retry line following Stop before running a new program')
            if request_id in self.used_ids:
                raise ProgramConflict('Program request already used')
            self.used_ids.append(request_id)
            self.id, self.state, self.error = request_id, 'starting', None
            self.task_owner = object()
            self.cancel.clear()
            now = time.monotonic()
            self.client_deadline = now + self.client_limit
            self.progress_deadline = now + self.continuous_limit
            self.guard_error = None
            self.logs.clear()
            self.stop_status = 'not_sent'
            self.buzzer_stop_unconfirmed = False
            self.line_stop_unconfirmed = False
            self.worker = Thread(target=self._run, args=(tree,), name='blockly-program', daemon=True)
            try:
                self.worker.start()
            except RuntimeError as exc:
                self.state, self.error = 'error', str(exc)
                raise
            return self._snapshot()

    def heartbeat(self, request_id):
        with self.lock:
            now = time.monotonic()
            if request_id != self.id:
                raise ProgramConflict('Heartbeat does not match the current program')
            if self.active:
                self._expire(now)
                if not self.cancel.is_set():
                    self.client_deadline = now + self.client_limit
            return self._snapshot()

    def stop(self, request_id=None):
        if request_id is not None and (not isinstance(request_id, str) or not 1 <= len(request_id) <= 64):
            raise ValueError('Invalid program request ID')
        with self.lock:
            if request_id is not None and request_id != self.id:
                if request_id not in self.used_ids:
                    self.used_ids.append(request_id)
                return self._snapshot()
            if self.active:
                self.cancel.set()
                return self._snapshot()
        with self.control_lock, self.follow.lock:
            with self.lock:
                if request_id is not None and request_id != self.id:
                    return self._snapshot()
                if self.active:
                    self.cancel.set()
                    return self._snapshot()
                retry = self.stop_status == 'unconfirmed'
                retry_line = self.line_stop_unconfirmed
            if retry:
                self._stop_chassis()
                if self.follow.stop_status == 'unconfirmed':
                    with self.lock:
                        self.stop_status = 'unconfirmed'
                    result = self.follow.action({'action': 'stop'})
                    if result['stop_status'] != 'sent_unverified':
                        raise RuntimeError('Follow zero-duty write remains unconfirmed')
                with self.lock:
                    self.stop_status = 'sent_unverified'
            if retry_line:
                self._cleanup_line()
            if self.buzzer is not None and self.task_owner is not None:
                self.buzzer.stop_owned(self.task_owner)
                with self.lock:
                    self.buzzer_stop_unconfirmed = False
        return self.snapshot()

    def close(self):
        with self.lock:
            self.closed = True
            self.cancel.set()
        if self.worker and self.worker.ident is not None:
            self.worker.join(5)
            if self.worker.is_alive():
                raise RuntimeError('Program shutdown incomplete; use physical emergency stop')

    def _check(self, *, waiting_for_stop=False):
        with self.lock:
            now = time.monotonic()
            self._expire(now)
            if self.guard_error:
                raise RuntimeError(self.guard_error)
            if self.cancel.is_set():
                raise Cancelled()
            if not waiting_for_stop and now >= self.deadline:
                raise RuntimeError('Program time limit exceeded')
            self.progress_deadline = now + self.continuous_limit

    def _expire(self, now):
        # Called under self.lock. Neither heartbeat can revive an expired lease.
        if not self.cancel.is_set():
            if now >= self.client_deadline:
                self.guard_error = 'Program client heartbeat timeout'
            elif now >= self.progress_deadline:
                self.guard_error = 'Program execution safety timeout'
            if self.guard_error:
                self.cancel.set()

    def _step(self):
        self._check()
        self.steps += 1
        if self.steps > self.step_limit:
            raise RuntimeError('Program step limit exceeded')

    def _sleep(self, seconds):
        end = time.monotonic() + seconds
        while True:
            self._check()
            remaining = end - time.monotonic()
            if remaining <= 0:
                return
            self.cancel.wait(min(remaining, .05))

    def _stop_chassis(self):
        with self.motion_lock:
            if self.chassis is not None:
                with self.lock:
                    self.motion, self.stop_status = None, 'unconfirmed'
                self.chassis.stop()
                with self.lock:
                    self.chassis, self.stop_status = None, 'sent_unverified'

    def _guard(self, done):
        while not done.wait(.025):
            with self.lock:
                self._expire(time.monotonic())
            try:
                with self.motion_lock:
                    motion = self.motion
                    if (not self.cancel.is_set() and motion and self.sonar_required
                            and (motion['mode'] == 'continuous' or motion['op'] == 'robot_forward')
                            and not self.sonar.snapshot()['valid']):
                        self._stop_chassis()
            except Exception as exc:
                with self.lock:
                    self.guard_error = f'Motion safety check failed: {exc}'
                    self.cancel.set()
            if not self.cancel.is_set():
                continue
            try:
                self._stop_chassis()
                if self.follow.active:
                    with self.follow.lock:
                        if self.follow.active:
                            with self.lock:
                                self.stop_status = 'unconfirmed'
                            result = self.follow.action({'action': 'stop'})
                            if result['stop_status'] != 'sent_unverified':
                                raise RuntimeError('Follow zero-duty write remains unconfirmed')
                            with self.lock:
                                self.stop_status = 'sent_unverified'
                self._cleanup_find()
            except Exception as exc:
                with self.lock:
                    self.guard_error = f'{self.guard_error or "Motion safety stop failed"}: {exc}'
            try:
                self._cleanup_line()
            except RuntimeError as exc:
                with self.lock:
                    self.guard_error = ', '.join(filter(None, (self.guard_error, str(exc))))
            return

    def _loop_pause(self):
        if self.sonar_required or self.motion and self.motion['mode'] == 'continuous':
            self._sleep(.05)

    def _move(self, op, power, seconds, mode='timed'):
        with self.control_lock, self.follow.lock, self.motion_lock:
            self._check()
            if self.line is not None and self.line.blocks_control():
                raise ProgramConflict('Stop line following successfully before moving the chassis')
            if self.follow.active or self.follow.stop_status == 'unconfirmed' or vision.follow_pending():
                raise ProgramConflict('Stop or wait for ball following before moving the chassis')
            needs_sonar = self.sonar_required and (mode == 'continuous' or op == 'robot_forward')
            if needs_sonar and not self.sonar.snapshot()['valid']:
                raise RuntimeError('Motion requires a fresh ultrasonic reading')
            if (mode == 'continuous' and self.motion and self.motion['mode'] == mode
                    and self.motion['op'] == op and self.motion['power'] == power):
                return  # Interpreter progress renews the lease without a redundant motor write.
            had_chassis = self.chassis is not None
            self._stop_chassis()
            if op == 'robot_stop' and had_chassis:
                return
            if op == 'robot_stop' or power and (seconds or mode == 'continuous'):
                self.chassis = self.chassis or self.make_chassis()
            if op != 'robot_stop' and self.chassis is not None:
                self._check()
                if needs_sonar and not self.sonar.snapshot()['valid']:
                    raise RuntimeError('Motion requires a fresh ultrasonic reading')
                with self.lock:
                    self.motion_deadline = time.monotonic() + seconds
                    self.motion, self.stop_status = dict(op=op, power=power, seconds=seconds, mode=mode), 'not_sent'
                self.chassis.set_wheel_duty(*(direction * power for direction in MOTIONS[op]))
        if mode == 'continuous':
            return
        try:
            self._sleep(seconds)
        finally:
            self._stop_chassis()

    def _vision_request(self, path, data):
        # Stop must remain callable during cancellation/exception cleanup.
        if data != {'action': 'stop'}:
            self._check()
        if path == '/api/status':
            return self.read_vision()
        if path == '/api/camera':
            result = self.camera(data['enabled'])
            if data['enabled']:
                with self.lock:
                    self.camera_event += 1
            return result
        if path == '/api/mode':
            return self.mode(data['mode'])
        if path == '/api/vision-task' and self.line is not None:
            self.switch_task(data['task'])
            return self.read_vision()
        if path == '/api/line-follow' and self.line is not None:
            if data['action'] == 'start':
                result = self.line_action(data, self.task_owner)
                vision.clear_follow_pending()
                with self.lock:
                    self.camera_event += 1
                return result
            return self.line_action(data, self.task_owner)
        if path == '/api/ball-follow':
            with self.control_lock, self.follow.lock:
                if self.line is not None and self.line.blocks_control():
                    if data['action'] == 'stop' and not self.follow.active:
                        return self.follow.snapshot()
                    raise ProgramConflict('Line following owns the chassis or its stop is unconfirmed')
                if data['action'] == 'start':
                    if self.line is not None and self.read_vision().get('task') != 'color':
                        raise ProgramConflict('Select color recognition before starting object follow')
                    self._stop_chassis()
                    self._check()
                return self.follow.action(data)
        if path == '/api/tracking' and self.tracking is not None:
            with self.control_lock:
                if data['action'] == 'start' and self.line is not None:
                    self.switch_task('color')
                if data['action'] == 'manual' and self.line is not None and self.line.blocks_control():
                    raise ProgramConflict('Line following owns the chassis or its stop is unconfirmed')
                return self._tilt_request(data)
        raise ValueError('Unsupported vision request')

    def _tilt_request(self, data):
        with self.tracking.lock:
            initialized = False
            if data['action'] == 'start' and self.tracking.snapshot()['target_angle'] is None:
                self._check()
                initial = self.tracking.action({'action': 'manual', 'angle': 90})
                if initial['error'] or initial['target_angle'] != 90:
                    raise RuntimeError(f"Tilt initialization to 90° failed: {initial['error'] or 'target not written'}")
                initialized = True
        if initialized:
            self._sleep(self.tracking.config.duration_s)
        with self.tracking.lock:
            if data['action'] in ('start', 'scan_start', 'manual'):
                self._check()
            return self.tracking.action(data, owner=self.task_owner)

    def _eval(self, node):
        self._step()
        op, *args = node
        if op == 'literal':
            return args[0]
        if op == 'get':
            return self._scope(args[0]).get(args[0])
        if op == 'ternary':
            return self._eval(args[1] if self._eval(args[0]) else args[2])
        if op == 'basic':
            return self._basic(args)
        if op == 'call_value':
            return self._call(args)
        if op in VISION_VALUES:
            return VISION_VALUES[op]()
        if op in {'sonar_valid', 'sonar_mm', 'sonar_lt', 'sonar_gt'}:
            self.sonar_required = self.sonar is not None
            result = self.sonar.snapshot() if self.sonar is not None else {}
            if op == 'sonar_valid':
                return result.get('valid') is True
            if not result.get('valid'):
                raise RuntimeError('No valid ultrasonic reading')
            distance = result['distance_mm']
            return distance < args[0] if op == 'sonar_lt' else distance > args[0] if op == 'sonar_gt' else distance
        if op == 'not':
            return not self._eval(args[0])
        if op == 'join':
            text = ''
            for arg in args:
                text += str(self._eval(arg))
                if len(text) > 20000:
                    raise ValueError('Text length limit exceeded')
            return text
        if op == 'calc':
            symbol, *operands = args
            values = [number(self._eval(arg)) for arg in operands]
            if symbol == 'RAND':
                low, high = values
                if low != int(low) or high != int(high) or low > high:
                    raise ValueError('Random integer bounds must be ordered integers')
                return random.randint(int(low), int(high))
            if symbol == 'TAN' and values[0] % 180 == 90:
                raise ValueError('Tangent is undefined at this angle')
            try:
                return number(CALC[symbol](*values))
            except OverflowError as exc:
                raise ValueError('Math result exceeds number limit') from exc
        symbol, left, right = args
        a = self._eval(left)
        if op == 'logic':
            return (a and self._eval(right)) if symbol == 'AND' else (a or self._eval(right))
        b = self._eval(right)
        if op == 'compare':
            return COMPARE[symbol](a, b)
        try:
            return number(MATH[symbol](number(a), number(b)))
        except OverflowError as exc:
            raise ValueError('Math result exceeds number limit') from exc

    def _scope(self, name):
        frames = getattr(self, 'frames', ())
        return frames[-1] if frames and name in frames[-1] else self.variables

    def _check_list_state(self, value=None):
        check_lists(chain((value,), self.variables.values(), *(frame.values() for frame in self.frames)))

    def _write(self, name, value):
        scope = self._scope(name)
        old, existed = scope.get(name), name in scope
        scope[name] = value
        if isinstance(value, list):
            try:
                self._check_list_state()
            except ValueError:
                if existed:
                    scope[name] = old
                else:
                    del scope[name]
                raise

    def _basic(self, args):
        op, fields, based, *operands = args
        if op == 'timer_reset':
            self.timer_origin = time.monotonic()
            return None
        if op == 'timer_read':
            return time.monotonic() - self.timer_origin
        values = []
        for arg in operands:
            value = self._eval(arg)
            values.append(value)
            if isinstance(value, list):
                check_lists(values)
        result = basic_value(op, fields, based, values, number, self._check_list_state)
        if isinstance(result, list):
            check_lists((result,))
        elif isinstance(result, str) and len(result) > 20000:
            raise ValueError('Text length limit exceeded')
        return result

    def _call(self, args):
        name, *operands = args
        if len(self.frames) >= 64:
            raise RuntimeError('Function depth limit exceeded')
        params, returns, body, *result = self.definitions[name]
        values = [self._eval(arg) for arg in operands]
        self.frames.append(dict(zip(params, values)))
        try:
            self._check_list_state()
            self._execute(body)
            return self._eval(result[0]) if returns else None
        except FunctionReturn as flow:
            return flow.value
        finally:
            self.frames.pop()

    def _execute(self, tree, *, top_level=False):
        for op, *args in tree:
            self._step()
            if self.condition_depth and op in LOOP_IO:
                # Bound command bursts even when one cycle nests a finite loop.
                # A stop with an active chassis, or safety cleanup, is never paced.
                remaining = self.next_loop_io - time.monotonic()
                if remaining > 0 and not (op == 'robot_stop' and self.motion):
                    self._sleep(remaining)
                self.next_loop_io = time.monotonic() + self.loop_io_interval
            if op in MOTIONS:
                self._log(op)
                self._move(op, *args)
            elif op == 'robot_stop':
                self._move(op, 0, 0)
            elif op == 'robot_wait':
                seconds = self._eval(args[0]) if isinstance(args[0], list) else args[0]
                self._sleep(number(seconds, 0, 60))
            elif op in {'break', 'continue'}:
                return op
            elif op in {'buzzer_intermittent', 'buzzer_continuous', 'buzzer_stop'}:
                if self.buzzer is None:
                    raise RuntimeError('Buzzer service unavailable')
                data = {'action': op.removeprefix('buzzer_')}
                data.update(zip(('freq', 'on_time', 'off_time', 'repeat'), map(self._eval, args)))
                self.buzzer.action(data, owner=self.task_owner)
            elif op in {'rgb_set', 'rgb_off'}:
                if self.lighting is None:
                    raise RuntimeError('Lighting service unavailable')
                target = args[0]
                if op == 'rgb_off':
                    self.lighting.set_color(target, 0, 0, 0)
                else:
                    rgb = [number(self._eval(arg), 0, 255) for arg in args[1:4]]
                    if any(value != int(value) for value in rgb):
                        raise ValueError('RGB channels must be integers')
                    self.lighting.set_color(target, *map(int, rgb), args[4])
            elif op in VISION_ACTIONS:
                self._log(op)
                if op == 'follow_wait':
                    # Do not charge camera waiting to the block execution budget.
                    # Transport polling still checks cancellation and both watchdogs.
                    started, deadline = time.monotonic(), self.deadline
                    self.deadline = math.inf
                    try:
                        VISION_ACTIONS[op](*args)
                    finally:
                        self.deadline = deadline + (time.monotonic() - started)
                else:
                    VISION_ACTIONS[op](*args)
            elif op == 'sonar_rgb':
                if self.sonar is None:
                    raise RuntimeError('Ultrasonic service unavailable')
                self.sonar.set_light(args[0], args[1:])
            elif op in {'sonar_start', 'sonar_stop', 'sonar_wait'}:
                if self.sonar is None:
                    raise RuntimeError('Ultrasonic service unavailable')
                self.sonar_required = True
                if op == 'sonar_wait':
                    deadline = time.monotonic() + 3
                    while not self.sonar.snapshot()['valid']:
                        if time.monotonic() >= deadline:
                            raise RuntimeError('Timed out waiting for valid ultrasonic data')
                        self._sleep(.05)
                    continue
                start = op == 'sonar_start'
                if not start:
                    self._stop_chassis()
                self.sonar.action({'action': 'start' if start else 'stop'})
            elif op == 'print':
                self._log(self._eval(args[0]))
            elif op == 'discard':
                self._eval(args[0])
            elif op == 'if':
                flow = self._execute(args[1] if self._eval(args[0]) else args[2])
                if flow:
                    return flow
            elif op == 'repeat':
                for _ in range(max(0, int(number(self._eval(args[0]), -1e9, 1000)))):
                    self._step()
                    if self._execute(args[1]) == 'break':
                        break
                    self._loop_pause()
            elif op == 'for':
                name, first, last, step, body = args
                first, last, step = [number(self._eval(item)) for item in (first, last, step)]
                if not step:
                    raise ValueError('Loop step cannot be zero')
                total = math.floor(abs(last - first) / abs(step) + 1e-12) + 1
                if total > 1000:
                    raise ValueError('Loop iteration limit exceeded')
                increment = math.copysign(abs(step), last - first)
                bound = min if increment > 0 else max
                for index in range(total):
                    self._step()
                    self._write(name, bound(first + index * increment, last))
                    if self._execute(body) == 'break':
                        break
                    self._loop_pause()
            elif op == 'foreach':
                name, expression, body = args
                items = self._eval(expression)
                if not isinstance(items, list):
                    raise ValueError('Expected list input for foreach')
                for item in items:
                    self._step()
                    self._write(name, item)
                    if self._execute(body) == 'break':
                        break
                    self._loop_pause()
            elif op in {'set', 'change', 'append_text'}:
                name, expression = args
                value = self._eval(expression)
                previous = self._scope(name).get(name)
                if op == 'change':
                    value = number((previous if isinstance(previous, (int, float)) else 0) + number(value))
                elif op == 'append_text':
                    value = str(previous) + str(value)
                    if len(value) > 20000:
                        raise ValueError('Text length limit exceeded')
                self._write(name, value)
            elif op == 'basic':
                self._basic(args)
            elif op == 'define':
                continue
            elif op == 'call':
                self._call(args)
            elif op == 'return_if':
                if self._eval(args[0]):
                    raise FunctionReturn(self._eval(args[1]) if len(args) == 2 else None)
            else:  # validated forever/while/until
                self._condition_loop(op, args, (op == 'forever' and not getattr(self, 'frames', ())) or (top_level and self._avoidance_loop(args)))
        return None

    def _condition_loop(self, op, args, recurring):
        started = time.monotonic()
        outer_deadline, outer_steps = self.deadline, self.steps
        condition, body = (None, args[0]) if op == 'forever' else args
        if recurring:
            self.deadline, self.steps = started + self.program_limit, 0
        self.condition_depth += 1
        try:
            iterations = 0
            while True:
                cycle = time.monotonic()
                self._step()  # Even an empty forever body is cancellable.
                if condition is not None and bool(self._eval(condition)) != (op == 'while'):
                    break
                if not recurring and iterations == 1000:
                    raise RuntimeError('Loop iteration limit exceeded')
                iterations += 1
                if self._execute(body) == 'break':
                    break
                self._sleep(max(0, self.loop_interval - (time.monotonic() - cycle)))
                if recurring:
                    self.deadline, self.steps = time.monotonic() + self.program_limit, 0
        finally:
            self.condition_depth -= 1
            if recurring:
                self.steps += outer_steps
                self.deadline = outer_deadline + (time.monotonic() - started)

    @staticmethod
    def _avoidance_loop(args):
        def find(node):
            if not isinstance(node, list) or not node:
                return set()
            op = node[0]
            if isinstance(op, str):
                if op in {'sonar_valid', 'sonar_mm', 'sonar_lt', 'sonar_gt', 'sonar_wait'}:
                    return {'sonar'}
                if op in MOTIONS and node[-1] == 'continuous':
                    return {'continuous'}
            return set().union(*(find(child) for child in node))
        return find(args) == {'sonar', 'continuous'}

    def _run(self, tree):
        self.deadline, self.steps = time.monotonic() + self.program_limit, 0
        self.condition_depth, self.next_loop_io = 0, 0.0
        self.variables = {}
        self.frames = []
        self.definitions = {n[1]: n[2:] for n in tree if n[0] == 'define'}
        self.timer_origin = time.monotonic()
        self.sonar_required = False
        state, error = 'completed', None
        with self.lock:
            self.state = 'running'
        done = Event()
        guard = Thread(target=self._guard, args=(done,), name='blockly-motion-guard', daemon=True)
        with vision.program_transport(self._vision_request, self._sleep):
            try:
                guard.start()
                self._execute(tree, top_level=True)
                self._check()
                # Waiting after the last block is healthy; no block is executing.
                while self._controls_active():
                    self.cancel.wait(.05)
                    self._check(waiting_for_stop=True)
            except Cancelled:
                state = 'stopped'
            except Exception as exc:
                state, error = 'error', str(exc)
            done.set()
            if guard.ident is not None:
                guard.join()
            if self.guard_error:
                state, error = 'error', self.guard_error
            for cleanup in (self._stop_chassis, self._cleanup_follow, self._cleanup_tilt, self._cleanup_line):
                try:
                    cleanup()
                except Exception as exc:
                    state, error = 'error', f'{error or "Cleanup failed"}: {exc}'
        with self.lock:
            if self.cancel.is_set() and state == 'completed':
                state = 'stopped'
            if state == 'completed' or self.buzzer is None:
                self._finish(state, error)
                return
        # Keep the program active during cleanup. Never hold the program lock across UART I/O.
        stop_unconfirmed = False
        try:
            self.buzzer.stop_owned(self.task_owner)
        except Exception as exc:
            state, error = 'error', f'{error or "Cleanup failed"}: {exc}'
            stop_unconfirmed = True
        with self.lock:
            self.buzzer_stop_unconfirmed = stop_unconfirmed
            self._finish(state, error)

    def _finish(self, state, error):
        self.state, self.error = state, error
        self.log_id += 1
        self.logs.append({'seq': self.log_id, 'text': (error or state)[:256]})

    def _controls_active(self):
        find = self.tracking.owned(self.task_owner) if self.tracking is not None else None
        follow = self.follow.snapshot() if vision.follow_pending() else None
        line = self.line.owned(self.task_owner) if self.line is not None else None
        for task in (find, follow, line):
            if task and task['state'] == 'fault':
                raise RuntimeError(task['error'] or 'Vision control fault')
        motion = self.motion
        return bool((motion and motion['mode'] == 'continuous') or (find and find['active'])
                    or (follow and follow['active']) or (line and line['active'])
                    or (self.buzzer is not None and self.buzzer.keeps_running(self.task_owner)))

    def _cleanup_follow(self):
        if not vision.follow_pending():
            return
        with self.control_lock, self.follow.lock:
            result = self.follow.snapshot()
            if not result['active'] and result['stop_status'] == 'sent_unverified':
                with self.lock:
                    self.stop_status = 'sent_unverified'
                return  # Keep the existing stopped/lost/fault result, including the ROI latch.
            with self.lock:
                self.stop_status = 'unconfirmed'
            vision.stop_follow()
            with self.lock:
                self.stop_status = 'sent_unverified'

    def _cleanup_tilt(self):
        if self.tracking is not None:
            with self.tracking.lock:
                if self.tracking.owned(self.task_owner):
                    action = 'scan_stop' if self.tracking.mode == 'scan' else 'stop'
                    self.tracking.action({'action': action}, owner=self.task_owner)

    def _cleanup_line(self):
        if self.line is None:
            return
        owned = self.line.owned(self.task_owner)
        if owned is None or not owned['active'] and owned['stop_status'] != 'unconfirmed':
            with self.lock:
                self.line_stop_unconfirmed = False
            return
        try:
            self.line.stop(owner=self.task_owner)
        except RuntimeError:
            with self.lock:
                self.line_stop_unconfirmed = True
            raise
        else:
            with self.lock:
                self.line_stop_unconfirmed = False