"""M2-only Y tracking, consuming fresh VisionService snapshots (no camera ownership)."""

from dataclasses import asdict, dataclass, replace
from threading import Event, RLock, Thread
import time

from .tilt import MAX_ANGLE_DEG, MIN_ANGLE_DEG, angle_to_pulse_us

SCAN_SPEED = 20.0  # degrees per second, at the existing control rate


def tilt_angle(value):
    if type(value) not in (int, float) or not MIN_ANGLE_DEG <= value <= MAX_ANGLE_DEG:
        raise ValueError('angle: expected 10–160 degrees')
    return value


def scan_bounds(start, end):
    if tilt_angle(start) >= tilt_angle(end):
        raise ValueError('scan start must be less than scan end')
    return start, end


@dataclass(frozen=True)
class TrackingConfig:
    kp: float = 0.45
    ki: float = 0.0
    kd: float = 0.03
    deadzone_px: float = 10.0
    max_speed_deg_s: float = 90.0
    frequency_hz: float = 10.0
    duration_s: float = 0.1
    integral_limit: float = 180.0  # px·s
    derivative_alpha: float = 1.0
    output_alpha: float = 1.0

    def __post_init__(self):
        for key, (low, high) in {
            'kp': (0, 100), 'ki': (0, 100), 'kd': (0, 100), 'deadzone_px': (0, 1000),
            'max_speed_deg_s': (1, 180), 'frequency_hz': (1, 30), 'duration_s': (0.001, 65.535),
            'integral_limit': (0, 10000), 'derivative_alpha': (0, 1), 'output_alpha': (0, 1),
        }.items():
            value = getattr(self, key)
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError(f'{key}: expected a number in [{low}, {high}]')


