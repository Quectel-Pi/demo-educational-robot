"""Shared CPU vision service; capture is opt-in and owned by one worker.

Provides detection, frame annotation and color calibration. Images are encoded on demand.
"""

import base64
from collections import OrderedDict, deque
from copy import deepcopy
from dataclasses import asdict, replace
import threading
import time

import cv2

from . import CAMERA_CONTROLS_PATH, VISION_CONFIG_PATH
from .ball_roi import ROI_FRAMES, assess_ball_roi
from .calibration import edit_colors, preview_mask, read_config, sample_lab, write_config
from .camera import Camera
from .camera_controls import CameraControls
from .color_tracking import ColorDetector, Detection, lab_bounds
from .line_detection import detect_line, vision_config_from_dict


class StaleFrame(ValueError):
    pass


def annotate(image, result, palette):
    """The reference preview's crosshair, enclosing circle, center and label."""
    height, width = image.shape[:2]
    cv2.line(image, (width // 2, 0), (width // 2, height - 1), (255, 255, 255), 1)
    cv2.line(image, (0, height // 2), (width - 1, height // 2), (255, 255, 255), 1)
    if result.found:
        point = round(result.center_x), round(result.center_y)
        color = palette.get(result.color, (0, 255, 255))
        cv2.circle(image, point, round(result.radius), color, 2)
        cv2.circle(image, point, 4, color, -1)
        cv2.putText(image, result.color, (12, 27), cv2.FONT_HERSHEY_SIMPLEX, .7, color, 2)


class VisionService:
    def __init__(self, config_path=VISION_CONFIG_PATH, *, controls_path=None,
                 camera_factory=Camera, detector_factory=ColorDetector,
                 controls_factory=CameraControls, line_vision=None):
        self.config_path = config_path
        self.config = read_config(config_path)
        self.camera_config = deepcopy(self.config['camera'])
        self._detector_factory = detector_factory
        self._camera_factory = camera_factory
        self.detector = detector_factory(**self.config['detector'])
        self.palette = self.draw_palette(self.config['detector']['ranges'])
        self.stale_s = float(self.config.get('stale_s', 1.0))
        if not .1 <= self.stale_s <= 10:
            raise ValueError('stale_s must be within 0.1–10 seconds')
        self.camera_controls = controls_factory(
            self.camera_config['device'], controls_path if controls_path is not None else CAMERA_CONTROLS_PATH)
        self.cv = threading.Condition()
        self.edit_lock = threading.Lock()
        self.encode_lock = threading.Lock()
        self.encoded = OrderedDict()
        self.enabled = self.closed = self.capturing = False
        self.generation = self.mode_version = self.sequence = 0
        self.mode = 'all'
        self.task = 'color'
        self.line_vision = (replace(vision_config_from_dict(line_vision), debug_visualization=True)
                    if line_vision is not None else None)
        self.error = self.sample = None
        self.calibration_until = self.last_raw_at = 0.0
        self.raw_frames = deque(maxlen=16)
        self.issued_raw = set()
        self.changed_at = time.monotonic()
        self.worker = threading.Thread(target=self._work, name='vision-capture', daemon=True)
        self.worker.start()

    @staticmethod
    def draw_palette(ranges):
        palette = {}
        for name, entry in ranges.items():
            if 'draw_bgr' in entry:
                bgr = entry['draw_bgr']
                if not isinstance(bgr, list) or len(bgr) != 3 or any(type(v) is not int or not 0 <= v <= 255 for v in bgr):
                    raise ValueError(f'无效标注配色：{name}')
                palette[name] = tuple(bgr)
        return palette

    def colors(self):
        with self.cv:
            ranges = self.config['detector']['ranges']
            return deepcopy({name: {**ranges[name], **meta} for name, meta in self.detector.colors.items()})

    def update_colors(self, data):
        with self.edit_lock:
            config = read_config(self.config_path)
            ranges = config['detector']['ranges']
            if data.get('action') != 'reload':
                ranges = edit_colors(ranges, data)
            # Reload color entries only, never capture or algorithm parameters.
            detector = self._detector_factory(**{**self.config['detector'], 'ranges': ranges})
            palette = self.draw_palette(ranges)
            if data.get('action') != 'reload':
                config['detector']['ranges'] = ranges
                write_config(self.config_path, config)
            with self.cv:
                self.config = {**self.config, 'detector': {**self.config['detector'], 'ranges': ranges}}
                self.detector, self.palette = detector, palette
                if self.mode != 'all' and self.mode not in detector.bounds:
                    self.mode = 'all'
                self.mode_version += 1
                self.sample = None
                self.raw_frames.clear()
                self.issued_raw.clear()
                self.changed_at = time.monotonic()
            return self.colors()

    def set_camera(self, enabled):
        if type(enabled) is not bool:
            raise ValueError('enabled 必须为布尔值')
        with self.cv:
            if self.closed:
                raise RuntimeError('视觉服务已关闭')
            if enabled != self.enabled or (enabled and self.error):
                self.enabled = enabled
                self.generation += 1
                self.error = self.sample = None
                self.raw_frames.clear()
                self.issued_raw.clear()
                self.calibration_until = self.last_raw_at = 0.0
                self.changed_at = time.monotonic()
                self.cv.notify_all()

    def set_mode(self, mode):
        with self.cv:
            if not isinstance(mode, str) or (mode != 'all' and mode not in self.detector.bounds):
                raise ValueError('无效或未标定的识别模式')
            if mode != self.mode:
                self.mode = mode
                self.mode_version += 1
                self.sample = None
                self.raw_frames.clear()
                self.issued_raw.clear()
                self.changed_at = time.monotonic()

    def set_task(self, task):
        if task not in ('color', 'line') or (task == 'line' and self.line_vision is None):
            raise ValueError('Unsupported vision task')
        with self.cv:
            if task != self.task:
                self.task = task
                self.mode_version += 1
                self.sample = None
                self.raw_frames.clear()
                self.issued_raw.clear()
                self.calibration_until = self.last_raw_at = 0.0
                self.changed_at = time.monotonic()

    def line_frame(self):
        with self.cv:
            sample = self.sample
            if self.task == 'line' and self._fresh(sample):
                payload = sample[1]
                return sample[0], payload['sequence'], (payload['frame_height'], payload['frame_width']), sample[3]
            return None

    def close(self, timeout=5):
        with self.cv:
            self.closed = True
            self.enabled = False
            self.sample = None
            self.raw_frames.clear()
            self.issued_raw.clear()
            self.calibration_until = 0.0
            self.cv.notify_all()
        self.worker.join(timeout=timeout)
        if self.worker.is_alive():
            # Never release VideoCapture concurrently with a blocked read.
            raise RuntimeError('摄像头采集尚未退出；驱动 read 可能阻塞，资源仍由采集线程持有')
        with self.encode_lock:
            self.encoded.clear()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _active(self, generation):
        return not self.closed and self.enabled and self.generation == generation

    def _work(self):
        while True:
            with self.cv:
                self.cv.wait_for(lambda: self.closed or (self.enabled and not self.error))
                if self.closed:
                    return
                generation = self.generation
                self.capturing = True
            try:
                self._capture(generation)
            except Exception as exc:
                with self.cv:
                    if self._active(generation):
                        self._capture_error(exc)
            finally:
                with self.cv:
                    self.capturing = False
                    self.cv.notify_all()

    def _capture_error(self, exc):
        self.error = str(exc) or type(exc).__name__
        self.sample = None
        self.raw_frames.clear()
        self.issued_raw.clear()

    def _capture(self, generation):
        times = deque()
        roi_target, roi_streak, roi_confirmed = None, 0, None
        # Keep capture-frame evidence even when the controller skips snapshots.
        recent_x_offsets = deque(maxlen=3)
        last_missing = 0
        with self._camera_factory(**self.camera_config) as camera:
            info = camera.info()
            while True:
                with self.cv:
                    if not self._active(generation):
                        return
                    mode, version, task = self.mode, self.mode_version, self.task
                    detector, palette = self.detector, self.palette
                frame = camera.read()
                height, width = frame.image.shape[:2]
                times.append(frame.monotonic)
                while len(times) > 2 and times[0] < frame.monotonic - 2:
                    times.popleft()
                elapsed = times[-1] - times[0]
                fps = (len(times) - 1) / elapsed if elapsed > 0 else None
                try:
                    if task == 'line':
                        result, raw = detect_line(frame.image, self.line_vision)
                    else:
                        result = detector.detect(frame.image, mode)
                        raw = frame.image.copy()
                except Exception as exc:
                    with self.cv:
                        if not self._active(generation) or version != self.mode_version:
                            continue
                        self._capture_error(exc)
                    return
                with self.cv:
                    if self._active(generation) and version == self.mode_version:
                        self.sequence += 1
                        payload = {'state': 'streaming', 'message': None, 'task': task,
                                   'frame_timestamp': frame.timestamp, 'fps': fps, 'camera': info,
                                   'sequence': self.sequence, 'mode': mode,
                                   'frame_width': width, 'frame_height': height}
                        self.sample = (frame.monotonic, payload, raw, result, palette, (generation, version))
                        if task == 'line':
                            payload.update(asdict(Detection()), line={
                                'state': result.state, 'valid': result.state == 'VALID',
                                'near': result.x_near, 'far': result.x_far, 'confidence': result.confidence,
                            })
                            self.cv.notify_all()
                            continue
                        payload.update(asdict(result))
                        if not result.found:
                            last_missing = self.sequence
                        payload['ball_last_missing'] = last_missing
                        payload['ball_roi'] = assess_ball_roi(payload)
                        target = (version, result.color, raw.shape[:2])
                        if target != roi_target:
                            roi_streak = 0
                            if roi_target is not None and version != roi_target[0]:
                                roi_confirmed = None
                            recent_x_offsets.clear()
                        roi_target = target
                        roi = payload['ball_roi']
                        if roi is None:
                            recent_x_offsets.clear()
                        else:
                            recent_x_offsets.append(roi['dx'])
                        payload['recent_x_offsets'] = list(recent_x_offsets)
                        roi_streak = roi_streak + 1 if roi is not None and not roi['reasons'] else 0
                        payload['ball_roi_streak'] = roi_streak
                        if roi_streak >= ROI_FRAMES:
                            roi_confirmed = self.sequence
                        payload['ball_roi_confirmed'] = roi_confirmed
                        if frame.monotonic < self.calibration_until and frame.monotonic - self.last_raw_at >= .1:
                            self.raw_frames.append((frame.monotonic, self.sequence, raw, frame.timestamp))
                            self.last_raw_at = frame.monotonic
                        while self.raw_frames and (frame.monotonic - self.raw_frames[0][0] > 1.5 or frame.monotonic >= self.calibration_until):
                            self.raw_frames.popleft()
                        self.issued_raw.intersection_update(item[1] for item in self.raw_frames)
                        self.cv.notify_all()

    def _fresh(self, sample, max_age_s=None):
        limit = self.stale_s if max_age_s is None else min(self.stale_s, max_age_s)
        return (sample is not None and not self.closed and self.enabled and not self.error
                and sample[5] == (self.generation, self.mode_version)
                and time.monotonic() - sample[0] <= limit)

    def _status(self):
        age = time.monotonic() - self.changed_at
        state, message = 'off', None
        if self.enabled and self.error:
            state, message = 'error', self.error
        elif self.enabled and (self.sample is not None or age > 2 * self.stale_s):
            state, message = 'stale', 'No recent camera frame'
        elif self.enabled:
            state = 'opening'
        return {**asdict(Detection()), 'state': state, 'message': message, 'mode': self.mode, 'task': self.task,
                'frame_timestamp': None, 'fps': None, 'camera': None, 'sequence': None,
                'enabled': self.enabled, 'capture_active': self.capturing}

    def _encode(self, key, image, extension):
        # Called under encode_lock; bounded across clients, frames and mask edits.
        if key not in self.encoded:
            parameters = [cv2.IMWRITE_JPEG_QUALITY, 78] if extension == '.jpg' else []
            ok, encoded = cv2.imencode(extension, image, parameters)
            if not ok:
                raise RuntimeError('JPEG encoding failed' if extension == '.jpg' else '标定掩码编码失败')
            self.encoded[key] = base64.b64encode(encoded.tobytes()).decode('ascii')
            while len(self.encoded) > 48:
                self.encoded.popitem(last=False)
        self.encoded.move_to_end(key)
        return self.encoded[key]

    def snapshot(self, include_image=False, *, max_age_s=None):
        with self.cv:
            sample = self.sample
            if not self._fresh(sample, max_age_s):
                return self._status()
            payload = deepcopy(sample[1])
            payload.update(enabled=self.enabled, capture_active=self.capturing)
        if include_image:
            key = ('preview', payload['sequence'])
            with self.encode_lock:
                if key not in self.encoded:
                    image = sample[2].copy()
                    if payload['task'] == 'color':
                        annotate(image, sample[3], sample[4])
                    self._encode(key, image, '.jpg')
                payload['jpeg'] = self.encoded[key]
        with self.cv:
            # A mode change, close, failure or expiry during encoding invalidates it.
            return payload if self._fresh(sample, max_age_s) else self._status()

    def calibration_frame(self, data):
        if data.get('stop') is not True and data.get('raw_only') is not True:
            low, high = lab_bounds(data.get('min'), data.get('max'))
        else:
            low = high = None
        with self.cv:
            if data.get('stop') is True:
                self.calibration_until = 0.0
                self.raw_frames.clear()
                self.issued_raw.clear()
                return {'state': 'off'}
            if self.task != 'color':
                raise StaleFrame('Color calibration requires color recognition mode')
            now = time.monotonic()
            self.calibration_until = now + 2.0
            while self.raw_frames and now - self.raw_frames[0][0] > 1.5:
                self.raw_frames.popleft()
            if not self._fresh(self.sample) or not self.raw_frames:
                return {'state': 'waiting'}
            when, sequence, image, timestamp = self.raw_frames[-1]
            detector = self.detector
            token = (self.generation, self.mode_version)
        with self.encode_lock:
            raw = self._encode(('raw', sequence), image, '.jpg')
            mask = None
            if low is not None:
                key = ('mask', sequence, token[1], low, high)
                if key not in self.encoded:
                    self._encode(key, preview_mask(detector, image, low, high), '.png')
                mask = self.encoded[key]
        with self.cv:
            if (token != (self.generation, self.mode_version) or not self._fresh(self.sample)
                    or time.monotonic() - when > 1.5
                    or time.monotonic() >= self.calibration_until
                    or not any(item[1] == sequence for item in self.raw_frames)):
                raise StaleFrame('标定帧已过期，请获取新画面')
            self.issued_raw.add(sequence)
        return {'state': 'ready', 'sequence': sequence, 'width': image.shape[1], 'height': image.shape[0],
                'frame_timestamp': timestamp, 'raw': raw, 'mask': mask}

    def pick_color(self, data):
        sequence = data.get('sequence')
        if type(sequence) is not int:
            raise ValueError('缺少标定帧序号')
        with self.cv:
            now = time.monotonic()
            image = next((raw for when, seq, raw, _ in reversed(self.raw_frames)
                          if seq == sequence and seq in self.issued_raw
                          and now - when <= 1.5 and now < self.calibration_until), None)
            if image is None or not self._fresh(self.sample):
                raise StaleFrame('标定帧已过期，请点击新画面重新采样')
            # Keep camera close/config changes from interleaving with sampling.
            return {**sample_lab(self.detector, image, data.get('x'), data.get('y')), 'sequence': sequence}

    def controls(self, data=None):
        return self.camera_controls.action(data)