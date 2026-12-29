# Copyright 2026 Quectel Wireless Solutions Co., Ltd.
# SPDX-License-Identifier: Apache-2.0
"""Adapted from Line's Model A duty control, turning and mecanum geometry."""

from dataclasses import dataclass
import math
import time


@dataclass(frozen=True)
class MecanumGeometry:
    wheel_radius_m: float = 0.03
    wheelbase_x_m: float = 0.10
    wheelbase_y_m: float = 0.10


def mecanum_inverse(vx_mps, vy_mps, wz_rps, geom=MecanumGeometry()):
    """Return FL/FR/RL/RR in rad/s; +x forward, +y left, +yaw CCW."""
    r = max(1e-6, geom.wheel_radius_m)
    yaw = (geom.wheelbase_x_m + geom.wheelbase_y_m) * wz_rps
    return ((vx_mps - vy_mps - yaw) / r, (vx_mps + vy_mps + yaw) / r,
            (vx_mps + vy_mps - yaw) / r, (vx_mps - vy_mps + yaw) / r)


def normalize_wheels(wheels, max_abs=1.0):
    peak = max(map(abs, wheels))
    return tuple(value * (max_abs / peak) for value in wheels) if 0 < max_abs < peak else wheels


def mix_forward_turn_duty(base_duty, turn_duty, forward_scale=1.0, *, allow_inner_reverse=False):
    """Line duty mixer (not the mecanum velocity-to-wheel conversion)."""
    if not all(map(math.isfinite, (base_duty, turn_duty, forward_scale))) or not 0 <= forward_scale <= 1:
        raise ValueError('Invalid duty or forward scale')
    base = base_duty * forward_scale
    turn = turn_duty if allow_inner_reverse else max(-abs(base), min(abs(base), turn_duty))
    return base - turn, base + turn, base - turn, base + turn


class MotorCommunicationError(RuntimeError):
    """A UART request failed; physical motor state is not known."""


class Chassis:
    def __init__(self, board, *, sleep=time.sleep):
        self._board = board
        self._sleep = sleep

    def set_wheel_duty(self, fl, fr, rl, rr):
        values = (fl, fr, rl, rr)
        if not all(map(math.isfinite, values)):
            raise ValueError('Four finite wheel duties are required')
        commands = []
        for channel, duty, invert in zip((1, 2, 3, 4), values, (True, False, True, False)):
            bounded = max(-100.0, min(100.0, -duty if invert else duty))
            compensated = math.copysign(15.0 + abs(bounded) * 0.85, bounded) if bounded else 0.0
            commands.append([channel, max(-80.0, min(80.0, compensated))])
        try:
            self._board.set_motor_duty(commands)
        except Exception as exc:
            raise MotorCommunicationError(f'Motor duty write failed: {exc}') from exc

    def stop(self):
        """Send four zero-duty commands, including retries after failed writes."""
        first_error = None
        for attempt in range(4):
            try:
                self.set_wheel_duty(0, 0, 0, 0)
            except MotorCommunicationError as exc:
                first_error = first_error or exc
            if attempt < 3:
                self._sleep(0.03)
        if first_error is not None:
            raise first_error