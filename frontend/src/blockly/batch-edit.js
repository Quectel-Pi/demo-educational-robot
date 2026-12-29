import Blockly from './core.js';

const { clipboard, Events, Procedures, serialization } = Blockly;
const isDefinition = ({ type }) => type === 'procedures_defnoreturn' || type === 'procedures_defreturn';
const nameKey = (name) => name.toLowerCase();

function prepareProcedureCopies(stackStates, workspace) {
  const used = new Set(Procedures.allProcedures(workspace).flat().map(([name]) => nameKey(name)));
  const definitions = stackStates.filter(isDefinition);
  const renamed = new Map();
  // Reserve incoming names too, so a collision cannot steal another copied definition's name.
  const incoming = new Set(definitions.map(({ fields }) => nameKey(fields.NAME)));
  for (const { fields } of definitions) {
    const original = nameKey(fields.NAME);
    if (!used.has(original)) continue;
    let suffix = 2;
    let name;
    do { name = `${fields.NAME}_${suffix++}`; } while (used.has(nameKey(name)) || incoming.has(nameKey(name)));
    used.add(nameKey(name));
    renamed.set(original, name);
    fields.NAME = name;
  }
  const pending = [...stackStates];
  while (pending.length) {
    const state = pending.pop();
    if (state.type === 'procedures_callnoreturn' || state.type === 'procedures_callreturn') {
      const { name } = state.extraState;
      state.extraState.name = renamed.get(nameKey(name)) ?? name;
    }
    for (const input of [...Object.values(state.inputs ?? {}), state.next]) {
      if (input?.block) pending.push(input.block);
      if (input?.shadow) pending.push(input.shadow);
    }
  }
  // Load default-named definitions first: Blockly assigns temporary default names
  // while loading and its validator could otherwise rename an already loaded caller.
  const defaultName = nameKey(Blockly.Msg.UNNAMED_KEY || 'unnamed');
  const defaultOrder = ({ fields }) => {
    const name = nameKey(fields.NAME);
    if (name === defaultName) return 0;
    const suffix = name.slice(defaultName.length);
    return name.startsWith(defaultName) && /^\d+$/.test(suffix) ? Number(suffix) : Infinity;
  };
  definitions.sort((a, b) => defaultOrder(a) - defaultOrder(b));
  return [...definitions, ...stackStates.filter((state) => !isDefinition(state))];
}

