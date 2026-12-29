"""Calibrated ball ROI; offsets and failure reasons match the preview."""

import math

ROI_EDGE, ROI_SIZE_TOLERANCE, ROI_FRAMES = 206, 15, 2


def assess_ball_roi(sample):
    keys = ('frame_width', 'frame_height', 'center_x', 'center_y', 'width', 'height')
    width, height, x, y, box_w, box_h = values = [sample.get(key) for key in keys]
    if (not sample.get('found') or not all(type(v) in (float, int) and math.isfinite(v) for v in values)
            or min(width, height, box_w, box_h) <= 0 or not (0 <= x <= width and 0 <= y <= height)):
        return None
    dx, dy, ds = x - width / 2, y - height / 2, max(box_w, box_h) - ROI_EDGE
    reasons = [negative if value < 0 else positive for value, negative, positive in (
        (dx, 'left', 'right'), (dy, 'up', 'down')) if abs(value) > ROI_EDGE / 2]
    position_ok = not reasons
    size_ok = ds >= -ROI_SIZE_TOLERANCE
    if not size_ok:
        reasons.append('small')
    return {'dx': dx, 'dy': dy, 'ds': ds, 'position_ok': position_ok, 'size_ok': size_ok, 'reasons': reasons}