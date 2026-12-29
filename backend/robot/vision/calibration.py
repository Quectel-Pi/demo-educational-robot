"""LAB calibration and color configuration, independent of HTTP and capture."""

import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np

from .color_tracking import ColorDetector, color_name, lab_bounds


def read_config(path):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f'重复配置键：{key}')
            result[key] = value
        return result

    return json.loads(Path(path).read_text(encoding='utf-8'), object_pairs_hook=unique)


def write_config(path, config):
    """Replace only after successful serialization and write."""
    path = Path(path).resolve()
    temp = None
    try:
        with NamedTemporaryFile('w', encoding='utf-8', dir=path.parent, delete=False) as handle:
            temp = Path(handle.name)
            json.dump(config, handle, ensure_ascii=False, indent=2, allow_nan=False)
            handle.write('\n')
        if path.exists():
            temp.chmod(path.stat().st_mode & 0o777)
        os.replace(temp, path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def edit_colors(ranges, request):
    """Return updated ranges without mutating the active configuration."""
    updated = dict(ranges)
    name = color_name(request.get('name'))
    if request.get('action') == 'delete':
        if name not in updated:
            raise ValueError('颜色不存在')
        del updated[name]
        return updated
    if request.get('action') != 'save':
        raise ValueError('无效颜色操作')
    original = request.get('original')
    if original is not None and color_name(original) not in updated:
        raise ValueError('原颜色不存在，请重新加载')
    if name != original and name in updated:
        raise ValueError('颜色名称已存在')
    low, high = lab_bounds(request.get('min'), request.get('max'))
    include = request.get('include_in_all')
    if type(include) is not bool:
        raise ValueError('请选择是否参与全部颜色识别')
    if low == (0, 0, 0) and high == (255, 255, 255):
        raise ValueError('未标定的全范围阈值不能保存为有效颜色')
    entry = dict(updated.get(original, {}))
    if original is not None and name != original:
        entry.pop('label', None)
    entry.update(min=list(low), max=list(high), include_in_all=include, calibrated=True)
    if original is None:
        updated[name] = entry
    else:
        updated = {name if key == original else key: entry if key == original else value
                   for key, value in updated.items()}
    return updated


def preview_mask(detector: ColorDetector, image, low, high):
    return detector.mask(detector.prepare_lab(image), lab_bounds(low, high))


def sample_lab(detector: ColorDetector, image, x, y):
    """Use a clipped 5×5 neighborhood in the same LAB image used for detection."""
    height, width = image.shape[:2]
    if type(x) is not int or type(y) is not int or not (0 <= x < width and 0 <= y < height):
        raise ValueError('采样坐标不在原图内')
    lab = detector.prepare_lab(image)
    h, w = lab.shape[:2]
    px, py = x * w // width, y * h // height
    patch = lab[max(0, py-2):py+3, max(0, px-2):px+3].reshape(-1, 3)
    center = np.rint(np.median(patch, axis=0)).astype(int)
    low, high = np.percentile(patch, [10, 90], axis=0)
    margin = np.array([14, 8, 8])
    raw = image[max(0, y-2):y+3, max(0, x-2):x+3].reshape(-1, 3)
    return {'lab': center.tolist(), 'rgb': np.rint(np.median(raw, axis=0))[::-1].astype(int).tolist(),
            'min': np.clip(np.floor(low)-margin, 0, 255).astype(int).tolist(),
            'max': np.clip(np.ceil(high)+margin, 0, 255).astype(int).tolist(),
            'x': x, 'y': y}