# AIクラス編集チャット再設計

要件のレビュー項目は[要件定義ドラフト](REQUIREMENTS.md)を参照。

## 目的

クラス編集チャット全体を、最初の依頼から相談・作業判断、対象と参照範囲の解決、データ取得、提案作成、プレビュー、適用、保存・再開まで一続きで再設計する。相談・方針検討・変更案作成・適用を同じ会話で扱い、同じ説明や確認を繰り返さずに中断・再開できるようにする。Side chatは必要性を検討し、初期版の必須機能にはしない。

設計上の中心は、利用者向け会話履歴とAI向け作業履歴を別モデルとして持ち、会話・作業・メッセージIDで関連付けること。送信ごとに利用者へ相談／変更のモード選択を要求せず、会話の流れと明確な依頼意図から処理を決め、必要な場合だけ方針や範囲の確認を行う。

## 基本原則

1. 依頼文はまず会話として受け取る。意図が曖昧な場合は、変更処理へ進まず相談として応答する。
2. 依頼が明確で許可範囲内なら、計画への個別承認を挟まず変更案の作成へ進める。
3. 相談中も、許可された対象範囲に限った読み取りはできる。編集操作・提案の自動適用は行わない。
4. 追加データの要求には、対象・目的・必要理由を添える。すでに許可された範囲で答えられるなら追加要求しない。
5. 過去の会話は意図・合意・進捗の根拠として使う。クラス名、親子関係、件数などの事実は再開時に現在のデータから読み直す。
6. AIが作った変更案と実データを分離する。既存の提案プレビュー画面を変更内容の確認・選択の中心として維持し、実データの変更はそのプレビューと明示的な適用操作を経る。
7. Side chatは将来の検討機能とする。採用する場合は親会話から分岐した相談とし、親側の実行状態を暗黙に変更しない。
8. 初回応答や作業方針は依頼と会話状態からAIが組み立てる。方針が変わったときは変更点と新しい方針を示し、固定文や同じ説明の反復を避ける。

## Codexから取り入れる設計要素

Codexの内部仕様やコード編集方法をそのまま再現するのではなく、クラス編集チャットに合うエージェントの考え方を取り入れる。

- **複数段階の作業ループ**: 依頼を理解し、必要な情報を読み、処理し、結果を検証し、次の判断へ進む。単発のプロンプトと返答だけで完結させず、作業状態と進捗を会話に結び付ける。
- **自然文から操作を解釈**: 利用者に相談／変更や移動／改名／追加／削除のモード選択を毎回求めない。AIは依頼の目的と要求操作を読み取り、複数操作が必要なら分解する。
- **狭く定義したアプリ機能を使う**: AIには現在データの読み取りや変更案作成など、用途と対象を限定した機能を渡す。クラスデータの直接更新権限は渡さず、提案をアプリ側の検証経路へ返す。
- **アプリが業務上の境界を保持**: 対象範囲、参照スイッチ、操作対応状況、データ版、保存形式、適用可否はアプリケーションが検証する。AIの判断結果は依頼の解釈であり、権限付与や適用許可ではない。
- **進捗と結果を見える形にする**: 調査中・提案作成中・確認待ち・完了など、利用者が次の状態を理解できる情報を示す。内部ログやツール呼び出しをそのまま会話履歴へ流さない。
- **提案をレビューしてから適用**: Codexのファイル編集とは異なり、この機能では既存プレビューを採用境界として維持する。操作別の変更前後を確認し、利用者の明示操作後にのみ実データへ反映する。

操作分類と作業ループは同じ判断にまとめられる場合にまとめ、振り分け専用の余分なAI往復を作らない。相談は回答まで、明確な変更依頼は初期計画までを最初のAI応答で扱う。読み取りや提案生成が必要な場合だけ後続の段階へ進む。操作の許可・対象範囲の拡張・実データへの適用は、モデル応答から独立したアプリ側の検証と利用者操作で制御する。

## 再設計の対象範囲

