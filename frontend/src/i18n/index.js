import { systemMessages } from './messages.js';
import { visionPairs } from './vision.js';
import { ultrasonicPairs } from './ultrasonic.js';
import { lightingPairs } from './lighting.js';
import { buzzerPairs } from './buzzer.js';
import { linePairs } from './line.js';

export const LANGUAGE_STORAGE_KEY = 'quectel-m2-language';
const pairs = {
  ...visionPairs,
  ...ultrasonicPairs,
  ...lightingPairs,
  ...buzzerPairs,
  ...linePairs,
  'page.title': ['Quectel Pi M2 · 机器人创作实验室', 'Quectel Pi M2 · Robot Creative Lab'],
  'page.home': ['Quectel Pi M2 首页', 'Quectel Pi M2 home'],
  'page.subtitle': ['机器人创作实验室', 'Robot Creative Lab'],
  'page.mode': ['图形化编程', 'Visual Programming'],
  'page.toolbar': ['项目操作', 'Project actions'],
  'page.workspace': ['图形化编程工作区', 'Visual programming workspace'],
  'page.heading': ['让想法，动起来', 'Bring ideas to life'],
  'page.punctuation': ['。', '.'],
  'page.inspector': ['课程解析、代码、摄像头、传感器、灯光、蜂鸣器与模拟运行', 'Course guide, code, camera, sensors, lights, buzzer and simulation'],
  'page.hint': ['拖拽积木 · 拼接逻辑 · 探索运动', 'Drag blocks · Connect logic · Explore motion'],
  'page.zoomHint': ['滚轮缩放 / 拖动画布', 'Scroll to zoom / Drag to pan'],
  'page.footer': ['面向创造的机器人编程课堂', 'A robotics classroom built for creativity'],
  'button.run': ['运行（M2）', 'Run on M2'], 'button.stop': ['停止', 'Stop'],
  'button.save': ['保存', 'Save'], 'button.load': ['加载', 'Load'], 'button.clear': ['清空', 'Clear'],
  'button.fit': ['适应画布', 'Fit canvas'], 'button.copy': ['复制', 'Copy'], 'button.clearLog': ['清除日志', 'Clear log'],
  'button.language': ['切换界面语言（当前：中文）', 'Switch interface language (current: English)'],
  'button.resetLayout': ['恢复布局', 'Reset Layout'],
  'layout.columns': ['调整工作区与右侧面板宽度', 'Resize workspace and side panel'],
  'layout.rows': ['调整代码区与运行终端高度', 'Resize code preview and run terminal'],
  'code.title': ['Python 代码', 'Python Code'], 'code.live': ['实时生成', 'Live'],
  'inspector.lights': ['灯光', 'Lights'],
  'guide.tab': ['课程解析', 'Course Guide'],
  'guide.tabs': ['课程、代码和设备视图', 'Course, code and device views'],
  'guide.empty': ['请从左侧课程案例中选择一个课程。', 'Choose a course from Course Examples on the left.'],
  'guide.level': ['课程难度：{level}', 'Difficulty: {level}'],
  'guide.level.basic': ['基础', 'Beginner'],
  'guide.level.intermediate': ['进阶', 'Intermediate'],
  'guide.level.integrated': ['综合', 'Integrated'],
  'guide.goal': ['课程目标', 'Learning goal'],
  'guide.concepts': ['学习知识点', 'Key concepts'],
  'guide.walkthrough': ['程序解析', 'How the program works'],
  'guide.outcome': ['预期效果', 'Expected result'],
  'guide.practice': ['拓展练习', 'Try it yourself'],
  'guide.tip': ['实验提示', 'Experiment tips'],
  'code.readonly': ['只读预览', 'Read-only'], 'code.aria': ['实时 Python 代码', 'Live Python code'],
  'code.header': ['# Quectel Pi M2 · 教育机器人程序', '# Quectel Pi M2 · Educational robot program'],
  'code.robotNotice': ['# 直接运行此代码需要提供 robot 对象。', '# Running this code directly requires a robot object.'],
  'code.empty': ['# 从左侧拖入积木，开始创作吧！', '# Drag blocks from the toolbox to start creating!'],
  'code.failed': ['# 代码生成失败：{reason}\n# 请检查积木的连接。', '# Code generation failed: {reason}\n# Check the block connections.'],
  'terminal.title': ['运行终端', 'Run terminal'], 'terminal.aria': ['运行日志', 'Run log'],
  'terminal.emptyHint': ['运行程序后，日志将显示在这里。', 'Logs will appear here after you run a program.'],
  'status.ready': ['就绪', 'Ready'], 'status.running': ['运行中', 'Running'],
  'status.steps': ['运行中 · {steps} 步', 'Running · {steps} steps'],
  'status.stopping': ['正在停止…', 'Stopping…'], 'status.stopped': ['已停止', 'Stopped'],
  'status.completed': ['运行完成', 'Completed'], 'status.error': ['运行异常', 'Run failed'],
  'status.blocks': ['{count} 块积木', '{count} blocks'],
  'status.logs': ['{count} 条日志', '{count} log entries'],
  'status.snapshot': ['模拟运行中 · 编辑将在下一次运行生效', 'Simulation running · Edits apply to the next run'],
  'robot.ready': ['机器人已就绪', 'Robot ready'], 'robot.waiting': ['麦克纳姆轮底盘 / 等待指令', 'Mecanum chassis / Awaiting instructions'],
  'robot.stopped': ['机器人已停止', 'Robot stopped'], 'robot.idle': ['模拟底盘归零 / 未连接硬件', 'Chassis motion reset / No hardware'],
  'robot.detail': ['运动强度 {power}% / 持续 {seconds} 秒', 'Power {power}% / Duration {seconds} s'],
  'toast.preflight': ['程序检查未通过，请在 Python 页签的运行终端查看日志。', 'Program check failed. See the log in the run terminal on the Python tab.'],
  'toast.empty': ['请先添加可执行的积木，函数定义需要通过调用积木执行。', 'Add executable blocks first. Function definitions need a call block.'],
  'toast.saved': ['项目 JSON 已生成，请保留下载的文件。', 'Project JSON generated. Keep the downloaded file.'],
  'toast.saveFailed': ['保存失败：{reason}', 'Save failed: {reason}'],
  'toast.fileLimit': ['文件不能超过 2 MB。', 'The file cannot exceed 2 MB.'],
  'toast.stopFirst': ['请先停止运行，再加载项目。', 'Stop the simulation before loading a project.'],
  'toast.courseBusy': ['程序运行或项目加载期间不能加载课程案例。', 'Course examples cannot be loaded while a program is running or a project is loading.'],
  'toast.loaded': ['项目加载成功。', 'Project loaded successfully.'],
  'toast.loadFailed': ['加载失败，原工作区未被替换。', 'Loading failed. The original workspace was not replaced.'],
  'toast.cleared': ['工作区已清空。', 'Workspace cleared.'],
  'toast.copied': ['Python 代码已复制。', 'Python code copied.'],
  'toast.copyFailed': ['当前浏览器不允许复制，可在代码区手动选择复制。', 'Clipboard access is unavailable. Select and copy the code manually.'],
  'toast.languageFailed': ['语言切换失败，原程序已恢复：{reason}', 'Language change failed. The original program was restored: {reason}'],
  'toast.storage': ['浏览器无法保存语言偏好，本次切换仍然有效。', 'Language changed, but this browser cannot save the preference.'],
  'confirm.load': ['加载将替换当前工作区。请确认已保存需要保留的程序。', 'Loading will replace the workspace. Make sure you have saved your program.'],
  'confirm.clear': ['确定清空所有积木吗？此操作可通过 Ctrl+Z 撤销。', 'Clear all blocks? You can undo this with Ctrl+Z.'],
  'log.loaded': ['已加载项目：{name}', 'Project loaded: {name}'],
  'log.loadFailed': ['加载失败：{reason}', 'Load failed: {reason}'],
  'category.courses': ['课程案例', 'Course Examples'],
  'category.robot': ['机器人运动', 'Robot motion'], 'category.logic': ['逻辑判断', 'Logic'],
  'category.loops': ['循环控制', 'Loops'], 'category.math': ['数学运算', 'Math'],
  'category.text': ['文本', 'Text'], 'category.variables': ['变量', 'Variables'], 'category.functions': ['函数', 'Functions'],
  'category.lists': ['列表', 'Lists'],
  'blockly.LOGIC_TERNARY_CONDITION': ['条件取值', 'test'],
  'blockly.LOGIC_TERNARY_TOOLTIP': ['条件为真时取第一个值，否则取第二个值。只计算选中的值。', 'Returns the first value if the condition is true, otherwise the second. Only the selected value is evaluated.'],
  'block.timerReset': ['重置计时器', 'Reset timer'], 'block.timerRead': ['计时器时间（秒）', 'Timer (seconds)'],
  'block.textContains': ['文本 %1 包含 %2', 'text %1 contains %2'],
  'block.textFromNumber': ['数字 %1 转文本', 'number %1 to text'],
  'block.textToNumber': ['文本 %1 转数字', 'text %1 to number'],
  'error.basicInput': ['基础积木输入无效或超出限制：{type}', 'Invalid or out-of-range input: {type}'],
  'error.argumentCount': ['函数参数数量不匹配：{name}', 'Incorrect number of arguments: {name}'],
  'starter.greeting': ['你好，M2！开始我的第一次探索。', "Hello, M2! Let's start our first exploration."],
  'starter.completed': ['探索完成，做得真棒！', 'Exploration complete. Great job!'],
  'motion.forward': ['前进', 'Forward'], 'motion.backward': ['后退', 'Backward'],
  'motion.strafeLeft': ['向左横移', 'Strafe left'], 'motion.strafeRight': ['向右横移', 'Strafe right'],
  'motion.turnLeft': ['原地左转', 'Turn left'], 'motion.turnRight': ['原地右转', 'Turn right'],
  'block.motion': ['{icon} {motion}  动力 %1 %%', '{icon} {motion}  Power %1 %%'],
  'block.motionDuration': ['定时 %1 秒 %2', 'timed duration %1 s %2'],
  'block.motionTip': ['{motion}：动力 0～100%，用于调节电机驱动强度。定时模式可设 0～60 秒，到时自动停止，持续模式不按时间停止。', '{motion}: Power (0–100%) adjusts the motor drive level. Timed mode stops after the set duration (0–60 seconds), while continuous mode has no set duration.'],
  'block.stop': ['■ 停止运动', '■ Stop motion'], 'block.stopTip': ['立即停止模拟底盘运动。', 'Stop the simulated chassis immediately.'],
  'block.wait': ['等待 %1 秒', 'Wait %1 seconds'], 'block.waitTip': ['等待 0～60 秒后执行下一条指令。', 'Wait 0–60 seconds before the next instruction.'],
  'block.forever': ['无限循环', 'Forever'], 'block.foreverBody': ['执行 %1', 'do %1'],
  'block.minMax': ['%1：%2 和 %3', '%1 of %2 and %3'],
  'block.minimum': ['最小值', 'minimum'], 'block.maximum': ['最大值', 'maximum'],
  'error.motionExpressionsRemoved': ['工程含已移除的运动参数表达式，无法加载。请在旧版中改为数字字段后重新保存。', 'This project uses removed motion parameter expressions. Replace them with numeric fields in the previous version and save again.'],
  // Blockly 13.5.1 ships a few new accessibility labels untranslated in zh-hans.
  'blockly.PROCEDURES_DEFNORETURN_TITLE': ['定义函数', 'to'],
  'blockly.PROCEDURES_DEFRETURN_TITLE': ['定义函数', 'to'],
  'blockly.PROCEDURES_DEFNORETURN_PROCEDURE': ['my_function', 'do something'],
  'blockly.PROCEDURES_DEFRETURN_PROCEDURE': ['my_function', 'do something'],
  'blockly.PROCEDURES_DEFRETURN_RETURN': ['返回值', 'return'],
  'procedure.callPrefix': ['调用函数', 'Call function'],
  'procedure.thenReturn': ['则返回', 'return'],
  'blockly.KEYBOARD_NAV_COPIED_HINT': ['已复制，按 Ctrl + V 粘贴。', 'Copied. Press %1 to paste.'],
  'blockly.KEYBOARD_NAV_CUT_HINT': ['已剪切，按 Ctrl + V 粘贴。', 'Cut. Press %1 to paste.'],
  'blockly.ZOOM_IN': ['放大', 'Zoom in'], 'blockly.ZOOM_OUT': ['缩小', 'Zoom out'],
  'blockly.RESET_ZOOM': ['重置缩放', 'Reset zoom'], 'blockly.OPEN_TRASH': ['打开垃圾桶', 'Open trash'],
  'blockly.FIELD_LABEL_EDIT_PREFIX': ['编辑 %1', 'Edit %1'],
  'blockly.FIELD_LABEL_EMPTY': ['空', 'empty'], 'blockly.FIELD_LABEL_VARIABLE': ['变量「%1」', "Variable '%1'"],
  'blockly.FIELD_LABEL_OPTION_INDEX': ['选项 %1', 'Option %1'],
  'blockly.FIELD_LABEL_CHECKBOX_CHECKED': ['已选中', 'Checked'], 'blockly.FIELD_LABEL_CHECKBOX_UNCHECKED': ['未选中', 'Not checked'],
  'blockly.ARIA_LABEL_BUTTON': ['按钮', 'button'], 'blockly.ARIA_LABEL_HEADING': ['标题', 'heading'],
  'blockly.ARIA_TYPE_FIELD_CHECKBOX': ['复选框', 'checkbox'], 'blockly.ARIA_TYPE_FIELD_DROPDOWN': ['下拉菜单', 'dropdown'],
  'blockly.ARIA_TYPE_FIELD_IMAGE': ['图像', 'image'], 'blockly.ARIA_TYPE_FIELD_INPUT': ['输入', 'input'],
  'blockly.ARIA_TYPE_FIELD_NUMBER': ['数字', 'number'], 'blockly.ARIA_TYPE_FIELD_TEXT_INPUT': ['文本', 'text'],
  'blockly.ARIA_TYPE_FIELD_TEXT_INPUT_ARGUMENT': ['输入名称', 'input name'],
  'blockly.ARIA_TYPE_FIELD_TEXT_INPUT_PROCEDURE': ['函数名称', 'function name'],
  'blockly.INPUT_LABEL_VARIABLES_SET': ['要设置的值', 'value to set'],
  'blockly.INPUT_LABEL_LOOP_TIMES': ['重复次数', 'number of times to repeat'],
  'blockly.INPUT_LABEL_TEXT_APPEND': ['要追加的值', 'value to append'],
  'blockly.INPUT_LABEL_TEXT_JOIN_ITEM': ['值 %1', 'value %1'],
  'blockly.INPUT_LABEL_TEXT_TO_CHECK': ['要检查的文本', 'text to check'],
  'blockly.LOGIC_BOOLEAN_FALSE': ['假', 'false'], 'blockly.LOGIC_BOOLEAN_TRUE': ['真', 'true'],
  'blockly.BUBBLE_LABEL_DEFAULT': ['气泡', 'Bubble'],
  'blockly.ANNOUNCE_CANT_SCROLL_FURTHER': ['无法继续滚动。', "Can't scroll further."],
  'blockly.ANNOUNCE_MOVE_AFTER': ['正在将 %1 移到 %2 之后。', 'Moving %1 after %2.'],
  'blockly.ANNOUNCE_MOVE_AROUND': ['正在围绕 %2 移动 %1。', 'Moving %1 around %2.'],
  'blockly.ANNOUNCE_MOVE_BEFORE': ['正在将 %1 移到 %2 之前。', 'Moving %1 before %2.'],
  'blockly.ANNOUNCE_MOVE_CANCELED': ['已取消移动。', 'Canceled movement.'],
  'blockly.ANNOUNCE_MOVE_INSIDE': ['正在将 %1 移入 %2。', 'Moving %1 inside %2.'],
  'blockly.ANNOUNCE_MOVE_TO': ['正在将 %1 移到 %2。', 'Moving %1 to %2.'],
  'blockly.ANNOUNCE_MOVE_WORKSPACE': ['正在工作区中移动 %1。', 'Moving %1 on workspace.'],
  'blockly.ANNOUNCE_SCROLLED_DOWN': ['已向下滚动。', 'Scrolled down.'],
  'blockly.ANNOUNCE_SCROLLED_LEFT': ['已向左滚动。', 'Scrolled left.'],
  'blockly.ANNOUNCE_SCROLLED_RIGHT': ['已向右滚动。', 'Scrolled right.'],
  'blockly.ANNOUNCE_SCROLLED_UP': ['已向上滚动。', 'Scrolled up.'],
  'blockly.WORKSPACE_SEARCH_CLOSE': ['关闭搜索栏', 'Close search bar'],
  'blockly.WORKSPACE_SEARCH_FIND_NEXT': ['查找下一个', 'Find next'],
  'blockly.WORKSPACE_SEARCH_FIND_PREVIOUS': ['查找上一个', 'Find previous'],
  'blockly.WORKSPACE_SEARCH_INPUT_LABEL': ['搜索工作区。按回车查找下一个，Shift+回车查找上一个，Esc 关闭搜索并定位到当前结果。', 'Search workspace. Press Enter for the next match, Shift+Enter for the previous match. Press Escape to close search and focus the current match.'],
  'blockly.WORKSPACE_SEARCH_MATCH': ['匹配 %1 / %2：%3', 'Match %1 of %2: %3'],
  'blockly.WORKSPACE_SEARCH_NO_MATCHES': ['没有匹配的积木', 'No matching blocks'],
  'blockly.WORKSPACE_SEARCH_PLACEHOLDER': ['搜索', 'Search'],
  'blockly.TOOLBOX_SEARCH_NO_RESULTS': ['没有找到匹配的积木', 'No matching blocks found'],
  'blockly.TOOLBOX_SEARCH_PLACEHOLDER': ['搜索积木', 'Search for blocks'],
  'blockly.TOOLBOX_SEARCH_PROMPT': ['输入以搜索积木', 'Type to search for blocks'],
  'blockly.TOOLBOX_SEARCH_RESULT_COUNT': ['%1 块匹配积木', '%1 matching blocks'],
  'blockly.TOOLBOX_SEARCH_RESULT_COUNT_ONE': ['1 块匹配积木', '1 matching block'],
};

