const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/retrieval/scoped-class-tools.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');
const { SCOPED_CLASS_TOOLS, createScopedClassTools } = new Function(
  `${source}\nreturn { SCOPED_CLASS_TOOLS, createScopedClassTools };`
)();

test('name search normalizes the query, ranks exact and prefix matches, and caps its result', async () => {
  const classes = Array.from({ length: 25 }, (_, index) => ({
    id: `C${index + 1}`, label: `災害対策${String(index + 1).padStart(2, '0')}`,
    type: 'middle', access: 'reference_only'
  }));
  classes.push({ id: 'C26', label: '災害', type: 'middle', access: 'reference_only' });
  const snapshot = { fingerprint: 'f1', context: { classes } };
  const tools = createScopedClassTools({ editorContext: { getFingerprint: () => 'f1' }, snapshot });
  const result = await tools.execute('search_classes_by_name', { query: ' 災害 ' });
  assert.equal(result.ok, true);
  assert.equal(result.totalAvailable, 26);
  assert.equal(result.items.length, 20);
  assert.equal(result.items[0].id, 'C26');
  assert.equal(result.hasMore, true);
  assert.equal(SCOPED_CLASS_TOOLS.find((item) => item.name === 'search_classes_by_name').parameters.properties.query.maxLength, 120);
});

test('name search is limited to the supplied snapshot, validates query size, and detects stale data', async () => {
  const snapshot = { fingerprint: 'f1', context: { classes: [
    { id: 'C1', label: '災害対策', type: 'middle', access: 'reference_only' }
  ] } };
  let fingerprint = 'f1';
  const tools = createScopedClassTools({ editorContext: { getFingerprint: () => fingerprint }, snapshot });
  const noMatch = await tools.execute('search_classes_by_name', { query: '経済課題' });
  assert.deepEqual(noMatch.items, []);
  assert.equal(noMatch.totalAvailable, 0);
  const invalid = await tools.execute('search_classes_by_name', { query: 'a'.repeat(121) });
  assert.equal(invalid.code, 'invalid_arguments');
  fingerprint = 'changed';
  await assert.rejects(tools.execute('search_classes_by_name', { query: '災害' }), { code: 'stale_scope' });
});