この設計は一つの画面や機能の部分改修に限定しない。依頼の受付と意図判断、会話／作業の状態遷移、質問・確認の出し方、作業対象と参照範囲、データ取得、方針・提案生成、提案プレビューと適用、会話保存・復元、既存プログラムの責務分割と移行を一体として扱う。

現行の提案プレビューは利用者が重視する既存資産として、機能と役割を再設計の基準にする。現在の操作をそのまま固定するわけでも、置き換えを前提にするわけでもない。全体の会話フローと変更判断に合うかを確認し、必要な改善だけを設計する。プレビュー後に利用者が明示的に適用する境界は維持する。

## 現状評価と再設計の優先順位

現行実装には、計画・取得・実行を分けるモジュールや、変更前後の階層・個別操作選択・競合案選択を含む提案プレビューがすでにある。再設計はこれらを一律に置き換えず、会話の流れに組み込み直す。

主要な再設計課題は、機能の不足というより、全体をつなぐ制御と状態の分散にある。

1. **依頼から提案までの制御**: `assistant/entry.js` から `assistant/application/workflow.js` へ進む現行経路を、相談・明確な変更依頼・曖昧さ・範囲変更で整理する。明確で許可範囲内の依頼に計画承認を一律に要求せず、必要な確認だけを行う。
2. **範囲と作業状態**: 変更対象、読み取り文脈、編集可能対象を区別し、上位・中間クラスの参照ON/OFF、送信時の設定スナップショット、選択変更時の継続規則を作業モデルに一貫して記録する。
3. **履歴間の連携と復元**: `assistant/conversations/history-service.js` のAI作業履歴と `persistence/user-history/conversation-store.js` の利用者向け会話履歴を別モデルとして保つ。共通IDで関連付け、どちらかが欠けた場合も検出できるようにし、会話文面だけ・作業状態だけが不整合に残る現在の問題を解消する。
4. **ワークフローの責務分割**: 現在の `assistant/application/workflow.js` は計画、許可、取得、実行、チェックポイント、提案適用までを統括する。会話ルーティング、作業状態機械、データ範囲、実行ステージを明確な境界へ分ける。
5. **画面・既存機能との接続**: `entry.js`、UI、統合ブリッジの役割を整理し、既存プレビューの個別選択・部分適用等を新しい作業モデルにつなぐ。プレビューを維持しつつ、移動とクラス追加・再編それぞれで判断に必要な情報が見えるかを評価する。
6. **フォルダ構成と不要コード**: `web/js/editor/chat/` 全体を責務境界に合わせて再配置する。移動前に依存関係と実行時の入口を追い、同じ責務の重複、未使用コード、互換目的で残るコードを分類する。現行プレビューのような稼働中の機能は、置き換え・移行が確認できるまで保持する。

実装順は、まず会話と作業の状態・範囲契約を決め、次に統合保存とターン分類を進め、その契約に沿ってワークフローを分割する。プレビューは初期段階から評価対象に含めるが、現在の有効な操作を失わないよう、新しい作業経路との接続を確認しながら移行する。

## 会話と作業のモデル

```text
Conversation / Thread
  ├─ Messages (user and assistant messages; one send/response exchange is a turn)
  ├─ Work items (persistent objectives spanning multiple turns)
  │    ├─ Policy / Plan
  │    ├─ Scope requests and decisions
  │    ├─ Checkpoints
  │    └─ Proposals and application outcomes
  └─ Optional Side conversation (future consideration)
       ├─ parentConversationId
       ├─ anchorMessageId / workItemId
       └─ Messages and optional adopted summary
```

### Conversation

- Stable `id`, title, title source (`generated` or `custom`), created/updated timestamps, lifecycle state.
- Messages in chronological order, ongoing or completed work items, and optional side conversations.
- Selected scope roots and last known data version as references, not as authoritative class facts.
- User-facing persistence choice and archive state.

### Message and turn

- Each user send and assistant response is a message with a stable ID, timestamp, role, text, and optional relation to a work item or side conversation. A turn is one user send and its assistant response, including any internal work and pending interaction between them.
- A message is not automatically a new work item. It may be a question, an answer to a pending confirmation, a correction to the active work, or a genuinely new objective.
- Store the routing decision and its reason as metadata for recovery and audit, but do not require the user to select a mode for every message.
- Discussion-only replies can use bounded read-only evidence; they cannot create editable proposals or change class data.

