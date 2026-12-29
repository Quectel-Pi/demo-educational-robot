"""CPU vision modules for the M2; importing this package does not open a camera."""

from pathlib import Path


VISION_CONFIG_PATH = Path(__file__).resolve().parents[3] / 'config' / 'vision.json'
CAMERA_CONTROLS_PATH = VISION_CONFIG_PATH.with_name('camera-controls.json')