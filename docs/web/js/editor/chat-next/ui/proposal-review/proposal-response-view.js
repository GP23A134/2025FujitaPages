const statusOf = (item) => {
  if (item.status === 'applied') return { key: 'applied', label: '適用済み' };
  if (item.status === 'dismissed' || item.status === 'alternative-rejected') return { key: 'dismissed', label: '見送り' };
  if (item.status === 'invalid') return { key: 'unjudged', label: '適用不可' };
  return { key: 'unjudged', label: '未判断' };
};

function operationBadges(operations) {
  const counts = { add: 0, move: 0, rename: 0, delete: 0 };
  for (const operation of operations || []) {
    if (operation.type === 'addClass') counts.add += 1;
    else if (['moveClass', 'moveChildren', 'promoteClass'].includes(operation.type)) counts.move += 1;
    else if (operation.type === 'renameClass') counts.rename += 1;
    else if (operation.type === 'deleteClass') counts.delete += 1;
  }
  return [
    ['add', '追加', counts.add], ['move', '移動', counts.move],
    ['rename', '改名', counts.rename], ['delete', '削除', counts.delete]
  ].filter(([, , count]) => count > 0).map(([key, label, count]) => {
    const badge = document.createElement('span');
    badge.className = `ai-preview-type-badge is-${key}`;
    badge.textContent = `${label}（${count}件）`;
    return badge;
  });
}

