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
  const responsiveCss = read('web/css/browse-responsive.css');

  assert.match(page, /id="chat-next-preview-mount"/u);
  assert.match(page, /chat-next\/ui\/proposal-review\/proposal-preview\.css/u);
  assert.ok(page.indexOf('browse-responsive.css') < page.indexOf('web/js/editor/chat-next/ui/proposal-review/proposal-preview.css'), 'chat-next preview styling loads after shared responsive styles');
  assert.doesNotMatch(page, /<dialog id="ai-preview-dialog"/u);
  assert.match(markup, /<dialog id="ai-preview-dialog"/u);
  for (const sectionId of ['ai-preview-overview-page', 'ai-preview-change-page', 'ai-preview-final-page']) {
    assert.match(markup, new RegExp(`id="${sectionId}"`, 'u'));
  }
  assert.match(chatNextCss, /\.ai-preview-dialog\s*\{/u);
  assert.match(chatNextCss, /@media \(max-width: 760px\)/u);
  assert.match(chatNextCss, /@media \(max-width: 900px\)/u);
  assert.doesNotMatch(sharedCss, /\.ai-preview-dialog\s*\{|\.ai-preview-impact\s*\{/u);
  assert.doesNotMatch(responsiveCss, /ai-preview/u);
});

test('chat-next preview host mounts only its own static dialog template', () => {
  const host = read('web/js/editor/chat-next/ui/proposal-review/create-preview-host.js');
  assert.match(host, /chat-next-preview-mount/u);
  assert.match(host, /chat-next\/ui\/proposal-review\/proposal-preview-dialog\.html/u);
  assert.match(host, /template\.content\.querySelector\('dialog#ai-preview-dialog'\)/u);
});

test('proposal replies render the old inline review queue inside the chat message', () => {
  const entry = read('web/js/editor/chat-next/entry.js');
  const view = read('web/js/editor/chat-next/ui/proposal-review/proposal-response-view.js');
  assert.match(entry, /appendProposalMessage\(result,\s*elapsed\)/u);
  assert.match(entry, /版キー：\$\{CHAT_RELEASE_KEY\}/u);
  assert.match(entry, /result\.metrics\?\.apiCalls\s*>\s*0/u);
  assert.match(entry, /result\?\.status === 'awaiting_user' && result\.pendingInteraction\?\.id === 'reorganization-high-hold-rate' && result\.targetReviews\?\.length/u);
  assert.match(view, /ai-proposal-queue ai-proposal-queue-compact/u);
  assert.match(view, /ai-proposal-list-item/u);
  assert.match(view, /proposal\.summary/u);
  assert.match(view, /proposal\.reason/u);
  assert.match(view, /onPreview\(previewableProposals\(\), item\)/u);
});
