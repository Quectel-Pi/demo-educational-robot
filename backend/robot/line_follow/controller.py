# Copyright 2026 Quectel Wireless Solutions Co., Ltd.
# SPDX-License-Identifier: Apache-2.0
"""Adapted from the enabled camera/duty branch of Line's TrackingRuntime."""

import math
import time

from ..motion.chassis import mix_forward_turn_duty
from ..vision.line_detection import detect_line, normalized_error, vision_config_from_dict
from .line_geometry import PathGeometryEstimator, path_geometry_config_from_dict
from .line_pid import PID, PIDConfig
from .line_speed import CurveSpeedController, speed_control_config_from_dict
from .line_temporal import TemporalPathFilter
from .line_turning import (combine_line_errors, combine_pid_and_heading,
                           line_offset_to_turn_input, path_lookahead_error)


class LineFollower:
    def __init__(self, chassis, config):
        self.chassis = chassis
        self.vision = vision_config_from_dict(config['vision'])
        if not self.vision.calibration_ready:
            raise ValueError('Ground ROI and tape-width calibration required, motors locked')
        self.control = config['control']
        self.pid = PID(PIDConfig(**self.control['pid']))
        self.temporal = TemporalPathFilter(
            max_center_shift_norm_per_s=self.control['temporal_max_center_shift_norm_per_s'],
            confirm_frames=self.control['line_acquire_frames'],
            max_uncertain_frames=self.control['temporal_max_uncertain_frames'],
        )
        self.geometry_config = path_geometry_config_from_dict(config['path_geometry'])
        self.geometry = PathGeometryEstimator(self.geometry_config)
        self.speed = CurveSpeedController(speed_control_config_from_dict(
            self.control['speed_control'], curve_threshold_px_inv=self.geometry_config.curve_threshold_px_inv,
        ))
        self.state = 'ACQUIRING_LINE'
        self._lost = 0
        self._seen = False
        self._moving = False
        self.error = self.turn = None
        self.path = None

    def step(self, image, dt):
        features, _ = detect_line(image, self.vision)
        return self.step_detection(features, image.shape[:2], dt)

    def step_detection(self, features, shape, dt):
        if self.state == 'END_OF_LINE':
            return self.state
        if not math.isfinite(dt) or dt <= 0:
            raise ValueError('Invalid camera frame interval')
        height, width = shape
        temporal = self.temporal.update(features, frame_width=width, dt=dt)
        geometry = self.geometry.update(
            features.centerline if features.state == temporal.state == 'VALID' else (),
            frame_width=width, frame_height=height,
        )
        self.path = geometry
        self.error = self.turn = None
        control = self.control
        self._lost = self._lost + 1 if self._seen and features.state == 'LOST' else 0
        if not (features.state == temporal.state == 'VALID' and temporal.center_x is not None
                and features.ok_near and features.consistent):
            if self._moving:
                self.chassis.stop()
                self._moving = False
            self.pid.reset()
            self.speed.reset()
            if self._lost >= control['near_lost_stop_frames']:
                self.temporal.reset()
                self.state = 'END_OF_LINE'
            elif features.state == 'VALID':
                self.state = 'ACQUIRING_LINE'
            else:
                self.state = 'LINE_LOST' if self._seen else 'WAITING_LINE'
            return self.state

        near, far = features.roi_near, features.roi_far
        reference = width / 2.0
        far_weight = control['far_line_weight']
        if features.centerline:
            error = path_lookahead_error(features.centerline, near_y=near.y + near.h / 2,
                                         far_y=far.y + far.h / 2, far_line_weight=far_weight,
                                         reference_x=reference, half_width=near.w / 2)
        else:
            near_error = normalized_error(temporal.center_x, reference, near.w / 2)
            far_error = (normalized_error(features.x_far, reference, far.w / 2)
                         if features.ok_far and features.x_far is not None else None)
            error = combine_line_errors(near_error, far_error, far_weight)
        if not self._moving:
            self.pid.reset()
        output, _ = combine_pid_and_heading(self.pid.update(line_offset_to_turn_input(error), dt),
                                            geometry.heading_deg, control['heading_gain'],
                                            control['heading_feedback_limit'])
        target_scale = self.speed.target_scale(geometry.curvature_px_inv,
                                               curve_threshold_px_inv=self.geometry_config.curve_threshold_px_inv,
                                               path_valid=geometry.valid)
        scale = self.speed.update(target_scale, dt)
        if features.x_far is None:
            scale *= control['near_only_speed_scale']
        turn = output * control['turn_duty_max']
        base = control['base_duty']
        heading, curvature = geometry.heading_deg, geometry.curvature_px_inv
        sharp = (geometry.valid and heading is not None and curvature is not None
                 and abs(heading) >= 45.0 and abs(curvature) >= 1.15 * self.speed.config.full_curve_px_inv
                 and turn * heading < 0 and abs(turn) > base * scale)
        self.chassis.set_wheel_duty(*mix_forward_turn_duty(base, turn, scale, allow_inner_reverse=sharp))
        self.error, self.turn = error, turn
        self._moving = self._seen = True
        self.state = 'TRACKING'
        return self.state

    def run(self, camera, *, fps, stale_s, on_state=print, clock=time.monotonic):
        """Consume one already-open camera; never reopen or rearm on failure."""
        previous = None
        try:
            if not math.isfinite(fps) or not math.isfinite(stale_s) or fps <= 0 or stale_s <= 0:
                raise ValueError('Invalid camera FPS or frame timeout')
            while self.state != 'END_OF_LINE':
                started = clock()
                frame = camera.read()
                dt = 1 / fps if previous is None else frame.monotonic - previous
                old = self.state
                age = clock() - frame.monotonic
                if not 0 <= age <= stale_s or dt > stale_s or frame.monotonic - started > stale_s:
                    raise TimeoutError('Camera frame deadline exceeded')
                previous = frame.monotonic
                self.step(frame.image, dt)
                if old != self.state:
                    on_state(self.state)
        finally:
            self.chassis.stop()