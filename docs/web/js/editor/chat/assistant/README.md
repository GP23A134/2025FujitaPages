# AI実行モジュール

`assistant/` は依頼の計画、クラス情報の取得、AI実行、結果検証、作業の継続を担当します。画面表示は `../ui/`、画面との接続は `../integration/`、画面に依存しない提案操作は `../domain/` に置きます。

## 配置

- `entry.js`: 編集画面での初期化、依頼受付、履歴とワークフローの接続
- `application/`: ワークフロー制御、タスク状態、再開可能なジョブ
- `runtime/`: ツール登録、許可範囲、API応答ループ、利用上限
- `planning/`: 計画入力、スキーマ、計画API、計画の検査
- `retrieval/`: 読み取り専用データ取得、取得結果の完全性検証
- `proposals/`: 提案形式の検査、移動・再編・削除の処理
- `conversations/`: AIが次の依頼に使う会話文脈と作業メモ
- `adapters/`: OpenAI API、IDの仮名化、既存編集機能との境界
- AIプロンプトは `../prompts/` に集約し、`planning/` と `execution/` で用途を分けています。
- `settings/`: 機能別設定の登録と検査

## 画面モジュール

AIの確認画面、進捗表示、設定画面は `../ui/assistant/` に置きます。提案一覧とプレビューは `../ui/proposals/` に置きます。これらはAIの実行ルールではなく、`entry.js` から組み立てる表示部品です。

## 実行の流れ

`entry.js` が依頼を受け、`application/workflow.js` が計画・範囲確認・取得・AI分析・検証を進めます。必要な機能は `planning/`、`retrieval/`、`proposals/`、`validation/` と `runtime/` から呼び出します。画面イベントは `../integration/` を通して `../ui/` に渡します。

AIに書き込みツールは公開しません。変更案は検証してから画面のプレビューへ渡し、利用者が適用を選んだ場合だけ既存編集APIを呼びます。
