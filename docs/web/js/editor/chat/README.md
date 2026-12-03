# AIチャットの構成

> このREADMEと配下の`chat/`実装は旧チャットの記録です。現在の`edit.html`からは起動しません。新しい起動元と未接続範囲は[`../chat-next/README.md`](../chat-next/README.md)を参照してください。

## 旧構成のフォルダー配置（移行前）

- `assistant/`: 旧AI実行系でした。計画、データ取得、AI処理、検証、会話継続を担っていました。
- `prompts/`: 計画・実行など用途ごとのAI指示文を置きます。実行制御コードとは分離します。
- `ui/`: チャット画面、会話履歴、確認操作、進捗、提案プレビューなどの利用者向け画面です。
- `domain/`: AI実行方式や画面に依存しない提案操作・履歴再調整の処理を置きます。
- `integration/`: 旧画面とAI実行系をつなぐブリッジ、イベント、履歴変換を置いていました。
- `persistence/`: 利用者向け会話の保存処理です。AI向け作業履歴との保存契約は今後分離します。

これは移行前の構成記録です。現在の起動処理とは切り離されています。

## 再編後の方針

目標は[再設計書](DESIGN.md)の責務境界です。会話ルーティングと作業進行、利用者向け履歴とAI向け作業状態、保存契約とブラウザー保存実装を分けます。プロンプトは専用の `prompts/` に置きます。空のフォルダーを先に作らず、責務を切り出す段階で必要なものだけ追加します。旧画面との `integration/` ブリッジは移行期間だけ残し、全呼び出し元の移行後に削除します。

## 再設計

相談とクラス変更作業の継続、会話と作業状態の統合保存、Side chatの必要性検討を含むレビュー中の資料は[要件定義ドラフト](REQUIREMENTS.md)と[再設計書](DESIGN.md)を参照してください。どちらも今後の実装方針であり、現行動作の説明ではありません。


## 実行時の流れ

`edit.html` は `ui/chat-host.js` で共有画面を初期化し、`assistant/entry.js` で現行AIを初期化します。フォーム送信は `assistant/entry.js` が受け取り、`assistant/application/workflow.js` が計画・取得・AI処理・検証を進めます。AIの提案プレビューは `assistant/proposals/` が準備し、画面との接続を `integration/` 経由で行います。

```text
edit.html
  ├─ ui/chat-host.js ── チャット画面・履歴・プレビューUI
  │      └─ integration/chat-ui-bridge.js
  └─ assistant/entry.js ── 送信・履歴・進捗
         └─ assistant/application/workflow.js ── 計画・取得・AI処理・検証
```

画面部品は `ui/assistant/`（質問・許可・進捗・設定）と `ui/proposals/`（提案表示・プレビュー）にまとめています。AI実行側は責務ごとに `assistant/planning/`、`assistant/retrieval/`、`assistant/proposals/`、`assistant/validation/` へ分けています。

## 主な配置

- `ui/conversation/`: 会話履歴の保存互換、メッセージと履歴一覧の描画
- `ui/assistant/`: 確認事項、範囲・予算の許可、進捗、AI設定の画面部品
- `ui/proposals/`: 提案一覧、プレビュー操作、操作表示名、適用中の進捗表示
- `domain/proposals/proposal-engine.js`: 新旧AIが共有する提案操作の合成・検査
- `domain/proposals/proposal-history-reconciler.js`: 適用後に保留提案内の一時IDを実データIDへ対応づけ
- `integration/agent-history-adapter.js`: AI側の履歴を画面側の表示形式へ変換
- `assistant/retrieval/retrieval-evidence.js`: 取得結果が最新データ・許可範囲・計画した全件を満たすかを検証
- `assistant/application/workflow-policy.js`: 依頼文・計画から実行ルートや移動提案の補正を決める副作用のないルール
- `prompts/`: AIへの指示文を用途別（計画・実行）にまとめ、実行制御コードから分離


## 現行の会話履歴と課題

- 表示用メッセージは `{ type: 'message', role, text }` を共通形式とし、AIの継続文脈にも利用者向け履歴の直近メッセージを使います。`conversation-memory.js` が直近の会話文面を方針・段階記録と合わせて文脈化し、AIはそれを意図・合意の根拠として使います。つまり現状は二種類の履歴を完全に分離しているのではなく、会話メッセージを共有しつつAI専用の作業メモを追加しています。
- 既定の相談名は `ui/conversation/conversation-title.js` で一元生成します。利用者が名前を変更した場合は `titleIsCustom` をAI履歴にも同期し、次のメッセージ追加で上書きされないようにします。
- AIの作業メモ・再開チェックポイントは `assistant/conversations/history-service.js` が管理します。利用者が明示保存した会話スナップショットは `persistence/user-history/conversation-store.js` が管理します。両者は同じ会話IDを共有しますが、保存する状態と保存期間が異なります。表示コードから保存処理を切り離すため、利用者向けストアを `persistence/` へ移しました。現時点では旧形式の正規化とブラウザー保存も同じモジュールに残っています。

画面側の保存には利用者が明示保存した会話が入り、AI側の履歴にはセッション中の会話状態と作業チェックポイントが入ります。タブ間共有が有効なAI履歴は期限付きです。保存した会話を開いてもAI側の履歴が残っていなければ、会話文面は読めても作業状態は復元できません。再設計では二つの履歴を同じ内容へ統合せず、別モデルとして保持して共通IDで関連付け、欠落や不整合を検出できるようにします。

## 残っている移行上の結合

`ui/chat-host.js` は履歴とプレビューを管理し、`integration/chat-ui-bridge.js` がAI側へ公開します。画面側の会話形式とAI側の作業状態は別の契約で同期されています。次段階では別モデルを維持したまま会話・ターン・作業のIDとイベント連携を整理し、ブリッジのデータ契約を見直します。

依存を持つ `domain/proposals/proposal-engine.js` は現行AIも利用している共有ロジックです。
