"""One lazy SDK Board per process; serialize actuator calls on its UART."""

import os
import socket
import sys
from threading import Lock


class M2Board:
    def __init__(self, board):
        self._board = board
        self._writes = Lock()

    def pwm_servo_set_position(self, duration, positions):
        with self._writes:
            self._board.pwm_servo_set_position(duration, positions)

    def set_motor_duty(self, duties):
        with self._writes:
            self._board.set_motor_duty(duties)

    def set_rgb(self, pixels):
        with self._writes:
            self._board.set_rgb(pixels)

    def set_buzzer(self, freq, on_time, off_time, repeat=1):
        with self._writes:
            self._board.set_buzzer(freq, on_time, off_time, repeat)


_creation = Lock()
_board = None
_uart_claim = None
_settings = None
_linux = sys.platform == 'linux'


def get_board(device='/dev/ttyS1', baudrate=1_000_000):
    """The SDK receiver has no public shutdown; retain ownership until process exit."""
    global _board, _uart_claim, _settings
    if not _linux:
        raise RuntimeError('The M2 UART is available only on Linux')
    device = os.path.realpath(device)
    with _creation:
        if _board is not None:
            if _settings != (device, baudrate):
                raise RuntimeError('UART is already open with different settings')
            return _board

        # Linux abstract socket: cooperating processes cannot claim the same
        # UART, and the kernel releases the name without a lock file on exit.
        claim = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        try:
            try:
                claim.bind('\0educational-robot-uart:' + device)
            except OSError as exc:
                raise RuntimeError(f'Cannot claim {device}, so stop the Web backend or other test first: {exc}') from exc
            from backend.vendor.hiwonder.ros_robot_controller_sdk import Board

            _board = M2Board(Board(device=device, baudrate=baudrate))
        except BaseException:
            claim.close()
            raise
        _settings = (device, baudrate)
        _uart_claim = claim
        return _board