"""Independent PID for the camera's normalized horizontal error."""

from dataclasses import dataclass
import math


def finite(value):
    try:
        return type(value) in (float, int) and math.isfinite(value)
    except OverflowError:
        return False


@dataclass(frozen=True)
class PIDConfig:
    kp: float = 0.5
    ki: float = 0.0
    kd: float = 2.2
    deadzone_px: float = 10.0
    max_output: float = 20.0  # percent before the chassis deadband compensation
    integral_limit: float = 0.5
    derivative_alpha: float = 0.25
    output_alpha: float = 0.35

    def __post_init__(self):
        for key, low, high in (
            ('kp', 0, 100), ('ki', 0, 100), ('kd', 0, 100), ('deadzone_px', 0, 1000),
            ('max_output', 1, 75), ('integral_limit', 0, 10),
            ('derivative_alpha', 0, 1), ('output_alpha', 0, 1),
        ):
            value = getattr(self, key)
            if not finite(value) or not low <= value <= high:
                raise ValueError(f'{key}: expected a number in [{low}, {high}]')


class BallFollowPID:
    def __init__(self, config=PIDConfig()):
        self.config = config
        self.reset()

    def reset(self):
        self.integral = self.derivative = self.output = 0.0
        self.previous = None

    def update(self, error, dt):
        if not finite(error) or not finite(dt) or dt <= 0:
            raise ValueError('PID requires finite error and positive finite dt')
        cfg = self.config
        slope = (error - self.previous) / dt if self.previous is not None else 0.0
        derivative = cfg.derivative_alpha * slope + (1 - cfg.derivative_alpha) * self.derivative
        integral = (max(-cfg.integral_limit, min(cfg.integral_limit, self.integral + error * dt))
                    if cfg.ki else 0.0)
        pd = cfg.kp * error + cfg.kd * derivative
        raw = pd + cfg.ki * integral
        if not all(map(finite, (slope, derivative, pd, raw))):
            raise ValueError('Non-finite PID calculation')
        if abs(raw) > cfg.max_output and raw * error > 0:
            integral = self.integral  # prevent windup while pushing into saturation
            raw = pd + cfg.ki * integral
        bounded = max(-cfg.max_output, min(cfg.max_output, raw))
        self.output = cfg.output_alpha * bounded + (1 - cfg.output_alpha) * self.output
        self.integral, self.derivative, self.previous = integral, derivative, error
        return self.output