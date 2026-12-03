const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/ui/proposal-review/proposal-response-text.js'), 'utf8')
  .replace(/export function /g, 'function ');
const { formatProposalResponse } = new Function(`${source}\nreturn { formatProposalResponse };`)();

test('chat reply includes proposal summaries and reasons', () => {
  const text = formatProposalResponse({
    message: '移動案を作成しました。',
    proposals: [{ proposal: {
      title: '用途別に整理',
      summary: '対象クラスを用途ごとの親へ移動します。',
      reason: '現状の分類軸が混在しているためです。'
    } }]
  });
  assert.match(text, /移動案を作成しました/u);
  assert.match(text, /概要：対象クラスを用途ごとの親へ移動します/u);
  assert.match(text, /理由：現状の分類軸が混在しているためです/u);
  assert.doesNotMatch(text, /変更を適用する前に/u);
});

test('chat reply limits inline detail and points to the preview for remaining proposals', () => {
  const proposals = Array.from({ length: 7 }, (_, index) => ({ proposal: { title: `案${index + 1}`, summary: `要約${index + 1}` } }));
  const text = formatProposalResponse({ proposals });
  assert.match(text, /案5/u);
  assert.doesNotMatch(text, /案6/u);
  assert.match(text, /ほか2件の案/u);
});

test('proposal prompt asks the model for a concise, natural explanation in its own message field', () => {
  const prompt = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/prompts/discussion/discussion-prompt.js'), 'utf8');
  assert.match(prompt, /messageには利用者への自然な日本語の返答を2〜4文/u);
  assert.match(prompt, /確認した現状、提案する変更の方向、その理由/u);
});
