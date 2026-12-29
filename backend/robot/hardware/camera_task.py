"""Exclusive camera task ownership across cooperating M2 processes."""

from contextlib import contextmanager
import socket
import sys


@contextmanager
def claim_camera_task():
    # Non-M2 hosts can still run the existing Web mock and development paths.
    if sys.platform != 'linux':
        yield
        return
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as claim:
        try:
            claim.bind('\0educational-robot-camera-task')
        except OSError as exc:
            raise RuntimeError('Camera task busy; exit the current vision task first') from exc
        yield