export const DEFAULT_PROMPT_EXAMPLES = Object.freeze([
  { id: 'selected-target-move-existing-only', category: '', title: '既存クラスへの移動案（追加なし）', prompt: '選んだクラスの移動先を、既存のクラスの中から提案して。新しいクラスは追加しないで。移動するクラス、今のままにするクラス、判断に迷うクラスを理由つきで分けて。実際の変更はプレビューで確認できるようにして。', showWhen: { always: true } },
  { id: 'selected-target-move-with-additions', category: '', title: '新設クラスを含む移動案（追加あり）', prompt: '選んだクラスの移動先を提案して。必要に応じて新しい親クラスや中間クラスの追加も許可する。移動するクラス、今のままにするクラス、判断に迷うクラスを理由つきで分けて。実際の変更はプレビューで確認できるようにして。', showWhen: { always: true } },
  { id: 'reorganization-plan', category: '', title: '選んだ範囲を再編する', prompt: '選んだ範囲を再編して。再編後の中間クラス案を先に全部見せて、私が確認してから各クラスの移動先を決めて。実際の変更はプレビューで確認できるようにして。', showWhen: { always: true } },
  { id: 'revise-selected-middle-class', category: '', title: '選んだ中間クラスを修正', prompt: '選択した中間クラスの名前と分類基準を見直して。ほかのクラスは変更しないで。', showWhen: { always: true } },
  { id: 'split-selected-middle-class', category: '', title: '選んだ中間クラスを分ける', prompt: '選択した中間クラスを、役割ごとに分ける案にして。ほかのクラスはそのままにして。', showWhen: { always: true } },
  { id: 'revise-entire-structure', category: '', title: '構造案全体を見直す', prompt: 'この構造案全体を見直して。分類の重複や漏れを整理して、案を作り直して。', showWhen: { always: true } },
  { id: 'add-middle-class', category: '', title: '中間クラスを追加する', prompt: '選択範囲に不足している中間クラスを追加して。既存の案も含めて全体を表示して。', showWhen: { always: true } },
  { id: 'reorganize-selected-top-subclasses', category: '', title: '上位クラスのサブクラスを再編する', prompt: '選んだ上位クラスのサブクラスを再編して。中間クラス案を先に見せて、確認後に各クラスの移動先を決めて。', showWhen: { always: true } },
  { id: 'add-top-class', category: '', title: '上位クラスを追加する', prompt: '選択範囲を整理するために不足している上位クラスを追加する案を出して。既存の上位クラスは変更しないで。', showWhen: { always: true } },
  { id: 'review-classes-across-top-classes', category: '', title: '上位クラスをまたいで移動先を見直す', prompt: '選んだクラスの移動先を、関係する上位クラスの範囲も見て提案して。', showWhen: { always: true } },
  { id: 'common-summary', category: '', title: '選択範囲を要約', prompt: '選択範囲のクラス構成と分類の特徴を、入力にある情報に基づいて要約してください。', showWhen: { always: true } },
  { id: 'selected-target-move-proposal', category: '', title: '対象クラスの移動案を出す', prompt: '選択中の対象クラスについて、現在の親子関係を踏まえた移動案を移動先ごとに理由付きで示してください。判断できないクラスは保留し、選択範囲外は含めず、変更案はプレビューにとどめてください。', showWhen: { always: true } },
  { id: 'common-classification-check', category: '', title: '分類先を見直す', prompt: '選択範囲の分類先を見直し、移動案・現状維持・保留に分けて理由を示してください。提案はプレビュー用とし、編集データは変更しないでください。', showWhen: { always: true } },
  { id: 'common-similar-classes', category: '', title: '似た役割のクラスを探す', prompt: '選択範囲から役割が似ているクラスを挙げ、親子関係を踏まえた共通点と違いを説明してください。', showWhen: { always: true } }
]);

export const INSTANCE_STRUCTURE_PROMPT_EXAMPLES = Object.freeze([
  { id: 'instance-upper-structure-plan', category: '', title: '上位・末端クラスの構造案', prompt: '選択中のインスタンスラベルから、上位クラスと末端クラスを提案して。各上位クラスの下に末端クラスを置き、英語ラベルも意味を日本語にまとめて。参照できる既存階層があれば参考情報として示し、適合する分類は再利用して。今回は構造案だけで、移動先や移動案は含めないで。', showWhen: { always: true } },
  { id: 'instance-common-upper-class', category: '', title: '共通する上位クラスを検討', prompt: '選択中のインスタンスラベルから上位クラスと末端クラスを提案して。複数の分類に共通する概念があれば上位クラスにまとめ、個別の末端クラスをその下に配置して。共通概念がないものは無理にまとめず、英語ラベルも意味を日本語にして、構造案と移動先をプレビューして。', showWhen: { always: true } },
  { id: 'instance-upper-class-destinations', category: '', title: '分類先と階層案を提案', prompt: '選択中のインスタンスラベルから上位クラスと末端クラスを提案して。各上位クラスの下に末端クラスを置き、未分類インスタンスの移動先とあわせて構造案をプレビューして。', showWhen: { always: true } }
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
