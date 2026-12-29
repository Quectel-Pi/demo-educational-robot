import { MOTIONS } from '../blockly/robot-blocks.js';
import { sonarLightRgb } from '../blockly/lighting-blocks.js';
import { channels, fromHex, isChannel, scaleRgb, targets, toHex } from '../lighting/colors.js';
import { buzzerInputs, simulatedCommand, validBuzzerCommand } from '../buzzer/commands.js';
import { t, message, LocalizedError } from '../i18n/index.js';
import { basic, basicInputs, basicValue, checkLists, compareLists, equalValues, failBasic, pythonText } from '../blockly/basic.js';

export class SimulationStopped extends LocalizedError {
  constructor(text) {
    super('error.simulationStopped');
    if (text !== undefined) this.message = text;
    this.name = 'SimulationStopped';
  }
}
class Flow {
  constructor(kind, value = null) { this.kind = kind; this.value = value; }
}
const truth = (value) => value !== null && value !== false && value !== 0 && value !== '' && (!Array.isArray(value) || value.length > 0);
const numeric = (value) => {
  if (typeof value !== 'number' && typeof value !== 'boolean') throw new LocalizedError('error.numericInput');
  return Number(value);
};
export const formatValue = pythonText;

export class Simulator {
  constructor({ onLog = () => {}, onHighlight = () => {}, onMotion = () => {}, onLighting = () => {}, onBuzzer = () => {}, onStep = () => {}, maxSteps = 50000, maxDurationMs = 120000 } = {}) {
    Object.assign(this, { onLog, onHighlight, onMotion, onLighting, onBuzzer, onStep, maxSteps, maxDurationMs });
    this.running = false;
  }
  stop() { this.controller?.abort(new SimulationStopped()); }
  emitLog(key, params, kind) {
    this.onLog(t(key, params), kind, message(key, params));
  }
  async run(program) {
    if (this.running) throw new LocalizedError('error.alreadyRunning');
    this.running = true;
    this.controller = new AbortController();
    this.steps = 0;
    this.stepLimit = this.maxSteps;
    this.callDepth = 0;
    this.frames = [];
    this.timerOrigin = performance.now();
    this.buzzerCommand = null;
    this.scanActive = this.lineActive = this.cameraOpen = false;
    this.program = program;
    this.globals = new Map(program.variables.map((id) => [id, null]));
    this.setDeadline(performance.now() + this.maxDurationMs);
    try {
      this.emitLog('log.started', {}, 'system');
      await this.execute(program.main, null);
      const { signal } = this.controller;
      signal.throwIfAborted();
      if (this.buzzerCommand?.kind === 'infinite' || this.lineActive || this.scanActive) {
        clearTimeout(this.timer); // The interpreter has finished; the simulated device is still active.
        this.onHighlight(null);
        signal.throwIfAborted();
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }
      this.emitLog('log.completed', { steps: this.steps }, 'success');
      return { status: 'completed', steps: this.steps };
    } catch (error) {
      if (this.lineActive) this.emitLog('line.simStop', {}, 'system');
      if (this.scanActive) this.emitLog('tilt.simScanStop', {}, 'system');
      if (this.buzzerCommand) {
        this.onBuzzer(simulatedCommand({ action: 'stop' }));
        this.emitLog('log.buzzer', { command: message('buzzer.sentStop') }, 'system');
        this.buzzerCommand = null;
      }
      if (error instanceof Flow) throw new LocalizedError('error.invalidControlFlow');
      throw error;
    } finally {
      clearTimeout(this.timer);
      this.lineActive = false;
      this.scanActive = false;
      this.running = false;
      this.onHighlight(null);
      this.onMotion({ label: t('motion.stop'), motionKey: 'motion.stop', power: 0, idle: true });
      this.emitLog('log.safeStop', {}, 'system');
    }
  }
  setDeadline(deadline) {
    clearTimeout(this.timer);
    this.deadline = deadline;
    this.timer = setTimeout(() => this.controller.abort(new LocalizedError('error.durationLimit', { seconds: this.maxDurationMs / 1000 })),
      Math.max(0, deadline - performance.now()));
  }
  async checkpoint(id) {
    this.controller.signal.throwIfAborted();
    if (++this.steps > this.stepLimit) throw new LocalizedError('error.stepLimit', { steps: this.maxSteps });
    if (this.steps % 50 === 0) {
      this.onStep(this.steps);
      await this.delay(0);
    }
    if (id) this.onHighlight(id);
  }
  delay(ms) {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const cancel = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }
  checked(value) {
    if (Array.isArray(value)) checkLists([value]);
    if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > 1e100)) throw new LocalizedError('error.numericRange');
    if (typeof value === 'string' && value.length > 20000) throw new LocalizedError('error.textLimit', { limit: 20000 });
    return value;
  }
  read(id, locals) { return locals?.has(id) ? locals.get(id) : this.globals.get(id) ?? null; }
  write(id, value, locals) {
    const scope = locals?.has(id) ? locals : this.globals;
    const old = scope.get(id), existed = scope.has(id);
    scope.set(id, this.checked(value));
    if (Array.isArray(value)) {
      try { this.checkListState(); }
      catch (error) { if (existed) scope.set(id, old); else scope.delete(id); throw error; }
    }
  }
  checkListState(value) {
    checkLists((function* (scopes) { yield value; for (const scope of scopes) yield* scope.values(); })([this.globals, ...this.frames]));
  }
  async evaluateBasic(node, locals) {
    const { type, fields } = node;
    if (type === 'timer_read') return (performance.now() - this.timerOrigin) / 1000;
    if (type === 'timer_reset') { this.timerOrigin = performance.now(); return null; }
    const args = [];
    for (const [name, fallback] of basicInputs(type, node.itemCount)) {
      args.push(await this.input(node, name, locals, Array.isArray(fallback) ? [] : /^AT[12]?$/.test(name) ? Number(this.program.oneBased !== false) : fallback));
      if (Array.isArray(args.at(-1))) checkLists(args);
    }
    return this.checked(basicValue(type, basic[type][0].map(name => fields[name]), args, this.program.oneBased !== false, value => this.checkListState(value)));
  }
  async input(node, name, locals, fallback = 0) {
    return node.inputs[name] ? this.evaluate(node.inputs[name], locals) : fallback;
  }
  async evaluate(node, locals) {
    await this.checkpoint();
    const field = node.fields;
    const get = (name, fallback = 0) => this.input(node, name, locals, fallback);
    let value;
    switch (node.type) {
      case 'math_number': value = Number(field.NUM); break;
      case 'text': value = field.TEXT; break;
      case 'robot_vision_detected_color': value = 'none'; break;
      case 'logic_boolean': value = field.BOOL === 'TRUE'; break;
      case 'logic_null': value = null; break;
      case 'variables_get': value = this.read(field.VAR, locals); break;
      case 'logic_negate': value = !truth(await get('BOOL', false)); break;
      case 'logic_operation': {
        const left = await get('A', false);
        if (field.OP === 'AND') value = truth(left) ? await get('B', false) : left;
        else value = truth(left) ? left : await get('B', false);
        break;
      }
      case 'logic_ternary': value = truth(await get('IF', false)) ? await get('THEN', null) : await get('ELSE', null); break;
      case 'logic_compare': {
        const a = await get('A'), b = await get('B');
        if (field.OP === 'EQ' || field.OP === 'NEQ') { value = equalValues(a, b) === (field.OP === 'EQ'); break; }
        if (Array.isArray(a) && Array.isArray(b)) {
          const cmp = compareLists(a, b);
          value = { LT: cmp < 0, LTE: cmp <= 0, GT: cmp > 0, GTE: cmp >= 0 }[field.OP];
          break;
        }
        const numericPair = ['number', 'boolean'].includes(typeof a) && ['number', 'boolean'].includes(typeof b);
        if (!numericPair && !(typeof a === 'string' && typeof b === 'string')) throw new LocalizedError('error.comparisonInput');
        value = { LT: () => a < b, LTE: () => a <= b, GT: () => a > b, GTE: () => a >= b }[field.OP]?.();
        break;
      }
      case 'math_arithmetic': {
        const a = await get('A'), b = await get('B');
        if (field.OP === 'ADD' && typeof a === 'string' && typeof b === 'string') { value = a + b; break; }
        if (field.OP === 'MULTIPLY' && (typeof a === 'string' || typeof b === 'string')) {
          const text = typeof a === 'string' ? a : b, count = numeric(typeof a === 'string' ? b : a);
          if (!Number.isInteger(count) || text.length * Math.max(0, count) > 20000) throw new LocalizedError('error.textRepeat');
          value = text.repeat(Math.max(0, count)); break;
        }
        if (field.OP === 'POWER' && (typeof a !== 'number' || typeof b !== 'number')) failBasic(node.type);
        const x = numeric(a), y = numeric(b);
        if (field.OP === 'DIVIDE' && y === 0) throw new LocalizedError('error.divisionByZero');
        value = { ADD: () => x + y, MINUS: () => x - y, MULTIPLY: () => x * y, DIVIDE: () => x / y, POWER: () => x ** y }[field.OP]?.();
        break;
      }
      case 'math_single': case 'math_trig': case 'math_round': {
        const input = await get('NUM');
        if (node.type !== 'math_round' && field.OP !== 'ABS' && typeof input !== 'number') failBasic(node.type);
        const n = numeric(input);
        if (field.OP === 'TAN' && Math.abs(n % 180) === 90) failBasic(node.type);
        const rounded = Math.round(n);
        const operations = {
          ROOT: () => Math.sqrt(n), ABS: () => Math.abs(n), NEG: () => -n, LN: () => Math.log(n), LOG10: () => Math.log10(n),
          EXP: () => Math.exp(n), POW10: () => 10 ** n,
          ROUND: () => Math.abs(n % 1) === 0.5 ? (rounded % 2 === 0 ? rounded : rounded - 1) : rounded,
          ROUNDUP: () => Math.ceil(n), ROUNDDOWN: () => Math.floor(n),
          SIN: () => Math.sin(n * Math.PI / 180), COS: () => Math.cos(n * Math.PI / 180), TAN: () => Math.tan(n * Math.PI / 180),
          ASIN: () => Math.asin(n) * 180 / Math.PI, ACOS: () => Math.acos(n) * 180 / Math.PI, ATAN: () => Math.atan(n) * 180 / Math.PI,
        };
        value = operations[field.OP]?.(); break;
      }
      case 'math_modulo': {
        const a = numeric(await get('DIVIDEND')), b = numeric(await get('DIVISOR'));
        if (b === 0) throw new LocalizedError('error.moduloByZero');
        const remainder = a % b;
        value = remainder && (remainder < 0) !== (b < 0) ? remainder + b : remainder;
        break;
      }
      case 'math_minmax': value = (field.OP === 'MIN' ? Math.min : Math.max)(numeric(await get('A')), numeric(await get('B'))); break;
      case 'math_constrain': value = Math.min(Math.max(numeric(await get('VALUE')), numeric(await get('LOW'))), numeric(await get('HIGH', Infinity))); break;
      case 'math_random_int': {
        const a = numeric(await get('FROM')), b = numeric(await get('TO'));
        if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a > b) throw new LocalizedError('error.randomIntegerBounds');
        value = a + Math.floor(Math.random() * (b - a + 1)); break;
      }
      case 'math_random_float': value = Math.random(); break;
      case 'text_join': {
        let text = '';
        for (let i = 0; i < node.itemCount; i++) text = this.checked(text + formatValue(await get(`ADD${i}`, '')));
        value = text; break;
      }
      case 'procedures_callreturn': value = await this.call(node, locals); break;
      default:
        if (Object.hasOwn(basic, node.type)) return this.evaluateBasic(node, locals);
        throw new LocalizedError('error.unsupportedExpression', { type: node.type });
    }
    if (value === undefined) throw new LocalizedError('error.invalidOperation', { type: node.type });
    return this.checked(value);
  }
  async call(node, callerLocals) {
    if (this.callDepth >= 64) throw new LocalizedError('error.callDepthLimit', { limit: 64 });
    const definition = this.program.procedures.get(node.procedure);
    if (!definition) throw new LocalizedError('error.missingProcedure');
    const locals = new Map();
    for (let i = 0; i < definition.parameters.length; i++) locals.set(definition.parameters[i], await this.input(node, `ARG${i}`, callerLocals, null));
    this.callDepth++;
    this.frames.push(locals);
    try {
      this.checkListState();
      await this.execute(definition.bodies.STACK || [], locals);
      return definition.inputs.RETURN ? await this.evaluate(definition.inputs.RETURN, locals) : null;
    } catch (flow) {
      if (flow instanceof Flow && flow.kind === 'return') return flow.value;
      throw flow;
    } finally { this.frames.pop(); this.callDepth--; }
  }
  async loopBody(body, locals) {
    try { await this.execute(body, locals); }
    catch (flow) {
      if (!(flow instanceof Flow) || flow.kind === 'return') throw flow;
      return flow.kind;
    }
    return null;
  }
  async execute(instructions, locals) {
    for (const node of instructions) {
      await this.checkpoint(node.id);
      const get = (name, fallback = 0) => this.input(node, name, locals, fallback);
      const body = (name) => node.bodies[name] || [];
      const motion = MOTIONS[node.type];
      if (motion) {
        const power = Number(node.fields.POWER), seconds = Number(node.fields.SECONDS);
        this.validateMotion(power, seconds);
        this.onMotion({ label: t(motion.labelKey), motionKey: motion.labelKey, power, seconds });
        this.emitLog('log.motion', { icon: motion.icon, motion: message(motion.labelKey), power, seconds }, 'motion');
        await this.delay(seconds * 1000);
        this.onMotion({ label: t('motion.stop'), motionKey: 'motion.stop', power: 0, idle: true });
        this.emitLog('log.motionEnded', {}, 'system');
        continue;
      }
      switch (node.type) {
        case 'buzzer_intermittent': case 'buzzer_continuous': case 'buzzer_stop': {
          const action = node.type.slice(7);
          const data = { action };
          for (const [name, value] of Object.entries(buzzerInputs[action])) data[name] = await get(name, value);
          if (!validBuzzerCommand(data)) throw new LocalizedError('buzzer.range');
          this.controller.signal.throwIfAborted();
          const command = simulatedCommand(data);
          this.onBuzzer(command);
          this.buzzerCommand = command.kind === 'stop' ? null : command;
          this.emitLog('log.buzzer', { command: message(action === 'stop' ? 'buzzer.sentStop' : `buzzer.${action}`) }, 'system');
          break;
        }
        case 'lighting_color': case 'lighting_rgb': case 'lighting_off': {
          const rgb = node.type === 'lighting_off' ? [0, 0, 0] : node.type === 'lighting_color' ? fromHex(node.fields.COLOR)
            : await Promise.all(channels.map((name) => get(name)));
          if (!rgb.every(isChannel)) throw new LocalizedError('lighting.range');
          this.controller.signal.throwIfAborted();
          this.onLighting(targets[node.fields.TARGET].map((id) => [id, ...rgb]), node.fields.BRIGHTNESS ?? 100);
          this.emitLog('log.lighting', { colors: toHex(scaleRgb(rgb, node.fields.BRIGHTNESS ?? 100)) }, 'system');
          break;
        }
        case 'sonar_light_on': case 'sonar_light_color': case 'sonar_light_off':
          this.emitLog('ultrasonic.lightSim', {
            target: message(`lighting.light.${node.fields.TARGET}`),
            color: toHex(sonarLightRgb(node.type, node.fields.COLOR)),
          }, 'system');
          break;
        case 'robot_vision_camera_open': this.cameraOpen = true; break;
        case 'robot_vision_scan_start':
          if (this.scanActive) throw new LocalizedError('tilt.manualBlocked');
          this.scanActive = true;
          this.emitLog('tilt.simScan', { start: node.fields.START, end: node.fields.END }, 'system');
          break;
        case 'robot_vision_scan_stop':
          if (this.scanActive) this.emitLog('tilt.simScanStop', {}, 'system');
          this.scanActive = false;
          break;
        case 'robot_vision_tilt_set':
          if (this.scanActive) throw new LocalizedError('tilt.manualBlocked');
          this.emitLog('tilt.simAngle', { angle: node.fields.ANGLE }, 'system');
          break;
        case 'robot_vision_camera_close':
          this.cameraOpen = false;
          if (!this.lineActive) break;
          // Closing the simulated camera also releases its simulated line task.
        case 'robot_vision_line_stop':
          this.lineActive = false;
          this.emitLog('line.simStop', {}, 'system');
          break;
        case 'robot_vision_line_start':
          if (!this.cameraOpen) throw new LocalizedError('line.requiresCamera');
          this.lineActive = true;
          this.emitLog('line.simStart', {}, 'system');
          break;
        case 'robot_stop': this.onMotion({ label: t('motion.stop'), motionKey: 'motion.stop', power: 0, idle: true }); this.emitLog('log.stop', {}, 'motion'); break;
        case 'robot_wait': {
          const seconds = await get('SECONDS', 1);
          this.validateMotion(0, seconds);
          this.emitLog('log.wait', { seconds }, 'wait');
          await this.delay(seconds * 1000); break;
        }
        case 'text_print': this.onLog(formatValue(await get('TEXT', '')), 'print'); break;
        case 'variables_set': this.write(node.fields.VAR, await get('VALUE'), locals); break;
        case 'math_change': {
          const old = this.read(node.fields.VAR, locals);
          this.write(node.fields.VAR, (typeof old === 'number' || typeof old === 'boolean' ? Number(old) : 0) + numeric(await get('DELTA')), locals); break;
        }
        case 'text_append': this.write(node.fields.VAR, formatValue(this.read(node.fields.VAR, locals)) + formatValue(await get('TEXT', '')), locals); break;
        case 'controls_if': {
          let matched = false;
          for (let i = 0; Object.hasOwn(node.bodies, `DO${i}`); i++) {
            if (truth(await get(`IF${i}`, false))) { await this.execute(body(`DO${i}`), locals); matched = true; break; }
          }
          if (!matched) await this.execute(body('ELSE'), locals);
          break;
        }
        case 'controls_repeat_ext': {
          const times = Math.max(0, Math.trunc(numeric(await get('TIMES'))));
          for (let i = 0; i < times; i++) {
            await this.checkpoint(node.id);
            if (await this.loopBody(body('DO'), locals) === 'break') break;
          }
          break;
        }
        case 'controls_forever': case 'controls_whileUntil': {
          const forever = node.type === 'controls_forever', recurring = forever && !locals, started = performance.now();
          const outer = { deadline: this.deadline, remaining: this.stepLimit - this.steps };
          let cycleSteps = this.steps;
          if (recurring) {
            this.stepLimit = this.steps + this.maxSteps;
            this.setDeadline(started + this.maxDurationMs);
          }
          try {
            for (;;) {
              const cycle = performance.now();
              await this.checkpoint(node.id);
              if (!forever && truth(await get('BOOL', false)) === (node.fields.MODE === 'UNTIL')) break;
              if (await this.loopBody(body('DO'), locals) === 'break') break;
              const remaining = 16 - (performance.now() - cycle);
              if (remaining > 0) await this.delay(remaining);
              if (recurring) {
                cycleSteps = this.steps;
                this.stepLimit = this.steps + this.maxSteps;
                this.setDeadline(performance.now() + this.maxDurationMs);
              }
            }
          } finally {
            if (recurring) {
              this.stepLimit = cycleSteps + outer.remaining;
              this.setDeadline(outer.deadline + (performance.now() - started));
            }
          }
          break;
        }
        case 'controls_for': {
          const from = numeric(await get('FROM')), to = numeric(await get('TO')), step = Math.abs(numeric(await get('BY', 1)));
          if (!step) throw new LocalizedError('error.zeroLoopStep');
          const direction = from <= to ? 1 : -1;
          const bound = direction > 0 ? Math.min : Math.max;
          const count = Math.floor(Math.abs(to - from) / step + 1e-12) + 1;
          for (let i = 0; i < count; i++) {
            await this.checkpoint(node.id);
            this.write(node.fields.VAR, bound(from + i * direction * step, to), locals);
            if (await this.loopBody(body('DO'), locals) === 'break') break;
          }
          break;
        }
        case 'controls_forEach': {
          const items = await get('LIST', []);
          if (!Array.isArray(items)) failBasic(node.type);
          for (const item of items) {
            await this.checkpoint(node.id);
            this.write(node.fields.VAR, item, locals);
            if (await this.loopBody(body('DO'), locals) === 'break') break;
          }
          break;
        }
        case 'timer_reset': case 'lists_setIndex': case 'lists_getIndex': await this.evaluateBasic(node, locals); break;
        case 'controls_flow_statements': throw new Flow(node.fields.FLOW === 'BREAK' ? 'break' : 'continue');
        case 'procedures_callnoreturn': await this.call(node, locals); break;
        case 'procedures_ifreturn': if (truth(await get('CONDITION', false))) throw new Flow('return', node.hasReturnValue ? await get('VALUE', null) : null); break;
        case 'expression': await this.evaluate(node.value, locals); break;
        default: throw new LocalizedError('error.unsupportedInstruction', { type: node.type });
      }
    }
  }
  validateMotion(power, seconds) {
    if (!Number.isFinite(power) || power < 0 || power > 100 || !Number.isFinite(seconds) || seconds < 0 || seconds > 60) throw new LocalizedError('error.motionBounds');
  }
}