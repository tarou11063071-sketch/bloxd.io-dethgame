# bloxd.io-dethgame

Bloxd.io の World Code で動く、多人数ランダム・デスゲームサーバーです。

| ファイル | 内容 |
| --- | --- |
| `index.js` | World Code 本体。全文を World Code 欄に貼り付ける |
| `test/simulate.js` | Node 上で試合と建築を通しで動かす検証 (`node test/simulate.js`。`--part 1/4` で分割して同時に実行できる) |
| `test/bloxd-names.json` | 公式ドキュメントから作った API 名、ブロック名、アイテム名などの一覧 |

## 導入

1. `index.js` の全文を World Code に貼り付けて保存する。
2. ワールドのオーナーで入り、チャットで `!buildlobby` を実行する。ロビー、観戦デッキ、脱落者用のタワーアスレと PvP アリーナが建つ。
3. 4 人そろうと 30 秒後に始まる。ゲームの部屋は、抽選で選ばれた時に 1 つずつ自動で建つ。

自分で作った部屋を使う場合は、`CFG.arenas` の座標に合わせて作る。自作の部屋は上書きしない。開始地点などの床が足りない部屋のゲームは抽選から外れる。

`!buildlobby` は指定の範囲を上書きする。既存の建物がある場合は、先に `CFG` の直前にある `ORIGIN` を空いている場所へ変える。
もう一度実行すると、壊れたブロックだけを直す。

## チャットコマンド

| コマンド | 対象 | 内容 |
| --- | --- | --- |
| `!buildlobby` | 管理者 | ロビーと観戦エリアを建築、修復 |
| `!buildrooms` | 管理者 | まだ無い部屋をすべて先に建てる。`!buildrooms bomb` のように指定すると、自作の部屋も上書きして建て直す |
| `!rooms` | 管理者 | 各部屋の座標と、床があるかどうかの一覧 |
| `!next bomb_tag` | 管理者 | 次の抽選で出すゲームを指定 (動作確認用) |
| `!start` / `!stop` | 管理者 | 2 人以上で即時開始 / 試合を中止して賭け金を返金 |
| `!errors` | 管理者 | 記録されたエラーの一覧 |
| `!rank` | 全員 | ランキングの上位 10 人をチャットに表示 (L キーのボタンでも可) |
| `!myid` | 全員 | 自分の ID を表示 (`CFG.adminDbIds` に追加する時に使う) |

## ゲームの部屋

抽選で選ばれたゲームの部屋を自動生成し、足元の座標へテレポートする。建てた部屋は次から使い回し、迷路の壁や、消える床などの動く部分だけ毎回作り直す。
同じブロックを長方形にまとめて一気に置くため、部屋はロビーにいる間に完成する。部屋の場所が未読み込みの時は、一番近い 1 人の読み込み距離を一時的に広げる。1 tick に置く回数は `CFG.build.rectsPerTick` で変えられる。
座標はすべて `index.js` の `CFG.arenas` にあり、各部屋の範囲をコメントで書いてある。

| キー | ゲーム (ID) | 範囲 x / z (床は y 99) |
| --- | --- | --- |
| `bomb` | 爆弾ゲーム (`bomb_tag`) | -15〜15 / 95〜125 |
| `parkourRace` | 横型アスレチックレース (`parkour_race`) | -50〜50 / 143〜157 |
| `knockout` | ノックアウト (`knockout`) | -13〜13 / 47〜73 |
| `maze` | 自動生成迷路 (`auto_maze`) | 35〜55 / 100〜120 |
| `pvp` | PvPサバイバル (`pvp_survival`) | -63〜-29 / 93〜127 |
| `colorDash` | カラーダッシュ (`color_dash`) | -54〜-27 / 46〜73 |
| `redLight` | だるまさんがころんだ (`red_light_green_light`) | -40〜40 / -42〜-26 |
| `ox` | ステルス〇×ゲーム (`stealth_ox`) | -14〜14 / -70〜-52 |
| `tntRun` | TNTラン (`tnt_run`) | -76〜-46 / -76〜-46 (床は y 111, 105, 99) |
| `laser` | レーザー回避 (`laser_dodge`) | 45〜75 / -76〜-46 |
| `finalPvp` | 最終戦 PvP (`final_pvp`) | 30〜50 / 50〜70 |

最終戦のもう 1 種類、1対1 アスレチックレース (`final_race`) は `parkourRace` の部屋を使う。

## ラウンドの分岐

ラウンドが終わるたびに `evaluateNextStep()` が人数とラウンド数から次を決める。インターバル中に退出があった時も判定し直す。

| 生存者 | 次 |
| --- | --- |
| 1 人 | その人の優勝 |
| 2 人 | ラウンド数に関係なく最終戦 |
| 3 人以上 (通常) | 3 人: A / B、4〜7 人: A / B / 2 チーム戦、8 人以上: 4 チーム戦も加わる |
| 3 人以上 (最大ラウンド) | 準決勝。必ずタイプ A で残り 2 人 |
| 3 人以上 (準決勝のあと) | 延長戦。2 人になるまで繰り返す (上限 `CFG.maxOvertime`) |
| 0 人 | `roundEliminationOrder` から、最後に脱落した 2 人を救済して最終戦 |

〇×の問題は `index.js` の `OX_QUESTIONS` に `{ q: "問題文", ans: true }` の形で足せる。

文字の大きさや位置を変えたい時は、ランキング壁は `CFG.rankBoards`、部屋は `CFG.arenas` を直す。

## ミニゲームの追加

1. `CFG.arenas` に部屋の座標を足す。
2. 種類に合う配列へ `push` する。抽選、開始前の演出、報酬、脱落処理、観戦、片付けの呼び出しは共通側が行う。

| 配列 | 種類 | 終わり方 |
| --- | --- | --- |
| `GAMES_TYPE_A` | 一定人数残り | 残り `ctx.targetSurvivors` 人で自動終了。先着順のゲームは `ctx.keepTop(良い順の一覧, 理由)` |
| `GAMES_TYPE_B` | 全員生存制 | `ctx.finish()` で残り全員が突破 |
| `GAMES_TEAM_2` / `GAMES_TEAM_4` | チーム戦 | `ctx.finishTeams(勝ったチーム番号)` |
| `GAMES_FINAL` | 1 対 1 | 残り 1 人で自動終了 |

```js
// CFG.arenas に追加 (部屋はワールド内に作っておく):
//   myRoom: { name: "新しい部屋", center: at(80.5, 0, 60.5), fallY: yAt(-6) },

GAMES_TYPE_B.push({
  id: "my_game",
  name: "新しいゲーム",
  category: "B",
  arena: "myRoom",
  rule: "20 秒間、足場から落ちるな！",   // 開始前にゲーム名と一緒に大きく表示される

  init(ctx) { spawnCircle(ctx, ctx.players(), 6) },
  tick(ctx) {
    eliminateFallen(ctx)
    if (ctx.elapsed() >= 20000) ctx.finish()
  },
  onEliminate(ctx, pid) {},
  cleanup(ctx) {},
})
```

部屋を自動生成する場合は、`ROOM_TEMPLATES` に同じキーで設計図を足す。部屋の一部をラウンドごとに自動で作る場合は、`prepare(arena)` で建てて `cleanup(ctx)` で戻す。書き方はノックアウトと迷路が見本になる。
