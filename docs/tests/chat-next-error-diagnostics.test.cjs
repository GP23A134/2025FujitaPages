const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/diagnostics/error-reporter.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');
const { createErrorReporter } = new Function('CHAT_RELEASE_KEY', `${source}\nreturn { createErrorReporter };`)('test-release-key');

test('diagnostics include only sanitized tool name, status, counts, and failed page', () => {
  const notice = { hidden: true };
  const messageElement = { textContent: '' };
  const reporter = createErrorReporter({
    notice,
    messageElement,
    getFeatureFlags: () => ({ toolOrchestration: true }),
    consoleImpl: { error() {}, warn() {} }
  });
  reporter.setToolSummary({
    tool: 'classify_and_propose_moves', status: 'page_failed',
    counts: { targets: 3, move: 1, unchanged: 1, hold: 0, unprocessed: 1 },
    failurePage: 2, workRef: 'wr-sensitive', targetId: 'C-9182', className: 'Secret class'
  });
  reporter.report(new Error('Secret class label C-9182'), 'AIチャット 送信');

  const diagnostic = reporter.getLatestDiagnostic();
  assert.deepEqual(Object.keys(diagnostic).sort(), [
    'failed', 'occurredAt', 'releaseKey', 'route', 'toolOrchestrationEnabled', 'toolSummary'
  ]);
  assert.equal(diagnostic.releaseKey, 'test-release-key');
  assert.equal(diagnostic.route, 'send');
  assert.equal(diagnostic.toolOrchestrationEnabled, true);
  assert.equal(diagnostic.failed, true);
  assert.deepEqual(diagnostic.toolSummary, {
    tool: 'classify_and_propose_moves', status: 'page_failed',
    counts: { targets: 3, move: 1, unchanged: 1, hold: 0, unprocessed: 1 }, failurePage: 2
  });
  assert.equal(notice.hidden, false);
  assert.equal(JSON.stringify(diagnostic).includes('Secret class label C-9182'), false);
  assert.equal(JSON.stringify(diagnostic).includes('C-9182'), false);
  assert.equal(JSON.stringify(diagnostic).includes('wr-sensitive'), false);
  assert.equal(JSON.stringify(diagnostic).includes('targetId'), false);
});

test('diagnostics accept reorganization summaries but still omit class data and operation details', () => {
  const reporter = createErrorReporter({ consoleImpl: { error() {}, warn() {} } });
  reporter.setToolSummary({
    tool: 'plan_reorganization', status: 'completed',
    counts: { targets: 2, move: 1, unchanged: 0, hold: 1, unprocessed: 0 },
    className: 'private class', targetId: 'C-777'
  });
  reporter.report(new Error('failed'), 'AIチャット 送信');
  assert.deepEqual(reporter.getLatestDiagnostic().toolSummary, {
    tool: 'plan_reorganization', status: 'completed',
    counts: { targets: 2, move: 1, unchanged: 0, hold: 1, unprocessed: 0 }
  });
  assert.equal(JSON.stringify(reporter.getLatestDiagnostic()).includes('private class'), false);
  assert.equal(JSON.stringify(reporter.getLatestDiagnostic()).includes('C-777'), false);
});
