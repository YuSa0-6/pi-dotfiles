# pi-dotfiles

[pi](https://pi.dev/)・[Herdr](https://herdr.dev/ja/docs/)・Hunkで、Issue単位の開発を軽く回すための個人用Skillと設定サンプルです。

pi本体や認証情報を配布するものではありません。まずは既存CLIとAgentの組み合わせで運用し、必要になった機能だけ追加します。

## 開発フロー

```text
ユーザー ⇄ conductor（pi）
               │ Herdrで指示・待機・結果取得
               ▼
            worker（pi） → 実装・検証
               │
               ▼
             Hunk ← ユーザーがDiffを確認・コメント
               │ ユーザーの合図でconductorがコメント取得
               └──→ workerへまとめて修正依頼
```

- IssueごとにWorktreeを用意し、既存の`conductor`・`worker` Tabを使います。
- Tab名は目印です。実際の操作対象は、その時点のAgent名・Pane ID・セッションを確認します。
- 原則として1 Worktreeにつき編集担当は1つ。conductorは実装を重複して行いません。
- Skillは手順です。会話全文の同期、常駐監視、待機中の親の自動再開、自動承認は実装していません。
- モデル・provider・認証方法は各自で設定します。特定providerには固定していません。

## 内容

```text
skills/issue-conductor/SKILL.md  # 委譲・結果確認・Hunkレビュー連携
pi/AGENTS.example.md            # 任意で採用する共通指示のサンプル
```

Herdr・Hunkが配布するSkillは同梱していません。BM25検索拡張やブラウザ、自動セットアップスクリプトも初版の範囲外です。

## 前提

1. piを導入し、使用するproviderへの認証を済ませます。
2. Herdrと、同ツールが提供する`herdr` Skillを導入します。
3. Herdr内で`herdr --help`と`herdr integration`を確認し、必要ならpi用の連携を導入します。
4. Hunkレビューを使う場合は、Hunkと同ツールが提供する`hunk-review` Skillを導入します。
5. 対象IssueのWorktreeとconductor / workerのpiを用意します。HunkのTUIはユーザー自身が開きます。

Skillの一般的な配置先は以下です。異なる場所にある場合はconductorに伝えてください。

- Herdr: `~/.agents/skills/herdr/SKILL.md`
- Hunk: `~/.hunk/skills/hunk-review/SKILL.md`

実際のCLI構文はインストール済みバージョンを優先してください。Herdrの状態表示やセッション認識は、使っているAgent連携に依存します。

## 導入

まずRepoの内容を読んでから導入してください。SkillはAgentの操作を指示します。

```bash
gh repo clone YuSa0-6/pi-dotfiles
cd pi-dotfiles
```

以下はBash/Zshで実行します。既存のSkillがあれば何も変更しません。既存版を使っている場合は先に差分を確認し、必要なら自分で退避してから再実行してください。

```bash
source_dir="$PWD/skills/issue-conductor"
target="$HOME/.agents/skills/issue-conductor"

if [ ! -f "$source_dir/SKILL.md" ]; then
  printf 'Repoのルートで実行してください。\n'
elif [ -e "$target" ] || [ -L "$target" ]; then
  printf '既存の配置先を維持しました: %s\n' "$target"
else
  mkdir -p "$HOME/.agents/skills" && ln -s "$source_dir" "$target"
fi
```

このリンク方式では、Repoを更新すると読み込むSkillも変わります。変更内容を確認してから更新し、Repoの保存場所を移した場合はリンクも見直してください。

piは`~/.agents/skills/`を標準で検出します。conductorのpiで実行します。

```text
/reload
/skill:issue-conductor
```

すでに作業中なら、次のように状況を添えます。

```text
既存のconductor / workerと作業を引き継いでください。
Herdrで対象Worktreeとセッションを確認し、進行中の依頼は再送しないでください。
```

`pi/AGENTS.example.md`は任意のサンプルです。採用する規則だけを既存の`~/.pi/agent/AGENTS.md`へ手動で統合してください。既存ファイルを丸ごと置換する必要はありません。

## Hunkレビュー

コメント記入後に、conductorへ依頼します。

```text
対象WorktreeのHunkにレビューコメントを書きました。
人間のコメントを取得し、未対応で明確な指摘を既存workerへまとめて依頼してください。
曖昧な指摘は私に確認してください。対応済みコメントの重複依頼は避けてください。
```

取得時はPaneの画面を読むよりHunkのCLIを優先します。Diff全体を常にLLMへ渡すのではなく、コメントと必要なコードだけを確認します。

## Token消費を抑える方針

- 親子間で渡すのは目的・完了条件・必要な参照・簡潔な結果。
- 会話全文やすべてのSkillを転送しない。
- 待機にLLMを使わず、定期的な「進捗どう？」を避ける。
- コードやDiffを親子で必要以上に重複して読まない。
- タスクstateは必要になってから小さく保存し、公開Repoには入れない。
- Token節約のために必須の検証を省略しない。

## 公開範囲と安全性

このRepoは公開用に選んだファイルだけを管理します。実際の`~/.pi/agent/`全体をコピーしないでください。

含めないもの:

- APIキー、認証ファイル、実環境の設定・信頼設定
- 会話履歴、セッション、ログ、メトリクス
- Issue固有のstate、非公開コード、レビュー内容
- 個人用の絶対パス、実行中のPane IDやセッションID

`.gitignore`は初版の公開対象だけを許可する方式です。新しいファイルを追加するときは内容を確認し、許可リストも更新してください。`.gitignore`だけで秘密情報漏洩を防げるわけではありません。

第三者のSkillやコードを追加する場合は、元のライセンスと再配布条件を確認してください。
