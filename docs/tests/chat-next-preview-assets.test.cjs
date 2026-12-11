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
  const page = read('edit.html');
  const view = read('web/js/editor/chat-next/ui/proposal-review/proposal-response-view.js');
  assert.match(entry, /appendProposalMessage\(result,\s*elapsed\)/u);
  assert.match(entry, /releaseMarker\.textContent\s*=\s*CHAT_DISPLAY_VERSION/u);
  assert.match(entry, /releaseMarker\.title\s*=\s*`AIチャットの版キー：\$\{CHAT_RELEASE_KEY\}`/u);
  assert.match(entry, /CHAT_DISPLAY_VERSION, CHAT_RELEASE_KEY/u);
  assert.match(read('web/js/editor/chat-next/diagnostics/build-info.js'), /CHAT_DISPLAY_VERSION\s*=\s*'KGE\.ver1\.0'/u);
  assert.doesNotMatch(entry, /ai-message-version|body\.append\(release\)/u);
  assert.match(page, /id="chat-release-marker"/u);
  assert.ok(page.indexOf('id="chat-release-marker"') > page.indexOf('id="ai-assistant-panel"'), '版識別子はチャット欄の外に配置する');
  assert.match(view, /ai-proposal-queue ai-proposal-queue-compact/u);
  assert.match(view, /ai-proposal-list-item/u);
  assert.match(view, /proposal\.summary/u);
  assert.match(view, /proposal\.reason/u);
  assert.match(view, /onPreview\(currentProposals, previewTarget\)/u,
    '連動分割カードを含む全提案をプレビューへ渡す');
  assert.match(view, /item\.choiceBundleRootId/u);
  assert.match(view, /const previewableProposals = \(\) => currentProposals\.filter/u);
  assert.doesNotMatch(view, /'dismissed', 'waiting_structure'\]\)/u);
  assert.doesNotMatch(view, /'awaiting-answers', 'waiting_structure'\]\)/u);
  assert.match(view, /item\.status === 'waiting_structure'\) return \{ key: 'unjudged', label: '未判断' \}/u);
});

test('structure-waiting proposals can preview and rebase against current classes', () => {
  const preview = read('web/js/editor/chat-next/ui/proposal-review/proposal-preview.js');
  assert.match(preview, /if \(proposalItem\.structureDependencyId\) await resolveStructureDependentProposal\(proposalItem\)/u);
  assert.match(preview, /else if \(proposalItem\.status === 'waiting_structure'\)/u);
  assert.doesNotMatch(preview, /if \(proposalItem\.status === 'waiting_structure' \|\| proposalItem\.structureDependencyId\)/u);
  assert.doesNotMatch(preview, /if \(currentProposal\.status === 'waiting_structure' \|\| currentProposal\.structureDependencyId\)/u);
});

test('applying a proposal releases dependent movement when its current source and destination classes exist', () => {
  const preview = read('web/js/editor/chat-next/ui/proposal-review/proposal-preview.js');
  assert.match(preview, /item\.structureDependencyId === currentProposal\.proposal\.id/u);
  assert.match(preview, /const currentClassIds = new Set\(candidate\.classes\.map\(\(item\) => item\.id\)\)/u);
  assert.match(preview, /const destinationsExist = remappedResult\.operations\.every/u);
  assert.match(preview, /const moveSourcesExist = remappedResult\.operations\.every/u);
  assert.match(preview, /Object\.entries\(dependency\?\.resolvedTemporaryIds \|\| \{\}\)/u);
});

test('applying one proposal automatically opens the next unlocked preview', () => {
  const controller = read('web/js/editor/chat-next/ui/proposal-review/proposal-preview-controller.js');
  assert.match(controller, /if \(result\.nextProposal\)\s*\{[\s\S]*?await proposalPreview\.transitionPreview\(\(\) => proposalPreview\.showPreview\(result\.nextProposal\)\)/u);
});

test('temporary class references use persisted real IDs and do not guess by duplicate labels', () => {
  const preview = read('web/js/editor/chat-next/ui/proposal-review/proposal-preview.js');
  const start = preview.indexOf('export function resolveTemporaryClassReferences(');
  const end = preview.indexOf('\nfunction partitionIndependentOperations', start);
  assert.ok(start >= 0 && end > start, 'temporary reference resolver is available');
  const resolve = new Function(`${preview.slice(start, end).replace(/^export /u, '')}\nreturn resolveTemporaryClassReferences;`)();
  const addition = { type: 'addClass', classType: 'middle', temporaryId: 'temp:new', label: '交通安全' };
  const dependent = [{ type: 'moveClass', classId: 'class-1', destinationId: 'temp:new' }];
  const classes = [
    { id: 'existing-same-label', type: 'middle', label: '交通安全' },
    { id: 'created-id', type: 'middle', label: '交通安全' }
  ];

  const unresolved = resolve([addition], classes, dependent);
  assert.equal(unresolved.unresolved, true);
  assert.equal(unresolved.operations[0].destinationId, 'temp:new');

  const resumed = resolve([addition], classes, dependent, { 'temp:new': 'created-id' });
  assert.equal(resumed.unresolved, false);
  assert.equal(resumed.operations[0].destinationId, 'created-id');

  const descendant = resolve(
    [{ type: 'addClass', classType: 'middle', temporaryId: 'temp:child', label: '子分類' }],
    [...classes, { id: 'created-parent', type: 'middle', label: '親分類' }],
    [{ type: 'moveClass', classId: 'class-1', destinationId: 'temp:parent' }],
    { 'temp:parent': 'created-parent' }, ['temp:parent', 'temp:child']
  );
  assert.equal(descendant.unresolved, false);
  assert.equal(descendant.operations[0].destinationId, 'created-parent');
});

test('resumed preview remaps completed ancestor additions before validating later moves', () => {
  const preview = read('web/js/editor/chat-next/ui/proposal-review/proposal-preview.js');
  const start = preview.indexOf('function remapKnownTemporaryReferences(');
  const end = preview.indexOf('\nfunction partitionIndependentOperations', start);
  assert.ok(start >= 0 && end > start, 'resume reference mapper is available');
  const remap = new Function(`${preview.slice(start, end)}\nreturn remapKnownTemporaryReferences;`)();
  const move = { type: 'moveClass', classId: 'class-a', destinationId: 'temp:ancestor' };

  const resumed = remap([move], { 'temp:ancestor': 'middle-real' }, new Set(['temp:ancestor']));
  assert.equal(resumed.unresolved, false);
  assert.equal(resumed.operations[0].destinationId, 'middle-real');

  const missing = remap([move], {}, new Set(['temp:ancestor']));
  assert.equal(missing.unresolved, true);
});
