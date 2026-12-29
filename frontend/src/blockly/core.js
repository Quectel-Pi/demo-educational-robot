import * as BlocklyModule from 'blockly/core';

// Node resolves the CommonJS core-node entry, while Vite resolves the ESM entry.
const Blockly = Reflect.get(BlocklyModule, 'default') ?? BlocklyModule;
export default Blockly;