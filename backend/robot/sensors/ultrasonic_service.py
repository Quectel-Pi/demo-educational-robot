"""One lazy I²C sampler for the M2 ultrasonic sensor."""

from contextlib import ExitStack
from threading import Event, Lock, Thread
import time

from .line_sensors import I2CUltrasonicSensor, open_bus


class UltrasonicService:
    bus = 3
    address = 0x77
    period = 0.2
    stale_s = 0.6

    def __init__(self, *, clock=time.monotonic, wall_clock=time.time):
        self._clock, self._wall_clock = clock, wall_clock
        self._lifecycle, self._lock = Lock(), Lock()
        self._io_lock = Lock()
        self._sensor = None
        self._light_last_sent = [None, None]
        self._stop = Event()
        self._thread = None
        self._closed = False
        self._active = False
        self._state, self._error = 'idle', None
        self._distance = self._timestamp = self._sampled = None
        self._sequence, self._fps = 0, 0.0

    def snapshot(self):
        with self._lock:
            age = None if self._sampled is None else self._clock() - self._sampled
            stale = age is not None and not 0 <= age < self.stale_s
            fresh = self._active and self._state == 'measuring' and age is not None and not stale
            valid = fresh and self._distance is not None
            return dict(active=self._active, state='error' if stale else self._state,
                        distance_mm=self._distance if valid else None, valid=valid,
                        timestamp=self._timestamp if fresh else None, age_s=age if fresh else None,
                        sequence=self._sequence, fps=self._fps if fresh else 0.0,
                        bus=self.bus, address=self.address, light_last_sent=self._light_last_sent.copy(),
                        error='Sample expired' if stale else self._error)

    def action(self, data):
        if data.get('action') == 'light' and data.keys() == {'action', 'target', 'rgb'}:
            self.set_light(data['target'], data['rgb'])
            return self.snapshot()
        if set(data) != {'action'} or data['action'] not in ('start', 'stop'):
            raise ValueError('Expected start, stop or light with target and rgb')
        with self._lifecycle:
            if data['action'] == 'start':
                if self._closed:
                    raise RuntimeError('Ultrasonic service is closed')
                if self._thread is None or not self._thread.is_alive():
                    self._stop.clear()
                    self._publish(True, 'measuring')
                    self._thread = Thread(target=self._run, name='ultrasonic-sampling', daemon=True)
                    try:
                        self._thread.start()
                    except RuntimeError as exc:
                        self._publish(False, 'error', str(exc))
                        raise
            else:
                self._stop_locked()
            return self.snapshot()

    def set_light(self, target, rgb):
        targets = {'1': (0,), '2': (1,), 'all': (0, 1)}
        if not isinstance(target, str) or target not in targets:
            raise ValueError('Expected ultrasonic light target 1, 2 or all')
        if (not isinstance(rgb, (list, tuple)) or len(rgb) != 3
                or any(type(value) is not int or not 0 <= value <= 255 for value in rgb)):
            raise ValueError('Expected three integer RGB channels from 0 to 255')
        color, indices = tuple(rgb), targets[target]
        with self._lifecycle, self._io_lock:
            if self._closed:
                raise RuntimeError('Ultrasonic service is closed')
            try:
                if self._sensor is not None:
                    self._sensor.set_rgb(indices, color)
                else:
                    with open_bus(self.bus) as bus:
                        I2CUltrasonicSensor(bus, self.address).set_rgb(indices, color)
            except OSError as exc:
                raise OSError(f'Ultrasonic RGB write failed, and the setting may be partial: {exc}') from exc
            with self._lock:
                for index in indices:
                    self._light_last_sent[index] = color

    def _publish(self, active, state, error=None, distance=None, sampled=None, timestamp=None):
        with self._lock:
            if active and self._stop.is_set():
                return
            self._fps = (1 / (sampled - self._sampled)
                         if sampled is not None and self._sampled is not None and sampled > self._sampled else 0.0)
            self._active, self._state, self._error = active, state, error
            self._distance, self._sampled, self._timestamp = distance, sampled, timestamp
            if sampled is not None or (active and state == 'error'):
                self._sequence += 1

    def _run(self):
        try:
            stack = ExitStack()
            try:
                with self._io_lock:
                    sensor = I2CUltrasonicSensor(stack.enter_context(open_bus(self.bus)), self.address)
                    self._sensor = sensor
                deadline = self._clock()
                while not self._stop.is_set():
                    try:
                        with self._io_lock:
                            distance = sensor.read_distance_mm()
                        if type(distance) is not int or distance < 0:
                            raise ValueError('Invalid distance')
                    except (OSError, ValueError) as exc:
                        self._publish(True, 'error', str(exc))
                    else:
                        # The observed all-ones reading is not a usable distance, even though I²C succeeded.
                        self._publish(True, 'measuring', distance=None if distance == 0xFFFF else distance,
                                      sampled=self._clock(), timestamp=self._wall_clock())
                    now = self._clock()
                    deadline += self.period
                    if deadline <= now:
                        deadline = now + self.period
                    self._stop.wait(deadline - now)
            finally:
                with self._io_lock:
                    self._sensor = None
                    stack.close()
        except Exception as exc:
            if not self._stop.is_set():
                self._publish(False, 'error', str(exc))

    def _stop_locked(self):
        self._stop.set()
        self._publish(False, 'stopped')
        if self._thread is not None and self._thread.ident is not None:
            self._thread.join()
        self._thread = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        with self._lifecycle:
            self._closed = True
            self._stop_locked()