export const translations = { zh: { ...systemMessages.zh }, en: { ...systemMessages.en } };
for (const [key, [zh, en]] of Object.entries(pairs)) {
  translations.zh[key] = zh;
  translations.en[key] = en;
}
let language = 'zh';
export function getLanguage() { return language; }
export function setLanguage(next) {
  if (!Object.hasOwn(translations, next)) throw new RangeError(`Unsupported locale: ${next}`);
  language = next;
}
export function readLanguage(storage) {
  try { const saved = (storage ?? globalThis.localStorage)?.getItem(LANGUAGE_STORAGE_KEY); return saved === 'en' ? 'en' : 'zh'; }
  catch { return 'zh'; }
}
export function persistLanguage(storage) {
  try { (storage ?? globalThis.localStorage)?.setItem(LANGUAGE_STORAGE_KEY, language); return true; }
  catch { return false; }
}
export function message(key, params = {}) { return { key, params }; }
export function t(key, params = {}) {
  const template = translations[language][key] ?? translations.zh[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_match, name) => formatMessage(params[name] ?? `{${name}}`));
}
export function formatMessage(value) {
  if (value && typeof value === 'object' && typeof value.key === 'string') return t(value.key, value.params);
  return String(value);
}
export class LocalizedError extends Error {
  constructor(key, params = {}) { super(t(key, params)); this.key = key; this.params = params; }
}
export function errorMessage(error) {
  return error instanceof LocalizedError ? message(error.key, error.params) : String(error?.message ?? error);
}

export function translatePage(root = document) {
  root.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  root.title = t('page.title');
  root.querySelectorAll('[data-i18n]').forEach((element) => { element.textContent = t(element.dataset.i18n); });
  root.querySelectorAll('[data-i18n-aria]').forEach((element) => { element.setAttribute('aria-label', t(element.dataset.i18nAria)); });
}