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
  { id: 'instance-upper-structure-plan', category: '', title: '上位・クラス構造案', prompt: '選択中のインスタンスラベルから、上位クラスとクラスの構造案を作成して。英語ラベルも意味を日本語にまとめ、参照できる既存階層は参考にして。今回は構造案だけを表示して。', showWhen: { always: true } },
  { id: 'instance-move-existing', category: '', title: '既存分類への移動案', prompt: '選択中のインスタンスの移動先を、利用できる既存のトップ・クラスから提案して。クラスは追加せず、移動候補と保留を理由付きでプレビューして。', showWhen: { always: true } },
  { id: 'instance-move-with-additions', category: '', title: '追加を含む移動案', prompt: '選択中のインスタンスの移動先を提案して。既存分類が適合しない場合は必要なトップ・クラスの追加も含めて、追加と移動をプレビューして。', showWhen: { always: true } },
  { id: 'instance-integrated-structure', category: '', title: '分類を統合する構造案', prompt: '選択中のインスタンスラベルを比較して、共通する分類概念を上位クラスにまとめた構造案を作成して。似た分類は統合し、無理にまとめず、移動案は含めないで。', showWhen: { always: true } }
]);

export const INSTANCE_STRUCTURE_REVISION_PROMPT_EXAMPLES = Object.freeze([
  { id: 'instance-reduce-structure-classes', category: '', title: 'クラス数を減らす', prompt: 'この構造案のクラス数を減らして。近い分類をまとめ、無理にまとめられないものは残して。', showWhen: { always: true } },
  { id: 'instance-integrate-structure-classes', category: '', title: '似たクラスを統合する', prompt: 'この構造案で似ているクラスを検討して。共通する分類概念を持つものだけ統合し、統合後の案を表示して。', showWhen: { always: true } },
  { id: 'instance-split-broad-class', category: '', title: '広すぎるクラスを分ける', prompt: 'この構造案で範囲が広すぎる末端クラスを分けて。関係のない分類は維持して。', showWhen: { always: true } },
  { id: 'instance-refine-structure-labels', category: '', title: '名称と分類基準を整える', prompt: 'この構造案の名称と分類基準を分かりやすく整えて。分類のまとまりは維持して。', showWhen: { always: true } }
]);

export const INSTANCE_MOVE_PROMPT_EXAMPLES = Object.freeze([
  { id: 'instance-move-decided-structure', category: '', title: 'インスタンス移動案', prompt: '選択中のインスタンスを、決定した上位クラスとクラスの構造に沿って分類する移動案を作成して。判断できない対象は保留し、プレビューで示して。', showWhen: { always: true } },
  { id: 'instance-move-add-missing-classes', category: '', title: 'クラス追加を含む移動案', prompt: '選択中のインスタンスの移動先を提案して。既存のトップ・クラスで分類できない場合は必要な追加案も含めてプレビューして。', showWhen: { always: true } }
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
