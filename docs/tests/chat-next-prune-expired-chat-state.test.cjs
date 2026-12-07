const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/app/use-cases/prune-expired-chat-state.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export async function /gm, 'async function ');
const { CHAT_STATE_MAX_AGE_MS, pruneExpiredChatState } = new Function(
  `${source}\nreturn { CHAT_STATE_MAX_AGE_MS, pruneExpiredChatState };`
)();

function memoryStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    async get(key) { return values.has(key) ? values.get(key) : null; },
    async set(key, value) { values.set(key, value); return true; },
    async remove(key) { values.delete(key); return true; },
    async keys() { return [...values.keys()]; }
  };
}

test('discards only expired parseable records and preserves recent, malformed, and unrelated state', async () => {
  const now = 2_000_000_000_000;
  const expired = now - CHAT_STATE_MAX_AGE_MS - 1;
  const recent = now - 1000;
  const session = memoryStore({
    'classEditorChatNextConversations-v1': JSON.stringify([{ id: 'old', updatedAt: expired }, { id: 'new', updatedAt: recent }]),
    'classEditorChatNextWorkState-v1': '{broken-json'
  });
  const work = memoryStore({
    'classEditorChatNextWorkState-v2:old-tab': JSON.stringify([{ id: 'old-work', updatedAt: expired }]),
    'classEditorChatNextWorkState-v2:current-tab': JSON.stringify([{ id: 'new-work', updatedAt: recent }]),
    'unrelated-key': JSON.stringify([{ id: 'unrelated', updatedAt: expired }])
  });
  const result = await pruneExpiredChatState({ sessionStorage: session, workStorage: work, now: () => now });
  assert.equal(result.status, 'completed');
  assert.equal(result.discardedRecords, 2);
  assert.deepEqual(JSON.parse(session.values.get('classEditorChatNextConversations-v1')), [{ id: 'new', updatedAt: recent }]);
  assert.equal(session.values.get('classEditorChatNextWorkState-v1'), '{broken-json');
  assert.deepEqual(JSON.parse(work.values.get('classEditorChatNextWorkState-v2:current-tab')), [{ id: 'new-work', updatedAt: recent }]);
  assert.deepEqual(JSON.parse(work.values.get('unrelated-key')), [{ id: 'unrelated', updatedAt: expired }]);
  assert.equal(work.values.has('classEditorChatNextWorkState-v2:old-tab'), false);
});

test('fails closed when IndexedDB key listing fails and still prunes readable session records', async () => {
  const now = 2_000_000_000_000;
  const session = memoryStore({ 'classEditorChatNextConversations-v1': JSON.stringify([{ updatedAt: now - CHAT_STATE_MAX_AGE_MS - 1 }]) });
  const work = { async keys() { throw new Error('unavailable'); } };
  const result = await pruneExpiredChatState({ sessionStorage: session, workStorage: work, now: () => now });
  assert.equal(result.status, 'partial');
  assert.equal(result.discardedRecords, 1);
  assert.equal(result.errors, 1);
});
