# bloxd.io-dethgame

Bloxd.io の World Code で動く、多人数ランダム・デスゲームサーバーです。

| ファイル | 内容 |
| --- | --- |
| `index.js` | World Code 本体。全文を World Code 欄に貼り付ける |
| `test/simulate.js` | Node 上で試合と建築を通しで動かす検証 (`node test/simulate.js`) |
| `test/bloxd-names.json` | 公式ドキュメントから作った API 名、ブロック名、アイテム名などの一覧 |

## 導入

1. `index.js` の全文を World Code に貼り付けて保存する。
2. ワールドのオーナーで入り、チャットで `!buildlobby` を実行する。
3. `[BUILD] ロビー・観戦エリアの建築が完了しました！` が出たら準備完了。4 人そろうと 30 秒後に始まる。

`!buildlobby` は指定の範囲を上書きする。既存の建物がある場合は、先に `CFG` の直前にある `ORIGIN` を空いている場所へ変える。
もう一度実行すると、壊れたブロックだけを直す。

## チャットコマンド

| コマンド | 対象 | 内容 |
| --- | --- | --- |
| `!buildlobby` | 管理者 | ロビーと観戦エリアを建築、修復 |
| `!start` / `!stop` | 管理者 | 2 人以上で即時開始 / 試合を中止して賭け金を返金 |
| `!errors` | 管理者 | 記録されたエラーの一覧 |
| `!myid` | 全員 | 自分の ID を表示 (`CFG.adminDbIds` に追加する時に使う) |

## ミニゲームの追加

1. `CFG.stages` にステージの座標を足す。
2. 種類に合う配列へ `push` する。抽選、報酬、脱落処理、観戦、片付けの呼び出しは共通側が行う。

| 配列 | 種類 | 終わり方 |
| --- | --- | --- |
| `GAMES_TYPE_A` | 一定人数残り | 残り `ctx.target` 人で自動終了 |
| `GAMES_TYPE_B` | 全員生存制 | `ctx.finish()` で残り全員が突破 |
| `GAMES_TEAM_2` / `GAMES_TEAM_4` | チーム戦 | `ctx.finishTeams(勝ったチーム番号)` |
| `GAMES_FINAL` | 1 対 1 | 残り 1 人で自動終了 |

```js
// CFG.stages に追加: myStage: { center: at(80.5, 0, 60.5) },

GAMES_TYPE_B.push({
  id: "my_game",
  name: "新しいゲーム",
  category: "B",
  stage: "myStage",
  rule: "20 秒間、足場から落ちるな",

  // 抽選で選ばれた時点で呼ばれる。ここで建てると開始に間に合う
  prepare(stage) {
    const [x, y, z] = floor3(stage.center)
    buildStage("myStage", [box([x - 8, y - 1, z - 8], [x + 8, y - 1, z + 8], () => "Black Concrete")])
  },
  init(ctx) { spawnCircle(ctx, ctx.players(), 6) },
  tick(ctx) {
    eliminateFallen(ctx, 6)
    if (ctx.elapsed() >= 20000) ctx.finish()
  },
  onEliminate(ctx, pid) {},
  // 使わなかったステージの片付けでも呼ばれるので、ctx.stage だけで動くように書く
  cleanup(ctx) {
    const [x, y, z] = floor3(ctx.stage.center)
    clearStage("myStage", [x - 8, y - 1, z - 8], [x + 8, y - 1, z + 8])
  },
})
```
