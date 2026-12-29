"""Opt-in yaw alignment followed by straight motion and a latched ROI stop."""

from dataclasses import asdict, replace
from threading import Event, RLock, Thread
import time

from backend.robot.motion.chassis import MecanumGeometry, mecanum_inverse, normalize_wheels
from .ball_follow_pid import BallFollowPID, PIDConfig, finite
from .ball_roi import ROI_FRAMES


GEOMETRY = MecanumGeometry()
MAX_WHEEL_OUTPUT = 75.0  # percent before chassis deadband compensation
ALIGN_FRAMES = 3
FIELDS = ('kp', 'ki', 'kd', 'deadzone_px', 'max_output')
FORWARD_FIELDS = ('forward_output', 'max_forward_output')


class BallFollow:
    period = 0.05
    max_age = 0.25

    def __init__(self, vision, make_chassis, *, clock=time.monotonic,
                 forward_output=5.0, max_forward_output=10.0, **pid_options):
        self.vision, self.make_chassis, self.clock = vision, make_chassis, clock
        self.pid = BallFollowPID(PIDConfig(**pid_options))
        self._configure_forward(forward_output, max_forward_output)
        self.lock = RLock()
        self.shutdown = Event()
        self.chassis = None
        self.active = False
        self.state, self.stop_status, self.error = 'stopped', 'not_sent', None
        self.error_x = self.output = self.forward = None
        self.roi_count = 0
        self.revision = 0
        self.sequence = self.target = self.updated = None
        self.started_after = self.forward_after = 0
        self._reset()

    def _reset(self):
        self.pid.reset()
        self.side = 0

    def _configure_forward(self, output, maximum):
        if not finite(output) or not finite(maximum) or not 0 <= output <= maximum <= 75:
            raise ValueError('Expected 0 <= forward_output <= max_forward_output <= 75')
        self.forward_output, self.max_forward_output = output, maximum

    def snapshot(self):
        with self.lock:
            return dict(active=self.active, state=self.state, stop_status=self.stop_status,
                        error=self.error, error_x=self.error_x, output=self.output, forward=self.forward,
                        roi={'count': self.roi_count, 'frames': ROI_FRAMES, 'reached': self.roi_count == ROI_FRAMES},
                        revision=self.revision, config={**asdict(self.pid.config), 'forward_output': self.forward_output,
                                                        'max_forward_output': self.max_forward_output})

    def _zero(self):
        if self.chassis is not None:
            self.stop_status = 'unconfirmed'
            self.output = self.forward = None
            self.chassis.stop()
            self.stop_status = 'sent_unverified'  # UART write only; no motor feedback
        self.output = self.forward = 0.0

    def _halt(self, state, exc=None, *, reached=False):
        self.active, self.state = False, state
        self.error_x = None
        self.error = str(exc) or type(exc).__name__ if exc is not None else None
        self._reset()
        if not reached:
            self.roi_count = 0
        try:
            self._zero()
        except Exception as stop_error:
            self.state = 'fault'
            self.error = ', '.join(filter(None, (self.error, str(stop_error) or type(stop_error).__name__)))
        self.revision += 1

    def vision_changed(self):
        with self.lock:
            if self.active:
                self._halt('lost')

    def action(self, data):
        with self.lock:
            action = data.get('action')
            if action == 'configure' and set(data) == {'action', *FIELDS, *FORWARD_FIELDS}:
                if self.active:
                    raise ValueError('Stop chassis follow before tuning')
                config = replace(self.pid.config, **{key: data[key] for key in FIELDS})
                self._configure_forward(*(data[key] for key in FORWARD_FIELDS))
                self.pid = BallFollowPID(config)
                self.revision += 1
            elif action == 'stop' and set(data) == {'action'}:
                self._halt('stopped')
            elif action == 'start' and set(data) == {'action', 'revision'}:
                if self.shutdown.is_set():
                    raise RuntimeError('Chassis follow is shutting down')
                if type(data['revision']) is not int or data['revision'] != self.revision:
                    raise ValueError('Chassis follow state changed, so refresh before starting')
                if self.stop_status == 'unconfirmed':
                    raise ValueError('Retry Stop after the last unconfirmed zero-duty write')
                if not self.active:
                    sample = self.vision.snapshot(max_age_s=self.max_age)
                    if sample['state'] != 'streaming':
                        raise ValueError('Start the camera before enabling chassis follow')
                    try:
                        if self.chassis is None:
                            self.chassis = self.make_chassis()
                        self._zero()
                    except Exception as exc:
                        self._halt('fault', exc)
                    else:
                        self._reset()
                        self.roi_count = 0
                        self.sequence, self.updated, self.target = sample.get('sequence'), self.clock(), None
                        self.started_after = self.sequence or 0
                        self.active, self.state, self.error = True, 'search', None
                        self.revision += 1
            else:
                raise ValueError('Invalid chassis follow action or fields')
            return self.snapshot()

    def tick(self):
        with self.lock:
            if not self.active:
                return
            try:
                self._step()
            except Exception as exc:
                self._halt('fault', exc)

    def _wait_for_target(self, seq, *, already_stopped=False):
        self.sequence = self.started_after = seq
        self.updated = self.clock()
        if self.state == 'search':
            return
        if not already_stopped:
            self._zero()
        self._reset()
        self.error_x = self.target = None
        self.roi_count = self.forward_after = 0
        self.state = 'search'
        self.revision += 1

    def _step(self):
        sample = self.vision.snapshot(max_age_s=self.max_age)
        if sample['state'] != 'streaming':
            self._halt('lost')
            return
        seq = sample.get('sequence')
        if type(seq) is not int:
            raise ValueError('Invalid vision frame sequence')
        if self.sequence is not None and seq < self.sequence:
            self._halt('lost')
            return
        if seq == self.sequence:
            return
        if not sample.get('found'):
            self._wait_for_target(seq)
            return
        roi, streak, width, height = (sample.get(key) for key in (
            'ball_roi', 'ball_roi_streak', 'frame_width', 'frame_height'))
        if roi is None or type(streak) is not int or streak < 0:
            raise ValueError('Invalid ball or ROI geometry')
        now = self.clock()
        dt = now - self.updated
        if dt > self.max_age and self.state != 'search':
            self._halt('lost')
            return
        if self.state != 'search' and sample.get('ball_last_missing', 0) > self.sequence:
            # Capture can see a miss and reacquire between two control ticks.
            self._wait_for_target(seq)
            return
        error_px = -roi['dx']
        self.error_x = error_px / (width / 2)
        target = (width, height, sample.get('mode'), sample.get('color'))
        self.sequence, self.updated = seq, now
        if self.state == 'forward':
            confirmed = sample.get('ball_roi_confirmed')
            if type(confirmed) is int and confirmed - self.forward_after >= ROI_FRAMES:
                self.roi_count = ROI_FRAMES
                self._halt('stopped', reached=True)
                return
            self.roi_count = min(ROI_FRAMES, streak, seq - self.forward_after) if not roi['reasons'] else 0
            self._drive(forward=self.forward_output, yaw=0.0)
            return

        self.state = 'align'
        offsets = sample['recent_x_offsets']
        if (seq - self.started_after >= ALIGN_FRAMES and len(offsets) == ALIGN_FRAMES
                and all(abs(offset) <= self.pid.config.deadzone_px for offset in offsets)):
            self._zero()  # raises on any failed stop write; never arm forward on failure
            self._reset()
            fresh = self.vision.snapshot(max_age_s=self.max_age)
            if fresh['state'] != 'streaming' or type(fresh.get('sequence')) is not int or fresh['sequence'] < seq:
                self._halt('lost')
                return
            if not fresh.get('found') or fresh.get('ball_last_missing', 0) > seq:
                self._wait_for_target(fresh['sequence'], already_stopped=True)
                return
            if fresh['sequence'] != seq:
                # The zero-write sequence can span frames; recheck alignment before arming.
                if (len(fresh['recent_x_offsets']) != ALIGN_FRAMES or not all(
                        abs(offset) <= self.pid.config.deadzone_px for offset in fresh['recent_x_offsets'])):
                    self.revision += 1
                    return
            self.sequence = self.forward_after = fresh['sequence']
            self.updated = self.clock()
            self.state = 'forward'
            self.revision += 1
            return  # require a new fresh frame before the first forward command
        side = 0 if abs(error_px) <= self.pid.config.deadzone_px else (1 if error_px > 0 else -1)
        if side != self.side or target != self.target:
            self._reset()
        self.side, self.target = side, target
        yaw = self.pid.update(self.error_x, max(0.001, dt)) if side else 0.0
        if not finite(yaw) or abs(yaw) > self.pid.config.max_output:
            raise ValueError('Invalid yaw PID output')
        if yaw * side <= 0:
            yaw = 0.0  # derivative braking must not turn away from the target
        elif self.pid.config.deadzone_px:
            deadzone = self.pid.config.deadzone_px
            yaw *= min(1.0, (abs(error_px) - deadzone) / deadzone)
        self._drive(forward=0.0, yaw=yaw)

    def _drive(self, *, forward, yaw):
        # Percentages are wheel-equivalent inputs, not measured chassis velocities.
        radius = GEOMETRY.wheel_radius_m
        arm = GEOMETRY.wheelbase_x_m + GEOMETRY.wheelbase_y_m
        wheels = mecanum_inverse(forward * radius, 0, yaw * radius / arm, GEOMETRY)
        limited = normalize_wheels(wheels, MAX_WHEEL_OUTPUT)
        scale = max(map(abs, limited)) / max(map(abs, wheels)) if any(wheels) else 1.0
        if any(limited) or self.forward or self.output:
            self.stop_status = 'not_sent'
            self.chassis.set_wheel_duty(*limited)
        self.forward, self.output = forward * scale, yaw * scale
        self.revision += 1

    def __enter__(self):
        self.worker = Thread(target=self._run, name='ball-follow-x', daemon=True)
        self.worker.start()
        return self

    def _run(self):
        while not self.shutdown.wait(self.period):
            self.tick()

    def __exit__(self, *_):
        self.shutdown.set()
        self.worker.join()
        with self.lock:
            if self.active or self.stop_status == 'unconfirmed':
                self._halt('stopped')
            if self.stop_status == 'unconfirmed':
                raise RuntimeError(f'Chassis physical state unknown on shutdown: {self.error}')