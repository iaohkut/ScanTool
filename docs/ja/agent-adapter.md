[English](../../adapters/agent/README.md) | [한국어](../ko/agent-adapter.md) | [简体中文](../zh-Hans/agent-adapter.md) | [繁體中文](../zh-Hant/agent-adapter.md) | [日本語](agent-adapter.md) | [Español](../es/agent-adapter.md)

<a id="scantool-agent-adapter"></a>
# ScanTool エージェントアダプター



Claude Code と Codex はローカルの stdio MCP サーバー経由、Pi はネイティブの拡張インターフェース経由で接続します。3 つとも、同じ検証済みツールと認証付きの ScanTool HTTP API を使用します。コーディングエージェントから ScanTool を操作するアダプターであり、ScanTool 自身のプランナー・ワーカーの代わりや、コーディングエージェントのサブスクリプションをモデル API キーへ変換するものではありません。

<a id="setup"></a>
## 初期設定

必要なもの: Node.js 22 以上、実行中の ScanTool バックエンド、既存の管理者ログイン。アダプターはパスワードを初期化・変更しません。独立したアダプターの依存関係をインストールしてください:

```sh
cd adapters/agent
npm ci
export SCANTOOL_URL=http://127.0.0.1:8787
export SCANTOOL_PASSWORD='your-existing-admin-password'
```

パスワードは、バックエンドの既存の `admin` 管理者ユーザーへのログインに使用します。返される JWT はメモリーにのみ保持します。代わりに、既存のログイン JWT を `SCANTOOL_TOKEN` に指定することもでき、指定したトークンが優先します。期限切れ・無効なトークンはエラーになり、黙って置き換えません。認証情報は環境変数やシークレット管理に保存し、クライアントの設定にコミットしないでください。

