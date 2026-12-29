"""Independent synchronous V4L2 capture; use from one owning thread."""

from dataclasses import dataclass
import time

import cv2
import numpy as np


class CameraError(RuntimeError):
    pass


@dataclass(frozen=True)
class Frame:
    image: np.ndarray
    timestamp: float  # Unix seconds at receipt, not a sensor exposure timestamp
    monotonic: float


class Camera:
    def __init__(self, device: str, width: int = 640, height: int = 480,
                 fps: float = 30, fourcc: str = 'YUYV'):
        self.device = device
        self.width, self.height, self.fps, self.fourcc = width, height, fps, fourcc
        self._capture = None

    def open(self):
        if self._capture is not None:
            return self
        if len(self.fourcc) != 4:
            raise CameraError('FourCC must contain exactly four characters')
        cap = cv2.VideoCapture()
        try:
            if not cap.open(self.device, cv2.CAP_V4L2):
                raise CameraError(f'Cannot open V4L2 camera: {self.device}')
            cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*self.fourcc))
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
            cap.set(cv2.CAP_PROP_FPS, self.fps)
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 2)
        except BaseException:
            cap.release()
            raise
        self._capture = cap
        return self

    def info(self):
        cap = self._capture
        if cap is None:
            raise CameraError('Camera is closed')
        code = int(cap.get(cv2.CAP_PROP_FOURCC))
        return {'device': self.device, 'backend': cap.getBackendName(),
                'width': int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)),
                'height': int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)),
                'nominal_fps': cap.get(cv2.CAP_PROP_FPS),
                'fourcc': ''.join(chr((code >> shift) & 255) for shift in range(0, 32, 8)).rstrip('\0')}

    def read(self) -> Frame:
        if self._capture is None:
            raise CameraError('Camera is closed')
        ok, image = self._capture.read()
        if not ok or image is None or image.size == 0:
            raise CameraError(f'No frame from {self.device}')
        if image.ndim != 3 or image.shape[2] != 3 or image.dtype != np.uint8:
            raise CameraError(f'Expected an 8-bit BGR image, got {image.shape} {image.dtype}')
        return Frame(image, time.time(), time.monotonic())

    def close(self):
        cap, self._capture = self._capture, None
        if cap is not None:
            cap.release()

    def __enter__(self):
        return self.open()

    def __exit__(self, *_):
        self.close()
