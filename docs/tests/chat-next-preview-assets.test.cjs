const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('preview markup and styling are owned by chat-next while retaining the existing three-step dialog', () => {
  const page = read('edit.html');
  const markup = read('web/js/editor/chat-next/ui/proposal-review/proposal-preview-dialog.html');
  const chatNextCss = read('web/js/editor/chat-next/ui/proposal-review/proposal-preview.css');
  const sharedCss = read('web/css/editor-panels.css');

  assert.match(page, /id="chat-next-preview-mount"/u);
  assert.match(page, /chat-next\/ui\/proposal-review\/proposal-preview\.css/u);
  assert.doesNotMatch(page, /<dialog id="ai-preview-dialog"/u);
  assert.match(markup, /<dialog id="ai-preview-dialog"/u);
  for (const sectionId of ['ai-preview-overview-page', 'ai-preview-change-page', 'ai-preview-final-page']) {
    assert.match(markup, new RegExp(`id="${sectionId}"`, 'u'));
  }
  assert.match(chatNextCss, /\.ai-preview-dialog\s*\{/u);
  assert.doesNotMatch(sharedCss, /\.ai-preview-dialog\s*\{|\.ai-preview-impact\s*\{/u);
});

test('chat-next preview host mounts only its own static dialog template', () => {
  const host = read('web/js/editor/chat-next/ui/proposal-review/create-preview-host.js');
  assert.match(host, /chat-next-preview-mount/u);
  assert.match(host, /chat-next\/ui\/proposal-review\/proposal-preview-dialog\.html/u);
  assert.match(host, /template\.content\.querySelector\('dialog#ai-preview-dialog'\)/u);
});