class TrackingConflict(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class TiltTracking:
    def __init__(self, vision, make_tilt, config=TrackingConfig(), *, clock=time.monotonic):
        self.vision, self.make_tilt, self.config, self.clock = vision, make_tilt, config, clock
        self.lock = RLock()
        self.tilt = None
        self.active = False
        self.mode = self.owner = None
        self.scan_range = self.bounds = (60, 140)
        self.direction = 1
        self.frame_streak = 0
        self.state, self.error = 'needsInitial', None
        self.sequence = None
        self.revision = 0
        self.stop_event = Event()
        self._reset()

    def _reset(self):
        self.time = self.previous = None
        self.integral = self.derivative = self.output = 0.0
        self.angle = self.tilt.last_target_angle_deg if self.tilt else None
        if self.angle is not None:
            self.angle = max(MIN_ANGLE_DEG, min(MAX_ANGLE_DEG, self.angle))

    def _limit(self):
        pulse = self.tilt.last_target_us if self.tilt else None
        return ('upper' if pulse == angle_to_pulse_us(MIN_ANGLE_DEG) else
                'lower' if pulse == angle_to_pulse_us(MAX_ANGLE_DEG) else 'none')

    def snapshot(self):
        with self.lock:
            return dict(active=self.active, state=self.state, error=self.error, output=self.output,
                        mode=self.mode if self.active else None, scan_range=self.scan_range,
                        target_angle=self.tilt.last_target_angle_deg if self.tilt else None,
                        limit=self._limit(), revision=self.revision, config=asdict(self.config))

    def owned(self, owner):
        with self.lock:
            return self.snapshot() if self.owner is owner else None

    def action(self, data, *, owner=None):
        with self.lock:
            action = data.get('action')
            if action == 'manual':
                if self.active:
                    raise TrackingConflict('manualBlocked')
                angle = tilt_angle(data.get('angle'))
                try:
                    if self.tilt is None:
                        self.tilt = self.make_tilt()
                    self.tilt.set_angle(angle)
                except Exception as exc:
                    self._fault(exc)
                else:
                    self.state, self.error = 'stopped', None
                    self.owner = None
                    self._reset()
                    self.revision += 1
            elif action in ('start', 'scan_start'):
                scan = action == 'scan_start'
                mode = 'scan' if scan else 'find'
                limits = data.keys() & {'start', 'end'}
                if data.keys() - {'action', 'start', 'end'} - ({'remember'} if scan and owner is None else set()):
                    raise ValueError('Invalid tilt start fields')
                bounds = scan_bounds(data.get('start'), data.get('end')) if scan or limits else self.scan_range
                if 'remember' in data and type(data['remember']) is not bool:
                    raise ValueError('remember must be a boolean')
                if self.active:
                    if self.mode != mode or self.owner is not owner or scan:
                        raise TrackingConflict('manualBlocked')
                    return self.snapshot()
                if not scan and (self.tilt is None or self.tilt.last_target_us is None or self.error):
                    raise TrackingConflict('needsInitial')
                if not scan or data.get('remember'):
                    self.scan_range = bounds
                self.mode, self.owner, self.bounds = mode, owner, bounds
                self.active, self.state, self.error = True, 'waiting', None
                self.sequence, self.frame_streak, self.direction = None, 0, 1
                self._reset()
            elif action in ('stop', 'scan_stop'):
                if self.mode != ('scan' if action == 'scan_stop' else 'find'):
                    return self.snapshot()
                if owner is not None and self.owner is not owner:
                    if self.active:
                        raise TrackingConflict('manualBlocked')
                    return self.snapshot()
                self.active = False
                self.mode = self.owner = None
                if not self.error:
                    self.state = 'stopped' if self.tilt and self.tilt.last_target_us is not None else 'needsInitial'
                self._reset()
            elif action == 'configure':
                keys = ('kp', 'ki', 'kd', 'deadzone_px', 'max_speed_deg_s')
                if set(data) != {'action', *keys}:
                    raise ValueError('expected kp, ki, kd, deadzone_px and max_speed_deg_s')
                self.config = replace(self.config, **{key: data[key] for key in keys})
                self.sequence = self.vision.snapshot().get('sequence')
                self._reset()
                if self.active and self.mode == 'find':
                    self.frame_streak = 0
            else:
                raise ValueError('unknown tracking action')
            return self.snapshot()

    def _fault(self, exc):
        self.active, self.state, self.error = False, 'fault', str(exc) or type(exc).__name__
        self._reset()

    def vision_changed(self, *, closed=False):
        """Called under lock after disabling the camera or invalidating detection."""
        if self.mode != 'find':
            return
        self.sequence = None
        self.frame_streak = 0
        self._reset()
        if self.active:
            self.state = 'noFrame'
            if closed:
                self.active = False

    def _scan(self):
        self.state = 'scanning'
        lo, hi = self.bounds
        # Without a previous target, use the existing nominal center as a
        # reference for the first scan step, not a separate initialization write.
        angle = self.angle if self.angle is not None else 90
        if angle <= lo:
            self.direction = 1
        elif angle >= hi:
            self.direction = -1
        step = SCAN_SPEED / self.config.frequency_hz
        if self.direction == 1:
            target = min(lo if angle < lo else hi, angle + step)
        else:
            target = max(hi if angle > hi else lo, angle - step)
        self.angle = target
        try:
            if self.tilt is None:
                self.tilt = self.make_tilt()
            if angle_to_pulse_us(target) != self.tilt.last_target_us:
                self.tilt.set_angle(target)
                self.revision += 1
        except Exception as exc:
            self._fault(exc)

    def tick(self):
        with self.lock:
            if not self.active:
                return
            if self.mode == 'scan':
                self._scan()
                return
            sample = self.vision.snapshot()
            seq, error = sample.get('sequence'), sample.get('error_y')
            found = sample.get('found') is True
            if (sample['state'] != 'streaming' or seq is None
                    or found and not (type(error) in (int, float) and -float('inf') < error < float('inf'))):
                self.vision_changed(closed=sample['state'] != 'opening')
                return
            fresh = seq != self.sequence
            if self.state == 'scanning':
                if fresh:
                    self.frame_streak = self.frame_streak + 1 if found else 0
                if self.frame_streak < 2:
                    self.sequence = seq
                    self._scan()
                    return
                self.frame_streak = 0
                self._reset()
            elif not found:
                if fresh:
                    self.frame_streak += 1
                initial = self.state in ('waiting', 'noFrame')
                self.state, self.sequence = 'lost', seq
                self._reset()
                if initial or self.frame_streak >= 3:
                    self.frame_streak = 0
                    self._scan()
                return
            if not fresh:
                return
            self.frame_streak = 0
            self.sequence, now = seq, self.clock()
            self.revision += 1
            cfg = self.config
            if abs(error) <= cfg.deadzone_px:
                self.state = 'deadzone'
                self._reset()
                return
            assert self.angle is not None and self.tilt is not None
            lo, hi = MIN_ANGLE_DEG, MAX_ANGLE_DEG
            if (self.angle <= lo and error < 0) or (self.angle >= hi and error > 0):
                self.state = 'limit'
                self._reset()
                return
            period = 1 / cfg.frequency_hz
            dt = now - self.time if self.time is not None else period
            if not 0 < dt <= 2 * period:
                self._reset()
                dt = period
            # Explicit dt and conditional integration, following the Line Demo design.
            integral = max(-cfg.integral_limit, min(cfg.integral_limit, self.integral + error * dt)) if cfg.ki else 0.0
            derivative = 0.0 if self.previous is None else (
                cfg.derivative_alpha * (error - self.previous) / dt + (1 - cfg.derivative_alpha) * self.derivative)
            pd = cfg.kp * error + cfg.kd * derivative
            raw = pd + cfg.ki * integral
            if (raw > cfg.max_speed_deg_s and error > 0) or (raw < -cfg.max_speed_deg_s and error < 0):
                integral = self.integral
                raw = pd + cfg.ki * integral
            speed = max(-cfg.max_speed_deg_s, min(cfg.max_speed_deg_s, raw))
            speed = cfg.output_alpha * speed + (1 - cfg.output_alpha) * self.output
            target = max(lo, min(hi, self.angle + speed * dt))
            self.state = 'tracking'
            self.time, self.previous, self.derivative, self.integral, self.output = now, error, derivative, integral, speed
            # Retain sub-pulse changes internally, but never send the same pulse again.
            self.angle = target
            try:
                if angle_to_pulse_us(target) != self.tilt.last_target_us:
                    self.tilt.set_angle(target)
            except Exception as exc:
                self._fault(exc)
                return
            if target == lo or target == hi:
                self._reset()
                self.state = 'limit'

    def __enter__(self):
        self.worker = Thread(target=self._run, name='tilt-tracking', daemon=True)
        self.worker.start()
        return self

    def _run(self):
        period = 1 / self.config.frequency_hz
        deadline = self.clock() + period
        while not self.stop_event.wait(max(0, deadline - self.clock())):
            self.tick()
            deadline += period
            now = self.clock()
            if deadline <= now:
                deadline = now + period

    def __exit__(self, *_):
        self.stop_event.set()
        with self.lock:
            self.action({'action': 'scan_stop' if self.mode == 'scan' else 'stop'})
        self.worker.join()