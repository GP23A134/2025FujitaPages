# Javaツール

`java/`には、SPARQLデータの取得、取得結果の統合、クラス分類の更新、Web表示データの生成に使うJavaソースとクエリを置いています。プロジェクト全体の概要は[ルートREADME](../)を参照してください。コンパイル結果はローカルの`bin/`に出力され、`.gitignore`でGit管理から除外されます。

## プログラム

| クラス | 役割 |
|---|---|
| `QueryRun` | SPARQLクエリを実行し、JSONを`data/query-results/`へ保存します。 |
| `DataIntegrate` | クエリ結果を統合し、`data/integrated/`と確認用TSVを生成します。 |
| `ClassDataUpdate` | `data/input/`にある日時付き分類更新JSONのうち最新の1件を検証・適用します。入力で削除を指定した上位・中間クラスも、親子関係を解消したうえで削除できます。更新前データと処理済み入力を履歴へ保存します。 |
| `DefinitionIntegrate` | 作業フォルダー直下のベースN-Quadsからクラス・プロパティの定義を集約し、`data/output/merged-definitions.nq`へ出力します。同じ定義トリプルは重複せず、出力では専用の名前付きグラフにまとめます。 |
| `ClassDataVersion` | 内部のSHA-256版情報を更新し、差分入力が最新データを基に作られたか検証します。 |
| `WebDataBuild` | 統合データから`web/data/generated/`のJavaScriptとJSONを生成します。 |

## クエリ

- `querys/`：インスタンス、ラベル、クラス関係の基本クエリ。
- `upper-class-querys/`：クラスから上位・中間クラスまでの階層クエリ。

`QueryRun`の引数で実行範囲を選びます。`base`は基本クエリ、`all`は基本クエリと階層クエリの両方です。引数を省略するとソース内の`MODE`設定を使います。全データを更新するときは`all`を指定してください。

`ClassDataUpdate`は入力を検証してから書き込みます。失敗時は統合データを変更せず入力を残し、成功時は実行前スナップショットと入力JSONを`data/input/history/`へ移します。差分JSONは現在版のハッシュが一致しない場合に適用されません。

## コンパイル

以下はプロジェクトのルート（`docs`フォルダー）から実行します。JDKと`lib/`の依存ライブラリが必要です。

```shell
javac -cp "lib/*" -d bin java/*.java
```

`bin/`はGit管理されないため、新しいチェックアウトでまだ存在しない場合は先に作成してください。

```powershell
New-Item -ItemType Directory -Force bin | Out-Null
javac -cp "lib/*" -d bin java/*.java
```

## 実行

Windowsではクラスパスの区切りにセミコロンを使います。

```powershell
java -cp "bin;lib/*" QueryRun all
java -cp "bin;lib/*" DataIntegrate
java -cp "bin;lib/*" WebDataBuild
java -cp "bin;lib/*" DefinitionIntegrate
```

`DefinitionIntegrate`は入力・出力パスを引数で指定できます。省略時は隣接する`KG統合`フォルダーのベースN-Quadsを読み、`data/output/merged-definitions.nq`へ出力します。`data/input/`には既存の分類更新用ファイルがあるため、ベースRDFは移動せず元の場所から読み込みます。

```powershell
java -cp "bin;lib/*" DefinitionIntegrate "../KG統合/REV-KG-DEV_kg-data_2026-08-13_13-18-16.nq" "data/output/merged-definitions.nq"
```

クラス分類の更新では、編集画面が出力した日時付きJSONまたはAI差分JSONを`data/input/`へ置いて次を実行します。複数ある場合は、ファイル名の日時が最も新しい1件だけを適用し、検証成功後に他の分類更新JSONを削除します。従来名の`class-update.json`も読み込み対象で、日時付き入力と同時にある場合はファイル更新日時で比較します。

```powershell
java -cp "bin;lib/*" ClassDataUpdate
java -cp "bin;lib/*" WebDataBuild
```

macOS/Linuxではクラスパスの区切りをコロンにします。

```shell
java -cp "bin:lib/*" QueryRun all
java -cp "bin:lib/*" DataIntegrate
java -cp "bin:lib/*" ClassDataUpdate
java -cp "bin:lib/*" WebDataBuild
```

JSON形式、差分更新ルール、履歴からの復元は[データ更新README](../data/input/)を参照してください。
