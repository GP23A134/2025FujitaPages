const MAX_INLINE_PROPOSALS = 5;
const clean = (value) => typeof value === 'string' ? value.trim() : '';

export function formatProposalResponse(result) {
  const proposals = Array.isArray(result?.proposals) ? result.proposals : [];
  const opening = [
    clean(result?.conversationReply),
    clean(result?.message) || '変更案を作成しました。プレビューで内容を確認してください。'
  ].filter(Boolean).join('\n\n');
  if (!proposals.length) return opening;

  const details = proposals.slice(0, MAX_INLINE_PROPOSALS).map((item, index) => {
    const proposal = item?.proposal || {};
    const title = clean(proposal.title) || `変更案${index + 1}`;
    const summary = clean(proposal.summary);
    const reason = clean(proposal.reason);
    return [
      `${index + 1}. ${title}`,
      ...(summary ? [`概要：${summary}`] : []),
      ...(reason ? [`理由：${reason}`] : [])
    ].join('\n');
  });
  const omitted = proposals.length - details.length;
  if (omitted > 0) details.push(`ほか${omitted}件の案はプレビューで確認できます。`);
  return `${opening}\n\n${details.join('\n\n')}`;
}
