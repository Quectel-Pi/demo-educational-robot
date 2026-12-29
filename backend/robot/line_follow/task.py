"""Continuous line control over the vision service's shared, versioned frames."""

from copy import deepcopy
from threading import Event, RLock, Thread
import time

from .controller import LineFollower


LIMITS = dict(base_duty=100, turn_limit=100, kp=100, ki=100, kd=100)


class LineConflict(RuntimeError):
    pass


class LineTask:
    def __init__(self, vision, make_chassis, config, *, clock=time.monotonic):
        self.vision, self.make_chassis, self.clock = vision, make_chassis, clock
        self.config = deepcopy(config)
        self.lock, self.shutdown = RLock(), Event()
        self.worker = self.controller = self.owner = None
        self.active = False
        self.state, self.stop_status, self.error = 'stopped', 'not_sent', None

    def snapshot(self):
        with self.lock:
            control = self.config['control']
            controller = self.controller if self.active else None
            path = controller.path if controller else None
            return dict(active=self.active, state=self.state, stop_status=self.stop_status, error=self.error,
                        offset=controller.error if controller else None, turn=controller.turn if controller else None,
                        heading=path.heading_deg if path else None, curvature=path.curvature_px_inv if path else None,
                        config=dict(base_duty=control['base_duty'], turn_limit=control['turn_duty_max'],
                                    **{key: control['pid'][key] for key in ('kp', 'ki', 'kd')}))

    def blocks_control(self):
        with self.lock:
            return self.active or self.stop_status == 'unconfirmed'

    def owned(self, token):
        with self.lock:
            return self.snapshot() if token is self.owner else None

    def configure(self, data):
        if set(data) != LIMITS.keys() or any(type(data[key]) not in (int, float) or not 0 <= data[key] <= limit
                                             for key, limit in LIMITS.items()):
            raise ValueError('Expected finite duty and PID parameters between 0 and 100')
        with self.lock:
            if self.stop_status == 'unconfirmed':
                raise LineConflict('Retry motor Stop before tuning')
            previous = (self.controller.chassis, self.owner) if self.active else None
            if previous is not None:
                self.stop()
            control = self.config['control']
            control.update(base_duty=data['base_duty'], turn_duty_max=data['turn_limit'])
            control['pid'].update({key: data[key] for key in ('kp', 'ki', 'kd')})
            if previous is not None:
                self._arm(*previous, self.vision.snapshot().get('sequence'))
            return self.snapshot()

    def start(self, owner):
        with self.lock:
            if self.shutdown.is_set() or self.stop_status == 'unconfirmed':
                raise LineConflict('Line following is closed or motor stop is unconfirmed, so retry Stop')
            if self.active:
                if self.owner is not owner:
                    raise LineConflict('Line following is owned by another task')
                return self.snapshot()
            status = self.vision.snapshot()
            if status.get('task') != 'line' or not status.get('enabled') or status['state'] in ('error', 'stale'):
                raise LineConflict('Open a working camera before starting line following')
            self._arm(self.make_chassis(), owner, status.get('sequence'))
            return self.snapshot()

    def _arm(self, chassis, owner, sequence):
        self.controller = LineFollower(chassis, self.config)
        self.owner = owner
        self.sequence, self.previous = sequence, None
        self.started = self.clock()
        self.active, self.state, self.stop_status, self.error = True, 'ACQUIRING_LINE', 'not_sent', None

    def _halt(self, state, error=None):
        self.active, self.state, self.error = False, state, str(error) if error else None
        if self.controller is not None:
            self.stop_status = 'unconfirmed'
            try:
                self.controller.chassis.stop()
            except Exception as exc:
                self.state = 'fault'
                self.error = ', '.join(filter(None, (self.error, f'Motor stop unconfirmed: {exc}')))
                return
            self.controller = None
            self.stop_status = 'sent_unverified'

    def stop(self, *, owner=None):
        with self.lock:
            if owner is not None and owner is not self.owner:
                return self.snapshot()
            self._halt('stopped')
            if self.stop_status == 'unconfirmed':
                raise RuntimeError(self.error)
            self.owner = None
            return self.snapshot()

    def tick(self):
        with self.lock:
            if not self.active:
                return
            try:
                frame = self.vision.line_frame()
                stale = self.vision.stale_s
                now = self.clock()
                if frame is None:
                    camera = self.vision.snapshot()
                    if camera['state'] in ('off', 'error', 'stale') or now - self.started > stale:
                        raise TimeoutError(camera.get('message') or 'No fresh line frame')
                    return
                when, sequence, shape, features = frame
                if not 0 <= now - when <= stale or (self.previous is not None and when - self.previous > stale):
                    raise TimeoutError('Camera frame deadline exceeded')
                if sequence == self.sequence:
                    return
                dt = 1 / self.vision.camera_config['fps'] if self.previous is None else when - self.previous
                self.sequence, self.previous = sequence, when
                self.stop_status = 'not_sent'
                self.state = self.controller.step_detection(features, shape, dt)
                if self.state == 'END_OF_LINE':
                    self._halt(self.state)
            except Exception as exc:
                self._halt('fault', exc)

    def __enter__(self):
        self.worker = Thread(target=self._run, name='line-follow', daemon=True)
        self.worker.start()
        return self

    def _run(self):
        interval = min(.025, .5 / self.vision.camera_config['fps'])
        while not self.shutdown.wait(interval):
            self.tick()

    def __exit__(self, *_):
        self.shutdown.set()
        try:
            self.stop()
        finally:
            if self.worker is not None:
                self.worker.join()