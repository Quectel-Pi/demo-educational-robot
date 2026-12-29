import Blockly from './core.js';
import 'blockly/blocks';
import { applyBlocklyLocale, refreshBlocklyChrome, loadStarterProgram } from './locale.js';
import { registerPythonGenerators } from './python.js';
import { createToolbox } from './toolbox.js';
import { enableBatchEditing } from './batch-edit.js';

export function createWorkspace(container, canEdit) {
  applyBlocklyLocale();
  registerPythonGenerators();
  const theme = Blockly.Theme.defineTheme('m2-classroom', {
    base: Blockly.Themes.Classic,
    blockStyles: {
      robot_blocks: { colourPrimary: '#197c72', colourSecondary: '#176a63', colourTertiary: '#11564f' },
      wait_blocks: { colourPrimary: '#3e8b99', colourSecondary: '#337784', colourTertiary: '#255e6a' },
    },
    componentStyles: {
      workspaceBackgroundColour: '#f8fafb', toolboxBackgroundColour: '#ffffff', toolboxForegroundColour: '#435568',
      flyoutBackgroundColour: '#edf3f4', flyoutForegroundColour: '#344453', flyoutOpacity: 0.98,
      scrollbarColour: '#c4d2d7', insertionMarkerColour: '#197c72', insertionMarkerOpacity: 0.35,
    },
    fontStyle: { family: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "DejaVu Sans", sans-serif', weight: '500', size: 12 },
  });
  const workspace = Blockly.inject(container, {
    toolbox: createToolbox(), theme, renderer: 'zelos',
    media: `${import.meta.env.BASE_URL}blockly-media/`,
    grid: { spacing: 22, length: 2, colour: '#dce4e8', snap: true },
    zoom: { controls: true, wheel: true, startScale: 0.86, maxScale: 1.8, minScale: 0.35, scaleSpeed: 1.1 },
    move: { scrollbars: true, drag: true, wheel: false },
    trashcan: true, sounds: false, maxBlocks: 2000,
  });
  loadStarterProgram(workspace);
  refreshBlocklyChrome(workspace);
  workspace.clearUndo();

  const disposeBatchEditing = enableBatchEditing(workspace, canEdit);
  const observer = new ResizeObserver(() => Blockly.svgResize(workspace));
  observer.observe(container);
  return { workspace, dispose: () => {
    observer.disconnect();
    disposeBatchEditing();
    workspace.dispose();
  } };
}