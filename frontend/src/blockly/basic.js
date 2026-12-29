import { LocalizedError } from '../i18n/index.js';

// Ordered dropdowns and operands used by both compilers. Missing list inputs
// get a fresh empty list, rather than a mutable literal in the program tree.
export const basic = {
  timer_read: [[], []], timer_reset: [[], []],
  math_constant: [['CONSTANT'], []],
  math_number_property: [['PROPERTY'], [['NUMBER_TO_CHECK', 0], ['DIVISOR', 0]]],
  text_length: [[], [['VALUE', '']]], text_isEmpty: [[], [['VALUE', '']]],
  text_contains: [[], [['TEXT', ''], ['FIND', '']]],
  text_from_number: [[], [['VALUE', 0]]], text_to_number: [[], [['VALUE', '']]],
  text_charAt: [['WHERE'], [['VALUE', ''], ['AT', 1]]],
  text_getSubstring: [['WHERE1', 'WHERE2'], [['STRING', ''], ['AT1', 1], ['AT2', 1]]],
  text_indexOf: [['END'], [['VALUE', ''], ['FIND', '']]],
  text_changeCase: [['CASE'], [['TEXT', '']]], text_trim: [['MODE'], [['TEXT', '']]],
  lists_create_empty: [[], []], lists_create_with: [[], []],
  lists_repeat: [[], [['ITEM', null], ['NUM', 0]]],
  lists_length: [[], [['VALUE', []]]], lists_isEmpty: [[], [['VALUE', []]]],
  lists_getIndex: [['MODE', 'WHERE'], [['VALUE', []], ['AT', 1]]],
  lists_setIndex: [['MODE', 'WHERE'], [['LIST', []], ['AT', 1], ['TO', null]]],
  lists_indexOf: [['END'], [['VALUE', []], ['FIND', null]]],
  lists_getSublist: [['WHERE1', 'WHERE2'], [['LIST', []], ['AT1', 1], ['AT2', 1]]],
  lists_sort: [['TYPE', 'DIRECTION'], [['LIST', []]]], lists_reverse: [[], [['LIST', []]]],
};

export function basicInputs(type, itemCount) {
  if (type !== 'lists_create_with') return basic[type][1];
  if (!Number.isInteger(itemCount) || itemCount < 0 || itemCount > listLimit) failBasic(type);
  return Array.from({ length: itemCount }, (_, i) => [`ADD${i}`, null]);
}

export const listLimit = 1024;
export const failBasic = (type) => { throw new LocalizedError('error.basicInput', { type }); };

export function checkLists(roots) {
  let total = 0;
  const active = new Set();
  function walk(value, depth) {
    total += typeof value === 'string' ? value.length + 1 : 1;
    if (total > 100000 || depth > 16) failBasic('list');
    if (!Array.isArray(value)) return;
    if (value.length > listLimit || active.has(value)) failBasic('list');
    active.add(value);
    for (const item of value) walk(item, depth + 1);
    active.delete(value);
  }
  for (const root of roots) if (Array.isArray(root)) walk(root, 0);
}

const decimal = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i;
// Match Python's str.strip(), including the C0 separators but not BOM.
const leftSpace = /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;
const rightSpace = /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/u;
const strip = s => s.replace(leftSpace, '').replace(rightSpace, '');
const compareText = (a, b) => {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const diff = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (diff) return diff;
  }
  return x.length - y.length;
};

export function equalValues(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equalValues(v, b[i]));
  if (typeof a === 'boolean' || typeof b === 'boolean') return ['number', 'boolean'].includes(typeof a) && ['number', 'boolean'].includes(typeof b) && Number(a) === Number(b);
  return a === b;
}

export function compareLists(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (equalValues(x, y)) continue;
    if (Array.isArray(x) && Array.isArray(y)) return compareLists(x, y);
    if (typeof x === 'string' && typeof y === 'string') return compareText(x, y);
    if (['number', 'boolean'].includes(typeof x) && ['number', 'boolean'].includes(typeof y)) return Number(x) - Number(y);
    failBasic('list comparison');
  }
  return a.length - b.length;
}

