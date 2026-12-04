# OCIで配員CSVの欠員を自動検出する — Code-only FunctionsとTerraformで作る対応ボード

## はじめに

複数拠点から毎朝シフトCSVが届くと、配員担当者は必要人数と確定人数を照合し、どこから応援を手配するか決めます。
依頼をメールやチャットでやり取りしていると、担当者や手配結果を追う作業も増えます。

そこで、CSVの到着をきっかけに欠員を検出し、担当割当から完了までブラウザーで記録できるボードをOracle Cloud Infrastructure（OCI）上に作りました。
この記事では、取込処理をZIPで配備するCode-only Functions、公開入口と処理を分けるAPI Gateway、結果を保存するAutonomous Databaseをどうつないだかを紹介します。

[構成コード・アプリのソース・サンプルCSV（GitHub）](https://github.com/nomukyounomukyou-gh/qiita/tree/main/oci-csv-exception-board)

## アプリの画面と操作の流れ

以下は、実装した画面をローカルで起動し、公開用の架空データで操作したときのキャプチャです。

**1. CSVの取込結果と欠員の根拠を確認する**

「最近の取込」では、CSVの3行から2件の欠員が見つかったことを確認できます。
左の一覧から北拠点を選ぶと、右の詳細に「必要20名・確定12名・不足8名」と、その根拠になったCSVのファイル名が表示されます。

![配員ボードの全体画面。取込3行・例外2件と、北拠点の8名不足の判定根拠を表示](https://raw.githubusercontent.com/nomukyounomukyou-gh/qiita/858bd96ce406c0ad138807daacc66c1a0841c092/oci-csv-exception-board/images/staffing-board.png)

**2. 担当者を割り当て、対応の完了を記録する**

詳細画面で担当者を入力し、状態を「対応中」にして保存します。
応援の手配が済んだら、結果をメモに残して「完了」に更新します。
対応履歴で、誰が担当し、いつ状態が変わったかを確認できます。

![北拠点の案件詳細。担当者と完了時のメモ、未対応から対応中、対応中から完了への変更履歴を表示](https://raw.githubusercontent.com/nomukyounomukyou-gh/qiita/858bd96ce406c0ad138807daacc66c1a0841c092/oci-csv-exception-board/images/staffing-complete.png)

## CSVの到着から手配完了までの構成

```mermaid
flowchart LR
    CSV[拠点のシフトCSV] -->|アップロード| OS[Object Storage]
    OS -->|オブジェクト作成| EVT[OCI Events]
    EVT -->|起動| FN[OCI Functions]
    FN -.->|CSVを読む| OS
    FN -->|取込結果と例外を保存| DB[Autonomous Database]
    User[配員担当者] -->|HTTPS| GW[OCI API Gateway]
    GW -->|GET 画面・照会 / PATCH 案件更新| WEB[Container Instances: React と Express]
    WEB -->|照会・担当・完了を保存| DB
```

CSVの経路と、担当者が操作する経路は、Autonomous Database（以下ADB）でつながります。
Object Storage、Events、関数を組み合わせると、ファイルが届いた時だけ取込処理を実行できます。
ボードには不足人数と判定に使った内訳が表示されます。
担当者は数字を見て手配の優先順位を決め、対応の担当者と状態を共有できます。

| 要件 | 選んだ構成 |
| --- | --- |
| ファイル到着時に判定する | 非公開のObject StorageバケットからEventsでFunctionsを起動 |
| 取込処理の配備を小さく保つ | TypeScriptをJavaScriptに変換し、依存ライブラリと一緒にZIPで配備 |
| 画面と更新APIをHTTPSで提供する | API Gatewayを入口にし、送信元IPと転送ルートをOCI側で管理 |
| 手配の経緯を残す | プライベート・エンドポイントのADBに取込記録・例外・対応履歴を保存 |

### API Gatewayで公開入口と業務処理を分ける

API Gatewayは、ブラウザーや外部システムからリクエストを受け、URLとHTTPメソッドに応じて処理先へ転送するサービスです。
この構成では、画面やデータを読む `GET` と、案件を更新する `PATCH /api/cases/{id}` を同じHTTPSの入口で受け付けます。
ネットワーク・セキュリティ・グループ（NSG）でデモ端末の送信元IPv4を制限し、パブリックIPを持たないコンテナへ転送します。
Reactが一覧と詳細を表示し、Expressが照会・更新を実行します。

HTTPSはGatewayで終端し、この検証ではGatewayからコンテナまでをプライベートネットワーク内のHTTPで接続しました。
利用者ごとの認証・認可やリクエスト数制限は、今回の検証範囲外です。
本番向けに展開する場合は、利用者の識別、業務権限、バックエンド通信の暗号化を設計に含めます。
既定のTLS証明書は、検証などの非本番用途を想定しています。
[OCI API Gatewayの概要](https://docs.oracle.com/en-us/iaas/Content/APIGateway/Concepts/apigatewayoverview.htm) · [OCIのTLS証明書のガイダンス](https://docs.oracle.com/en-us/iaas/Content/APIGateway/Tasks/apigatewaycreatinggateway.htm)

### Code-only FunctionsはZIPで配備する

Code-only Functionsでは、対応するランタイムをOCIが管理します。
この実装では、取込関数のコードと依存ライブラリをZIPにまとめ、Node.js 24のマネージドランタイムで実行しました。
Webアプリ用のイメージはContainer Registryに登録しますが、CSVを判定する関数用のイメージは作りません。
ZIPの `function/` にハンドラーとビルド済みコードを配置し、依存ライブラリはルート直下の `node_modules/` にまとめます。
関数はリソース・プリンシパルを使ってObject Storageを読み取るため、個人のAPI署名鍵をZIPに入れる必要がありません。
[Node.js Code-only Functionsのパッケージ仕様](https://docs.oracle.com/en-us/iaas/Content/Functions/Tasks/functions-codeonly-nodejs.htm) · [FunctionsからOCIリソースにアクセスする方法](https://docs.oracle.com/en-us/iaas/Content/Functions/Tasks/functionsaccessingociresources.htm)

Terraformでは、たとえば関数の配備物を次のように渡します。
実際のリソース定義から `source_details` 部分を抜粋しています。

```hcl
source_details {
  source_type = "ARCHIVE"
  handler     = "index.js"
  archive_source_details {
    archive_source_type = "DIRECT_ARCHIVE"
    archive_file        = filebase64(var.function_archive_path)
  }
  runtime_config {
    runtime_config_type    = "FUNCTION_UPDATE"
    functions_runtime_name = "node24.ol9"
  }
}
```

### 同じイベントが届いても案件を二重登録しない

関数はCSVの文字コード、ヘッダー、人数の形式などを検証します。
配員CSVなら `必要人数 − 確定人数` が正の行だけを案件にします。
Object Storageの名前空間・バケット・オブジェクト名・ETagをまとめて取込キーを作り、ADBの一意制約で同じオブジェクトの同じETagに対する再登録を防ぎます。
同じ中身のCSVでも、別名でアップロードすれば別の取込として扱います。
取込記録と例外案件は同じトランザクションで保存します。
担当・状態を変更した時は、現在の案件情報と変更履歴を保存します。

## 手元で試す

以下は公開版の手順です。
個人の環境に依存するネットワーク範囲や接続情報は変数に置き換え、CSVの拠点名と日付には架空の値を使用しています。

### 1. CSV判定をローカルで試す

Node.js 24とnpmを使います。
以下のコマンド例はBash向けです。

```bash
git clone https://github.com/nomukyounomukyou-gh/qiita.git
cd qiita/oci-csv-exception-board
npm ci
npm test
```

`samples/staffing.csv` には次の3行が入っています。
`required` が必要人数、`assigned` が確定人数です。

```csv
branch,shift_date,shift,required,assigned
北拠点,2027-01-15,朝,20,12
東拠点,2027-01-15,朝,12,10
西拠点,2027-01-15,昼,10,10
```

### 2. OCIの基盤を用意する

Terraform 1.12以降、OCI CLI、Docker、ZIP作成コマンド、Python 3と仮想環境を用意します。
対象コンパートメントでネットワーク、ADB、Container Registry、Container Instances、Functions、Events、Logging、Load Balancer、API Gatewayを作成し、IAMポリシーを設定できる権限が必要です。
利用するリージョン、可用性ドメイン、サービスの利用枠を確認してください。
ADBなどのリソースには料金が発生します。

```bash
umask 077
mkdir -p .local
cp config.example.json .local/base.tfvars.json
terraform -chdir=terraform init
terraform -chdir=terraform validate
```

`.local/base.tfvars.json` に自身のリージョン、IAMリソースを操作するホーム・リージョン、可用性ドメイン、OCI API署名の設定、ADBのパスワードを入力します。
未使用のVCN範囲と、その中で互いに重ならない3つのサブネットを指定します。
`demo_cidr` には接続を許可する端末の送信元IPv4を `/32` で指定します。
認証値を入れた変数ファイルとTerraform stateは、アクセスを制限した場所に保管してください。
初回はイメージとZIPの入力を空にして基盤を作ります。

```bash
terraform -chdir=terraform plan -var-file=../.local/base.tfvars.json
terraform -chdir=terraform apply -var-file=../.local/base.tfvars.json
```

### 3. Webコンテナと取込関数を配備する

OCI CLIを同じテナンシに設定します。
以下の `REGISTRY_HOST` は利用するリージョンのContainer Registryのホスト名に置き換えます。
`docker login` にはOCI認証トークンを対話入力します。
[Container Registryへのプッシュ手順](https://docs.oracle.com/en-us/iaas/Content/Registry/Tasks/registrypushingimagesusingthedockercli.htm)

```bash
REGISTRY_HOST='<registry-host>'
NAMESPACE=$(terraform -chdir=terraform output -raw object_namespace)
REPOSITORY=$(terraform -chdir=terraform output -raw repository_name)
IMAGE="$REGISTRY_HOST/$NAMESPACE/$REPOSITORY:example"

docker login "$REGISTRY_HOST"
docker build --platform linux/amd64 -t "$IMAGE" .
docker push "$IMAGE"
npm run package:function
```

`web_image` に登録したイメージの参照（ダイジェスト付き推奨）、`function_archive_path` に生成した `functions/dist/function.zip` の絶対パスを指定します。
`enable_https_demo` を `true` にし、`enable_events` は `false` のまま `plan` と `apply` を実行します。
取込結果の保存先を先に用意するため、Eventsを有効にするのはDB初期化の後です。

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install oci cryptography
python scripts/bootstrap_via_function.py --config "$HOME/.oci/config"
```

スクリプトはこの構成で作ったプライベートADBを照合し、一時的な関数を使ってスキーマを初期化します。
完了メッセージで初期化と一時関数の削除を確認したら、`enable_events` を `true` にして再度 `plan` と `apply` を実行します。

### 4. CSVを投入し、ブラウザーで結果を確認する

```bash
REGION=$(terraform -chdir=terraform output -raw region)
BUCKET=$(terraform -chdir=terraform output -raw bucket_name)
NAMESPACE=$(terraform -chdir=terraform output -raw object_namespace)
OBJECT="incoming/staffing-$(date -u +%Y%m%dT%H%M%S)-$RANDOM.csv"
oci os object put --region "$REGION" --namespace-name "$NAMESPACE" \
  --bucket-name "$BUCKET" --name "$OBJECT" --file samples/staffing.csv
terraform -chdir=terraform output -raw app_url
```

読者自身の端末で、最後のコマンドが返したHTTPSのURLを開きます。
「最近の取込」で対象ファイルを探し、3行から欠員が2件検出されたことを確認します。
8名不足の案件で担当者を入力し、「対応中」で保存してから「完了」に更新します。
ブラウザーを再読み込みして、状態と変更履歴が表示されれば成功です。

検証専用に作成したリソースが不要になったら、投入したオブジェクトと登録したイメージを片付け、`terraform -chdir=terraform destroy -var-file=../.local/base.tfvars.json` の対象を確認して削除します。

## OCIで確認できた結果

2026年12月3日に検証用のOCI環境で確認した結果です。
公開版のCSVは拠点名・日付を差し替え、検出件数と人数差が同じになるようにしています。

| 確認項目 | 期待した結果 | 実機で確認した結果 |
| --- | --- | --- |
| 配員CSVの取込 | 3行のうち欠員がある2行を案件化 | 3行を取り込み、例外2件を検出 |
| 判定根拠 | 必要20名・確定12名で8名不足 | ブラウザーに不足8名と内訳を表示 |
| 担当割当と完了 | 再読み込みしても状態と履歴が残る | 完了状態と変更履歴2件を確認 |
| 同じオブジェクトの再処理 | 取込や案件の件数が増えない | 同じオブジェクトの再処理で二重登録なし |
| 建機の返却点検への応用 | 傷があり写真がない行を案件化 | 別形式のCSVから例外1件を検出 |

いずれも期待した結果と一致しました。
配員と建機点検で異なるのは、CSVの列と例外の判定ルールです。
取込の確認、担当割当、完了登録は同じ画面とデータ構造を使えました。
今回確認したのは少量データでの一連の操作です。
大量ファイルが集中した時の処理時間や、利用者ごとの操作権限は別途検証が必要です。
