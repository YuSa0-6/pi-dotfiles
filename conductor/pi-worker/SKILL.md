---
name: pi-worker
description: 仕様が固まった実装タスクを、Rexの別ペインで動く格安モデルのpiに委譲し、レポートとdiffで結果を確認する。ユーザーが「piに任せて」「格安モデルで実装して」と頼んだとき、または同じ形の小さな変更が複数あるときに使う。
---

# pi-worker

あなたは指揮役です。計画とレビューはあなたが担当し、実装と検証はpi（格安モデル）が担当します。設計判断が残るタスクは委譲しません。

## 前提

- pi-dotfilesのworker拡張が入っていること。`pi --help`に`--worker`が出なければ、`pi install <pi-dotfilesのパス>`を案内する。
- Rexのペイン内で動いていること（`REX_BLOCK`が設定されている）。

## 1. 検証コマンドを用意する

対象リポジトリに`.pi/verify.json`が無ければ作る。piは完了前にこのコマンドを実行し、失敗すると修正をやり直させられる。

```json
{
	"checks": [
		{ "name": "typecheck", "run": "pnpm tsc --noEmit" },
		{ "name": "test", "run": "pnpm test", "timeoutSec": 300 }
	]
}
```

プロジェクトで実際に通るコマンドだけを書く。無い場合、レポートは`checksConfigured: false`になり、ゲートは働かない。

## 2. ブリーフを書く

格安モデルは曖昧さに弱い。次を必ず含める。

- 目的を1文で
- 触ってよいファイルと、触らないもの
- 期待する振る舞い（入力と出力、エッジケース）
- 完了条件（どのチェックが通ればよいか）

設計の選択肢が残っているなら、委譲する前にあなたが決める。

## 3. モデルを選ぶ

| 役割                     | モデル                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| 標準の実装               | `opencode-go/gemini-4-argon`（割引は2026-11-30まで。以降は`opencode-go/deepseek-v4-pro`） |
| 機械的な小変更・一括置換 | `opencode-go/deepseek-v4.1-flash`                                                         |
| `gate_failed`後の再挑戦  | `opencode-go/kimi-k2.7-code`                                                              |

## 4. 起動して待つ

```sh
brief=$(mktemp); report=$(mktemp)
# ブリーフを $brief に書く
rex run --interactive --split=right --focus=false --wait --label pi-worker -c "$PWD" -- \
  pi --worker --worker-report "$report" --worker-budget 1 \
  --model opencode-go/gemini-4-argon "$(cat "$brief")"
```

`--interactive`は`~/.zshrc`を読ませるために必要（miseのPATHはそこで設定される）。ユーザーは右のペインで進行を見られる。piは終わると自分で終了し、`--wait`はpiの終了ステータスを返す（`done`なら0、それ以外は1）。

## 5. 結果を確かめる

`$report`のJSONを読む。

| `status`      | 意味                       | 次の手                                                              |
| ------------- | -------------------------- | ------------------------------------------------------------------- |
| `done`        | チェック通過               | `git diff`をレビューする                                            |
| `blocked`     | piが範囲外と判断して停止   | `summary`の理由を読み、ブリーフを直すかあなたが判断する             |
| `gate_failed` | 修正上限までチェックが失敗 | `checks[].tail`を読み、ブリーフに失敗内容を足して上位モデルで再実行 |
| `over_budget` | 推定費用が上限を超えて中断 | タスクを分割する                                                    |
| `aborted`     | ユーザーが中断             | ユーザーに確認する                                                  |

`done`でも必ず`git diff`を自分で読む。レポートはpiの自己申告とチェック結果であり、要件を満たした証明ではない。`cost.usd`はモデル一覧の単価による推定で、OpenCode Goの実請求額ではない。

piはコミットしない。コミットするかどうかはあなたとユーザーが決める。