### Work item

- A work item represents one user objective, such as reorganizing a selected hierarchy according to an agreed policy. It can span multiple messages and pauses.
- Store `id`, originating message IDs, linked follow-up messages, current policy/plan, selected scope, data version, status, checkpoints, proposals, and application outcomes.
- Statuses: `proposed`, `planning`, `awaiting_user`, `running`, `proposal_review`, `completed`, `interrupted`, `failed`, `stale`, `cancelled`.
- Questions, answers, and steering messages attach to the active work item when they relate to it. A completed work item remains part of the conversation, but a new objective starts a new work item.
- A clear request within authorized scope can start retrieval and proposal generation without a separate accepted plan. Await user input only for unresolved material ambiguity or a scope expansion. Applying an edit remains a separate preview-and-confirm action.

### Side conversation (検討機能)

Side chatは初期版の必須機能ではない。まず単一会話内で質問を適切な作業項目へ関連付けられるようにし、それで足りない場面があるかを確認する。必要性が確認された場合のみ以下の候補仕様を採用する。

- Has its own message sequence, stable ID, parent conversation ID, and an anchor to the message or work item that prompted it.
- Starts with a bounded context snapshot: relevant messages, accepted policy, and the referenced selected scope. It does not receive unrelated history or raw full-dataset copies.
- Is discussion-only by default. It can inspect only the parent conversation's authorized read scope; it cannot request a new scope itself, mutate the parent turn, or apply edits. If more data is needed, it returns the reason and target to the parent conversation for approval there.
- Returning to the parent is explicit: the user may insert/adopt a concise answer or decision as a new parent message. The branch remains available as history.
- If a side discussion grows into a distinct change task, the user can promote it to a new main conversation while carrying its accepted summary and scope references.

## 利用者から見た会話の流れ

```mermaid
flowchart TD
    A[現在の会話を開く／＋で新しい相談を始める] --> B[自然文で相談・質問・依頼を送る]
    B --> C[AIが内容に応じた文章で応答する]
    C --> D{次に何をするか}
    D -->|質問・相談を続ける| B
    D -->|不足点を聞かれる| E[必要な点だけ答える]
    E --> B
    D -->|変更案を見る| F[既存プレビューで変更前後を確認する]
    F --> G{プレビューでどうするか}
    G -->|質問・修正を依頼| H[AIが回答・変更案を更新]
    H --> F
    G -->|一部を除外・今回は見送る| B
    G -->|選んだ変更を適用| I[適用結果を確認する]
    I --> B
```

この図では、相談・変更のモード選択やクラス範囲の割り当てを利用者に求めない。＋は話題を分けたいときに使う任意の操作とする。作業項目・参照範囲・データ取得などの内部処理は、次の図で扱う。

## AI内部の処理フロー

```mermaid
flowchart TD
    A[新しい発言を受け取る] --> B[発言とAI向け作業状態を確認する<br/>利用者向け履歴全文は自動投入しない]
    B --> C{発言の意図}
    C -->|質問・相談| D{クラスの現在情報が必要か}
    D -->|不要| E[関連する会話文脈で回答する]
    D -->|必要| F[許可された対象・参照範囲から取得する]
    F --> E
    E --> Z[作業状態を保ち、会話へ返す]
    C -->|変更依頼・作業の続き| G[新しい目的か進行中作業の続きか判断する]
    G --> H[対象を解決し、参照スイッチを適用する]
    H --> I{結果を左右する不明点があるか}
    I -->|ある| J[不足している点だけ質問する]
    J --> A
    I -->|ない| K{参照OFFとの衝突があるか}
    K -->|ある| L[制約を説明する]
    L -->|狭い範囲で続ける| M[理解した目的・方針を文章で示す]
    L -->|設定変更後に再依頼| A
    K -->|ない| N{編集対象の拡張が必要か}
    N -->|必要| O[追加対象・操作を示し承認を得る]
    O -->|承認| M
    O -->|不承認| P[元の範囲で続けるか保留する]
    P --> Z
    N -->|不要| M
    M --> Q[必要な許可済みデータだけ取得する]
    Q --> R{追加のデータ許可が必要か}
    R -->|必要| S[対象と理由を示して許可を求める]
    S -->|許可| Q
    S -->|不許可| P
    R -->|不要| T[回答または変更案を作成・検証する]
    T --> U{変更案があるか}
    U -->|ない| Z
    U -->|ある| V[既存プレビューに変更案を渡す]
    V --> W{利用者の判断}
    W -->|質問・修正・一部除外| X[回答または変更案を更新する]
    X --> V
    W -->|見送り| Z
    W -->|選んだ変更を適用| Y[データ版を再確認し、選択分を適用する]
    Y --> Z
```

