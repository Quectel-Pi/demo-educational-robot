"""Tilt target control using a caller-owned Hiwonder Board."""

from dataclasses import dataclass
from typing import Protocol


def angle_to_pulse_us(angle_deg: float) -> int:
    """Convert a nominal 0–180° angle to an integer pulse; does not send."""
    if type(angle_deg) not in (int, float) or not 0 <= angle_deg <= 180:
        raise ValueError('换算角度必须在 0～180° 内')
    return round(500 + angle_deg * 2000 / 180)


def pulse_us_to_angle(pulse_us: int) -> float:
    """Convert 500–2500 μs to a nominal angle, not position feedback."""
    if type(pulse_us) is not int or not 500 <= pulse_us <= 2500:
        raise ValueError('换算脉宽必须为 500～2500 μs 的整数')
    return (pulse_us - 500) * 180 / 2000


MIN_ANGLE_DEG = 10
MAX_ANGLE_DEG = 160
MIN_PULSE_US = angle_to_pulse_us(MIN_ANGLE_DEG)
MAX_PULSE_US = angle_to_pulse_us(MAX_ANGLE_DEG)


class PwmBoard(Protocol):
    def pwm_servo_set_position(self, duration: float, positions: list[list[int]]) -> None: ...


@dataclass(frozen=True)
class TiltConfig:
    channel: int = 1
    min_us: int = MIN_PULSE_US
    max_us: int = MAX_PULSE_US
    duration_s: float = 0.2

    def __post_init__(self) -> None:
        if type(self.channel) is not int or self.channel not in (1, 2):
            raise ValueError('PWM 通道必须为 1 或 2')
        if any(type(value) is not int for value in (self.min_us, self.max_us)):
            raise ValueError('脉宽配置必须为整数微秒')
        if not MIN_PULSE_US <= self.min_us < self.max_us <= MAX_PULSE_US:
            raise ValueError(f'脉宽上下限必须有序，且只能在正式限幅 {MIN_PULSE_US}～{MAX_PULSE_US} μs 内缩小')
        if type(self.duration_s) not in (int, float) or not 0.001 <= self.duration_s <= 65.535:
            raise ValueError('动作时间必须为 0.001～65.535 秒（SDK 使用 16 位毫秒）')


class TiltCommunicationError(RuntimeError):
    """The SDK call raised; the command may or may not have reached the board."""


class TiltController:
    def __init__(self, board: PwmBoard, config: TiltConfig = TiltConfig()):
        self._board = board
        self._config = config
        self._last_target_us: int | None = None

    @property
    def last_target_us(self) -> int | None:
        """Last target for which the SDK call returned normally, not position feedback."""
        return self._last_target_us

    @property
    def last_target_angle_deg(self) -> float | None:
        """Nominal angle calculated from the last sent pulse, not feedback."""
        if self._last_target_us is None:
            return None
        return pulse_us_to_angle(self._last_target_us)

    def set_angle(self, angle_deg: float) -> int:
        """Set a nominal angle and return the clamped pulse sent to the SDK."""
        if type(angle_deg) not in (int, float) or not -float('inf') < angle_deg < float('inf'):
            raise ValueError('目标角度必须为有限数值')
        angle = max(MIN_ANGLE_DEG, min(MAX_ANGLE_DEG, angle_deg))
        cfg = self._config
        target = max(cfg.min_us, min(cfg.max_us, angle_to_pulse_us(angle)))
        try:
            self._board.pwm_servo_set_position(cfg.duration_s, [[cfg.channel, target]])
        except Exception as exc:
            raise TiltCommunicationError(f'PWM {cfg.channel} 目标 {target} μs 发送异常：{exc}') from exc
        self._last_target_us = target
        return target