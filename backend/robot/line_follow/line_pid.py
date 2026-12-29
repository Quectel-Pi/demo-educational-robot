# Copyright 2026 Quectel Wireless Solutions Co., Ltd.
# SPDX-License-Identifier: Apache-2.0
"""PID controller for visual line following, adapted from the Line PID controller."""

from dataclasses import dataclass
import math


@dataclass(frozen=True)
class PIDConfig:
    kp: float = 2.5
    ki: float = 0.0
    kd: float = 0.15
    integral_limit: float = 0.5
    output_limit: float = 1.0
    derivative_filter_alpha: float = 1.0
    output_smoothing_alpha: float = 1.0
    large_error_threshold: float = 0.125
    large_error_gain: float = 1.0


class PID:
    def __init__(self, cfg=PIDConfig()):
        self._cfg = cfg
        self.reset()

    def reset(self):
        self._integral = 0.0
        self._prev_error = None
        self._filtered_derivative = None
        self._prev_output = 0.0

    def update(self, error, dt):
        if not math.isfinite(error) or not math.isfinite(dt):
            raise ValueError('PID requires finite error and dt')
        if dt <= 0:
            return 0.0
        cfg = self._cfg
        previous_integral = self._integral
        self._integral += error * dt
        if cfg.integral_limit > 0:
            self._integral = max(-cfg.integral_limit, min(self._integral, cfg.integral_limit))

        derivative = 0.0
        if self._prev_error is not None:
            derivative = (error - self._prev_error) / dt
            alpha = self._bounded_alpha(cfg.derivative_filter_alpha)
            if self._filtered_derivative is not None:
                derivative = alpha * derivative + (1.0 - alpha) * self._filtered_derivative
        self._prev_error, self._filtered_derivative = error, derivative

        gain = cfg.large_error_gain if abs(error) >= cfg.large_error_threshold else 1.0
        pd = gain * (cfg.kp * error + cfg.kd * derivative)
        output = pd + cfg.ki * self._integral
        if cfg.output_limit > 0:
            limit = cfg.output_limit
            drive = cfg.ki * error
            if (output > limit and drive > 0) or (output < -limit and drive < 0):
                self._integral = previous_integral
                output = pd + cfg.ki * self._integral
            output = max(-limit, min(limit, output))
        alpha = self._bounded_alpha(cfg.output_smoothing_alpha)
        self._prev_output = alpha * output + (1.0 - alpha) * self._prev_output
        return self._prev_output

    @staticmethod
    def _bounded_alpha(value):
        return max(0.0, min(1.0, value)) if math.isfinite(value) else 1.0