### フローで使う範囲の区別

- **変更対象**: 利用者が評価・変更を求めたクラス。新しい依頼では、依頼文の明示対象を優先し、指定がなければ現在の画面選択を使う。進行中作業では合意済み範囲を維持し、選択変更だけでは対象を変えない。
- **参照範囲**: 上位・中間クラスなど、関係を理解するために読み取るクラス。参照ON/OFFに従い、ONでも依頼に必要な階層上の関連クラスだけを読む。参照OFFは依頼文だけでは上書きしない。
- **編集可能範囲**: 提案が変更できるクラスと操作。参照できることは編集できることを意味しない。対象を広げるには、依頼での明示、追加対象・操作を示した更新案、利用者の承認が必要。

上位・中間クラスの参照設定は送信時点で作業に記録する。作業中にスイッチが変わっても進行中の作業には即時反映せず、変更後の設定を使う依頼には更新後の範囲を示して承認を得る。参照OFFのクラスが必要な場合は制約を説明し、現状の範囲で続けるか、設定変更後に再依頼するかを案内する。

既存プレビューは変更案を確認・選択する中心として維持する。移動では移動元・移動先・対象を、クラス追加・再編では作成後の名前・役割・階層を確認できるようにする。対象が多い場合は件数と要約、展開可能な全件を示す。利用者が変更を適用する前に修正・除外でき、実データへの反映は選択後の明示操作に限る。

初期仕様では、実行中に届いた追加発言を保存してキューへ入れ、現在の処理へ自動割り込みさせない。会話内の同時実行作業は一つとし、処理完了または安全に停止できる判断待ちの後にキューを到着順で扱う。意図に応じた即時回答・方向修正は将来課題とする。

## Save and resume contract

### Separate histories and controlled handoff

Keep the user-facing history and AI-facing history as separate data models with separate responsibilities. The user-facing history is a readable timeline of messages and meaningful decisions/results. The AI-facing history is compact structured working state for consistent continuation and safe resumption; it is not a second transcript.

Every new user message is passed to the AI for that turn. Do not automatically replay the entire user-facing transcript as AI context. Build continuation context from the AI-facing work state, concise accepted summaries, and only explicitly linked messages needed to understand the current task. The AI-facing record may keep message IDs for traceability without copying every display message. Never use prior conversation as current class facts; re-read those from current data.

The user-facing history should retain user/assistant messages and meaningful user-visible events: accepted policy changes, target/reference-scope decisions, questions and answers, proposal/preview status, and applied outcomes. Present these as readable conversation items or compact status entries rather than raw internal logs. The past-consultation list and its browsing UX are deferred; if adopted later, the candidate behavior is to retain a non-empty conversation when the user starts a new consultation, without an extra save prompt.

The AI-facing history should retain only the structured state needed to continue safely: active objective, current policy, requested/read/edit scopes, reference-switch snapshot, permission decisions, pending questions, checkpoints, proposal state, and observed data version, plus bounded summaries or linked message IDs where useful.

Link the two models using stable conversation, work, turn, and message IDs. Define versioning, synchronization, missing-record recovery, and what the user sees if one history is unavailable. The models may share a physical database, but must not collapse into the same content contract.