export function createProposalResponseView({ onPreview, onError = () => {}, getClassLabel = () => '' }) {
  let currentRows = new Map();

  function render(result, host) {
    currentRows = new Map();
    const opening = document.createElement('p');
    opening.textContent = result.message || '変更案を作成しました。プレビューで内容を確認してください。';
    host.append(opening);
    if (!result.proposals?.length) return;

    const queue = document.createElement('section');
    queue.className = 'ai-proposal-queue ai-proposal-queue-compact';
    const heading = document.createElement('div');
    heading.className = 'ai-proposal-queue-heading';
    const disclosure = document.createElement('details');
    disclosure.className = 'ai-proposal-queue-disclosure';
    const summary = document.createElement('summary');
    const title = document.createElement('span');
    title.className = 'ai-proposal-queue-title';
    title.textContent = `変更案 ${result.proposals.length}件`;
    const counts = document.createElement('span');
    counts.className = 'ai-proposal-queue-status-counts';
    counts.append(...[
      ['unjudged', '未判断', result.proposals.filter((item) => statusOf(item).key === 'unjudged').length],
      ['applied', '適用済み', result.proposals.filter((item) => statusOf(item).key === 'applied').length],
      ['dismissed', '見送り', result.proposals.filter((item) => statusOf(item).key === 'dismissed').length]
    ].map(([key, label, count]) => {
      const badge = document.createElement('span');
      badge.className = `ai-proposal-status-badge is-${key}`;
      badge.textContent = `${label} ${count}件`;
      return badge;
    }));
    summary.append(title, counts);
    const content = document.createElement('div');
    content.className = 'ai-proposal-queue-content';
    const list = document.createElement('div');
    list.className = 'ai-proposal-list';

    const previewable = result.proposals.filter((item) => !['awaiting-answers', 'superseded', 'alternative-rejected', 'invalid'].includes(item.status));
    const previewAll = document.createElement('button');
    previewAll.type = 'button';
    previewAll.className = 'ai-proposal-preview ai-proposal-queue-preview';
    previewAll.textContent = 'プレビュー';
    previewAll.disabled = previewable.length === 0;
    previewAll.addEventListener('click', () => void onPreview(previewable).catch(onError));

    const groups = new Map();
    for (const group of result.alternativeGroups || []) {
      for (const id of group.proposalIds || []) groups.set(id, group);
    }
    const renderedGroups = new Set();
    const createRow = (item, index) => {
      const state = statusOf(item);
      const row = document.createElement('article');
      row.className = `ai-proposal-list-item is-${state.key}`;
      row.dataset.proposalId = item.proposal.id;
      const main = document.createElement('div');
      main.className = 'ai-proposal-list-main';
      const meta = document.createElement('div');
      meta.className = 'ai-proposal-list-meta';
      const proposalTitle = document.createElement('strong');
      proposalTitle.className = 'ai-proposal-list-title';
      proposalTitle.textContent = item.proposal.title || `変更案${index + 1}`;
      meta.append(proposalTitle, ...operationBadges(item.proposal.operations));
      const description = document.createElement('p');
      description.className = 'ai-proposal-list-description';
      description.textContent = item.proposal.summary || item.proposal.title || '';
      main.append(meta, description);
      const operations = item.proposal.operations || [];
      const temporaryLabels = new Map(operations
        .filter((operation) => operation.type === 'addClass' && operation.temporaryId)
        .map((operation) => [operation.temporaryId, operation.label]));
      const labelFor = (classId) => temporaryLabels.get(classId) || getClassLabel(classId) || '';
      const operationDetails = [];
      for (const operation of operations) {
        if (operation.type !== 'addClass') continue;
        const parentLabel = operation.parentId ? labelFor(operation.parentId) : '';
        operationDetails.push(parentLabel
          ? `追加する親クラス：「${operation.label}」（親階層：「${parentLabel}」）`
          : `追加する親クラス：「${operation.label}」`);
      }
      const movesByDestination = new Map();
      for (const operation of operations) {
        if (operation.type !== 'moveClass') continue;
        const destination = labelFor(operation.destinationId);
        const target = labelFor(operation.classId);
        if (!destination || !target) continue;
        if (!movesByDestination.has(destination)) movesByDestination.set(destination, []);
        movesByDestination.get(destination).push(target);
      }
      for (const [destination, targets] of movesByDestination) {
        operationDetails.push(`「${destination}」へ移動するクラス：「${targets.join('」「')}」`);
      }
      if (operationDetails.length) {
        const details = document.createElement('ul');
        details.className = 'ai-proposal-list-operation-details';
        for (const text of operationDetails) {
          const detail = document.createElement('li');
          detail.textContent = text;
          details.append(detail);
        }
        main.append(details);
      }
      if (item.proposal.reason) {
        const reason = document.createElement('p');
        reason.className = 'ai-proposal-list-reason';
        reason.textContent = `理由：${item.proposal.reason}`;
        main.append(reason);
      }
      const actions = document.createElement('div');
      actions.className = 'ai-proposal-list-actions';
      const stateBadge = document.createElement('span');
      stateBadge.className = `ai-proposal-status-badge is-${state.key}`;
      stateBadge.textContent = state.label;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ai-proposal-preview';
      button.textContent = 'プレビュー';
      button.disabled = !previewable.includes(item);
      button.addEventListener('click', () => void onPreview([item]).catch(onError));
      actions.append(stateBadge, button);
      row.append(main, actions);
      currentRows.set(item.proposal.id, row);
      return row;
    };

    result.proposals.forEach((item, index) => {
      const group = groups.get(item.proposal.id);
      if (!group) { list.append(createRow(item, index)); return; }
      if (renderedGroups.has(group.id)) return;
      renderedGroups.add(group.id);
      const alternatives = (group.proposalIds || []).map((id) => result.proposals.find((candidate) => candidate.proposal.id === id)).filter(Boolean);
      if (alternatives.length < 2) {
        alternatives.forEach((candidate) => list.append(createRow(candidate, result.proposals.indexOf(candidate))));
        return;
      }
      const section = document.createElement('section');
      section.className = 'ai-proposal-alternative-group';
      const groupHeading = document.createElement('strong');
      groupHeading.className = 'ai-proposal-alternative-heading';
      groupHeading.textContent = `代替案（${alternatives.length}件）`;
      const rows = document.createElement('div');
      rows.className = 'ai-proposal-list ai-proposal-alternative-options';
      alternatives.forEach((candidate) => rows.append(createRow(candidate, result.proposals.indexOf(candidate))));
      section.append(groupHeading, rows);
      list.append(section);
    });

    content.append(list);
    disclosure.append(summary, content);
    disclosure.addEventListener('toggle', () => { previewAll.hidden = disclosure.open; });
    previewAll.hidden = disclosure.open;
    heading.append(disclosure, previewAll);
    queue.append(heading);
    host.append(queue);
  }

  function markApplied(proposalId) {
    const row = currentRows.get(proposalId);
    if (!row) return;
    row.classList.remove('is-unjudged');
    row.classList.add('is-applied');
    const badge = row.querySelector('.ai-proposal-status-badge');
    if (badge) { badge.className = 'ai-proposal-status-badge is-applied'; badge.textContent = '適用済み'; }
    const button = row.querySelector('.ai-proposal-preview');
    if (button) { button.disabled = true; button.textContent = '適用済み'; }
  }

  return Object.freeze({ render, markApplied });
}
