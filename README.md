# pi-dotfiles

[pi](https://pi.dev/)を格安モデルの実装担当（worker）として動かすための個人用pi packageです。計画とレビューはClaude CodeやCodexが担当し、[Rex](https://www.superlogical.com/rex/)の別ペインで動くpiが実装と検証を担当します。

```text
指揮役（Claude Code / Codex）
   │ ブリーフを書き、rex run --wait で pi --worker を起動
   ▼
pi（格安モデル）── 実装 → .pi/verify.json のチェック → 失敗なら修正をやり直し
   │ 終了時にレポートJSONを書き出して自動終了
   ▼
指揮役 ── レポートと git diff を確認
```

pi本体や認証情報は含みません。

## 内容

```text
extensions/worker/            # --worker モード：検証ゲート・費用上限・workerルール・レポート
extensions/bm25-code-search/  # search_code ツール・CLI・単体テスト
conductor/pi-worker/SKILL.md  # 指揮役（Claude Code / Codex）向けSkill
pi/pi-lens.config.example.json
```

## 導入

Node.js 24以上とpiが必要です。

```bash
pi install /path/to/pi-dotfiles   # または git:github.com/YuSa0-6/pi-dotfiles
ln -s "$PWD/conductor/pi-worker" ~/.claude/skills/pi-worker   # Claude Code
ln -s "$PWD/conductor/pi-worker" ~/.agents/skills/pi-worker   # Codex
```

worker拡張は`--worker`を付けたときだけ動きます。普段の対話セッションには影響しません。

## worker モード

```bash
pi --worker --worker-report report.json --worker-budget 1 --worker-fixes 3 \
  --model opencode-go/deepseek-v4.1-flash "ブリーフ"
```

| フラグ            | 既定値 | 内容                                    |
| ----------------- | ------ | --------------------------------------- |
| `--worker`        | off    | workerモードを有効にする                |
| `--worker-report` | なし   | 終了時にレポートJSONを書き出す          |
| `--worker-budget` | `1`    | 推定費用（USD）の上限。超えたら中断する |
| `--worker-fixes`  | `3`    | 検証失敗のあと修正をやり直させる回数    |

workerモードでは次のように動きます。

- `extensions/worker/rules.md`をシステムプロンプトに追加します。範囲外の変更をしない、迷ったら`BLOCKED:`で止まる、などのルールです。
- 終了直前に、対象リポジトリの`.pi/verify.json`にあるコマンドを順に実行します。失敗すると出力の末尾をpiに返し、修正をやり直させます。
- 終了時にレポートを書き出し、piを自動で終了します。`status`が`done`以外なら終了ステータスは1です。

`.pi/verify.json`の例:

```json
{
	"checks": [
		{ "name": "typecheck", "run": "pnpm tsc --noEmit" },
		{ "name": "test", "run": "pnpm test", "timeoutSec": 300 }
	]
}
```

レポートの`status`は`done`・`blocked`・`gate_failed`・`over_budget`・`aborted`のいずれかです。`cost.usd`はモデル一覧の単価による推定で、OpenCode Goなどの実請求額ではありません。

## LSP診断（pi-lens）

```bash
pi install npm:pi-lens
cp pi/pi-lens.config.example.json ~/.pi-lens/config.json   # 既存の設定があれば必要な項目だけ統合する
```

サンプル設定は、自動整形・自動修正と、pi-lensが追加するツールをすべて無効にします。残るのは、編集後の診断をモデルへ自動で返す機能と、読む前の編集を止めるガードです。ツールを有効にしたままだと、リクエストごとの入力が約3,500トークン増えます。無効にすると増加は約500トークンです（deepseek-v4.1-flashで計測）。

## BM25コード検索

[extensions/bm25-code-search/README.md](extensions/bm25-code-search/README.md)を参照してください。対象RepoにDBとローカル計測ログを作成し、インデックスは自動更新されません。

## 開発

```bash
bun install
bun run check   # biome・tsc・テスト
```

## 公開範囲

`.gitignore`はレビューした公開対象だけを許可する方式です。新しいファイルを追加するときは内容を確認し、許可リストも更新してください。APIキー、会話履歴、セッション、ログ、個人用の絶対パスは含めません。
