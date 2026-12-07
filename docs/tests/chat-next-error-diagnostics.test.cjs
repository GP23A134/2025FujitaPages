const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/diagnostics/error-reporter.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');
const { createErrorReporter } = new Function('CHAT_RELEASE_KEY', `${source}\nreturn { createErrorReporter };`)('test-release-key');

test('diagnostics include the feature flag state and omit error text and class identifiers', () => {
  const notice = { hidden: true };
  const messageElement = { textContent: '' };
  const reporter = createErrorReporter({
    notice,
    messageElement,
    getFeatureFlags: () => ({ toolOrchestration: true }),
    consoleImpl: { error() {}, warn() {} }
  });
  reporter.report(new Error('Secret class label C-9182'), 'AIチャット 送信');

  const diagnostic = reporter.getLatestDiagnostic();
  assert.deepEqual(Object.keys(diagnostic).sort(), [
    'failed', 'occurredAt', 'releaseKey', 'route', 'toolOrchestrationEnabled'
  ]);
  assert.equal(diagnostic.releaseKey, 'test-release-key');
  assert.equal(diagnostic.route, 'send');
  assert.equal(diagnostic.toolOrchestrationEnabled, true);
  assert.equal(diagnostic.failed, true);
  assert.equal(notice.hidden, false);
  assert.equal(JSON.stringify(diagnostic).includes('Secret class label C-9182'), false);
  assert.equal(JSON.stringify(diagnostic).includes('C-9182'), false);
});
