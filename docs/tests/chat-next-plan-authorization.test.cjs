const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
const turnPlanSource = fs.readFileSync(path.join(root, 'conversation/turn-plan.js'), 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');
const { CHANGE_OPERATIONS } = new Function(`${turnPlanSource}\nreturn { CHANGE_OPERATIONS };`)();
const authorizationSource = fs.readFileSync(path.join(root, 'conversation/plan-authorization.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');
const authorization = new Function('CHANGE_OPERATIONS', `${authorizationSource}\nreturn { createAuthorizedScope, validateAuthorizedScope, validateProposedPlanAgainstScope };`)(CHANGE_OPERATIONS);

const validScopeInput = () => ({
  workId: 'work-1', editableIds: ['class-1'], referenceIds: ['middle-1'],
  allowedTargetTypes: ['class'], allowedOperations: ['move_target_class'],
  dataFingerprint: 'fingerprint-1', dataVersion: 'version-1',
  budget: { maxCalls: 8, maxElapsedMs: 60_000, maxTokens: 20_000, maxPages: 20 }
});

const validPlan = () => ({
  targetTypes: ['class'], changeOperations: ['move_target_class'],
  scopeNeeds: { referenceBeyondSelection: true, changeBeyondSelection: false }
});

test('creates an immutable app-owned authorized scope separate from the proposed plan', () => {
  const input = validScopeInput();
  const scope = authorization.createAuthorizedScope(input);
  input.editableIds.push('class-2');
  assert.deepEqual(scope.editableIds, ['class-1']);
  assert.equal(Object.isFrozen(scope), true);
  assert.equal(Object.isFrozen(scope.editableIds), true);
  assert.equal(authorization.validateProposedPlanAgainstScope(validPlan(), scope).valid, true);
  assert.equal(Object.hasOwn(validPlan(), 'workId'), false);
});

test('rejects invalid IDs, overlapping edit and reference scopes, and incomplete budgets', () => {
  const invalid = { ...validScopeInput(), editableIds: ['class-1', 'class-1'], referenceIds: ['class-1'], budget: { maxCalls: 0 } };
  const result = authorization.validateAuthorizedScope(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('重複のない対象ID')));
  assert.ok(result.errors.some((error) => error.includes('重複できません')));
  assert.ok(result.errors.some((error) => error.includes('budget')));
  assert.throws(() => authorization.createAuthorizedScope(invalid), TypeError);
  assert.equal(authorization.validateAuthorizedScope({ ...validScopeInput(), unexpectedPermission: true }).valid, false);
  assert.equal(authorization.validateAuthorizedScope({ ...validScopeInput(), dataVersion: null }).valid, true);
});

test('rejects operations and target levels outside the app-authorized scope', () => {
  const scope = authorization.createAuthorizedScope(validScopeInput());
  const result = authorization.validateProposedPlanAgainstScope({
    ...validPlan(), targetTypes: ['middle'], changeOperations: ['move_target_class', 'delete_top_class']
  }, scope);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('許可範囲外の操作')));
  assert.ok(result.errors.some((error) => error.includes('許可範囲外の階層')));
});

test('allows a combined move and class addition when the app authorizes both operations', () => {
  const scope = authorization.createAuthorizedScope({
    ...validScopeInput(), allowedOperations: ['move_target_class', 'add_middle_class']
  });
  const result = authorization.validateProposedPlanAgainstScope({
    ...validPlan(), changeOperations: ['add_middle_class', 'move_target_class']
  }, scope);
  assert.equal(result.valid, true);
});

test('rejects app-owned scope fields mixed into the AI plan', () => {
  const scope = authorization.createAuthorizedScope(validScopeInput());
  const result = authorization.validateProposedPlanAgainstScope({ ...validPlan(), workId: 'ai-selected-id' }, scope);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('アプリ側だけが管理する項目')));
});

test('rejects change requests beyond selected IDs and reference requests without reference IDs', () => {
  const scope = authorization.createAuthorizedScope({ ...validScopeInput(), referenceIds: [] });
  const result = authorization.validateProposedPlanAgainstScope({
    ...validPlan(), scopeNeeds: { referenceBeyondSelection: true, changeBeyondSelection: true }
  }, scope);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('選択範囲外への変更要求')));
  assert.ok(result.errors.some((error) => error.includes('参照許可されたクラスがない')));
});

test('rejects instance data requests under the schema-only information boundary', () => {
  const scope = authorization.createAuthorizedScope(validScopeInput());
  const result = authorization.validateProposedPlanAgainstScope({
    ...validPlan(), dataNeeds: { instanceContext: 'instance_content' }
  }, scope);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('インスタンス情報の取得要求')));
});