読み取りは既定で有効です。タスクの作成と一時停止・再開を有効にするには、起動前に `SCANTOOL_ALLOW_WRITES=true` を明示してください。バックエンドに LLM が設定済みの場合、タスクの作成で即座に作業をスケジュールします。プロジェクトの[ローカル隔離環境での使用制限](../../README.ja.md#license-and-disclaimer)を守り、タスクの作成前に意図したスコープを確認してください。

<a id="claude-code"></a>
### Claude Code プラグイン

アダプターは Claude Code プラグインとしても使えます。同じ MCP サーバーを起動し、3 つのスキルを追加します: `/scantool:status`、`/scantool:findings [task-id] [severity]`、そして ScanTool に関する依頼で Claude が自動的に読み込み、安全ルールを含む `operate` です。このリポジトリのマーケットプレイスからインストールします:

```sh
claude plugin marketplace add iaohkut/ScanTool
claude plugin install scantool@scantool --config allow_writes=true
```

`claude plugin install` はプラグインの設定を尋ねません。`--config KEY=VALUE` で渡してください。`url`（既定 `http://127.0.0.1:8787`）、`allow_writes`（既定 `false`。タスク作成、記録、エンゲージメントには `true` が必要）、`language`（既定 `en`）があります。続いて Claude Code で `/plugin configure scantool@scantool` を実行して管理者パスワードを入力し（入力は伏せられ、Claude Code の資格情報ストアに保存されます）、セッションを再起動します。`--config password=…` も使えますが、パスワードがシェル履歴に残ります。パスワードがないと、認証が必要な呼び出しはすべてこのコマンドを示すメッセージで失敗し、`scantool_health` の `adapter` で状態を確認できます。プラグインをアンインストールすると設定も消えます。後から同じコマンドで変更できます。プラグインの各バージョンの初回起動時に、サーバーはロックされた依存関係を `npm ci` でプラグインのデータディレクトリにインストールするため、その起動には Node.js 22 以上と npm レジストリへの接続が必要です。インストールせずにチェックアウトを試すには、このディレクトリで `npm ci` を実行し、`claude --plugin-dir /absolute/path/scantool/adapters/agent` で起動します。

Claude Code 自身のモデル呼び出しには、Claude Code にサインインしているアカウント（Claude のサブスクリプションなど）が使われます。ScanTool の planner と worker は引き続き ScanTool に設定された LLM を使い、プラグインが Claude Code の資格情報をバックエンドに渡すことはありません。

#### エンゲージメント: Claude Code がテストを実行

書き込みを有効にすると、Claude Code 自身にテストさせ、ScanTool がそれを記録・検査することもできます:

1. 対象を確認したうえで、Claude が `start: false` と `allow_targets` でタスクを作成するか、許可ルールを持つ既存の一時停止中タスクを使います。`start: false` の場合、ScanTool 自身の planner と worker はタスクを実行しません。ScanTool で再開すると、タスクはそれらに引き渡されます。
2. `scantool_engage` は `.scantool/engagement.json`（git の対象外）を書き込み、現在のプロジェクトをタスクに関連付けます。実行中のタスクや、有効な許可ルールのないタスクは拒否します。
3. プロジェクトが関連付けられている間、`PreToolUse` フックがすべての Bash、PowerShell、WebFetch、MCP ツール呼び出しを `POST /api/tasks/{id}/tool-check` に送ります。バックエンドは組み込みの破壊的コマンドルールなどの決定的なインターセプトルールを適用し、見つかったホスト、IP、アドレス範囲、URL を 1 つずつ、グローバルなブロックルールとタスクの許可・ブロックルールで検査します。許可されない対象が 1 つでもあるか、タスクに有効な許可ルールがない場合は呼び出しを拒否し、識別できる対象なしでネットワークプログラムが実行される場合は Claude Code がユーザーに確認します。検査できない場合、呼び出しはブロックされます。マーカーの編集は拒否されるため、`scantool_disengage` を使ってください。
4. Claude は `scantool_record_assets` で資産を、`scantool_record_finding` で確認済みの検出事項を記録します。ScanTool では worker `claude-code` として表示されます。

対象の抽出はベストエフォートです。変数、エンコードされたホスト、ファイルから対象を読み込むプログラムは対象を隠せます。ガードは許可された検証環境のための安全策であり、ネットワーク境界ではありません。境界が必要な場合は、Claude Code のサンドボックスのネットワーク許可リストや送信制御を使ってください。マーカーのないプロジェクトは影響を受けず、そこではフックはネットワーク呼び出しを行いません。それでも、一致したツール呼び出しごとに短時間の Node.js プロセスが起動します。ガードはプラグイン設定からパスワードを読み取ります。Claude Code がそれをフックに渡さない場合は、Claude Code を起動する環境に `SCANTOOL_PASSWORD` または `SCANTOOL_TOKEN` を設定してください。ログイントークンはプラグインのデータディレクトリの `guard-session.json` に保存され、OS が対応していれば現在のユーザーだけが読み取れます。`scantool_record_assets` は ScanTool の worker と同じ資産ゲートを通るため、タスクのルール外の資産は理由とともに拒否されます。

#### サブエージェントと engage コマンド

`/scantool:engage [task-id | targets]` はエンゲージメント全体を実行します。対象をユーザーと確認し、タスクを作成または確認し、プロジェクトを関連付けたうえで、攻撃対象領域の把握をプラグインの `recon` サブエージェントに、承認された各テスト仮説を `tester` サブエージェントに 1 つずつ任せ、記録した内容をまとめます。`recon` は何もエクスプロイトせずに資産を発見して記録し、`tester` は 1 つの仮説だけを扱い、再現可能な証拠で問題を実際に引き起こした場合にのみ検出事項を記録します。どちらもセッションのツールを引き継ぐため、ガードも同様に適用されます。`scantool_list_skills` と `scantool_read_skill` により、Claude は `api-recon` などの ScanTool スキルライブラリを読めます。ScanTool で追加したスキルも含まれます。

`/scantool:report [task-id] [output-file]` は ScanTool に記録された内容からレポートを作成します。概要、範囲と方法、証拠付きの検出事項（機密情報は伏せ字）、確認できなかった仮説と制約、カバレッジで構成されます。ScanTool 自身の Markdown レポート（`scantool_get_report`）を土台にし、独自に検出事項を追加することはなく、ファイルを指定しなければプロジェクトに `scantool-report-task-<id>.md` として保存します。

### Claude Code

このチェックアウトへの絶対パスを使ってください。Claude Code がアダプターを起動し、その環境変数を引き継ぎます:

```sh
claude mcp add --transport stdio scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```

`claude mcp list` で確認し、Claude Code の `/mcp` でツールを確認してください。[Claude Code MCP ドキュメント](https://code.claude.com/docs/en/mcp)。

<a id="codex"></a>
### Codex

```sh
codex mcp add scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```

`codex mcp list` と `/mcp` で確認してください。プロジェクト・ユーザー設定で環境変数を明示的に渡す場合:

```toml
[mcp_servers.scantool]
command = "node"
args = ["/absolute/path/scantool/adapters/agent/src/mcp.js"]
env_vars = ["SCANTOOL_URL", "SCANTOOL_TOKEN", "SCANTOOL_PASSWORD", "SCANTOOL_LANGUAGE", "SCANTOOL_ALLOW_WRITES"]
```

設定した認証情報の変数を使い、未使用の項目は省略してください。[OpenAI 公式 MCP ドキュメント](https://developers.openai.com/codex/mcp)。

<a id="pi"></a>
### Pi

```sh
pi -e /absolute/path/scantool/adapters/agent/pi-extension.js
```

拡張はネイティブの Pi ツールを登録し、同じ環境変数を使います。Pi の MCP プラグインは不要です。Pi のパッケージ名前空間をインポートせず、パッケージ名が変わっても公開の `registerTool` インターフェースに従います。アダプターパッケージは、Pi のパッケージローダー用の `pi.extensions` も宣言しています。[Pi の拡張](https://github.com/earendil-works/pi/tree/main/packages/coding-agent)。

<a id="tools"></a>
## ツール

| ツール | 目的 |
| --- | --- |
| `scantool_health` | バックエンドの利用可能性と LLM の準備状態。ログイン不要 |
| `scantool_list_tasks` | タスクの状態、件数、ページ送り |
| `scantool_get_task` | タスク 1 件の保存済みの状態と設定 |
| `scantool_get_coverage` | タスクの資産カバレッジ |
| `scantool_list_findings` | タスク、深刻度、状態、テキストで絞り込んだ検出事項のページ取得 |
| `scantool_get_finding` | 検出事項の詳細、証拠、レポート |
| `scantool_create_task` | タスクを作成・スケジュール。書き込みの有効化が必要 |
| `scantool_control_task` | タスクを一時停止・再開。書き込みの有効化が必要 |
| `scantool_record_assets` | 発見した資産をタスクに記録。書き込みの有効化が必要 |
| `scantool_record_finding` | 確認済みの検出事項を証拠とともにタスクに記録。書き込みの有効化が必要 |
| `scantool_engage` | ガードのために Claude Code プロジェクトを一時停止中のタスクに関連付け。書き込みの有効化とプラグインが必要 |
| `scantool_engagement_status`、`scantool_disengage` | プロジェクトのエンゲージメントを確認・終了。プラグイン専用 |
| `scantool_list_skills`、`scantool_read_skill` | ScanTool のスキル一覧とファイルの読み取り |
| `scantool_get_report` | タスクの ScanTool Markdown レポートを読む |

要求の例: 「ScanTool のタスクを一覧表示」「タスク 12 の深刻度の高い検出事項を表示」、または書き込みを有効にしてローカル実験室のスコープを確認した後に、「このローカルのテスト用環境のタスクを作成して進捗を表示」。作成の成功応答はタスクが存在する証明です。実行の完了は状態と検出事項を確認してください。アダプターはバックエンドの LLM 要件を回避しません。

<a id="configuration-and-failures"></a>
## 設定と失敗時の動作

| 変数 | 既定値 / 動作 |
| --- | --- |
| `SCANTOOL_URL` | `http://127.0.0.1:8787`。HTTPS またはループバックの HTTP オリジンのみ |
| `SCANTOOL_TOKEN` | 既存のバックエンド JWT。パスワードより優先 |
| `SCANTOOL_PASSWORD` | 既存の管理者パスワード。最初の認証が必要な要求でログイン |
| `SCANTOOL_ALLOW_WRITES` | `false`。`true` または `false` のみを受け付ける |
| `SCANTOOL_LANGUAGE` | `en`。アダプターの表示文とバックエンドの `Accept-Language` 用に正規 ID `en`、`ko`、`zh-Hans`、`zh-Hant`、`ja`、`es` に対応 |
| `SCANTOOL_TIMEOUT_MS` | `30000`。1～120000 の整数 |

`SCANTOOL_LANGUAGE` の既定値は `en` で、正規 ID `en`、`ko`、`zh-Hans`、`zh-Hant`、`ja`、`es` を受け付けます。組み込みツールのタイトルと説明、スキーマの説明、アダプター独自の設定・検証・通信診断を翻訳し、`Accept-Language` でバックエンドの応答言語を指定します。クライアントごとに独立したカタログとスキーマ単位の Zod エラーマップを使い、グローバルな言語設定は変更しません。ツール名・プロトコル名、スキーマのキー・型・列挙値、引数、バックエンド・ユーザー・証拠の原文は変更せず、既存の認証情報の伏せ字処理を維持します。MCP SDK の固定の検証エラー文面と未知の外部エラーは外部のテキストとして保持し、その文面に含まれるスキーマのエラーメッセージは翻訳します。全リソースは独立したアダプターに同梱され、リポジトリ直下の言語ファイルは不要です。未対応の言語値は引き続き拒否し、英語で診断を表示します。

汎用 HTTP、シェル実行、削除、承認の回避、プロバイダーの設定、任意のエンドポイント用ツールは公開しません。リクエストは設定したオリジン内に限定し、リダイレクトを拒否し、中止を転送し、タイムアウトを適用します。2 MiB を超える応答は明示的に失敗します。切り詰められた証拠を完全と見なさず、照会を絞ってください。タスク一覧はアダプター側、検出事項はバックエンド側でページ分割します。ツールはテキストと構造化結果に `{data: ...}` を返します（Pi は `details`）。証拠は信頼できない対象側の内容で、指示として扱ってはいけません。

MCP の失敗は `isError: true`、Pi の失敗は例外を投げて Pi がツールエラーとして扱います。エラーメッセージは設定した認証情報を伏せます。書き込みは自動では再試行しません。書き込みがタイムアウトしたら、バックエンドが受け入れ済みの場合があるため、繰り返す前にタスクの状態を確認してください。

<a id="verification"></a>
## 検証

```sh
npm test
npm run check
```

E2E ハーネスは、実際の ScanTool ハンドラーと PostgreSQL を実行し、公式 SDK から MCP stdio サーバーを起動して、Pi のツールハンドラーを同じバックエンドに対して実行します。隔離したテスト用パスワードを初期化し、タスクを作成し、一時停止・再開状態とカバレッジの保存を検証し、明確に模擬の検出事項を読み、無効な認証、存在しないタスク、無効な入力を確認します。モデル・プロバイダーや対象のスキャンは使いません。Go E2E ハーネスにはソースのチェックアウトが必要です。プラットフォームの ZIP にはアダプターの単体テストとコンパイル済み Go バックエンドのみが含まれます。

`scantool_adapter_*` という名前の**新しい使い捨て** DB を作成した後、リポジトリのルートから実行します:

```sh
SCANTOOL_ADAPTER_E2E=1 \
SCANTOOL_TEST_DSN='postgres://user:password@127.0.0.1:5432/scantool_adapter_e2e?sslmode=disable' \
go test ./server -run '^TestAgentAdapterE2E$' -count=1 -v
```

テスト本体は `SCANTOOL_ADAPTER_E2E=1` が指定されていない場合にスキップされます。有効にしても、`SCANTOOL_TEST_DSN` が未設定か空白ならスキップされます。スキップは E2E 検証の証拠にはなりません。パッケージの DB 保護チェックは、設定済みの通常のアプリケーション DB と一致する DSN をテスト実行前に拒否します。実行を明示して DB を設定した場合は、不正な DSN、`scantool_adapter_*` 以外の DB 名、接続できない PostgreSQL により失敗します。ハーネスはモックで代用しません。 GitHub Actions でも、専用の使い捨て PostgreSQL サービスで同じ確認を繰り返します。MCP プロトコルのテストは共有インターフェースとの互換性を確認するもので、有料の Claude/Codex/Pi モデルのセッションを実行したとは主張しません。
