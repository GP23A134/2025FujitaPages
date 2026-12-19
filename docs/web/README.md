# Web画面

`index.html`（入力）、`browse.html`（閲覧）、`edit.html`（編集）が使うブラウザー用のファイルを置いています。画面の処理は[JavaScript README](js/)、スタイルは[CSS README](css/)、ブラウザー用データは[Web用データREADME](data/)を参照してください。

## フォルダーとファイル

| パス | 内容 |
|---|---|
| `css/` | 共通、ツリー、編集パネル、閲覧画面のスタイル |
| `js/` | 共有処理、閲覧画面、編集画面、AIチャット |
| `data/generated/` | Javaの`WebDataBuild`が生成するクラス・インスタンスデータ |
| `data/config/` | ブラウザーから読み込むAIモデル設定とシステムプロンプト。秘密情報は置かない |
| `favicon.svg` | 各画面のアイコン |

## 読み込みデータとAI設定

入力画面は一覧モードとアップロードモードを切り替えます。プログラム内データは`data/generated/`のJavaScriptを閲覧・編集画面で直接読み込み、追加データは変換後にIndexedDBへ保存します。統合データを更新した後は`WebDataBuild`を実行して表示データを再生成します。手順は[JavaツールREADME](../java/)を参照してください。

`data/config/`の内容はブラウザーに配信されます。APIキーなどの秘密情報は置かず、APIキーは編集画面で利用者が入力してください。編集とAI機能については、[編集画面README](js/editor/)、[AIチャット構成README](js/editor/chat/)、[新AI処理README](js/editor/chat/assistant/)を参照してください。