The active conversation draft and past-consultation list are separate UX decisions. Past-consultation auto-save/finalization and browsing are deferred. If adopted later, save the current conversation draft automatically and finalize a non-empty draft into the past-consultations list when a new consultation starts; do not create an empty entry. Save AI-facing work state separately for safe resume and link it by IDs.

Do not persist API keys. Do not use a saved class snapshot as current truth. Save only bounded scope IDs, operation/checkpoint metadata, and the observed data version; re-read current class data on resume. If the data version changed, mark the work stale and return to revalidation/replanning rather than blindly continuing.

### Persistence levels

- Auto-save AI-facing work state at meaningful transitions so an interrupted active task can resume. Defer automatic user-facing draft history and the past-consultations list until that feature is adopted; if adopted, use the draft-to-history behavior above.
- Keep archive and delete as distinct user actions. Archive hides a conversation; delete removes its conversation and attached branches.
- Cross-tab synchronization is optional. If enabled, use record versioning/conflict handling; do not silently overwrite a newer turn from another tab.
- Cross-device sync is out of scope until the app has an authenticated backend. Browser-local storage must be described as local to this browser/profile.
- Use a versioned repository/adapter for persistence. IndexedDB is a candidate durable store for structured conversation and checkpoint data; confirm the technology and quota behavior as listed in [要件定義ドラフト](REQUIREMENTS.md#8-要見直し事項) before implementation.

### Restore behavior

1. Restore the conversation, messages, branches, active/completed work items, and latest task status.
2. For a completed or paused discussion, continue the conversation with bounded context.
3. For a pending question or approval, reopen that exact decision and attach its answer to the same work item.
4. For an interrupted change task, verify scope IDs and current data version, then resume its checkpoint if compatible.
5. For stale data, show why continuation is unsafe and re-read/replan. Keep the old proposal visible as history but disable applying it.
6. For a proposal awaiting review, restore the proposal and preview state; applying still checks the current data version and operation validity.

## プログラム構成と再編方針

### 目指す構成

現行は assistant/entry.js、assistant/application/workflow.js、ui/chat-host.js に接続と制御が集中しています。段階的に責務を切り出し、最終的には次の境界に整理します。

```text
chat/
  app/
    bootstrap.js                 # UI・ユースケース・保存・外部接続を組み立てる入口
    use-cases/
      handle-message.js          # ルーティング結果から相談・作業処理を呼び分ける
  conversation/
    routing.js                   # 質問、作業継続、新しい作業の振り分け
    context-builder.js           # 合意・進捗と必要なメッセージからAI文脈を作る
    work-linking.js              # 発言と作業項目を関連付ける
  work/
    work-coordinator.js          # 変更作業の進行と再開
    work-state.js                # 作業状態の遷移
    planning/                    # 計画入力、スキーマ、サービス
    retrieval/                   # 読み取り、範囲確認、取得根拠
    execution/                   # AI実行、ツール、権限、予算
    proposals/                   # 変更案の生成契約とジョブ
    validation/                  # 応答と適用前の検証
  prompts/
    planning/                    # 計画用システム指示・テンプレート
    execution/                   # 実行用システム指示・テンプレート
  domain/
    scope/                       # 対象・参照・編集範囲の純粋なルール
    proposals/                   # 提案の合成、不変条件、ID再調整
  persistence/
    user-history/                # 利用者が読む会話と表示イベント
    ai-state/                    # AIの作業状態、チェックポイント、再開情報
    migrations/                  # 既存保存データのバージョン移行
  adapters/
    ai/                          # AI API接続とIDマスキング
    editor/                      # エディタの読み書きとID変換
    storage/                     # localStorage・IndexedDBなどの保存実装
  settings/
    api/                         # APIプロバイダー・モデル等の設定契約（秘密鍵を除く）
  ui/
    conversation/                # 会話表示とタイトル
    assistant/                   # 質問、確認、設定、進捗
    proposals/                   # 既存の提案プレビューと適用操作
  integration/
    chat-ui-bridge.js            # 移行期間だけ使う旧host互換ブリッジ
  settings/
    api/                         # APIプロバイダー・モデル等の設定契約
```

### 配置と依存のルール

- app/bootstrap.js が唯一の組み立て役です。app/use-cases/handle-message.js が会話ルーターの判定を受け、質問への応答・既存作業の継続・新しい作業の開始を呼び分けます。各機能はbootstrapを参照せず、必要な依存を引数で受け取ります。
- conversation/routing.js は既存のPlanResponseを拡張したTurnPlanを一度のAI判断で作ります。会話上の扱いは turnDisposition（respond、answer_pending、continue_work、start_work）で表し、既存の status=needs_clarification が必要な確認を表します。作業IDの作成や作業状態の変更は行わず、app/use-cases/handle-message.js が判定結果を解釈してwork-coordinatorへ渡します。
- TurnPlanは既存フィールドを再利用します。taskTypeはread_only/change/mixed、dataNeedsとscopeNeedsは必要情報・範囲、changeOperationsは依頼された操作、questionsとunsupportedPartsは確認点・未対応部分を表します。新しい振り分け専用AI呼び出しや、同じ意味の操作リストを重複して作りません。
- changeOperationsは依頼の解釈結果であり、実行可能操作の一覧ではありません。操作種別は既存契約のmove_target_class等を使い、一つの依頼に複数種別を含められます。再編という依頼は目的として扱い、必要な移動・追加・改名・削除へ分解します。利用者に毎回操作種別を選ばせません。work ID、保留中の確認ID、実効許可操作はAI出力に作らせず、アプリが会話状態・設定・範囲・対応能力から決定します。
- 依頼された操作と、計画・検証後に実行可能と判断された操作を区別します。アプリケーションが対応状況、対象範囲、参照スイッチ、データ状態と照合し、実効許可操作を決めてから実行します。未対応部分はunsupportedPartsとして理由を示し、安全に実行できる部分と切り分けます。
- 追加では作成するクラスの名前・役割・配置先を変更案と既存プレビューに示します。削除では削除対象と配下への影響を明らかにし、プレビューで確認できるようにします。移動・改名も実際の対象と変更前後をプレビューに示し、どの操作も明示的な適用前には実データを変更しません。
- work/ は開始後の変更作業の状態と手順を持ちます。work-coordinator は作業IDを受け取り段階をつなぎますが、相談か新規作業かの分類はしません。
- prompts/ はAIに渡す指示文の唯一の置き場です。計画・実行など用途別に分け、画面コードやworkflow内へ長いプロンプト本文を埋め込みません。プロンプト組み立て関数も原則ここに置きます。
- domain/ は副作用のない範囲・提案ルールです。AI API、DOM、ブラウザー保存、エディタのグローバル状態に依存しません。
- persistence/ は保存対象ごとのrepository契約、データ形式の検証・変換、migrationを持ちます。user-history/ と ai-state/ は別のデータ契約とします。物理的に同じDBを使っても、利用者向け会話とAI向け作業状態を一つの履歴モデルにまとめません。persistenceはlocalStorageやIndexedDBを直接呼びません。
- adapters/storage/ がrepository契約をlocalStorageやIndexedDBで実装します。保存先の技術を選ぶ責任はadapterに置き、業務上の保存範囲・復元条件はpersistence側に置きます。AI通信とエディタ読み書きのadapterも同じ層で分けます。
- settings/api/ はAPIプロバイダー、モデル選択、接続に必要な非秘密設定をまとめます。APIキーは画面からリクエストごとにメモリへ渡し、設定リポジトリや会話・作業保存へ含めません。API通信の実装自体はadapters/ai/に置きます。
- ui/ は表示と利用者操作を担当します。既存の提案プレビューを維持し、変更案の選択・部分適用・明示的な適用操作を保ちます。UI自身が作業の振り分けやクラスデータの直接更新を決めません。
- integration/ は旧hostとの互換変換だけを担う一時領域です。安定したイベント契約はapp/use-casesの入出力として定義し、全呼び出し元を新契約へ移した時点でintegration/を削除します。一般的なadapterや新規機能をここへ追加しません。
- API設定は他のチャット設定から分離する要件に基づき、settings/api/へ置きます。APIキーは保存しません。API以外の設定は複数機能で共有する場合だけ独立したsettings/へ集約し、設定画面はui/assistant/に置きます。共有がなければ設定定義を所有する機能の近くに置き、既定値の所有元は一つにします。
- 目標ツリーは境界を示すもので、空のフォルダを先に作る指示ではありません。実ファイルが配置される時点で必要なフォルダだけ作り、単一の小さなモジュールを細分化しすぎないようにします。
- 当面、相談専用のトップレベルフォルダは作りません。相談は会話ルーティングの一種として扱い、読み取りが必要なら明示した読み取り専用ルールで取得します。

依存方向は、UIからアプリケーションの操作を呼び、アプリケーションが会話・作業・保存・アダプターを組み合わせる形です。domainは独立させ、persistenceは意図判断をせず、adapterはUIを参照しません。

### 現在の配置からの移行

| 現在 | 移行先・扱い |
| --- | --- |
| assistant/entry.js | app/bootstrap.js と app/use-cases/handle-message.js、conversation/routing.js へ分解。現在のファイルをそのまま移動しない。 |
| assistant/application/workflow.js | work/work-coordinator.js と段階別モジュールへ分解。 |
| assistant/application/conversation-state.js | conversation/ の会話状態へ移す。 |
| assistant/application/task-state.js、task-controller.js、job-loop.js | work/ の作業状態・再開制御へ整理する。 |
| assistant/conversations/conversation-memory.js | 文脈生成を conversation/context-builder.js、作業状態操作を work/ へ分ける。 |
| assistant/conversations/history-service.js | persistence/ai-state/のrepository契約とadapters/storage/の保存実装に分け、AI向け作業状態だけを扱う。 |
| persistence/user-history/conversation-store.js | 利用者向け会話の保存契約へ整理する。現在は保存と旧形式の正規化が同居している。 |
| assistant/planning/、retrieval/、runtime/、proposals/、validation/ | work/ 配下の段階別モジュールへ移す。runtime/ は work/execution/ に整理する。 |
| assistant/prompts/* | 移動済み。prompts/planning/ と prompts/execution/ を専用置き場とする。 |
| assistant/adapters/* | adapters/ai/ と adapters/editor/ に分ける。 |
| domain/proposals/* | 純粋な提案ルールとして維持する。 |
| ui/chat-host.js | 画面部品と組み立て処理に分解する。巨大なホストを別名で移すだけにしない。 |

### 移行順

1. 会話、作業、範囲、提案、二種類の履歴のデータ契約とIDの結び付けを決める。
2. entry.js から発言の振り分けと文脈生成を切り出し、入口を依存関係の組み立てに縮める。
3. workflow.js を状態遷移、取得、実行、提案、検証へ順に分割し、薄いcoordinatorにする。
4. 利用者向け履歴とAI向け作業状態を別々の保存契約にし、旧データからの移行と再開条件を定義する。
5. chat-host.js を画面と接続処理へ分け、既存の提案プレビューと明示適用を保つ。
6. 契約が安定した段階でファイルを目標配置へ移し、import、HTMLの読み込み、キャッシュ用URL、保存データ移行を同じ変更で更新する。
7. UIとuse caseの安定した入出力契約へ全呼び出し元を移し、旧host用ブリッジと参照の消滅を確認してからintegration/を削除する。

各段階で既存の挙動を保てているか確認します。テストの追加・実行は別途依頼があった場合に行います。不要コードの削除は代替経路と保存データの互換を確認した後に限ります。

## 受け入れ条件

- 変更作業中の質問が、別の変更作業として誤って開始されない。
- 同じ会話で方針を相談・修正した後、明示的に変更案の作成へ進める。
- Side chatを採用する場合、親会話と関連付けられ、親作業を暗黙に変更・適用できない。
- 再読み込み後も最新の発言と作業状態を復元し、完了済み質問や段階を重複させない。
- 再開時にクラスデータの版を確認し、古い提案やチェックポイントを無効化する。
- 適用した変更を提案と利用者の明示操作に結び付けられる。
- 保存した会話にAPIキーやクラスデータ全体のスナップショットを含めない。
- 既存の保存会話と互換性のある作業チェックポイントを移行後も保持する。
