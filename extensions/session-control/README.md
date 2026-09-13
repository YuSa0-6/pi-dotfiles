# Session Control (upstream baseline)

起動中のpiセッション同士でUnixソケットを通して指示・結果を送受信する拡張です。Herdrはペイン作成・pi起動・状態確認、control.tsは通信、Hunkは人間の差分レビューを担当します。新規Agentの起動やタスク管理は行いません。

## 出典

- Upstream: https://github.com/mitsuhiko/agent-stuff
- File: `extensions/control.ts`
- Commit: `a3f8ab1108a48fec9e175f6cd5d9aaa4694ce29d`
- SHA-256: `e145279545eca780b40bbd52bcb5caa38ae613d2d34728b1d1c1c8b3130765b8`
- License: Apache-2.0（原文をLICENSEに同梱）
- 原本からの変更なし。更新は手動。原本維持のためRepoのBiome対象外、既存のBM25用typecheck対象外です。

## 任意で導入

この拡張はpackage.jsonの自動ロード対象には追加していません。まず個別に試してください。

```bash
# このRepoのルートから、既存control.tsを二重ロードしない状態で実行
pi -e ./extensions/session-control/control.ts --session-control --name worker
```

継続利用する場合は、既存ファイルがないことを確認して `control.ts` を `~/.pi/agent/extensions/control.ts` にコピーし、以後は次で起動します。再配布する場合はLICENSEも保持してください。

```bash
pi --session-control --name worker
```

両方のpiで `--session-control` を有効にします。HerdrのAgent名とpiのセッション名は別物なので、一意な同じ名前を付ける運用を推奨します。Herdrの起動構文はインストール済みの `herdr agent` で確認してください。

CLIからの単発送信（拡張を導入済みの場合）:

```bash
pi -p --session-control --control-session worker \
  --send-session-message '依頼ID example-001: 検証結果を報告してください' \
  --send-session-mode follow_up
```

## 検証記録

pi 0.85.1 / macOS / Herdr内で、control.tsと既存Herdr状態連携のみを読み込み、組み込みファイル操作ツール・Skills・コンテキストファイルを無効にして検証しました。

確認済み:

- Herdrからのpi起動とready/idle検出
- CLIからセッション名で送信し、turn_endの返答取得
- 別のpi printセッションによるlist_sessionsとsend_to_sessionの呼び出し
- 実行中のfollow_up受付と、先行処理後の返答
- get_messageによる最新返答取得
- 終了時のソケット・エイリアス削除

Herdrのwaitがfollow-up完了前にidleを返すケースも確認しました。**Herdrの状態やturn_endだけでは依頼全体の完了を判定できません。依頼IDを付け、対応する明示的な完了報告を確認してください。** message_processedはキュー受付までで、処理完了ではありません。

未検証: ツール実行中のsteer、非同期の双方向返信プロトコル、clear、abort、要約、購読中のreload/session切替、全拡張との同時動作。

## 注意点

- ソケットの明示的な権限制限・独自認証はなく、OSの権限に依存します。
- clearは内部rewindTo APIを型アサーションで呼びます。pi-lensの安全コメント規則に該当しますが、原本維持のため未修正です。初期運用では使わないでください。ファイルやGitは戻りません。
- 要約は現在と別のproviderを利用する場合があり、追加のモデル利用が発生します。
- 同じセッション名は避けてください。
- 既存のcontrol.tsとの二重ロードを避けてください。
- このRepoへの追加では、Herdr設定、既存conductor Skill、piの起動デフォルトは変更しません。
