"""Pure, bounded value operations for the Blockly JSON interpreter."""

from decimal import Decimal
import math
import random
import re

MAX_LIST = 1024
POS = ('FIRST', 'LAST', 'FROM_START', 'FROM_END', 'RANDOM')
SLICE = (('FIRST', 'FROM_START', 'FROM_END'), ('LAST', 'FROM_START', 'FROM_END'))
ENDS = (('FIRST', 'LAST'),)
CONSTANTS = dict(PI=math.pi, E=math.e, GOLDEN_RATIO=(1 + math.sqrt(5)) / 2,
                 SQRT2=math.sqrt(2), SQRT1_2=math.sqrt(.5))
DECIMAL = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?', re.I | re.ASCII)


def number_text(n):
    if not n:
        return '0'
    text = repr(float(n))
    if 1e-6 <= abs(n) < 1e21:
        result = format(Decimal(text), 'f')
        return result.rstrip('0').rstrip('.') if '.' in result else result
    mantissa, _, exponent = text.partition('e')
    return f'{mantissa}e{int(exponent):+d}'

# Operation -> (allowed dropdowns, operand count; None means variadic list).
SPECS = {
    'timer_read': ((), 0), 'timer_reset': ((), 0),
    'math_constant': ((CONSTANTS,), 0),
    'math_number_property': ((('EVEN', 'ODD', 'PRIME', 'WHOLE', 'POSITIVE', 'NEGATIVE', 'DIVISIBLE_BY'),), 2),
    'text_length': ((), 1), 'text_isEmpty': ((), 1), 'text_contains': ((), 2),
    'text_from_number': ((), 1), 'text_to_number': ((), 1),
    'text_charAt': ((POS,), 2), 'text_getSubstring': (SLICE, 3), 'text_indexOf': (ENDS, 2),
    'text_changeCase': ((('UPPERCASE', 'LOWERCASE', 'TITLECASE'),), 1),
    'text_trim': ((('LEFT', 'RIGHT', 'BOTH'),), 1),
    'lists_create_empty': ((), 0), 'lists_create_with': ((), None), 'lists_repeat': ((), 2),
    'lists_length': ((), 1), 'lists_isEmpty': ((), 1),
    'lists_getIndex': ((('GET', 'GET_REMOVE', 'REMOVE'), POS), 2),
    'lists_setIndex': ((('SET', 'INSERT'), POS), 3),
    'lists_indexOf': (ENDS, 2), 'lists_getSublist': (SLICE, 3),
    'lists_sort': ((('NUMERIC', 'TEXT', 'IGNORE_CASE'), ('1', '-1')), 1),
    'lists_reverse': ((), 1),
}


def validate_basic(args, statement):
    if len(args) < 3 or not isinstance(args[0], str) or args[0] not in SPECS:
        raise ValueError('Unknown basic Blockly operation')
    op, fields, based, *values = args
    choices, count = SPECS[op]
    if (type(based) is not bool or not isinstance(fields, list) or len(fields) != len(choices)
            or any(not isinstance(value, str) or value not in allowed for value, allowed in zip(fields, choices))
            or (len(values) > MAX_LIST if count is None else len(values) != count)):
        raise ValueError('Invalid basic Blockly arguments')
    if statement != (op in {'timer_reset', 'lists_setIndex'} or op == 'lists_getIndex' and fields[0] == 'REMOVE'):
        raise ValueError('Invalid basic Blockly context')


def check_lists(roots):
    active = set()
    total = 0

    def walk(value, depth):
        nonlocal total
        total += len(value) + 1 if isinstance(value, str) else 1
        if total > 100_000 or depth > 16:
            raise ValueError('List data limit exceeded')
        if not isinstance(value, list):
            return
        key = id(value)
        if key in active or len(value) > MAX_LIST:
            raise ValueError('Cyclic or oversized list')
        active.add(key)
        for item in value:
            walk(item, depth + 1)
        active.remove(key)

    for root in roots:
        if isinstance(root, list):
            walk(root, 0)


