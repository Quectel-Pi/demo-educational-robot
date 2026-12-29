import { Order } from 'blockly/python';
import Blockly from './core.js';
import { basicInputs, listLimit } from './basic.js';

const code = (g, b, input, fallback) => (b.getInput(input) && g.valueToCode(b, input, Order.NONE)) || fallback;
const helper = (g, name, body) => g.provideFunction_(name, `def ${g.FUNCTION_NAME_PLACEHOLDER_}${body}`);
const call = (name, args) => [`${name}(${args.join(', ')})`, Order.FUNCTION_CALL];
const decimal = '[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?';
const strict = (g, name) => helper(g, `require_${name}`, `(value):
  if type(value) is not ${name}:
    raise ValueError('Expected ${name} input')
  return value`);

function finite(g) {
  return helper(g, 'finite_number', `(value):
  if type(value) not in (int, float) or not -1e100 <= value <= 1e100:
    raise ValueError('Invalid or out-of-range number')
  return value`);
}

function limitedText(g) {
  return helper(g, 'checked_text', `(value):
  if len(value) > 20000:
    raise ValueError('Text length limit exceeded')
  return value`);
}

function checkedList(g) {
  return helper(g, 'checked_list', `(value):
  total = 0
  active = set()
  def walk(item, depth):
    nonlocal total
    total += len(item) + 1 if type(item) is str else 1
    if depth > 16 or total > 100000:
      raise ValueError('List data limit exceeded')
    if type(item) is not list:
      return
    if id(item) in active or len(item) > ${listLimit}:
      raise ValueError('Cyclic or oversized list')
    active.add(id(item))
    for child in item:
      walk(child, depth + 1)
    active.remove(id(item))
  walk(value, 0)
  return value`);
}

function position(g) {
  g.definitions_.import_random = 'import random';
  return helper(g, 'sequence_position', `(where, index, length, base, inserting=False):
  if where == 'FIRST':
    return 0
  if where == 'LAST':
    return length if inserting else -1
  if where == 'RANDOM':
    return random.randrange(length) if length else 0
  index = int(${finite(g)}(index))
  return -index + base - 1 if where == 'FROM_END' else index - base`);
}