export function enableBatchEditing(workspace, canEdit) {
  const selected = new Set();
  const svg = workspace.getParentSvg();
  const focus = Blockly.getFocusManager();
  const registry = Blockly.ShortcutRegistry.registry;
  const { A, C, X, Y, Z, CTRL_CMD, SHIFT, DELETE, BACKSPACE, ESC } = Blockly.utils.KeyCodes;
  const ctrl = (key, ...modifiers) => registry.createSerializedKey(key, [CTRL_CMD, ...modifiers]);
  const prefix = `m2-batch-${workspace.id}`;
  const groupPrefix = `${prefix}:`;
  const shortcuts = [];

  const clearSelection = () => {
    for (const block of selected) block.getSvgRoot().classList.remove('m2-select-all');
    selected.clear();
  };
  const clearOnStructureChange = ({ type }) => {
    if ([Events.BLOCK_CREATE, Events.BLOCK_DELETE, Events.BLOCK_MOVE, Events.FINISHED_LOADING].includes(type)) clearSelection();
  };
  const inCanvas = (node) => (node === workspace || node === workspace.getWorkspaceFocusTarget()
    || (node instanceof Blockly.BlockSvg && node.workspace === workspace))
    && !workspace.isDragging() && !focus.ephemeralFocusTaken()
    && !Blockly.WidgetDiv.isVisible() && !Blockly.DropDownDiv.isVisible();
  const editingAllowed = () => canEdit() && !workspace.isReadOnly();
  const grouped = (edit) => {
    const previous = Events.getGroup();
    Events.setGroup(groupPrefix + Blockly.utils.idGenerator.genUid());
    try { return edit(); }
    finally { Events.setGroup(previous); }
  };

  // A normal single-block copy replaces this entry in the same Blockly clipboard.
  clipboard.registry.register(prefix, {
    paste(data, target) {
      if (target !== workspace || !inCanvas(focus.getFocusedNode()) || !editingAllowed()
        || !workspace.isCapacityAvailable(data.typeCounts)) return null;

      const states = prepareProcedureCopies(structuredClone(data.stacks), workspace);
      const occupied = new Set(workspace.getTopBlocks(false).map((block) => {
        const { x, y } = block.getRelativeToSurfaceXY();
        return `${workspace.RTL ? workspace.getWidth() - x : x},${y}`;
      }));
      let offset = 0;
      while (states.some(({ x, y }) => occupied.has(`${x + offset},${y + offset}`))) offset += 22;

      clearSelection();
      const pasted = grouped(() => states.map((state) => serialization.blocks.append({
        ...state, x: state.x + offset, y: state.y + offset,
      }, workspace, { recordUndo: true })));
      return pasted[0];
    },
  });

  const register = (name, keyCodes, applies, act) => {
    const id = `${prefix}-${name}`;
    registry.register({
      name: id, keyCodes, allowCollision: true,
      preconditionFn: (active, { focusedNode }) => active === workspace && inCanvas(focusedNode) && applies(),
      callback: (_active, event) => {
        if (!svg.contains(event.target) || !act()) return false;
        event.preventDefault();
        return true;
      },
    });
    shortcuts.push(id);
  };
  register('select-all', [ctrl(A)], editingAllowed, () => {
    clearSelection();
    for (const block of workspace.getAllBlocks(false)) {
      if (block.isInsertionMarker()) continue;
      selected.add(block);
      block.getSvgRoot().classList.add('m2-select-all');
    }
    return selected.size > 0;
  });
  const hasSelection = () => selected.size > 0;
  const editSelection = (copy, remove) => {
    // Consume a batch shortcut when blocked; never fall back to editing one focused block.
    if (!editingAllowed()) return true;
    const blocks = [...selected].filter((block) => !block.isDeadOrDying() && !block.isShadow());
    if (remove && blocks.some((block) => !block.isDeletable())) return true;
    // A root serializes and disposes its successor chain and all input descendants.
    const roots = workspace.getTopBlocks(false).filter((block) => selected.has(block) && !block.isShadow());
    if (!roots.length) return true;
    if (copy) {
      const typeCounts = Object.create(null);
      for (const block of selected) typeCounts[block.type] = (typeCounts[block.type] ?? 0) + 1;
      clipboard.setLastCopiedData({ paster: prefix, typeCounts, stacks: roots.map((block) => block.toCopyData(true).blockState) });
      clipboard.setLastCopiedWorkspace(workspace);
      clipboard.setLastCopiedLocation(undefined);
    }
    if (remove) {
      clearSelection();
      focus.focusNode(workspace);
      grouped(() => { for (const root of roots) root.dispose(false); });
    }
    return true;
  };
  register('copy', [ctrl(C)], hasSelection, () => editSelection(true, false));
  register('cut', [ctrl(X)], hasSelection, () => editSelection(true, true));
  register('delete', [DELETE, BACKSPACE], hasSelection, () => editSelection(false, true));
  register('cancel', [ESC], hasSelection, () => { clearSelection(); return false; });

  // Keep native undo/redo; only block history entries made here while running.
  register('busy-undo', [ctrl(Z)], () => !editingAllowed()
    && workspace.getUndoStack().at(-1)?.group?.startsWith(groupPrefix), () => true);
  register('busy-redo', [ctrl(Z, SHIFT), ctrl(Y)], () => !editingAllowed()
    && workspace.getRedoStack().at(-1)?.group?.startsWith(groupPrefix), () => true);

  svg.addEventListener('pointerdown', clearSelection, true);
  workspace.addChangeListener(clearOnStructureChange);
  return () => {
    svg.removeEventListener('pointerdown', clearSelection, true);
    workspace.removeChangeListener(clearOnStructureChange);
    clearSelection();
    for (const id of shortcuts) registry.unregister(id);
    clipboard.registry.unregister(prefix);
  };
}