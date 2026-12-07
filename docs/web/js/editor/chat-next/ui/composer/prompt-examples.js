export const DEFAULT_PROMPT_EXAMPLES = Object.freeze([
  { id: 'selected-target-move-shortcut', category: '', title: '選んだクラスの移動先を決める', prompt: '選んだクラスの移動先を提案して。移動するクラス、今のままにするクラス、判断に迷うクラスを理由つきで分けて。実際の変更はプレビューで確認できるようにして。', showWhen: { always: true } },
  { id: 'reorganization-plan', category: '', title: '選んだ範囲を再編する', prompt: '選んだ範囲を再編して。再編後の中間クラス案を先に全部見せて、私が確認してから各クラスの移動先を決めて。実際の変更はプレビューで確認できるようにして。', showWhen: { always: true } },
  { id: 'common-summary', category: '', title: '選択範囲を要約', prompt: '選択範囲のクラス構成と分類の特徴を、入力にある情報に基づいて要約してください。', showWhen: { always: true } },
  { id: 'selected-target-move-proposal', category: '', title: '対象クラスの移動案を出す', prompt: '選択中の対象クラスについて、現在の親子関係を踏まえた移動案を移動先ごとに理由付きで示してください。判断できないクラスは保留し、選択範囲外は含めず、変更案はプレビューにとどめてください。', showWhen: { always: true } },
  { id: 'hierarchy-evaluate-conversation', category: '', title: '選択範囲を評価', prompt: '選択範囲の役割分担・重複・分類漏れを、クラス名と親子関係を根拠に評価してください。変更案は作らず、判断できない点は質問してください。', showWhen: { always: true } },
  { id: 'common-classification-check', category: '', title: '分類先を見直す', prompt: '選択範囲の分類先を見直し、移動案・現状維持・保留に分けて理由を示してください。提案はプレビュー用とし、編集データは変更しないでください。', showWhen: { always: true } },
  { id: 'common-similar-classes', category: '', title: '似た役割のクラスを探す', prompt: '選択範囲から役割が似ているクラスを挙げ、親子関係を踏まえた共通点と違いを説明してください。', showWhen: { always: true } },
  { id: 'common-next-review', category: '', title: '次に見直す点を整理', prompt: '選択範囲から分かったことと未確認の点を整理し、次に確認する論点を優先順に示してください。編集案は作らないでください。', showWhen: { always: true } }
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
