import { createProposalPreview } from './proposal-preview.js?v=20261214-structure-before-moves-v1';
import { createProposalPreviewController } from './proposal-preview-controller.js?v=20261204-staged-dismiss-checkpoint-v3';
import { createProposalFormatters } from './proposal-formatters.js?v=20261220-instance-editor-guidance-v3';

const stableState = (editor) => {
  const state = editor.getState();
  return {
    classes: state.classes.map(({ id, type, label }) => ({ id, type, label })),
    relations: state.relations.map(({ child, parent }) => ({ child, parent }))
  };
};

export async function createPreviewHost({ editor, setStatus, onApplied }) {
  const mount = document.getElementById('chat-next-preview-mount');
  if (!mount) throw new Error('新チャット用の提案プレビュー領域が見つかりません。');
  const response = await fetch('web/js/editor/chat-next/ui/proposal-review/proposal-preview-dialog.html?v=20261203-chat-next-preview-v1', { cache: 'no-cache' });
  if (!response.ok) throw new Error('新チャット用の提案プレビューを読み込めません。');
  const template = document.createElement('template');
  template.innerHTML = await response.text();
  const dialogTemplate = template.content.querySelector('dialog#ai-preview-dialog');
  if (!dialogTemplate) throw new Error('新チャット用の提案プレビュー形式が正しくありません。');
  mount.replaceChildren(dialogTemplate);
  const dialog = mount.querySelector('#ai-preview-dialog');
  const conversation = { items: [] };
  const fingerprint = () => JSON.stringify(stableState(editor));
  const digest = async (value) => {
    if (!globalThis.crypto?.subtle) throw new Error('安全なデータ版を確認できません。HTTPSまたはlocalhostで開いてください。');
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  };
  const dataVersion = async () => {
    const state = stableState(editor);
    const isProgramData = window.appData?.workspaceMeta?.kind === 'program';
    const version = !isProgramData
      ? `uploaded-${await digest(JSON.stringify(window.appData?.workspaceMeta?.importedData || window.appData))}`
      : window.appData?.classDataVersion || null;
    if (!version) throw new Error('編集データの版を取得できません。');
    return digest(JSON.stringify({ version, state }));
  };
  const verifyVersion = async () => {
    if (window.appData?.workspaceMeta?.kind !== 'program') return;
    const response = await fetch('web/data/generated/class-data.js', { cache: 'no-store' });
    if (!response.ok) throw new Error('公開データの版を確認できません。');
    const source = await response.text();
    const match = source.match(/"classDataVersion"\s*:\s*"([a-f0-9]{64})"/i);
    if (!match || match[1] !== window.appData?.classDataVersion) throw new Error('データ版が更新されています。再読み込みしてから依頼してください。');
  };
  const labels = () => new Map(editor.getState().classes.map((item) => [item.id, item.label]));
  const types = () => new Map(editor.getState().classes.map((item) => [item.id, item.type]));
  const reportError = (error) => { setStatus(error?.message || 'プレビューに失敗しました。'); };
  const formatters = createProposalFormatters({ labelFor: (id) => labels().get(id) || id, getClassType: (id) => types().get(id) });
  const renderLegend = (operations) => {
    const host = document.getElementById('ai-preview-type-legend');
    if (host) host.replaceChildren(...formatters.renderOperationCountBadges(operations, 'ai-preview-type-legend-item'));
  };
  const preview = createProposalPreview({
    editor, previewDialog: dialog, closePreview: () => controller.closePreview(),
    getCurrentConversation: () => conversation, getClassLabelsById: labels, getClassTypesById: types,
    getTemporaryLabelsById: () => new Map(conversation.items.flatMap((item) => item.proposal.operations || [])
      .filter((operation) => operation.type === 'addClass').map((operation) => [operation.temporaryId, operation.label])),
    operationLabel: formatters.operationLabel, labelFor: (id) => labels().get(id) || id,
    renderPreviewTypeLegend: renderLegend, reportPreviewError: reportError,
    stateFingerprint: fingerprint, currentDataHash: dataVersion, verifyLoadedDataVersion: verifyVersion,
    renderConversation: () => {}, setStatus
  });
  let controller;
  controller = createProposalPreviewController({
    previewDialog: dialog, proposalPreview: preview, getBridge: () => null, renderConversation: () => {},
    setStatus, reportPreviewError: reportError,
    applyLegacyProposal: async () => {
      const result = await preview.applyCurrentProposal();
      if (!result) return;
      const followupMessage = await onApplied?.(result);
      if (result.nextProposal) {
        setStatus('提案を適用しました。次の未判断案を確認しています。');
        await preview.transitionPreview(() => preview.showPreview(result.nextProposal));
      } else {
        controller.closePreview();
        setStatus(typeof followupMessage === 'string' && followupMessage ? followupMessage : '変更案を適用しました。');
      }
    }
  });
  return Object.freeze({
    show(items, selectedItem = items[0]) {
      conversation.items = items;
      return preview.showPreview(selectedItem);
    },
    dismiss(items, item) {
      conversation.items = items;
      return preview.dismissProposal(item);
    },
    getCurrentDataHash: dataVersion,
    clear() { preview.clear(); conversation.items = []; },
    close: () => controller.closePreview()
  });
}
