# BM25 Code Search

pi向けのローカルコード検索拡張です。SQLite FTS5/BM25と固定80行chunk（overlap 20行）を使います。AST・Embedding・reranker・watcherは使いません。検索のための追加モデル呼び出しや外部検索サーバーは不要です。

既存のローカル`pi-bm25-code-search` v0.1.0（元実装commit: `3c75ba3626d9e262244a5a7b7c38d51f2ee1039c`）から、実装と単体テストを収録しました。元のGit履歴・ベンチマークコーパス・評価ラベル・モデル回答・計測結果は収録していません。

## 導入

Node.js 24以上とpiが必要です。開発・テストにはBun 1.4.1を使います。piはGitパッケージの依存解決に通常npmを使い、拡張はpiのNodeプロセス内で動きます。

ソースを確認してから実行してください。拡張はユーザーと同じシステム権限で動作します。

```bash
pi install git:github.com/YuSa0-6/pi-dotfiles
```

その後piで`/reload`します。これはBM25拡張と`issue-conductor` Skillを一緒に導入します。Skillは必要時に読み込まれます。Herdr・Hunk自体やそのSkillはインストールしません。

既存のBM25拡張が別パスで読み込まれている場合、`search_code`の二重登録を避けるため、`pi config`や既存の拡張設定を確認して片方だけを有効にしてください。既存の`issue-conductor` Skillも、パッケージ版と手動配置版を重複して導入しないでください。

安定した版を使う場合は`git:github.com/YuSa0-6/pi-dotfiles@<commit>`で固定できます。未固定のGitパッケージは`pi update --extensions`で更新できます。

## 動作と制約

- ツール: `search_code({ query, limit?, path? })`
- query: 1〜500文字。コード識別子やキーワードを指定します。
- limit: 1〜5件。既定5件。
- path: Repo相対のファイル／ディレクトリを文字どおり指定します。globではありません。
- 応答: 最大5件、候補ごとに1〜16行、テキスト全体で4,000 bytes以内。
- 検索はキーワードベースです。意味検索・翻訳・同義語推定ではありません。
- camelCase / snake_case / kebab-caseを分割し、英語の活用と簡易日本語bigramを扱います。
- BM25スコアは確信度ではありません。弱い一致も短い位置情報として返す場合があります。
- 既存のread / grep / bashは置き換えません。

場所が不明な場合に少数の識別的なキーワードで検索し、必要な情報が得られたら探索を止めます。既知の場所は直接read/grepしてください。検索結果は古くなり得るので、編集前に現在のソースを読んでください。

## Index

DBは**piの作業ディレクトリ**の`.pi/bm25-code-search.sqlite`です。拡張のインストール先ではありません。

- セッション開始時、DBが存在しない場合だけ作成します。初回の作成は起動待ち時間になります。
- 既存DBの自動更新・自動移行は行いません。コード変更後は必要に応じて明示的に再構築します。
- Worktreeを使う場合は、そのWorktreeのルートからpiを起動してください。
- 対象拡張子: `.ts .tsx .js .jsx .mjs .cjs .json .md`。既定の上限は1ファイル1MiB。
- `.git .pi .bench node_modules dist build .next coverage vendor`、binary、symlinkファイル等を除外します。
- Gitでは追跡済みファイルとignoreされていない未追跡ファイルを列挙します。非Gitではルート`.gitignore`をbest-effortで扱います。
- 対象Repoの`.bm25ignore`は追跡済みファイルにも適用します。簡易glob実装であり、Gitの完全なignore互換ではありません。

**読み込ませたくない秘密情報・モデル回答・評価ラベル・凍結したベンチマークデータは、導入前に対象Repoの`.bm25ignore`等で除外してください。** インデックスから返る抜粋はpiの会話に入り、使用中のproviderへ送られ得ます。検索処理がローカルであることと、コードが外部へ一切送られないことは別です。

### 手動再構築・CLI

ローカルcloneのルートから実行する例です。

```bash
bun install --frozen-lockfile --ignore-scripts
bun run code-search index /absolute/path/to/target-repo
bun run code-search search /absolute/path/to/target-repo "authorization" --path src --limit 2
```

依存導入後はNodeでもCLIを実行できます。

```bash
node extensions/bm25-code-search/bin/bm25-code-search.mjs index /absolute/path/to/target-repo
```

Gitパッケージとして導入した場合も、そのclone内の同じCLIファイルをNodeで実行できます。通常のグローバル導入先は`~/.pi/agent/git/github.com/YuSa0-6/pi-dotfiles/`です。設定ディレクトリの変更やproject-local導入をしている場合は、実際のcloneパスを確認してください。

初回DBは完成してcloseした一時DBからatomicに公開し、並行起動で既存DBを上書きしません。既存DBの再構築・移行はtransaction内で行います。

## ローカル計測と公開上の注意

現行実装は`.pi/bm25-code-search-metrics.jsonl`へ、タスクごとの確定usage、tool回数、応答bytes、読み取ったファイルのパス、セッションID等を記録します。計測は既定で有効で、独立した無効化設定はありません。別のモデル呼び出しやcompactionを検出した場合、`usageComplete: false`になります。`taskCompleted: null`であり、終了状態だけでタスク達成を評価しません。

**DBにはソース、計測ログにはローカルパスやセッション識別情報が含まれます。** 対象Repoの`.gitignore`に、少なくとも以下を追加してください。このdotfiles側のignore設定は、別Repoには適用されません。

```gitignore
.pi/bm25-code-search.sqlite*
.pi/bm25-code-search-metrics.jsonl
.pi/.bm25-build-*/
```

DB・ログ・生traceを公開しないでください。一般的なToken削減率や実タスクの品質向上を保証するものではありません。

## 開発・検証

cloneのルートで実行します。

```bash
mise install
mise exec -- bun install --frozen-lockfile --ignore-scripts
mise exec -- bun run format
mise exec -- bun run check
mise exec -- bun run test:node
```

BunとNodeの両方で単体テストを実行します。凍結したベンチマークや過去の評価結果は含めず、テストは一時ディレクトリの合成データを使います。
