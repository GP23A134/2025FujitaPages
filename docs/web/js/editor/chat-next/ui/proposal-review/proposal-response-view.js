const statusOf = (item) => {
  if (item.status === 'applied') return { key: 'applied', label: '適用済み' };
  if (item.status === 'waiting_structure') return { key: 'unjudged', label: item.dependencyFailureReason ? '適用不可' : '構造待ち' };
  if (item.status === 'dismissed' || item.status === 'alternative-rejected') return { key: 'dismissed', label: '見送り' };
  if (item.status === 'invalid') return { key: 'unjudged', label: '適用不可' };
  return { key: 'unjudged', label: '未判断' };
};
const canRetryTemporaryIdResolution = (item) => item.status === 'invalid'
  && item.failureReason === '依存先のクラスIDを解決できませんでした。'
  && Boolean(item.structureDependencyId);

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

export function createProposalResponseView({ onPreview, onError = () => {} }) {
  let currentRows = new Map();
  let currentProposals = [];
  let currentAlternativeGroups = [];
  let currentCounts = null;
  let currentPreviewAll = null;

  const previewableProposals = () => currentProposals.filter((item) => !item.choiceBundleRootId && item.status !== 'waiting_structure'
    && !['awaiting-answers', 'superseded', 'alternative-rejected', 'invalid', 'applied', 'dismissed'].includes(item.status));

  function decisionUnits(proposals, alternativeGroups) {
    const byId = new Map(proposals.map((item) => [item.proposal.id, item]));
    const includedInAlternative = new Set();
    const units = [];
    for (const group of alternativeGroups || []) {
      const choices = (group.proposalIds || []).map((id) => byId.get(id)).filter(Boolean);
      if (!choices.length) continue;
      choices.forEach((item) => includedInAlternative.add(item.proposal.id));
      const chosen = choices.find((item) => item.status === 'applied');
      const allDismissed = choices.every((item) => ['dismissed', 'alternative-rejected'].includes(item.status));
      units.push({
        status: chosen ? statusOf(chosen)
          : allDismissed ? { key: 'dismissed', label: '見送り' }
            : { key: 'unjudged', label: '未判断' }
      });
    }
    for (const item of proposals) {
      if (item.choiceBundleRootId || includedInAlternative.has(item.proposal.id)) continue;
      units.push({ status: statusOf(item) });
    }
    return units;
  }

  function renderStatusCounts() {
    if (!currentCounts) return;
    const units = decisionUnits(currentProposals, currentAlternativeGroups);
    currentCounts.replaceChildren(...[
      ['unjudged', '未判断', units.filter((unit) => unit.status.key === 'unjudged').length],
      ['applied', '適用済み', units.filter((unit) => unit.status.key === 'applied').length],
      ['dismissed', '見送り', units.filter((unit) => unit.status.key === 'dismissed').length]
    ].map(([key, label, count]) => {
      const badge = document.createElement('span');
      badge.className = `ai-proposal-status-badge is-${key}`;
      badge.textContent = `${label}：${count}件`;
      return badge;
    }));
  }

  function refreshProposalRows() {
    currentProposals.forEach((item) => {
      const row = currentRows.get(item.proposal.id);
      if (!row) return;
      row.hidden = item.reorganizationCleanupDeletion === true
        && item.status === 'waiting_structure' && !item.dependencyFailureReason;
      const state = statusOf(item);
      row.className = `${row.dataset.pairedPhase === 'true' ? 'ai-proposal-pair-phase' : 'ai-proposal-list-item'} is-${state.key}`;
      const badge = row.querySelector('.ai-proposal-status-badge');
      if (badge) { badge.className = `ai-proposal-status-badge is-${state.key}`; badge.textContent = state.label; }
      const button = row.querySelector('.ai-proposal-preview');
      if (button) {
        const retryIdResolution = canRetryTemporaryIdResolution(item);
        const disabled = ['applied', 'dismissed', 'alternative-rejected', 'superseded', 'invalid', 'awaiting-answers', 'waiting_structure'].includes(item.status)
          && !retryIdResolution;
        button.disabled = disabled;
        button.textContent = retryIdResolution ? 'ID再判定'
          : item.status === 'waiting_structure' ? item.dependencyFailureReason ? '適用不可' : '構造待ち'
          : state.key === 'applied' ? '適用済み' : state.key === 'dismissed' ? '見送り' : 'プレビュー';
      }
      let statusReason = row.querySelector('.ai-proposal-state-reason');
      const statusReasonText = item.failureReason || item.dependencyFailureReason || '';
      if (statusReasonText && !statusReason) {
        statusReason = document.createElement('p');
        statusReason.className = 'ai-proposal-list-reason ai-proposal-state-reason';
        row.querySelector('.ai-proposal-list-main')?.append(statusReason);
      }
      if (statusReason) {
        statusReason.hidden = !statusReasonText;
        statusReason.textContent = statusReasonText ? `状態：${statusReasonText}` : '';
      }
    });
    if (currentPreviewAll) currentPreviewAll.disabled = previewableProposals().length === 0;
    renderStatusCounts();
  }

  async function render(result, host, appendTextGradually = null) {
    currentRows = new Map();
    currentProposals = result.proposals || [];
    currentAlternativeGroups = result.alternativeGroups || [];
    currentCounts = null;
    currentPreviewAll = null;
    const opening = document.createElement('p');
    opening.textContent = result.message || '変更案を作成しました。プレビューで内容を確認してください。';
    if (typeof appendTextGradually === 'function') await appendTextGradually(host, opening.textContent);
    else host.append(opening);
    if (Array.isArray(result.targetReviews) && result.targetReviews.length) {
      const details = document.createElement('details');
      details.className = 'ai-target-review-details';
      const summary = document.createElement('summary');
      const dispositionCounts = { move: 0, unchanged: 0, hold: 0, unprocessed: 0 };
      const holdReasonCounts = new Map();
      let cleanupMoveCount = 0;
      for (const review of result.targetReviews) {
        if (Object.hasOwn(dispositionCounts, review.disposition)) dispositionCounts[review.disposition] += 1;
        if (review.cleanupDestinationId) cleanupMoveCount += 1;
        if (review.disposition === 'hold') {
          const reason = String(review.reason || '理由なし').trim() || '理由なし';
          holdReasonCounts.set(reason, (holdReasonCounts.get(reason) || 0) + 1);
        }
      }
      summary.textContent = `対象判定 ${result.targetReviews.length}件（移動${dispositionCounts.move}・現状維持${dispositionCounts.unchanged}・保留${dispositionCounts.hold}${dispositionCounts.unprocessed ? `・未処理${dispositionCounts.unprocessed}` : ''}）${cleanupMoveCount ? `／上位クラスへ整理移動${cleanupMoveCount}件` : ''}`;
      const list = document.createElement('ul');
      list.className = 'ai-target-review-list';
      const labels = { move: '移動', unchanged: '現状維持', hold: '保留', unprocessed: '未処理' };
      if (holdReasonCounts.size) {
        const reasonHeading = document.createElement('p');
        reasonHeading.textContent = '保留理由の内訳';
        const reasonList = document.createElement('ul');
        reasonList.className = 'ai-target-review-reason-list';
        [...holdReasonCounts.entries()]
          .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'ja'))
          .forEach(([reason, count]) => {
            const item = document.createElement('li');
            item.textContent = `${count}件：${reason}`;
            reasonList.append(item);
          });
        details.append(summary, reasonHeading, reasonList, list);
      } else {
        details.append(summary, list);
      }
      for (const review of result.targetReviews) {
        const row = document.createElement('li');
        const cleanupDestination = review.cleanupDestinationLabel;
        const destination = review.disposition === 'move' && review.destinationLabel
          ? ` → ${review.destinationLabel}`
          : cleanupDestination ? ` → ${cleanupDestination}（上位へ整理移動）` : '';
        row.textContent = `${review.targetLabel || '名称不明'}：${labels[review.disposition] || '未判定'}${destination}${review.reason ? ` — ${review.reason}` : ''}`;
        list.append(row);
      }
      host.append(details);
    }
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
    const units = decisionUnits(currentProposals, currentAlternativeGroups);
    title.textContent = `変更案 ${units.length}件`;
    const counts = document.createElement('span');
    counts.className = 'ai-proposal-queue-status-counts';
    currentCounts = counts;
    renderStatusCounts();
    summary.append(title, counts);
    const content = document.createElement('div');
    content.className = 'ai-proposal-queue-content';
    const countNote = document.createElement('p');
    countNote.className = 'ai-proposal-queue-count-note';
    countNote.textContent = '件数は個別に確認・適用する単位です。連動分割と代替案の内訳は各グループにまとめています。';
    const list = document.createElement('div');
    list.className = 'ai-proposal-list';

    const previewAll = document.createElement('button');
    previewAll.type = 'button';
    previewAll.className = 'ai-proposal-preview ai-proposal-queue-preview';
    previewAll.textContent = 'プレビュー';
    currentPreviewAll = previewAll;
    previewAll.disabled = previewableProposals().length === 0;
    previewAll.addEventListener('click', () => void onPreview(currentProposals, previewableProposals()[0])
      .then(refreshProposalRows).catch(onError));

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
      row.hidden = item.reorganizationCleanupDeletion === true
        && item.status === 'waiting_structure' && !item.dependencyFailureReason;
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
      if (item.proposal.reason) {
        const reason = document.createElement('p');
        reason.className = 'ai-proposal-list-reason';
        reason.textContent = `理由：${item.proposal.reason}`;
        main.append(reason);
      }
      const statusReason = item.failureReason || item.dependencyFailureReason;
      if (statusReason) {
        const reason = document.createElement('p');
        reason.className = 'ai-proposal-list-reason ai-proposal-state-reason';
        reason.textContent = `状態：${statusReason}`;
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
      const retryIdResolution = canRetryTemporaryIdResolution(item);
      button.disabled = ['awaiting-answers', 'superseded', 'alternative-rejected', 'invalid', 'applied', 'dismissed', 'waiting_structure'].includes(item.status)
        && !retryIdResolution;
      button.textContent = item.status === 'waiting_structure'
        ? item.dependencyFailureReason ? '適用不可' : '構造待ち' : retryIdResolution ? 'ID再判定' : 'プレビュー';
      button.addEventListener('click', () => {
        const previewTarget = item.choiceBundleRootId
          ? currentProposals.find((candidate) => candidate.proposal.id === item.choiceBundleRootId) || item
          : item;
        void onPreview(currentProposals, previewTarget).then(refreshProposalRows).catch(onError);
      });
      actions.append(stateBadge, button);
      row.append(main, actions);
      currentRows.set(item.proposal.id, row);
      return row;
    };

    const createRowWithBundle = (item, index) => {
      const row = createRow(item, index);
      const members = currentProposals.filter((candidate) => candidate.choiceBundleRootId === item.proposal.id);
      if (!members.length) return row;
      const bundle = document.createElement('section');
      bundle.className = 'ai-proposal-choice-bundle';
      const label = document.createElement('strong');
      label.textContent = `少件数グループ（${members.length + 1}件・まとめて適用）`;
      const memberRows = document.createElement('div');
      memberRows.className = 'ai-proposal-list ai-proposal-choice-bundle-members';
      members.forEach((member) => memberRows.append(createRow(member, result.proposals.indexOf(member))));
      bundle.append(row, label, memberRows);
      return bundle;
    };

    const createPairedRow = (structureItem, movementItem, index) => {
      const row = document.createElement('article');
      row.className = 'ai-proposal-list-item ai-proposal-paired-item';
      const main = document.createElement('div');
      main.className = 'ai-proposal-list-main';
      const meta = document.createElement('div');
      meta.className = 'ai-proposal-list-meta';
      const title = document.createElement('strong');
      title.className = 'ai-proposal-list-title';
      title.textContent = (structureItem.proposal.title || `変更案${index + 1}`).replace(/（構造）$/u, '');
      meta.append(title, ...operationBadges([
        ...(structureItem.proposal.operations || []), ...(movementItem.proposal.operations || [])
      ]));
      const description = document.createElement('p');
      description.className = 'ai-proposal-list-description';
      description.textContent = [structureItem.proposal.summary, movementItem.proposal.summary].filter(Boolean).join('　');
      main.append(meta, description);
      for (const [label, item] of [['構造案', structureItem], ['移動案', movementItem]]) {
        if (item.proposal.reason) {
          const reason = document.createElement('p');
          reason.className = 'ai-proposal-list-reason';
          reason.textContent = `${label}の理由：${item.proposal.reason}`;
          main.append(reason);
        }
        const stateReason = item.failureReason || item.dependencyFailureReason;
        if (stateReason) {
          const reason = document.createElement('p');
          reason.className = 'ai-proposal-list-reason ai-proposal-state-reason';
          reason.textContent = `${label}の状態：${stateReason}`;
          main.append(reason);
        }
      }
      const actions = document.createElement('div');
      actions.className = 'ai-proposal-paired-actions';
      const createPhase = (item, label) => {
        const state = statusOf(item);
        const phase = document.createElement('div');
        phase.className = `ai-proposal-pair-phase is-${state.key}`;
        phase.dataset.pairedPhase = 'true';
        const phaseTitle = document.createElement('span');
        phaseTitle.className = 'ai-proposal-pair-phase-title';
        phaseTitle.textContent = label;
        const badge = document.createElement('span');
        badge.className = `ai-proposal-status-badge is-${state.key}`;
        badge.textContent = state.label;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ai-proposal-preview';
        const retryIdResolution = canRetryTemporaryIdResolution(item);
        button.disabled = ['awaiting-answers', 'superseded', 'alternative-rejected', 'invalid', 'applied', 'dismissed', 'waiting_structure'].includes(item.status)
          && !retryIdResolution;
        button.textContent = item.status === 'waiting_structure'
          ? item.dependencyFailureReason ? '適用不可' : '構造待ち'
          : retryIdResolution ? 'ID再判定' : 'プレビュー';
        button.addEventListener('click', () => {
          const previewTarget = item.choiceBundleRootId
            ? currentProposals.find((candidate) => candidate.proposal.id === item.choiceBundleRootId) || item
            : item;
          void onPreview(currentProposals, previewTarget).then(refreshProposalRows).catch(onError);
        });
        phase.append(phaseTitle, badge, button);
        currentRows.set(item.proposal.id, phase);
        return phase;
      };
      actions.append(createPhase(structureItem, '構造'), createPhase(movementItem, '移動'));
      row.append(main, actions);
      return row;
    };

    const groupedPairs = new Map();
    currentProposals.forEach((item) => {
      if (!item.reorganizationPairId || item.choiceBundleRootId || groups.has(item.proposal.id)) return;
      const pair = groupedPairs.get(item.reorganizationPairId) || {};
      if (item.stage === 'structure' || item.stage === 'movement') pair[item.stage] = item;
      groupedPairs.set(item.reorganizationPairId, pair);
    });
    const pairedByProposalId = new Map();
    groupedPairs.forEach((pair) => {
      if (!pair.structure || !pair.movement) return;
      pairedByProposalId.set(pair.structure.proposal.id, pair);
      pairedByProposalId.set(pair.movement.proposal.id, pair);
    });

    result.proposals.forEach((item, index) => {
      if (item.choiceBundleRootId) return;
      const pair = pairedByProposalId.get(item.proposal.id);
      if (pair) {
        if (item.stage === 'movement') return;
        list.append(createPairedRow(pair.structure, pair.movement, index));
        return;
      }
      const group = groups.get(item.proposal.id);
      if (!group) { list.append(createRowWithBundle(item, index)); return; }
      if (renderedGroups.has(group.id)) return;
      renderedGroups.add(group.id);
      const alternatives = (group.proposalIds || []).map((id) => result.proposals.find((candidate) => candidate.proposal.id === id)).filter(Boolean);
      if (alternatives.length < 2) {
        alternatives.forEach((candidate) => list.append(createRowWithBundle(candidate, result.proposals.indexOf(candidate))));
        return;
      }
      const section = document.createElement('section');
      section.className = 'ai-proposal-alternative-group';
      const groupHeading = document.createElement('strong');
      groupHeading.className = 'ai-proposal-alternative-heading';
      groupHeading.textContent = `代替案（${alternatives.length}案・いずれか一案を選択）`;
      const rows = document.createElement('div');
      rows.className = 'ai-proposal-list ai-proposal-alternative-options';
      alternatives.forEach((candidate) => rows.append(createRowWithBundle(candidate, result.proposals.indexOf(candidate))));
      section.append(groupHeading, rows);
      list.append(section);
    });

    content.append(countNote, list);
    disclosure.append(summary, content);
    disclosure.addEventListener('toggle', () => { previewAll.hidden = disclosure.open; });
    previewAll.hidden = disclosure.open;
    heading.append(disclosure, previewAll);
    queue.append(heading);
    host.append(queue);
  }

  function markApplied(proposalId) {
    const selected = currentProposals.find((item) => item.proposal.id === proposalId);
    if (!selected) return;
    selected.status = 'applied';
    const group = currentAlternativeGroups.find((item) => item.proposalIds?.includes(proposalId));
    if (group) currentProposals.forEach((item) => {
      if (item.proposal.id !== proposalId && group.proposalIds.includes(item.proposal.id)
        && !['applied', 'dismissed', 'invalid'].includes(item.status)) item.status = 'alternative-rejected';
    });
    refreshProposalRows();
  }

  function refresh() { refreshProposalRows(); }

  function getProposals() { return [...currentProposals]; }

  return Object.freeze({ render, markApplied, refresh, getProposals });
}
