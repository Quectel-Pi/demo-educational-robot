"""Stateless LAB blob detector. No capture, GUI, or robot dependencies."""

from dataclasses import dataclass
import math

import cv2
import numpy as np

def color_name(name):
    if not isinstance(name, str) or not name.strip() or name != name.strip() or name == 'all':
        raise ValueError('颜色名称不能为空、含首尾空格或为保留名称 all')
    return name


def lab_bounds(low, high):
    if (any(not isinstance(side, (list, tuple)) or len(side) != 3
            or any(type(v) is not int or not 0 <= v <= 255 for v in side)
            for side in (low, high)) or any(a > b for a, b in zip(low, high))):
        raise ValueError('LAB 阈值必须为 0～255 的整数，且各通道 Min ≤ Max')
    return tuple(low), tuple(high)


@dataclass(frozen=True)
class Detection:
    found: bool = False
    color: str | None = None
    center_x: float | None = None
    center_y: float | None = None
    area: float | None = None  # original-image square pixels
    radius: float | None = None  # original-image pixels
    error_x: float | None = None  # positive right
    error_y: float | None = None  # positive down
    width: float | None = None  # contour bounding box in original-image pixels
    height: float | None = None


class ColorDetector:
    def __init__(self, ranges, size=(320, 240), min_area=250):
        self.size = tuple(size)
        self.min_area = float(min_area)
        if (len(self.size) != 2 or any(type(v) is not int or v < 3 for v in self.size)
                or not math.isfinite(self.min_area) or self.min_area <= 0):
            raise ValueError('Invalid processing size or minimum contour area')
        self.bounds = {}
        self.colors = {}
        if not isinstance(ranges, dict):
            raise ValueError('颜色配置必须为对象')
        for name, entry in ranges.items():
            color_name(name)
            if not isinstance(entry, dict):
                raise ValueError(f'无效颜色配置：{name}')
            calibrated = entry.get('calibrated', 'min' in entry and 'max' in entry)
            include = entry.get('include_in_all', True)
            label = entry.get('label', name)
            if type(calibrated) is not bool or type(include) is not bool or not isinstance(label, str) or not label.strip():
                raise ValueError(f'无效颜色选项：{name}')
            self.colors[name] = {'label': label, 'calibrated': calibrated, 'include_in_all': include}
            if calibrated or 'min' in entry or 'max' in entry:
                bounds = lab_bounds(entry.get('min'), entry.get('max'))
                if calibrated:
                    self.bounds[name] = bounds
        self.all_colors = tuple(name for name in self.bounds if self.colors[name]['include_in_all'])
        self.kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))

    def prepare_lab(self, frame):
        resized = cv2.resize(frame, self.size, interpolation=cv2.INTER_AREA)
        return cv2.cvtColor(cv2.GaussianBlur(resized, (5, 5), 0), cv2.COLOR_BGR2LAB)

    def mask(self, lab, bounds):
        return cv2.dilate(cv2.erode(cv2.inRange(lab, *bounds), self.kernel), self.kernel)

    def detect(self, frame: np.ndarray, mode='all') -> Detection:
        if mode != 'all' and mode not in self.bounds:
            raise ValueError(f'Unknown color mode: {mode}')
        names = self.all_colors if mode == 'all' else (mode,)
        if not names:
            return Detection()
        height, width = frame.shape[:2]
        lab = self.prepare_lab(frame)
        best_contour, best_name, best_area = None, None, 0.0
        for name in names:
            cleaned = self.mask(lab, self.bounds[name])
            contours, _ = cv2.findContours(cleaned, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for contour in contours:
                area = cv2.contourArea(contour)
                if area >= self.min_area and area > best_area:
                    best_contour, best_name, best_area = contour, name, area
        if best_contour is None:
            return Detection()
        sx, sy = width / self.size[0], height / self.size[1]
        # Fit the circle after scaling so non-4:3 inputs have meaningful radii too.
        original = best_contour.astype(np.float32) * np.array([sx, sy], np.float32)
        (x, y), radius = cv2.minEnclosingCircle(original)
        _, _, box_width, box_height = cv2.boundingRect(best_contour)
        return Detection(True, best_name, x, y, best_area * sx * sy, radius,
                 x - width / 2, y - height / 2, box_width * sx, box_height * sy)
