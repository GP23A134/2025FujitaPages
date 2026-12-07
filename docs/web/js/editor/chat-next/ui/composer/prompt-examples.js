export const DEFAULT_PROMPT_EXAMPLES = Object.freeze([
  { id: 'selected-target-move-proposal', category: 'やりたいこと', title: '選んだクラスの移動先を決める', prompt: '選んだクラスの移動先を提案して。移動するクラス、今のままにするクラス、判断に迷うクラスを理由つきで分けて。実際の変更はプレビューで確認できるようにして。', showWhen: { always: true } },
  { id: 'reorganization-plan', category: 'やりたいこと', title: '選んだ範囲を再編する', prompt: '選んだ範囲を再編して。再編後の中間クラス案を先に全部見せて、私が確認してから各クラスの移動先を決めて。実際の変更はプレビューで確認できるようにして。', showWhen: { always: true } }
]);

export function filterPromptExamples(examples, context) {
  return examples.filter((example) => {
    const condition = example?.showWhen;
    if (!condition || condition.always) return true;
    if (condition.unclassified && !context.unclassifiedSelected) return false;
    if (condition.fullGraph && !context.fullGraph) return false;
    if (condition.priorAssistantReply && !context.priorAssistantReply) return false;
    if (condition.isolatedParentWithMultipleChildren && !context.isolatedParentWithMultipleChildren) return false;
    if (Number.isFinite(condition.minSelected) && context.selectedCount < condition.minSelected) return false;
    if (condition.selectionTypes?.some((type) => !context.selectedTypes.has(type))) return false;
    if (condition.differentParents && !context.differentParents) return false;
    return true;
  });
}