def basic_value(op, fields, based, args, number, check_mutation):
    def typed(value, kind):
        if type(value) is not kind:
            raise ValueError(f'Expected {kind.__name__} input for {op}')
        return value

    def index(value):
        return int(number(value))

    def position(where, value, length, insert=False):
        if where == 'RANDOM':
            return random.randrange(length) if length else 0
        if where == 'FIRST':
            return 0
        if where == 'LAST':
            return length if insert else -1
        return -index(value) + based - 1 if where == 'FROM_END' else index(value) - based

    a, b, c = (args + [None] * 3)[:3]
    mode, where = (fields + [None] * 2)[:2]
    if op == 'math_constant':
        return CONSTANTS[mode]
    if op == 'math_number_property':
        n = number(a)
        if mode == 'PRIME':
            return n >= 2 and int(n) == n and all(n % i for i in range(2, math.isqrt(int(n)) + 1))
        if mode == 'DIVISIBLE_BY':
            divisor = number(b)
            return divisor != 0 and n % divisor == 0
        return dict(EVEN=n % 2 == 0, ODD=n % 2 == 1, WHOLE=int(n) == n, POSITIVE=n > 0, NEGATIVE=n < 0)[mode]
    if op == 'text_from_number':
        return number_text(number(a))
    if op == 'text_to_number':
        value = typed(a, str).strip()
        if not DECIMAL.fullmatch(value):
            raise ValueError('Expected decimal text')
        return number(float(value))
    if op == 'lists_create_empty':
        return []
    if op == 'lists_create_with':
        return args
    if op == 'lists_repeat':
        count = number(b)
        if count != int(count) or count > MAX_LIST:
            raise ValueError('List repetition limit exceeded')
        return [a] * max(0, int(count))

    seq = typed(a, str if op.startswith('text_') else list)
    if op.endswith('_length'):
        return len(seq)
    if op.endswith('_isEmpty'):
        return not seq
    if op == 'text_contains':
        return typed(b, str) in seq
    if op == 'text_charAt':
        return seq[position(mode, b, len(seq))]
    if op in {'text_getSubstring', 'lists_getSublist'}:
        start = position(mode, b, len(seq))
        end = None if where == 'LAST' else (-index(c) + based or None) if where == 'FROM_END' else index(c) + 1 - based
        return seq[start:end]
    if op == 'text_indexOf':
        return (seq.find(typed(b, str)) if mode == 'FIRST' else seq.rfind(typed(b, str))) + based
    if op == 'text_changeCase':
        return {'UPPERCASE': str.upper, 'LOWERCASE': str.lower, 'TITLECASE': str.title}[mode](seq)
    if op == 'text_trim':
        return {'LEFT': str.lstrip, 'RIGHT': str.rstrip, 'BOTH': str.strip}[mode](seq)
    if op == 'lists_getIndex':
        pos = position(where, b, len(seq))
        return seq[pos] if mode == 'GET' else seq.pop(pos)
    if op == 'lists_setIndex':
        insert = mode == 'INSERT'
        pos = position(where, b, len(seq), insert)
        if insert:
            if len(seq) >= MAX_LIST:
                raise ValueError('List length limit exceeded')
            pos = min(len(seq), max(0, pos + len(seq) if pos < 0 else pos))
            seq.insert(pos, c)
        else:
            old = seq[pos]
            seq[pos] = c
        try:
            check_mutation(seq)
        except ValueError:
            if insert:
                seq.pop(pos)
            else:
                seq[pos] = old
            raise
        return None
    if op == 'lists_indexOf':
        indices = range(len(seq)) if mode == 'FIRST' else range(len(seq) - 1, -1, -1)
        return next((i + based for i in indices if seq[i] == b), based - 1)
    if op == 'lists_reverse':
        return seq[::-1]
    if op == 'lists_sort':
        def numeric(value):
            if isinstance(value, (int, float)) or isinstance(value, str) and DECIMAL.fullmatch(value.strip()):
                result = float(value)
                return result if math.isfinite(result) else 0
            return 0
        return sorted(seq, key={'NUMERIC': numeric, 'TEXT': str, 'IGNORE_CASE': lambda v: str(v).lower()}[mode], reverse=where == '-1')
    raise ValueError('Unknown basic Blockly operation')