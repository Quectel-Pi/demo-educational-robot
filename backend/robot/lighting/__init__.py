"""Expansion-board RGB: cache only the last successful serial sends."""

from threading import Lock

from ..hardware.m2_board import get_board

TARGETS = {'1': (1,), '2': (2,), 'all': (1, 2)}


class Lighting:
    def __init__(self, board_factory=get_board):
        self._board_factory = board_factory
        self._lock = Lock()
        self._last_sent = [None, None]

    def snapshot(self):
        with self._lock:
            return {'last_sent': self._last_sent.copy()}

    def set_pixels(self, pixels, brightness=100):
        if type(brightness) is not int or not 0 <= brightness <= 100:
            raise ValueError('Brightness must be an integer from 0 to 100')
        if not isinstance(pixels, list) or not 1 <= len(pixels) <= 2:
            raise ValueError('Expected one or two RGB pixels')
        colors = {}
        for pixel in pixels:
            if not isinstance(pixel, (list, tuple)) or len(pixel) != 4:
                raise ValueError('Expected [id, r, g, b]')
            index, *rgb = pixel
            if type(index) is not int or index not in (1, 2) or index in colors:
                raise ValueError('Expected unique light IDs 1 or 2')
            if any(type(value) is not int or not 0 <= value <= 255 for value in rgb):
                raise ValueError('RGB channels must be integers from 0 to 255')
            colors[index] = tuple((value * brightness + 50) // 100 for value in rgb)
        with self._lock:
            self._board_factory().set_rgb([(index, *rgb) for index, rgb in colors.items()])
            for index, rgb in colors.items():
                self._last_sent[index - 1] = rgb
            return {'last_sent': self._last_sent.copy()}

    def set_color(self, target, r, g, b, brightness=100):
        if not isinstance(target, str) or target not in TARGETS:
            raise ValueError('Expected light target 1, 2 or all')
        return self.set_pixels([(index, r, g, b) for index in TARGETS[target]], brightness)

    def action(self, data):
        if data.get('action') == 'set' and {'action', 'pixels'} <= data.keys() <= {'action', 'pixels', 'brightness'}:
            return self.set_pixels(data['pixels'], data.get('brightness', 100))
        if data.get('action') == 'off' and data.keys() == {'action', 'target'}:
            return self.set_color(data['target'], 0, 0, 0)
        raise ValueError('Invalid lighting command')