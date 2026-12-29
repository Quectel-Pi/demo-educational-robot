const block = (type, options = {}) => ({ type, ...options });
const number = (NUM) => ({ shadow: block('math_number', { fields: { NUM } }) });
const sequence = (blocks) => blocks.reduceRight((next, current) => next
  ? { ...current, next: { block: next } } : current, null);
const body = (...blocks) => ({ block: sequence(blocks) });
const wait = (SECONDS) => block('robot_wait', { inputs: { SECONDS: number(SECONDS) } });
const motion = (direction, POWER, SECONDS = 1, MODE = 'TIMED') =>
  block(`robot_${direction}`, { fields: { POWER, SECONDS, MODE } });
const stop = () => block('robot_stop');
const vision = (action, fields) => block(`robot_vision_${action}`, fields ? { fields } : {});
const light = (COLOR) => block('lighting_color', { fields: { TARGET: 'all', COLOR, BRIGHTNESS: 50 } });
const lightsOff = () => block('lighting_off', { fields: { TARGET: 'all' } });
const ring = (freq, on_time, off_time, repeat) => block('buzzer_intermittent', {
  inputs: { freq: number(freq), on_time: number(on_time), off_time: number(off_time), repeat: number(repeat) },
});
const silence = () => block('buzzer_stop');
const repeat = (times, ...blocks) => block('controls_repeat_ext', { inputs: { TIMES: number(times), DO: body(...blocks) } });
const forever = (...blocks) => block('controls_forever', { inputs: { DO: body(...blocks) } });
const branch = (test, yes, no) => block('controls_if', {
  extraState: { hasElse: true }, inputs: { IF0: { block: test }, DO0: body(...yes), ELSE: body(...no) },
});
const exitLoop = () => block('controls_flow_statements', { fields: { FLOW: 'BREAK' } });
const distance = (mm, clear, blocked) => branch(vision('sonar_gt', { MM: mm }), clear, blocked);

const value = (type, options) => ({ block: block(type, options) });
const variable = (id) => ({ VAR: { id } });
const get = (id) => value('variables_get', { fields: variable(id) });
const set = (id, VALUE) => block('variables_set', { fields: variable(id), inputs: { VALUE } });
const text = (TEXT) => value('text', { fields: { TEXT } });
const colorCompare = (OP, B) => block('logic_compare', { fields: { OP }, inputs: { A: get('currentColor'), B } });
const list = (items) => value('lists_create_with', {
  extraState: { itemCount: items.length },
  inputs: Object.fromEntries(items.map((item, index) => [`ADD${index}`, item])),
});
const length = (id) => value('lists_length', { inputs: { VALUE: get(id) } });
const itemAt = (id, AT) => value('lists_getIndex', {
  fields: { MODE: 'GET', WHERE: 'FROM_START' }, inputs: { VALUE: get(id), AT },
});
const math = (OP, A, B) => value('math_arithmetic', { fields: { OP }, inputs: { A, B } });
const count = (id, FROM, TO, BY, ...actions) => block('controls_for', {
  fields: variable(id), inputs: { FROM, TO, BY, DO: body(...actions) },
});
const rgb = (TARGET, R, G, B) => block('lighting_rgb', { fields: { TARGET }, inputs: { R, G, B } });
const rgbFromList = (target, id) => rgb(target, ...[1, 2, 3].map((index) => itemAt(id, number(index))));
const solidRgb = (target, r, g, b) => rgb(target, number(r), number(g), number(b));
const cyanChannel = (percent) => value('math_round', {
  fields: { OP: 'ROUND' }, inputs: { NUM: math('DIVIDE', math('MULTIPLY', number(255), percent), number(100)) },
});
const breathe = (target, percent) => rgb(target, number(0), cyanChannel(percent), cyanChannel(percent));
const breathStep = () => [
  breathe('1', get('intensity')), breathe('2', math('MINUS', number(100), get('intensity'))), wait(.15),
];
const randomRgb = (target) => rgb(target, ...Array.from({ length: 3 }, () => value('math_random_int', {
  inputs: { FROM: number(0), TO: number(255) },
})));

const course = (id, zh, en, blocks, variables) => ({
  id, names: { zh, en },
  project: { format: 'quectel-m2-blockly', version: 1, workspace: {
    blocks: { languageVersion: 0, blocks: [{ ...sequence(blocks), x: 42, y: 42 }] },
    ...(variables && { variables: Object.entries(variables).map(([id, name]) => ({ id, name })) }),
  } },
});

