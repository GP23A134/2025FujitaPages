const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const plannerPath = path.join(__dirname, '../web/js/editor/chat-next/conversation/turn-planner.js');
const plannerSource = fs.readFileSync(plannerPath, 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');
const { buildTurnInput } = new Function(`${plannerSource}\nreturn { buildTurnInput };`)();

test('turn planner receives selected class IDs and labels separately from reference classes', () => {
  const input = buildTurnInput({
    message: '選択中クラスのサブクラスを評価して',
    conversationState: {},
    uiSnapshot: {
      scopeContext: { classes: [] },
      scopeSnapshot: { context: { classes: [
        { id: 'C1', label: '対策', type: 'top', access: 'editable', descendantTargetCount: 42 },
        { id: 'C2', label: '対策', type: 'top', access: 'reference_only' }
      ] } }
    }
  });

  assert.deepEqual(input.selectedClasses, [
    { id: 'C1', label: '対策', type: 'top', descendantTargetCount: 42 }
  ]);
  assert.equal(input.scopeContext.classes.length, 0);
});
