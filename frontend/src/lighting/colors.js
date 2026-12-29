export const targets = { '1': [1], '2': [2], all: [1, 2] };
export const channels = ['R', 'G', 'B'];
export const isChannel = (value) => Number.isInteger(value) && value >= 0 && value <= 255;
export const fromHex = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
export const toHex = (rgb) => '#' + rgb.map((value) => value.toString(16).padStart(2, '0')).join('');
export const scaleRgb = (rgb, brightness) => rgb.map((value) => Math.round(value * brightness / 100));

export function updateColors(previous, pixels, brightness = 100) {
  const next = previous.slice();
  for (const [index, ...rgb] of pixels) next[index - 1] = scaleRgb(rgb, brightness);
  return next;
}