export const courses = [
  course('01', '机器人基础运动', 'Basic Robot Motion', [
    motion('forward', 30), wait(1), motion('backward', 30), wait(1), motion('strafe_left', 30), wait(1),
    motion('strafe_right', 30), wait(1), motion('turn_left', 30), wait(1), motion('turn_right', 30), stop(),
  ]),
  course('02', '七彩灯光', 'Colorful Lights', [
    repeat(3, ...['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#ffffff']
      .flatMap((color) => [light(color), wait(.5)])), lightsOff(),
  ]),
  course('03', '炫彩灯光秀', 'RGB Light Show', [
    set('palette', list([
      [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
      [0, 255, 255], [255, 0, 255], [255, 255, 255],
    ].map((color) => list(color.map(number))))),
    repeat(2, count('i', number(1), length('palette'), number(1),
      set('current', itemAt('palette', get('i'))),
      set('next', itemAt('palette', math('ADD', value('math_modulo', {
        inputs: { DIVIDEND: get('i'), DIVISOR: length('palette') },
      }), number(1)))),
      rgbFromList('1', 'current'), rgbFromList('2', 'next'), wait(.5),
    )),
    repeat(8, solidRgb('1', 255, 0, 0), solidRgb('2', 0, 0, 255), wait(.25),
      solidRgb('1', 0, 0, 255), solidRgb('2', 255, 0, 0), wait(.25)),
    repeat(2, count('intensity', number(0), number(100), number(10), ...breathStep()),
      count('intensity', number(90), number(0), number(10), ...breathStep())),
    repeat(20, randomRgb('1'), randomRgb('2'), wait(.25)),
    lightsOff(),
  ], { palette: 'palette', i: 'i', current: 'current color', next: 'next color', intensity: 'intensity' }),
  course('04', '蜂鸣器演奏', 'Buzzer Melody', [
    ...[262, 294, 330, 349, 392, 440, 494, 523].flatMap((hz) => [ring(hz, .3, .1, 1), wait(.5)]), silence(),
  ]),
  course('05', '蜂鸣器演奏《欢乐颂》', 'Buzzer Music — Ode to Joy', [
    set('notes', list([
      330, 330, 349, 392, 392, 349, 330, 294,
      262, 262, 294, 330, 330, 294, 294,
      330, 330, 349, 392, 392, 349, 330, 294,
      262, 262, 294, 330, 294, 262, 262,
    ].map(number))),
    set('beats', list([
      1, 1, 1, 1, 1, 1, 1, 1,
      1, 1, 1, 1, 1.5, 0.5, 2,
      1, 1, 1, 1, 1, 1, 1, 1,
      1, 1, 1, 1, 1.5, 0.5, 2,
    ].map(number))),
    set('beatSeconds', number(.4)),
    count('i', number(1), length('notes'), number(1),
      set('freq', itemAt('notes', get('i'))),
      set('duration', math('MULTIPLY', itemAt('beats', get('i')), get('beatSeconds'))),
      block('buzzer_intermittent', { inputs: {
        freq: get('freq'), on_time: math('MINUS', get('duration'), number(.05)),
        off_time: number(.05), repeat: number(1),
      } }),
      block('robot_wait', { inputs: { SECONDS: get('duration') } }),
    ),
    silence(),
  ], { notes: 'note frequencies', beats: 'note beats', beatSeconds: 'seconds per beat',
    i: 'i', freq: 'frequency', duration: 'note duration' }),
  course('06', '机器人轨迹挑战', 'Robot Path Challenge', [
    repeat(2, motion('forward', 30, 2), motion('strafe_right', 30, 2),
      motion('backward', 30, 2), motion('strafe_left', 30, 2)), stop(),
  ]),
  course('07', '智能避障', 'Obstacle Avoidance', [
    vision('sonar_start'), vision('sonar_wait'), forever(
      distance(300, [motion('forward', 20, 1, 'CONTINUOUS')], [stop(), motion('strafe_right', 20), stop()]), wait(.1),
    ),
  ]),
  course('08', '自动停车', 'Automatic Parking', [
    vision('sonar_start'), vision('sonar_wait'), light('#00ff00'), forever(
      distance(200, [motion('forward', 20, 1, 'CONTINUOUS')], [
        stop(), motion('strafe_right', 20, 2), stop(), light('#ff0000'), ring(1000, .2, .2, 3), wait(1.5), exitLoop(),
      ]), wait(.1),
    ), stop(), silence(), lightsOff(), vision('sonar_stop'),
  ]),
  course('09', '颜色识别与声光反馈', 'Color Recognition with Light and Sound Feedback', [
    vision('camera_open'), vision('color', { COLOR: 'all' }), vision('tilt_set', { ANGLE: 90 }), vision('find_start'),
    set('lastColor', text('none')), lightsOff(),
    forever(
      set('currentColor', { block: vision('detected_color') }),
      block('controls_if', { inputs: { IF0: { block: colorCompare('NEQ', get('lastColor')) }, DO0: body(
        branch(colorCompare('EQ', text('none')), [lightsOff()], [
          block('controls_if', {
            extraState: { elseIfCount: 3, hasElse: true },
            inputs: {
              ...Object.fromEntries(Object.entries({ red: '#ff0000', green: '#00ff00', blue: '#0000ff', yellow: '#ffff00' })
                .flatMap(([name, hex], i) => [[`IF${i}`, { block: colorCompare('EQ', text(name)) }], [`DO${i}`, body(light(hex))]])),
              ELSE: body(lightsOff()),
            },
          }), ring(1000, .1, .05, 1),
        ]),
        set('lastColor', get('currentColor')),
      ) } }),
    ),
  ], { currentColor: 'current color', lastColor: 'previous color' }),
  course('10', '寻找与追踪物体', 'Object Search and Tracking', [
    vision('camera_open'), vision('color', { COLOR: 'green' }), vision('tilt_set', { ANGLE: 90 }), vision('find_start'),
    block('controls_whileUntil', { fields: { MODE: 'UNTIL' }, inputs: { BOOL: { block: vision('found') }, DO: body(wait(.1)) } }),
    vision('follow_start'),
  ]),
  course('11', '智能循迹', 'Visual Line Following', [
    vision('camera_open'), vision('tilt_set', { ANGLE: 160 }), wait(1), vision('line_start'),
  ]),
  course('12', '智能巡逻与声光报警', 'Smart Patrol and Sound-Light Alert', [
    vision('sonar_start'), vision('sonar_wait'), forever(
      distance(300, [light('#00ff00'), motion('forward', 20, 1, 'CONTINUOUS')], [
        stop(), light('#ff0000'), ring(1000, .2, .2, 2), wait(1),
      ]), wait(.1),
    ),
  ]),
];