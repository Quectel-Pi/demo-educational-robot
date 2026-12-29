export const buzzerInputs = {
  intermittent: { freq: 1000, on_time: 0.2, off_time: 0.2, repeat: 1 },
  continuous: { freq: 1000 },
  stop: {},
};

export function validBuzzerCommand({ action, freq, on_time, off_time, repeat }) {
  const integer = (value, min) => Number.isInteger(value) && value >= min && value <= 65535;
  const time = (value, min) => Number.isFinite(value) && value >= 0 && integer(Math.trunc(value * 1000), min);
  return action === 'stop' || (integer(freq, 1) && (action === 'continuous'
    || (action === 'intermittent' && time(on_time, 1) && time(off_time, 0) && integer(repeat, 0))));
}

export function simulatedCommand({ action: mode, ...params }) {
  const kind = mode === 'stop' ? 'stop' : mode === 'continuous' || params.repeat === 0 ? 'infinite' : 'finite';
  return { ...params, mode, kind };
}