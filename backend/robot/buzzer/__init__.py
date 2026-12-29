"""Expansion-board buzzer commands; no board-side state or completion feedback."""

from threading import Lock

from ..hardware.m2_board import get_board


class BuzzerConflict(RuntimeError):
    pass


class BuzzerWriteError(RuntimeError):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


def _integer(name, value, minimum):
    if type(value) not in (int, float) or not minimum <= value <= 65535 or int(value) != value:
        raise ValueError(f'{name} must be an integer in [{minimum}, 65535] (protocol range)')
    return int(value)


def _seconds(name, value, minimum_ms):
    if (type(value) not in (int, float) or not 0 <= value < 65.536
            or not minimum_ms <= int(value * 1000) <= 65535):
        raise ValueError(f'{name} must encode as {minimum_ms}–65535 milliseconds (protocol range)')
    return value  # The vendor SDK truncates to milliseconds once, after receiving seconds.


class Buzzer:
    def __init__(self, board_factory=get_board):
        self._board_factory = board_factory
        self._lock = Lock()
        self._last_sent = None
        self._status = 'unknown'
        self._owner = None
        self._closed = False

    def _snapshot(self):
        return {'last_sent': self._last_sent, 'status': self._status}

    def snapshot(self):
        with self._lock:
            return self._snapshot()

    def _write(self, command, status_on_error, *args):
        try:
            self._board_factory().set_buzzer(*args)
        except Exception as exc:
            self._status = status_on_error
            message = '停止未确认 / Buzzer stop unconfirmed' if status_on_error == 'stop_unconfirmed' else 'Buzzer command write failed'
            raise BuzzerWriteError(f'{message}: {exc}', status_on_error) from exc
        self._last_sent = command
        self._status = 'sent_unverified'

    def _stop(self):
        self._write({'mode': 'stop', 'kind': 'stop'}, 'stop_unconfirmed', 1000, 0.0, 0.0, 1)
        self._owner = None

    def action(self, data, *, owner=None):
        action = data.get('action')
        fields = set(data)
        if action == 'intermittent' and fields == {'action', 'freq', 'on_time', 'off_time', 'repeat'}:
            freq = _integer('freq', data['freq'], 1)
            on = _seconds('on_time', data['on_time'], 1)
            off = _seconds('off_time', data['off_time'], 0)
            repeat = _integer('repeat', data['repeat'], 0)
            command = dict(mode=action, kind='infinite' if repeat == 0 else 'finite',
                           freq=freq, on_time=on, off_time=off, repeat=repeat)
        elif action == 'continuous' and fields == {'action', 'freq'}:
            freq = _integer('freq', data['freq'], 1)
            on, off, repeat = 0.5, 0.0, 0
            command = dict(mode=action, kind='infinite', freq=freq)
        elif action == 'stop' and fields == {'action'}:
            with self._lock:
                if self._closed:
                    raise BuzzerConflict('Buzzer controller is closed')
                if owner is not None and self._owner not in (None, owner):
                    raise BuzzerConflict('Another controller owns the buzzer, so use the panel Stop')
                self._stop()  # Panel Stop is an explicit global override, even at startup.
                return self._snapshot()
        else:
            raise ValueError('Invalid buzzer action or parameters')

        with self._lock:
            if self._closed:
                raise BuzzerConflict('Buzzer controller is closed')
            token = owner if owner is not None else self
            if self._owner is not None:
                if self._owner != token and (self._status != 'sent_unverified' or self._last_sent['kind'] == 'infinite'):
                    raise BuzzerConflict('Another controller owns the buzzer, so use the panel Stop')
                self._stop()  # Do not rely on overwriting or queueing in firmware.
            elif self._status == 'stop_unconfirmed':
                self._stop()
            self._owner = token  # A failed write may have partially reached the board.
            self._write(command, 'write_failed', freq, on, off, repeat)
            return self._snapshot()

    def keeps_running(self, owner):
        with self._lock:
            return (self._owner == owner and self._last_sent is not None
                    and self._last_sent['kind'] == 'infinite')

    def stop_owned(self, owner):
        with self._lock:
            if self._owner == owner:
                self._stop()

    def close(self):
        with self._lock:
            self._closed = True
            if self._owner is not None or self._status == 'stop_unconfirmed':
                self._stop()