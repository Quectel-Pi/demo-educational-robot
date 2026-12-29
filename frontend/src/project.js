import Blockly from './blockly/core.js';
import { MOTIONS } from './blockly/robot-blocks.js';
import { listLimit, failBasic } from './blockly/basic.js';
import { HARDWARE_ONLY, SUPPORTED_BLOCKS } from './simulator/compiler.js';
import { t, message, LocalizedError } from './i18n/index.js';

export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export function serializeProject(workspace) {
  return {
    format: 'quectel-m2-blockly', version: 1, blocklyVersion: Blockly.VERSION,
    savedAt: new Date().toISOString(), workspace: Blockly.serialization.workspaces.save(workspace),
  };
}

export function parseProject(text) {
  if (new TextEncoder().encode(text).length > MAX_FILE_BYTES) throw new LocalizedError('error.projectFileLimit', { limit: 2 });
  let project;
  try { project = JSON.parse(text); } catch { throw new LocalizedError('error.invalidProjectJson'); }
  if (project?.format !== 'quectel-m2-blockly' || project.version !== 1 || !project.workspace || typeof project.workspace !== 'object' || Array.isArray(project.workspace)) {
    throw new LocalizedError('error.unsupportedProjectFormat');
  }
  let count = 0;
  // Validate structure before passing untrusted data into Blockly deserialization.
  const pending = [{ value: project.workspace, depth: 0 }];
  while (pending.length) {
    const { value, depth } = pending.pop();
    if (depth > 8192) throw new LocalizedError('error.projectDepthLimit');
    if (!value || typeof value !== 'object') continue;
    for (const [key, child] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new LocalizedError('error.unsafeProjectField');
        if (key === 'type' && typeof child === 'string' && child && (!Blockly.Blocks[child] ||
          !(SUPPORTED_BLOCKS.has(child) || HARDWARE_ONLY.has(child)))) throw new LocalizedError('error.unsupportedProjectBlock', { type: child });
      if (key === 'type' && typeof child === 'string' && Blockly.Blocks[child] && ++count > 2000) throw new LocalizedError('error.projectBlockLimit', { limit: 2000 });
      pending.push({ value: child, depth: depth + 1 });
    }
    if (Object.hasOwn(MOTIONS, value.type) && value.inputs
        && (Object.hasOwn(value.inputs, 'POWER_VALUE') || Object.hasOwn(value.inputs, 'SECONDS_VALUE'))) {
      throw new LocalizedError('error.motionExpressionsRemoved');
    }
    if (value.type === 'lists_create_with' && value.extraState !== undefined) {
      const count = value.extraState?.itemCount;
      if (!Number.isInteger(count) || count < 0 || count > listLimit) failBasic(value.type);
    }
    if (value.type === 'math_constant' && value.fields?.CONSTANT === 'INFINITY') failBasic(value.type);
    // Version 1 projects originally stored the wait duration as a field.
    if (value.type === 'robot_wait' && value.fields && Object.hasOwn(value.fields, 'SECONDS')) {
      const seconds = value.fields.SECONDS;
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 60) {
        throw new LocalizedError('error.numericRange');
      }
      value.inputs ??= {};
      value.inputs.SECONDS ??= { shadow: { type: 'math_number', fields: { NUM: seconds } } };
      delete value.fields.SECONDS;
    }
  }
  const allowed = new Set(['blocks', 'variables']);
  if (Object.keys(project.workspace).some((key) => !allowed.has(key))) throw new LocalizedError('error.unsupportedWorkspaceData');
  return project.workspace;
}

export function loadProject(workspace, text) {
  const state = parseProject(text);
  const temporary = new Blockly.Workspace();
  try {
    Blockly.serialization.workspaces.load(state, temporary);
    // Unsupported blocks are rejected, but unfinished programs are allowed to load.
    // Syntax/context validation remains a run-time preflight responsibility.
    if (temporary.getAllBlocks(false).length > 2000) throw new LocalizedError('error.projectBlockLimit', { limit: 2000 });
  } finally { temporary.dispose(); }
  const backup = Blockly.serialization.workspaces.save(workspace);
  try { Blockly.serialization.workspaces.load(state, workspace); }
  catch (error) {
    Blockly.serialization.workspaces.load(backup, workspace);
    throw new LocalizedError('error.projectLoadFailed', { reason: error instanceof LocalizedError ? message(error.key, error.params) : error.message });
  }
  workspace.clearUndo();
}

export function downloadProject(workspace) {
  const blob = new Blob([JSON.stringify(serializeProject(workspace), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = t('project.filename', { date: new Date().toISOString().slice(0, 10) });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}