const registered = new WeakSet();
export function registerBasicPython(g) {
  if (registered.has(g)) return;
  registered.add(g);
  const native = { ...g.forBlock };
  const f = g.forBlock;
  const timer = gen => {
    gen.definitions_.import_time = 'import time';
    const fn = helper(gen, 'program_timer', `(reset=False):
  now = time.monotonic()
  if reset:
    ${gen.FUNCTION_NAME_PLACEHOLDER_}.origin = now
  return now - ${gen.FUNCTION_NAME_PLACEHOLDER_}.origin`);
    gen.definitions_.timer_origin = `${fn}.origin = time.monotonic()`;
    return fn;
  };
  f.timer_read = (_b, gen) => call(timer(gen), []);
  f.timer_reset = (_b, gen) => `${timer(gen)}(True)\n`;
  f.text_contains = (b, gen) => {
    const str = strict(gen, 'str');
    const fn = helper(gen, 'text_contains', `(value, needle):
  return ${str}(needle) in ${str}(value)`);
    return call(fn, ['TEXT', 'FIND'].map(input => code(gen, b, input, "''")));
  };
  f.text_from_number = (b, gen) => {
    gen.definitions_.import_decimal = 'from decimal import Decimal as _BlocklyDecimal';
    const fn = helper(gen, 'number_to_text', `(value):
  value = ${finite(gen)}(value)
  if not value:
    return '0'
  text = repr(float(value))
  if 1e-6 <= abs(value) < 1e21:
    text = format(_BlocklyDecimal(text), 'f')
    return text.rstrip('0').rstrip('.') if '.' in text else text
  mantissa, _, exponent = text.partition('e')
  return f'{mantissa}e{int(exponent):+d}'`);
    return call(fn, [code(gen, b, 'VALUE', '0')]);
  };
  f.text_to_number = (b, gen) => {
    gen.definitions_.import_re = 'import re';
    const fn = helper(gen, 'text_to_number', `(value):
  value = ${strict(gen, 'str')}(value).strip()
  if not re.fullmatch(r'${decimal}', value):
    raise ValueError('Expected decimal text')
  return ${finite(gen)}(float(value))`);
    return call(fn, [code(gen, b, 'VALUE', "''")]);
  };
  f.math_number_property = (b, gen) => {
    const mode = b.getFieldValue('PROPERTY');
    const operand = code(gen, b, 'NUMBER_TO_CHECK', '0');
    if (mode === 'PRIME') {
      gen.definitions_.import_math = 'import math';
      const fn = helper(gen, 'is_prime', `(n):
  n = ${finite(gen)}(n)
  if abs(n) > 1000000000:
    raise ValueError('Prime test limit exceeded')
  return n >= 2 and n == int(n) and all(n % d for d in range(2, math.isqrt(int(n)) + 1))`);
      return call(fn, [operand]);
    }
    if (mode === 'DIVISIBLE_BY') {
      const fn = helper(gen, 'is_divisible', `(n, d):
  n, d = ${finite(gen)}(n), ${finite(gen)}(d)
  return d != 0 and n % d == 0`);
      return call(fn, [operand, code(gen, b, 'DIVISOR', '0')]);
    }
    const fn = helper(gen, 'number_property', `(n, mode):
  n = ${finite(gen)}(n)
  return {'EVEN': n % 2 == 0, 'ODD': n % 2 == 1, 'WHOLE': n == int(n), 'POSITIVE': n > 0, 'NEGATIVE': n < 0}[mode]`);
    return call(fn, [operand, `'${mode}'`]);
  };
  f.math_arithmetic = (b, gen) => {
    if (b.getFieldValue('OP') !== 'POWER') return native.math_arithmetic(b, gen);
    gen.definitions_.import_math = 'import math';
    const check = finite(gen);
    return call(check, [`math.pow(${['A', 'B'].map(input => `${check}(${code(gen, b, input, '0')})`).join(', ')})`]);
  };
  for (const type of ['math_single', 'math_trig']) {
    f[type] = (b, gen) => {
      const op = b.getFieldValue('OP');
      if (op === 'ABS') return native[type](b, gen);
      const check = finite(gen);
      const n = `${check}(${code(gen, b, 'NUM', '0')})`;
      if (op === 'NEG') return [`-${n}`, Order.UNARY_SIGN];
      gen.definitions_.import_math = 'import math';
      const methods = { ROOT: 'sqrt', LN: 'log', LOG10: 'log10', EXP: 'exp', POW10: 'pow', SIN: 'sin', COS: 'cos', ASIN: 'asin', ACOS: 'acos', ATAN: 'atan' };
      if (op === 'TAN') {
        const fn = helper(gen, 'tangent_degrees', `(n):
  if n % 180 == 90:
    raise ValueError('Tangent is undefined at this angle')
  return math.tan(math.radians(n))`);
        return call(check, [`${fn}(${n})`]);
      }
      const args = op === 'POW10' ? `10, ${n}` : ['SIN', 'COS'].includes(op) ? `math.radians(${n})` : n;
      const result = `math.${methods[op]}(${args})`;
      return call(check, [['ASIN', 'ACOS', 'ATAN'].includes(op) ? `math.degrees(${result})` : result]);
    };
  }
  f.lists_create_with = (b, gen) => {
    const args = basicInputs(b.type, b.itemCount_).map(([name]) => code(gen, b, name, 'None'));
    return call(checkedList(gen), [`[${args.join(', ')}]`]);
  };
  f.lists_repeat = (b, gen) => {
    const fn = helper(gen, 'repeat_list', `(item, count):
  count = ${finite(gen)}(count)
  if count != int(count) or count > ${listLimit}:
    raise ValueError('List repetition limit exceeded')
  return ${checkedList(gen)}([item] * max(0, int(count)))`);
    return call(fn, [code(gen, b, 'ITEM', 'None'), code(gen, b, 'NUM', '0')]);
  };
  for (const prefix of ['text', 'lists']) {
    const list = prefix === 'lists';
    const seq = (b, gen) => `${strict(gen, list ? 'list' : 'str')}(${code(gen, b, 'VALUE', list ? '[]' : "''")})`;
    f[`${prefix}_length`] = (b, gen) => call('len', [seq(b, gen)]);
    f[`${prefix}_isEmpty`] = (b, gen) => [`not ${seq(b, gen)}`, Order.LOGICAL_NOT];
    f[`${prefix}_indexOf`] = (b, gen) => {
      const base = Number(b.workspace.options.oneBasedIndex !== false);
      const first = b.getFieldValue('END') === 'FIRST';
      const find = code(gen, b, 'FIND', list ? 'None' : "''");
      if (!list) return [`${seq(b, gen)}.${first ? 'find' : 'rfind'}(${strict(gen, 'str')}(${find}))${base ? ' + 1' : ''}`, base ? Order.ADDITIVE : Order.FUNCTION_CALL];
      const fn = helper(gen, 'find_in_list', `(seq, item, first, base):
  indices = range(len(seq)) if first else range(len(seq) - 1, -1, -1)
  return next((i + base for i in indices if seq[i] == item), base - 1)`);
      return call(fn, [seq(b, gen), find, first ? 'True' : 'False', base]);
    };
  }
  f.text_append = (b, gen) => {
    const name = gen.getVariableName(b.getFieldValue('VAR'));
    return `${name} = ${limitedText(gen)}(str(${name}) + str(${code(gen, b, 'TEXT', "''")}))\n`;
  };
  f.text_changeCase = (b, gen) => {
    const method = { UPPERCASE: 'upper', LOWERCASE: 'lower', TITLECASE: 'title' }[b.getFieldValue('CASE')];
    return call(limitedText(gen), [`${strict(gen, 'str')}(${code(gen, b, 'TEXT', "''")}).${method}()`]);
  };
  f.text_trim = (b, gen) => {
    const method = { BOTH: 'strip', LEFT: 'lstrip', RIGHT: 'rstrip' }[b.getFieldValue('MODE')];
    return [`${strict(gen, 'str')}(${code(gen, b, 'TEXT', "''")}).${method}()`, Order.FUNCTION_CALL];
  };
  f.lists_reverse = (b, gen) => [`${strict(gen, 'list')}(${code(gen, b, 'LIST', '[]')})[::-1]`, Order.MEMBER];
  f.lists_sort = (b, gen) => {
    gen.definitions_.import_re = 'import re';
    gen.definitions_.import_math = 'import math';
    const fn = helper(gen, 'sort_list', `(seq, mode, reverse):
  def numeric(value):
    if type(value) in (int, float, bool) or type(value) is str and re.fullmatch(r'${decimal}', value.strip()):
      value = float(value)
      return value if math.isfinite(value) else 0
    return 0
  keys = {'NUMERIC': numeric, 'TEXT': str, 'IGNORE_CASE': lambda value: str(value).lower()}
  return sorted(${strict(gen, 'list')}(seq), key=keys[mode], reverse=reverse)`);
    return call(fn, [code(gen, b, 'LIST', '[]'), `'${b.getFieldValue('TYPE')}'`, b.getFieldValue('DIRECTION') === '-1' ? 'True' : 'False']);
  };
  for (const type of ['lists_getIndex', 'lists_setIndex', 'text_charAt']) {
    f[type] = (b, gen) => {
      const list = type !== 'text_charAt', write = type === 'lists_setIndex';
      const mode = list ? b.getFieldValue('MODE') : 'GET';
      const where = b.getFieldValue('WHERE');
      const base = Number(b.workspace.options.oneBasedIndex !== false);
      const seq = code(gen, b, write ? 'LIST' : 'VALUE', list ? '[]' : "''");
      const at = code(gen, b, 'AT', String(base));
      const pos = position(gen);
      const checkType = strict(gen, list ? 'list' : 'str');
      if (write) {
        const modify = helper(gen, 'write_list', `(seq, where, index, base, value, insert):
  seq = ${checkType}(seq)
  pos = ${pos}(where, index, len(seq), base, insert)
  if insert:
    if len(seq) >= ${listLimit}:
      raise ValueError('List length limit exceeded')
    pos = min(len(seq), max(0, pos + len(seq) if pos < 0 else pos))
    seq.insert(pos, value)
  else:
    old = seq[pos]
    seq[pos] = value
  try:
    ${checkedList(gen)}(seq)
  except ValueError:
    if insert:
      seq.pop(pos)
    else:
      seq[pos] = old
    raise`);
        return `${modify}(${seq}, '${where}', ${at}, ${base}, ${code(gen, b, 'TO', 'None')}, ${mode === 'INSERT' ? 'True' : 'False'})\n`;
      }
      const read = helper(gen, list ? 'read_list' : 'read_character', `(seq, where, index, base${list ? ', remove' : ''}):
  seq = ${checkType}(seq)
  pos = ${pos}(where, index, len(seq), base)
  return ${list ? 'seq.pop(pos) if remove else ' : ''}seq[pos]`);
      const result = call(read, [seq, `'${where}'`, at, base, ...(list ? [mode === 'GET' ? 'False' : 'True'] : [])]);
      return mode === 'REMOVE' ? result[0] + '\n' : result;
    };
  }
  for (const type of ['lists_getSublist', 'text_getSubstring']) {
    f[type] = (b, gen) => {
      const list = type === 'lists_getSublist', check = strict(gen, list ? 'list' : 'str');
      const fn = helper(gen, list ? 'slice_list' : 'slice_text', `(seq, first, last, start, end, base):
  seq = ${check}(seq)
  start = ${position(gen)}(first, start, len(seq), base)
  if last == 'LAST':
    end = None
  elif last == 'FROM_END':
    end = -int(${finite(gen)}(end)) + base or None
  else:
    end = int(${finite(gen)}(end)) + 1 - base
  return seq[start:end]`);
      const base = Number(b.workspace.options.oneBasedIndex !== false);
      return call(fn, [code(gen, b, list ? 'LIST' : 'STRING', list ? '[]' : "''"), ...['WHERE1', 'WHERE2'].map(key => `'${b.getFieldValue(key)}'`),
        ...['AT1', 'AT2'].map(name => code(gen, b, name, String(base))), base]);
    };
  }
  f.controls_forEach = (b, gen) => {
    const variable = gen.getVariableName(b.getFieldValue('VAR'));
    const branch = gen.addLoopTrap(gen.statementToCode(b, 'DO'), b) || gen.PASS;
    return `for ${variable} in ${strict(gen, 'list')}(${code(gen, b, 'LIST', '[]')}):\n${branch}`;
  };
  // Use variable model IDs for both parameters and globals, including sanitized names.
  f.procedures_defnoreturn = f.procedures_defreturn = (b, gen) => {
    const models = b.getVarModels();
    const ids = new Set(models.map(m => m.getId()));
    const globals = Blockly.Variables.allUsedVarModels(b.workspace).filter(m => !ids.has(m.getId())).map(m => gen.getVariableName(m.getId()));
    const args = models.map(m => gen.getVariableName(m.getId()));
    const name = gen.getProcedureName(b.getFieldValue('NAME'));
    const fn = helper(gen, 'bounded_call', `(fn):
  def invoke(*args):
    stack = ${gen.FUNCTION_NAME_PLACEHOLDER_}.stack
    if len(stack) >= 64:
      raise RuntimeError('Function depth limit exceeded')
    stack.append(fn)
    try:
      return fn(*args)
    finally:
      stack.pop()
  return invoke`);
    gen.definitions_.bounded_call_stack = `${fn}.stack = []`;
    const declared = globals.length ? `${gen.INDENT}global ${globals.join(', ')}\n` : '';
    const body = b.getInput('STACK') ? gen.statementToCode(b, 'STACK') : '';
    const result = b.getInput('RETURN') ? `${gen.INDENT}return ${code(gen, b, 'RETURN', 'None')}\n` : '';
    gen.definitions_[`%${name}`] = gen.scrub_(b, `@${fn}\ndef ${name}(${args.join(', ')}):\n${declared}${body || result ? body + result : gen.PASS}`);
    return null;
  };
}