export function basicValue(type, options, args, oneBased, checkMutation) {
  const bad = () => failBasic(type);
  const [mode, where] = options, [a, b, c] = args;
  const string = v => typeof v === 'string' ? v : bad();
  const list = v => Array.isArray(v) ? v : bad();
  const number = v => typeof v === 'number' && Number.isFinite(v) ? v : bad();
  const index = v => Math.trunc(number(v));
  const offset = Number(oneBased);
  const position = (key, at, size, insert = false) => {
    if (key === 'RANDOM') return Math.floor(Math.random() * size);
    if (key === 'FIRST') return 0;
    if (key === 'LAST') return insert ? size : -1;
    return key === 'FROM_END' ? -index(at) + offset - 1 : index(at) - offset;
  };
  const slice = (seq) => {
    const start = mode === 'FIRST' ? 0 : position(mode, b, seq.length);
    const end = where === 'LAST' ? undefined : where === 'FROM_END' ? (-index(c) + offset || undefined) : index(c) + 1 - offset;
    return seq.slice(start, end);
  };
  const absolute = (pos, len) => pos < 0 ? pos + len : pos;
  const mod = (x, y) => ((x % y) + y) % y;
  switch (type) {
    case 'math_constant': return { PI: Math.PI, E: Math.E, GOLDEN_RATIO: (1 + Math.sqrt(5)) / 2, SQRT2: Math.SQRT2, SQRT1_2: Math.SQRT1_2 }[mode] ?? bad();
    case 'math_number_property': {
      const n = number(a);
      if (mode === 'PRIME') {
        if (Math.abs(n) > 1e9) return bad();
        if (!Number.isInteger(n) || n < 2) return false;
        for (let i = 2; i * i <= n; i++) if (n % i === 0) return false;
        return true;
      }
      if (mode === 'DIVISIBLE_BY') { const d = number(b); return d !== 0 && n % d === 0; }
      return { EVEN: mod(n, 2) === 0, ODD: mod(n, 2) === 1, WHOLE: Number.isInteger(n), POSITIVE: n > 0, NEGATIVE: n < 0 }[mode];
    }
    case 'text_length': return [...string(a)].length;
    case 'text_isEmpty': return string(a).length === 0;
    case 'text_contains': return string(a).includes(string(b));
    case 'text_from_number': return String(number(a));
    case 'text_to_number': { const s = strip(string(a)); if (!decimal.test(s)) return bad(); return number(Number(s)); }
    case 'text_charAt': {
      const chars = [...string(a)], pos = absolute(position(mode, b, chars.length), chars.length);
      return chars[pos] ?? bad();
    }
    case 'text_getSubstring': return slice([...string(a)]).join('');
    case 'text_indexOf': {
      const s = string(a), needle = string(b), i = mode === 'FIRST' ? s.indexOf(needle) : s.lastIndexOf(needle);
      return i < 0 ? offset - 1 : [...s.slice(0, i)].length + offset;
    }
    case 'text_changeCase': {
      const s = string(a);
      if (mode === 'UPPERCASE') return s.toUpperCase();
      if (mode === 'LOWERCASE') return s.toLowerCase();
      let prev = false;
      const title = { 'Ǆ': 'ǅ', 'ǅ': 'ǅ', 'ǆ': 'ǅ', 'Ǉ': 'ǈ', 'ǈ': 'ǈ', 'ǉ': 'ǈ', 'Ǌ': 'ǋ', 'ǋ': 'ǋ', 'ǌ': 'ǋ', 'Ǳ': 'ǲ', 'ǲ': 'ǲ', 'ǳ': 'ǲ' };
      return [...s].map(ch => {
        const [first, ...rest] = ch.toUpperCase();
        const out = prev ? ch.toLowerCase() : (title[ch] ?? (first + rest.join('').toLowerCase()));
        prev = /\p{Cased}/u.test(ch);
        return out;
      }).join('');
    }
    case 'text_trim': return mode === 'LEFT' ? string(a).replace(leftSpace, '') : mode === 'RIGHT' ? string(a).replace(rightSpace, '') : strip(string(a));
    case 'lists_create_empty': return [];
    case 'lists_create_with': return args;
    case 'lists_repeat': { const count = number(b); if (!Number.isInteger(count) || count > listLimit) return bad(); return Array(Math.max(0, count)).fill(a); }
    case 'lists_length': return list(a).length;
    case 'lists_isEmpty': return list(a).length === 0;
    case 'lists_getIndex': case 'lists_setIndex': {
      const seq = list(a), insert = mode === 'INSERT';
      let pos = absolute(position(where, b, seq.length, insert), seq.length);
      if (insert) pos = Math.min(seq.length, Math.max(0, pos));
      else if (pos < 0 || pos >= seq.length) return bad();
      const result = seq[pos];
      if (mode === 'GET') return result;
      if (!insert && mode !== 'SET') { seq.splice(pos, 1); return result; }
      if (insert && seq.length >= listLimit) return bad();
      seq.splice(pos, insert ? 0 : 1, c);
      try { checkMutation(seq); } catch (e) { seq.splice(pos, 1, ...(insert ? [] : [result])); throw e; }
      return null;
    }
    case 'lists_indexOf': {
      const seq = list(a), locate = v => equalValues(v, b);
      return (mode === 'FIRST' ? seq.findIndex(locate) : seq.findLastIndex(locate)) + offset;
    }
    case 'lists_getSublist': return slice(list(a));
    case 'lists_reverse': return list(a).slice().reverse();
    case 'lists_sort': {
      const key = v => {
        if (mode === 'NUMERIC') {
          const n = typeof v === 'number' || typeof v === 'boolean' ? Number(v) : typeof v === 'string' && decimal.test(strip(v)) ? Number(strip(v)) : 0;
          return Number.isFinite(n) ? n : 0;
        }
        const text = typeof v === 'string' ? v : pythonText(v);
        return mode === 'IGNORE_CASE' ? text.toLowerCase() : text;
      };
      return list(a).map(v => [v, key(v)]).sort(([, x], [, y]) => (where === '1' ? 1 : -1) * (mode === 'NUMERIC' ? x - y : compareText(x, y))).map(([v]) => v);
    }
    default: return bad();
  }
}

export function pythonText(value, nested = false) {
  if (Array.isArray(value)) return `[${value.map(item => pythonText(item, true)).join(', ')}]`;
  if (nested && typeof value === 'string') {
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
    const escaped = value.replace(/[\\\x00-\x1f\x7f]/g, ch => ({ '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' }[ch] ?? `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`));
    return quote + escaped.split(quote).join(`\\${quote}`) + quote;
  }
  return value === null ? 'None' : value === true ? 'True' : value === false ? 'False' : String(value);
}