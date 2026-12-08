# 回帰テスト

Node.js標準のテストランナーで実行します。

```powershell
node --test tests/*.test.cjs
```

階層検証ルール、タブ単位の作業領域キー分離、Web Locks非対応時の重複タブ対策、確認事項数の合算上限、プレビューで選ぶ競合候補と共通変更の合成を確認します。

確認質問の自動テストでは、最大4件の回答候補、候補選択、自由入力、質問ごとの回答必須を確認します。ブラウザーでの手動確認では、依頼全体の質問と提案個別の質問の両方について、候補選択・自由入力・未回答時の送信不可を確認します。回答は再計画・提案の再検討に反映され、変更の適用承認とは別であることも確認します。

`chat-next-plan-authorization.test.cjs` は、AIの計画から分離したアプリ側の実行境界契約を検証します。作業ID・対象ID・参照ID・許可操作と階層・データ指紋・版・予算の検査、許可外操作や範囲外要求、インスタンス情報取得要求の拒否を確認します。

`chat-next-work-execution-authorization.test.cjs` は、保存層が発行した作業IDと選択範囲から実行境界が作られること、移動とクラス追加の複合操作を通せること、ゲート拒否時に提案エンジンが呼ばれないことを確認します。

`chat-next-reorganization-proposal-staging.test.cjs` は、再編提案で結合プレビューを先に試すこと、結合できない場合の既存ステージングへのフォールバック、構造依存ゲートと移動案グルーピングの共通処理を確認します。

`chat-next-paged-reorganization-checkpoint.test.cjs` は、ページ結果から従来のチェックポイント形式が組み立てられ、保存用ページの複製で元データが変更されないことを確認します。

`chat-next-reorganization-structure-request.test.cjs` は、構造案リクエストの設定、入力縮小へのフォールバック、空の構造案に対する既存の再要求を確認します。

`chat-next-reorganization-page-runner.test.cjs` は、ページ単位処理が承認済み構造案・対象スナップショット・既存の進捗イベントを保って実行されることを確認します。

`chat-next-loop-runner.test.cjs` は、LoopRunner がプロファイルに登録されていない道具を実行せず、定義した上限を超える呼び出しを止めることを確認します。

`bench-chat-next-reorganization-memory.cjs` は、実AI通信なしで合成対象を使い、本番のチェックポイント組み立て・リポジトリー保存関数、ページ結果の結合・提案ステージング、応答DOM生成を計測します。提案ステージングでは `events.js` の `applyOperations` メソッドを読み込んで実行し、指紋計算・配列複製・同名検索も計時します。Node.js上の合成データによる計測であり、実ブラウザーのDOMレイアウトや実行環境のメモリ上限は再現しません。実行例: `node --expose-gc tests/bench-chat-next-reorganization-memory.cjs 1773`。

実ブラウザーの再編では、コンソールの `[AIチャット 再編性能計測]` に `ai_request`、`page_processing`、`page_checkpoint_save`、`post_batch_assembly`、`proposal_render_after_frame` の区間別計測を出します。記録対象は件数・時間・ヒープ値のみで、`performance.memory` 非対応時はヒープ値を `null` にします。描画値は2フレーム後のヒープであり、同期描画中の瞬間ピークではありません。
