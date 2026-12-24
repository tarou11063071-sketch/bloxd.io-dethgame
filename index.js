// ======================================================================
//  ランダム・デスゲームサーバー  コアシステム + 自動建築  (Bloxd.io World Code)
//
//  導入: このファイル全体を World Code (F8) の index.js に貼り付けて保存し、
//        管理者がチャットで !buildlobby を実行する。
//
//  目次
//    1. CFG ............... 設定と全座標
//    2. ゲームレジストリ .. GAMES_TYPE_A / B / TEAM_2 / TEAM_4 / FINAL
//    3. 共通基盤 .......... 安全な API 呼び出し、タイマー、画面表示
//    4. プレイヤー / DB 保存 / コイン / ミッション / ランキング
//    5. 称号 / コスメ / 装備 / ショップ
//    6. 戦闘管理
//    7. 自動建築 .......... startLobbyBuild() / startRoomBuild() / tickBuilder()
//    8. NPC / 看板 / ランキング壁
//    9. エリア移動 (ロビー / 観戦デッキ / アスレ / アリーナ)
//   10. 優勝予想ベット
//   11. 試合進行エンジン
//   12. ゲーム本体 ........ タイプA 5 種 / タイプB 5 種 / 2 チーム戦 3 種 / 4 チーム戦 2 種 / 最終戦 2 種
//   13. コールバック
// ======================================================================


// ======================================================================
//  1. CFG  (座標と数値はすべてここで変更する)
// ======================================================================

// 施設全体の基準点。ここだけ変えれば全エリアがまとめて移動する (整数で指定)。
const ORIGIN = [0, 100, 0]
const at = (dx, dy, dz) => [ORIGIN[0] + dx, ORIGIN[1] + dy, ORIGIN[2] + dz]
const yAt = (dy) => ORIGIN[1] + dy
// 脱落者用タワーアスレの基準点 (スタートの足元)。ここを変えるとタワー全体が移動する。
const tower = (dx, dy, dz) => at(22.5 + dx, 26 + dy, 78.5 + dz)

const CFG = {
  // ---- 進行 ----
  minPlayers: 4,             // 開始に必要な人数
  lobbySec: 30,              // ロビーのカウントダウン秒数
  startingSec: 5,            // 部屋へ移動してから START! までの秒数 (最後の 3 秒は 3, 2, 1)
  victorySec: 8,             // 優勝演出の秒数
  stageWaitSec: 20,          // 部屋のチャンク読み込みを待つ上限
  intermission: { resultSec: 5, betSec: 10, totalSec: 15 },   // 0-5 結果 / 5-10 ベット / 10-15 抽選
  roundsByPlayers: [[3, 1], [6, 2], [10, 3], [15, 4], [9999, 5]],  // [この人数以下, 最大ラウンド数]
  teamMinPlayers: { TEAM2: 4, TEAM4: 8 },
  maxOvertime: 3,            // 準決勝で 2 人に絞れなかった時の延長戦の上限 (ゲームの異常で終わらなくなるのを防ぐ)

  // ---- 報酬 ----
  startCoins: 100,           // 初参加時の所持コイン
  winReward: 1500,
  roundReward: 50,
  killReward: 40,
  specKillReward: 15,
  goalReward: 80,            // 本戦アスレのゴール (ctx.rewardGoal で使用)
  specGoalReward: 25,
  specGoalCooldownSec: 20,   // 脱落者アスレの報酬クールダウン

  // ---- 優勝予想ベット ----
  betAmounts: [50, 100, 300, 500],
  betOdds: [4.0, 3.0, 2.0, 1.5],   // 第1 / 第2 / 第3 / 第4ゲーム以降
  betOddsFinal: 1.5,               // 最終戦直前

  // ---- ミッション ----
  missionResetHourOffset: 9,       // 日付の切り替え (UTC からの時差。9 = 日本時間 0 時)

  // ---- 管理者 ----
  // ワールドのオーナーとコード編集権限を持つ人は自動で管理者になる。
  // それ以外の人を加える場合は、本人が !myid で確認した ID を入れる。
  adminDbIds: [],
  debugLog: false,                 // true にするとエラー内容をチャットのログに出す

  // ---- 建築 ----
  // blocksPerTick = ロビーの建築で 1 tick に調べるマス数。rectsPerTick = ゲームの部屋の高速生成で 1 tick に置く回数
  build: { blocksPerTick: 600, rectsPerTick: 400, assistAfterMs: 3000 },

  // ---- メインロビー (25 x 25) ----
  lobbyPos: at(0.5, 2, 0.5),
  lobbyFace: [0, 0, 1],            // 出現時に見る方向 (+z = 正面のショップ側)
  npc: {
    shop: at(-3.5, 2, 10.5),
    mission: at(4.5, 2, 10.5),
    bet: at(0.5, 27, 55.5),
  },
  // ランキング壁。座標は一番上の行の中央で、そこから 1 行ずつ下に並ぶ。
  // titleSize / rowSize = 文字の大きさ, rows = 表示する順位の数, lineGap = 行の間隔 (ブロック)
  rankBoards: { wins: at(-4, 7, -10.5), coins: at(5, 7, -10.5), titleSize: 120, rowSize: 90, rows: 5, lineGap: 1 },

  // ---- 観戦ロビー (15 x 15 / ステージの真上) ----
  spectatorLobbyPos: at(0.5, 26, 60.5),
  spectatorFace: [0, 0, 1],
  pads: {                          // 3 x 3 のワープ床の中心
    deckToParkour: at(4.5, 26, 64.5),
    deckToPvp: at(-3.5, 26, 64.5),
    parkourToDeck: tower(-4, 0, 0),
  },

  // ---- 脱落者専用アスレチック (中心の柱のまわりを約 2.5 周して 25 マス登るタワー) ----
  //   実座標: スタート (22.5, 126, 78.5) -> ゴール (21.5, 151, 93.5)
  specParkourStart: tower(0, 0, 0),
  specParkourPillar: tower(0, 0, 8),       // 中心の柱 (3 x 3)
  specParkourGoal: tower(-1, 25, 15),
  specParkourFallDepth: 5,                 // 直前のチェックポイントよりこれだけ下に落ちたら戻す
  // 足場。スタートからの [x, y, z, 半径] (1 = 3x3, 0 = 1x1)。末尾の CP はチェックポイント
  specParkourSteps: [
    [4, 1, 6, 1], [8, 2, 8, 0], [9, 3, 12, 1], [3, 3, 15, 1], [-1, 4, 14, 0], [-5, 5, 14, 1], [-5, 6, 9, 1, "CP"],
    [-8, 7, 4, 1], [-4, 8, 3, 0], [-3, 9, 0, 0], [2, 9, 2, 1], [7, 10, 4, 1], [5, 11, 8, 0], [7, 12, 12, 1, "CP"],
    [3, 13, 13, 0], [1, 14, 17, 1], [-2, 14, 13, 0], [-6, 15, 14, 1], [-6, 16, 10, 0], [-8, 17, 6, 1], [-3, 18, 3, 1, "CP"],
    [2, 19, 0, 1], [4, 20, 4, 0], [7, 21, 4, 0], [9, 22, 8, 1], [7, 23, 12, 0], [4, 24, 12, 0],
  ],

  // ---- 脱落者専用 PvP アリーナ (21 x 21 の八角形) ----
  specPvpArena: at(-19.5, 26, 88.5),
  specPvpSpawns: [at(-12.5, 26, 88.5), at(-26.5, 26, 88.5), at(-19.5, 26, 95.5), at(-19.5, 26, 81.5)],
  specPvpProtectMs: 2000,          // 復活直後の無敵時間

  // ---- ゲームの部屋 ----
  // 抽選で選ばれたゲームの部屋だけを、ここに書いた座標へその場で自動生成する (2 回目からは建てた部屋を使い回す)。
  // 自分で作った部屋がある場合は、上書きせずにそのまま使う。迷路の壁とノックアウトの床は毎回作り直す。
  // コメントの実座標は ORIGIN = [0, 100, 0] の時の値。足元が y 100 なら、床のブロックは y 99。
  // !buildrooms で全部屋を先に建てておくこともできる。!rooms で建築状況を確認できる。
  // 自作の部屋で開始地点などの床が足りない時は、安全のためそのゲームを抽選から外す。
  arenas: {
    // [bomb] 爆弾ゲーム : 火薬倉庫 (障害物のある広い部屋)
    //   目安 31 x 31、実座標 x -15〜15 / z 95〜125 / 床 y 99
    bomb: {
      name: "爆弾ゲーム",
      center: at(0.5, 0, 110.5), half: 15,
      spawns: [
        at(11.5, 0, 110.5), at(-10.5, 0, 110.5), at(0.5, 0, 121.5), at(0.5, 0, 99.5),
        at(11.5, 0, 121.5), at(-10.5, 0, 121.5), at(11.5, 0, 99.5), at(-10.5, 0, 99.5),
      ],
      fallY: yAt(-6),                      // これより下に落ちた人は開始位置へ戻す
    },
    // [parkourRace] 横型アスレチックレース : 空に浮かぶ草の島を +x 方向へ進む
    //   実座標 x -50〜50 / z 143〜157 (y 89 の雲海は x -54〜53 / z 141〜159)
    //   スタート (-47.5, 100, 150.5) / CP (-25.5, 101) (-2.5, 102) (21.5, 103) / ゴール (47.5, 104, 150.5)
    parkourRace: {
      name: "横型アスレチックレース",
      start: at(-47.5, 0, 150.5), startSpread: [1.5, 3.5],   // スタート時に x, z へばらける幅
      checkpoints: [at(-25.5, 1, 150.5), at(-2.5, 2, 150.5), at(21.5, 3, 150.5)],
      goal: at(47.5, 4, 150.5),
      touch: 2.5,                          // CP とゴールを踏んだと判定する水平距離
      fallY: yAt(-5),                      // これより下に落ちたら直前の CP へ戻す
    },
    // [knockout] ノックアウト : 半径 13 の円形の床 (床は自動生成。部屋を作るなら床の高さ y 99 を空けておく)
    //   実座標 x -13〜13 / z 47〜73 / 床 y 99。まわりの景色 (y 89 の溶岩と四隅の柱) は x -17〜17 / z 43〜77
    knockout: {
      name: "ノックアウト", auto: true,
      center: at(0.5, 0, 60.5), radius: 13,
      fallY: yAt(-8),                      // これより下に落ちたら脱落
    },
    // [maze] 自動生成迷路 : corner は迷路の範囲の角 (x と z が最小のマスの足元)
    //   実座標 x 35〜55 / z 100〜120 / 床 y 99 / 壁 y 100〜102 (この範囲の壁は毎回作り直す)
    //   スタート (37.5, 100, 102.5) / ゴール (53.5, 100, 118.5) は角の 3 x 3 マス
    maze: {
      name: "自動生成迷路",
      corner: at(35, 0, 100), size: 21, height: 3,           // size は奇数
      fallY: yAt(-6),
    },
    // [pvp] PvPサバイバル : 砂岩のコロッセオ
    //   目安 35 x 35、実座標 x -63〜-29 / z 93〜127 / 床 y 99
    pvp: {
      name: "PvPサバイバル",
      center: at(-45.5, 0, 110.5), half: 17,
      spawns: [
        at(-31.5, 0, 116.5), at(-31.5, 0, 104.5), at(-59.5, 0, 116.5), at(-59.5, 0, 104.5),
        at(-39.5, 0, 124.5), at(-51.5, 0, 124.5), at(-39.5, 0, 96.5), at(-51.5, 0, 96.5),
        at(-34.5, 0, 121.5), at(-56.5, 0, 121.5), at(-34.5, 0, 99.5), at(-56.5, 0, 99.5),
      ],
      fallY: yAt(-6),
    },
    // [colorDash] カラーダッシュ : 28 x 28 の平らな床 (床の色はゲーム中に塗り替わる)
    //   実座標 x -54〜-27 / z 46〜73 / 床 y 99。すぐ外側を光る壁で囲む (床の色は開始時とラウンドごとに自動で塗り替える)
    colorDash: {
      name: "カラーダッシュ",
      center: at(-39.5, 0, 60.5), tiles: 7, tileSize: 4,
      fallY: yAt(-6),
    },
    // [redLight] だるまさんがころんだ : 校庭のような直線コース。+x 方向へ進む
    //   実座標 x -40〜40 / z -42〜-26 / 床 y 99。スタート (-36.5, 100, -33.5) / ゴールライン x 33 (これより先が安全)
    redLight: {
      name: "だるまさんがころんだ",
      start: at(-36.5, 0, -33.5), startSpread: [2, 6],       // スタート時に x, z へばらける幅
      goal: at(33.5, 0, -33.5), halfWidth: 7,                // ゴールラインの中央 / コースの幅の半分
      fallY: yAt(-6),
    },
    // [ox] ステルス〇×ゲーム : 左 (-x 側) が〇の緑床、右 (+x 側) が×の赤床、中央に幅 3 の通路
    //   実座標 x -14〜14 / z -70〜-52 / 床 y 99 (不正解側の床と通路は 1 問ごとに消えて戻る)
    ox: {
      name: "ステルス〇×ゲーム",
      center: at(0.5, 0, -60.5), aisle: 1, side: 12, halfZ: 8,   // 通路の幅の半分 / 片側の幅 / 奥行きの半分
      fallY: yAt(-6),
    },
    // [tntRun] TNTラン : 3 層の床。center は一番上の層の足元
    //   実座標 x -76〜-46 / z -76〜-46 / 床 y 111, 105, 99 (3 層とも開始前に自動で張り直す)
    tntRun: {
      name: "TNTラン",
      center: at(-60.5, 12, -60.5), half: 14, layers: 3, layerGap: 6,
      fallY: yAt(-5),
    },
    // [laser] レーザー回避 : 近未来の研究所 (レーザーが動く範囲は中心から 14 マス)
    //   実座標 x 45〜75 / z -76〜-46 / 床 y 99
    laser: {
      name: "レーザー回避",
      center: at(60.5, 0, -60.5), half: 15,
      fallY: yAt(-6),
    },
    // [finalPvp] 最終戦 1対1 PvP : 21 x 21 の闘技場
    //   実座標 x 30〜50 / z 50〜70 / 床 y 99
    finalPvp: {
      name: "最終戦",
      center: at(40.5, 0, 60.5), radius: 10,
      spawns: [at(33.5, 0, 60.5), at(47.5, 0, 60.5)],
      fallY: yAt(-6),
    },
    // [finalParkour] 最終戦 1対1 アスレチックレース : +x 方向へ進む同じ形の 2 レーン
    //   実座標 x -40〜42 / z 21〜39 (y 89 の雲海は x -43〜44 / z 19〜41)。lanes は中心線 (z 30.5) から各レーンまでの z のずれ
    //   スタート (-37.5, 100) / CP (-14.5, 102) (13.5, 104) / ゴール (39.5, 104) の金ブロック
    finalParkour: {
      name: "最終戦アスレチック", lanes: [-6, 6],
      start: at(-37.5, 0, 30.5), startSpread: [0.8, 0.8],
      checkpoints: [at(-14.5, 2, 30.5), at(13.5, 4, 30.5)],
      goal: at(39.5, 4, 30.5),
      touch: 2.5,
      fallY: yAt(-5),
    },

    // ここから下はチーム戦。spawns は 赤, 青, (黄, 緑) の順で、復活地点も兼ねる
    // [tugOfWar] 綱引き : 赤が左 (-x 側)、青が右 (+x 側)。中央寄りの光るブロックの列がボタン
    //   実座標 x -15〜15 / z -90〜-76 / 床 y 99 / ボタン x -5 と x 5 (y 101)
    tugOfWar: {
      name: "綱引き",
      center: at(0.5, 0, -82.5), halfX: 15, halfZ: 7, button: 5, rope: 8,
      spawns: [at(-8.5, 0, -82.5), at(9.5, 0, -82.5)],
      fallY: yAt(-6),
    },
    // [ctf] キャプチャー・ザ・フラッグ : 向かい合う 2 つの城と野原。左右対称。flags は旗の足元
    //   実座標 x -30〜30 / z -124〜-98 / 床 y 99。赤旗 (-25.5, 100, -110.5) / 青旗 (26.5, 100, -110.5)
    ctf: {
      name: "キャプチャー・ザ・フラッグ",
      center: at(0.5, 0, -110.5), halfX: 30, halfZ: 13,
      spawns: [at(-25.5, 0, -103.5), at(26.5, 0, -103.5)],
      flags: [at(-25.5, 0, -110.5), at(26.5, 0, -110.5)],
      touch: 1.9,                          // 旗に触れたと判定する水平距離
      fallY: yAt(-6),
    },
    // [teamPvp] チームPvP : 夜の工場跡。コンテナと木箱で通路を作った左右対称の部屋
    //   実座標 x -111〜-71 / z -20〜20 / 床 y 99
    teamPvp: {
      name: "チームPvP",
      center: at(-90.5, 0, 0.5), half: 20,
      spawns: [at(-107.5, 0, 0.5), at(-73.5, 0, 0.5)],
      fallY: yAt(-6),
    },
    // [coreDefense] 4チーム・コア防衛戦 : 陸続きの正方形。四隅が拠点、中央の広場でダイヤが手に入る
    //   実座標 x 68〜112 / z -22〜22 / 床 y 99。赤 (-x, -z) 青 (+x, +z) 黄 (+x, -z) 緑 (-x, +z)
    coreDefense: {
      name: "コア防衛戦",
      center: at(90.5, 0, 0.5), half: 22, plaza: 3,
      spawns: [at(77.5, 0, -12.5), at(103.5, 0, 13.5), at(103.5, 0, -12.5), at(77.5, 0, 13.5)],
      cores: [at(73.5, 0, -16.5), at(107.5, 0, 17.5), at(107.5, 0, -16.5), at(73.5, 0, 17.5)],
      shops: [at(71.5, 0, -12.5), at(109.5, 0, 13.5), at(109.5, 0, -12.5), at(71.5, 0, 13.5)],
      fallY: yAt(-6),
    },
    // [koth] キング・オブ・ザ・ヒル : 四隅がスポーン、中央の 5 x 5 が占領エリア
    //   実座標 x 72〜108 / z 42〜78 / 床 y 99
    koth: {
      name: "キング・オブ・ザ・ヒル",
      center: at(90.5, 0, 60.5), half: 18, hill: 2,          // hill = 占領エリアの幅の半分 (2 なら 5 x 5)
      spawns: [at(76.5, 0, 46.5), at(104.5, 0, 74.5), at(104.5, 0, 46.5), at(76.5, 0, 74.5)],
      fallY: yAt(-6),
    },
  },

  // ---- 各ゲームの数値 ----
  bombTag: { fuseSec: 15, tagbackSec: 1, twoBombsFrom: 8 },   // 爆発まで / やり返し禁止 / この人数以上で爆弾 2 個
  knockout: { shrinkSec: 15, shrink: 2, warnSec: 3, power: 12, lift: 5 },   // power, lift = ノックバック棒の強さ
  pvpSafeSec: 5,             // PvPサバイバルの散開タイム
  redLight: { greenSec: [3, 5], redSec: [2, 3], graceMs: 400, moveLimit: 0.3 },   // 赤になってからの猶予 / 脱落になる移動距離
  colorDash: { limitSec: [4, 3.5, 3, 2.5, 2], safeTiles: [10, 9, 8, 7, 6], dropSec: 3 },   // ラウンドごとの猶予と安全な床の枚数
  ox: { questions: 4, answerSec: 10, revealSec: 4, calcPool: 40 },    // 出題数 / 回答時間 / 発表から次まで / 計算問題の枠
  tntRun: { breakMs: 500, startMs: 1000 },                             // 踏んでから消えるまで / START! から消え始めるまで
  // レーザー: 体力 / 1 回のダメージ / 無敵時間 / 速さ (マス毎秒) と出現間隔は [開始時, 終了時]
  laser: { hp: 100, damage: 25, invulnMs: 600, speed: [6, 10], everyMs: [3200, 1500], warnMs: 1200, block: "Red Neon", warnBlock: "Orange Neon" },

  // ---- 部屋ごとの雰囲気 ----
  // sky = 空と遠くの霧の色 / light = 日差しの色 / fog = 霧で見えなくなる距離 (ブロック) / music = BGM (公式の曲名)。不要な項目は消してよい
  moods: {
    bomb: { sky: "#33200f", light: "#ffdcb0", music: "Enemy Marked" },                                              // 火薬倉庫
    parkourRace: { sky: "#a9dcff", music: "raise-the-sails-152124" },                                               // 青空の浮島
    knockout: { sky: "#451207", light: "#ffc09a", music: "Molten Rift" },                                           // 溶岩の処刑台
    maze: { sky: "#2a3a2c", light: "#b5cbb0", fog: 26, music: "Shuffling Crypt" },                                  // 霧の古代遺跡
    pvp: { sky: "#e3bd80", light: "#ffeac4", music: "Epic1" },                                                      // 砂岩のコロッセオ
    colorDash: { sky: "#1a0533", music: "Juhani Junkala [Retro Game Music Pack] Level 2" },                         // ネオンのディスコ
    redLight: { sky: "#a8dcff", music: "Mojo Productions - The Sneaky" },                                           // 校庭
    ox: { sky: "#2a0f3d", music: "Mojo Productions - Sneaky Jazz" },                                                // クイズ番組のスタジオ
    tntRun: { sky: "#40120a", light: "#ffd0a8", music: "Wild Infernos" },                                           // 火薬の塔
    laser: { sky: "#04141c", light: "#c4f0ff", music: "LonePeakMusic-Highway-1" },                                  // 近未来の研究所
    finalPvp: { sky: "#2a0508", light: "#ffdcae", music: "Epic2" },                                                 // 金と真紅の決戦場
    finalParkour: { sky: "#ff9f6e", light: "#ffe0c4", music: "the-epic-adventure-131399" },                         // 夕焼けの天空神殿
    tugOfWar: { sky: "#b8e2ff", music: "happy" },                                                                   // 運動会
    ctf: { sky: "#bfe4ff", music: "corsairs-studiokolomna-main-version-23542-02-33" },                              // 2 つの城と野原
    teamPvp: { sky: "#2b3038", light: "#d3dbe6", music: "battle-ship-111902" },                                     // 夜の工場跡
    coreDefense: { sky: "#141c26", light: "#dbe8ff", music: "Tower of Doom" },                                      // 地下の鉱山
    koth: { sky: "#38214f", light: "#ffeccb", music: "Heroic-Demise-New" },                                         // 王の広間
  },

  // ---- チーム戦の数値 ----
  team: { respawnSec: 3, protectMs: 1500 },                            // 復活までの秒数 / 復活直後の無敵時間
  tug: { pull: 40, suddenPull: 5, suddenSec: 20, clickMs: 60 },        // 勝ちになる差 / 延長で先に押す回数 / 延長の上限 / 連打の最短間隔
  ctf: { points: 2, suddenSec: 60 },                                   // 先取する点 / 延長の上限
  teamPvpSafeSec: 3,                                                   // チームPvPの開始直後の無敵時間
  koth: { suddenSec: 45 },                                             // 延長の上限
  core: {
    hp: 10, hitMs: 700, coreMs: 400,                                   // コアの HP / 1 人が続けて削れる間隔 / 1 つのコアが続けて削られる間隔
    goldEverySec: 4, diamondEverySec: 4,                               // 鉄は毎秒 1。金とダイヤ (中央広場にいる間) は何秒ごとに 1 か
    killIron: 5, killGold: 2,                                          // キル報酬
    shopRange: 11, buildHeight: 4,                                     // ショップを使える拠点からの距離 / 建築できる高さ
  },
}


// ======================================================================
//  2. ゲームレジストリ
//     ゲームオブジェクトを push するだけで抽選に加わる (書き方は 12 章の実例を参照)
//       { id, name, category, arena, init, tick, onEliminate, cleanup }      arena は CFG.arenas のキー
//       任意: prepare, onTimeout, onKill, onHit, rule, timeLimitSec, minPlayers, maxPlayers
//       チーム戦など: onDeath, onRespawn, onClick, onUse, onBuy, canChange, onChange, onExplode, button
// ======================================================================

const GAMES_TYPE_A = []   // 一定人数残り
const GAMES_TYPE_B = []   // 全員生存制
const GAMES_TEAM_2 = []   // 2 チーム戦
const GAMES_TEAM_4 = []   // 4 チーム戦
const GAMES_FINAL = []    // 1 対 1 最終戦


// ======================================================================
//  3. 共通基盤
// ======================================================================

const ERR = { seen: {}, list: [] }

function logError(where, e) {
  const msg = where + ": " + (e && e.message ? e.message : String(e))
  if (ERR.seen[msg]) {
    ERR.seen[msg]++
    return
  }
  if (ERR.list.length >= 60) return
  ERR.seen[msg] = 1
  ERR.list.push(msg)
  if (CFG.debugLog) {
    try { api.log("[DG] " + msg) } catch (_) { /* ログ自体の失敗は無視 */ }
  }
}

// すべての API 呼び出しはこの関数を通す。失敗しても undefined を返して進行を止めない。
function call(name, ...args) {
  try {
    return api[name](...args)
  } catch (e) {
    logError(name, e)
    return undefined
  }
}

function callOr(fallback, name, ...args) {
  const v = call(name, ...args)
  return v === undefined || v === null ? fallback : v
}

// 自前の処理を例外から守る
function guard(where, fn, fallback) {
  try {
    return fn()
  } catch (e) {
    logError(where, e)
    return fallback
  }
}

function nowMs() {
  const t = call("now")
  return typeof t === "number" ? t : Date.now()
}

const floor3 = (p) => [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])]
const add3 = (p, dx, dy, dz) => [p[0] + dx, p[1] + dy, p[2] + dz]
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)]

function shuffled(arr) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const t = a[i]
    a[i] = a[j]
    a[j] = t
  }
  return a
}

// ---- タイマー ----
const TIMERS = []

function later(ms, fn, tag) {
  TIMERS.push({ at: nowMs() + ms, fn, tag: tag || "" })
}

function cancelTimers(tag) {
  for (let i = TIMERS.length - 1; i >= 0; i--) {
    if (TIMERS[i].tag === tag) TIMERS.splice(i, 1)
  }
}

function tickTimers(now) {
  if (!TIMERS.length) return
  const due = []
  for (let i = TIMERS.length - 1; i >= 0; i--) {
    if (TIMERS[i].at <= now) due.push(TIMERS.splice(i, 1)[0])
  }
  due.sort((a, b) => a.at - b.at)
  for (const t of due) guard("timer:" + t.tag, t.fn)
}

// ---- 文字表示 ----
const COL = {
  red: "#ff4040", gold: "#ffcc33", white: "#ffffff", gray: "#a8a8a8",
  green: "#66e066", blue: "#66b3ff", dark: "#c01818",
}

function txt(str, color, size, bold) {
  const style = { color: color || COL.white }
  if (size) style.fontSize = size + "px"
  if (bold) style.fontWeight = "700"
  return { str: String(str), style }
}

function say(pid, message, color) {
  call("sendMessage", pid, message, { color: color || COL.white })
}

function sayAll(message, color) {
  call("broadcastMessage", message, { color: color || COL.white })
}

function sound(pid, name, vol, rate) {
  call("playSound", pid, name, vol === undefined ? 0.6 : vol, rate === undefined ? 1 : rate)
}

function soundAll(name, vol, rate) {
  call("broadcastSound", name, vol === undefined ? 0.6 : vol, rate === undefined ? 1 : rate)
}

// 画面中央の表示。upper は大きい文字、lower は小さい文字。ms 後に自動で消える。
// size は [upper の文字サイズ, lower の文字サイズ]。upper には txt() の配列も渡せる (途中で色を変えたい時)
function center(pid, upper, lower, ms, color, size) {
  const st = P[pid]
  if (!st) return
  const z = size || [34, 18]
  setOpt(pid, "middleTextUpper", Array.isArray(upper) ? upper : upper ? [txt(upper, color || COL.white, z[0], true)] : "")
  setOpt(pid, "middleTextLower", lower ? [txt(lower, COL.white, z[1])] : "")
  st.centerUntil = nowMs() + (ms || 2500)
}

function clearCenter(pid) {
  setOpt(pid, "middleTextUpper", "")
  setOpt(pid, "middleTextLower", "")
  P[pid].centerUntil = 0
}

function centerAll(upper, lower, ms, color, size) {
  for (const pid in P) center(pid, upper, lower, ms, color, size)
}

// 粒が飛び散る演出
function burst(p, minColor, maxColor) {
  call("playParticleEffect", {
    dir1: [-3, 4, -3], dir2: [3, 8, 3],
    pos1: [p[0] - 1, p[1] + 1, p[2] - 1], pos2: [p[0] + 1, p[1] + 3, p[2] + 1],
    texture: "square_particle", minLifeTime: 0.6, maxLifeTime: 1.4, minEmitPower: 1, maxEmitPower: 2,
    minSize: 0.12, maxSize: 0.3, manualEmitCount: 60, gravity: [0, -9, 0],
    colorGradients: [{ timeFraction: 0, minColor, maxColor }],
    velocityGradients: [{ timeFraction: 0, factor: 1, factor2: 1 }], blendMode: 1, hideDist: 90,
  })
}

// 値が変わった時だけ送るクライアントオプション設定
function setOpt(pid, option, value) {
  const st = P[pid]
  if (!st) return
  const key = JSON.stringify(value)
  if (st.opt[option] === key) return
  st.opt[option] = key
  call("setClientOption", pid, option, value)
}


// ======================================================================
//  4. プレイヤー / DB 保存 / コイン / ミッション / ランキング
// ======================================================================

// P[pid].mode
//   "lobby"     試合外のロビー待機        "alive"   本戦の生存者
//   "spectator" 観戦エリア (脱落 / 途中参加)  "waiting" 試合中にロビーで待機
// P[pid].zone  "lobby" | "deck" | "parkour" | "pvp" | "stage"
const P = {}

const DB_KEY = "dg_save_v1"
const RANK_KEY = "dg_rank_v1"

function emptySave() {
  return {
    c: 0,        // コイン
    w: 0,        // 優勝回数
    k: 0,        // 総キル数
    r: 0,        // 突破ラウンド数
    t: [], e: "",           // 購入済み称号 / 装備中の称号
    o: [], h: "", s: "",    // 購入済みコスメ / 装備中の帽子 / 装備中の移動速度
    g: [], ge: "",          // 購入済み観戦 PvP 装備 / 選択中の装備
    d: 0, m: {}, f: [],     // ミッションの日付 / 進捗 / 達成済み
  }
}

function ensurePlayer(pid) {
  if (P[pid]) return P[pid]
  const st = {
    pid,
    name: String(callOr("Player", "getEntityName", pid)),
    dbId: String(callOr(pid, "getPlayerDbId", pid)),
    save: emptySave(), loaded: false, loadRetryAt: 0, dirty: false, savedAt: 0,
    mode: "lobby", zone: "lobby",
    opt: {}, shopSig: {}, centerUntil: 0,
    tpAt: 0, protectUntil: 0, deathAt: 0, hitBy: null, goalReadyAt: 0, npcAt: 0,
    team: -1, benched: false,      // team = チーム戦での番号 (TEAMS) / benched = 倒されて、観戦デッキで結果を待っている
    locked: false, cp: 0,          // cp = タワーアスレで到達したチェックポイント (0 = スタート)
  }
  P[pid] = st
  loadSave(st)
  return st
}

function numOr(v, d) {
  return typeof v === "number" && isFinite(v) ? v : d
}

function loadSave(st) {
  let raw
  try {
    raw = api.getPlayerDbValue(st.pid, DB_KEY)
  } catch (e) {
    // 読めない間は保存もしない (既存データの上書き消失を防ぐ)
    logError("getPlayerDbValue", e)
    st.loadRetryAt = nowMs() + 3000
    return
  }
  const pending = st.save
  const s = emptySave()
  if (raw === null || raw === undefined || raw === "") {
    s.c = CFG.startCoins
  } else {
    try {
      const d = JSON.parse(String(raw))
      s.c = Math.max(0, Math.floor(numOr(d.c, 0)))
      s.w = numOr(d.w, 0)
      s.k = numOr(d.k, 0)
      s.r = numOr(d.r, 0)
      s.d = numOr(d.d, 0)
      for (const key of ["t", "o", "g", "f"]) if (Array.isArray(d[key])) s[key] = d[key]
      for (const key of ["e", "h", "s", "ge"]) if (typeof d[key] === "string") s[key] = d[key]
      if (d.m && typeof d.m === "object") s.m = d.m
    } catch (e) {
      logError("saveData", e)
      call("setPlayerDbValue", st.pid, DB_KEY + "_bak", String(raw))
    }
  }
  // 読み込み前に得た分を合算する
  s.c += pending.c
  s.w += pending.w
  s.k += pending.k
  s.r += pending.r
  st.save = s
  st.loaded = true
  st.dirty = true
  if (PENDING_PAY[st.dbId]) {
    const pay = PENDING_PAY[st.dbId]
    delete PENDING_PAY[st.dbId]
    addCoins(st.pid, pay.amount, pay.label)
  }
  applyTitle(st.pid)
  syncShop(st.pid)
}

function savePlayer(st, force) {
  if (!st.loaded || !st.dirty) return
  const now = nowMs()
  if (!force && now - st.savedAt < 3000) return
  try {
    api.setPlayerDbValue(st.pid, DB_KEY, JSON.stringify(st.save))
    st.dirty = false
    st.savedAt = now
  } catch (e) {
    logError("setPlayerDbValue", e)
  }
  updateRank(st)
}

function saveAll(force) {
  for (const pid in P) savePlayer(P[pid], force)
}

// ---- コイン ----
const PENDING_PAY = {}   // 退出中の人への未払い分 (再参加時に渡す)

function addCoins(pid, amount, label) {
  const st = P[pid]
  if (!st || !amount) return
  st.save.c = Math.max(0, st.save.c + Math.floor(amount))
  st.dirty = true
  if (label) {
    say(pid, (amount > 0 ? "+" : "") + amount + " Coins  (" + label + ")", amount > 0 ? COL.gold : COL.gray)
  }
  syncShop(pid)
}

function spendCoins(pid, amount) {
  const st = P[pid]
  if (!st || !st.loaded || st.save.c < amount) return false
  st.save.c -= amount
  st.dirty = true
  return true
}

// 退出済みでも受け取れる支払い
function payByDbId(dbId, amount, label) {
  for (const pid in P) {
    if (P[pid].dbId === dbId) {
      addCoins(pid, amount, label)
      savePlayer(P[pid], true)
      return
    }
  }
  const cur = PENDING_PAY[dbId]
  PENDING_PAY[dbId] = { amount: (cur ? cur.amount : 0) + amount, label }
}

// ---- デイリーミッション ----
const MISSIONS = [
  { id: "round3", type: "round", goal: 3, reward: 150, name: "3ラウンド突破する", icon: "Iron Boots" },
  { id: "kill3", type: "kill", goal: 3, reward: 120, name: "PvPで3キルする", icon: "Iron Sword" },
  { id: "parkour2", type: "parkour", goal: 2, reward: 80, name: "脱落者アスレを2回クリアする", icon: "Block of Gold" },
  { id: "bet1", type: "bet", goal: 1, reward: 200, name: "優勝予想を的中させる", icon: "Gold Trophy" },
  { id: "win1", type: "win", goal: 1, reward: 300, name: "デスゲームで優勝する", icon: "Diamond Trophy" },
]

function missionDay() {
  return Math.floor((nowMs() + CFG.missionResetHourOffset * 3600000) / 86400000)
}

function refreshMissionDay(st) {
  const day = missionDay()
  if (st.save.d === day) return false
  st.save.d = day
  st.save.m = {}
  st.save.f = []
  st.dirty = true
  return true
}

function progressMission(pid, type, amount) {
  const st = P[pid]
  if (!st) return
  refreshMissionDay(st)
  for (const m of MISSIONS) {
    if (m.type !== type || st.save.f.indexOf(m.id) >= 0) continue
    st.save.m[m.id] = Math.min(m.goal, numOr(st.save.m[m.id], 0) + (amount || 1))
    st.dirty = true
    if (st.save.m[m.id] >= m.goal) {
      st.save.f.push(m.id)
      say(pid, "[ミッション達成] " + m.name, COL.green)
      sound(pid, "exp_levelup", 0.7, 1)
      addCoins(pid, m.reward, "ミッション報酬")
    }
  }
  syncShop(pid)
}

// ---- ランキング (ロビー DB に上位 10 人を保存) ----
const RANK = { loaded: false, dirty: false, savedAt: 0, w: [], c: [] }

function loadRank() {
  let raw
  try {
    raw = api.getLobbyDbValue(RANK_KEY)
  } catch (e) {
    logError("getLobbyDbValue", e)
    return
  }
  RANK.loaded = true
  if (!raw) return
  guard("rankData", () => {
    const d = JSON.parse(String(raw))
    if (Array.isArray(d.w)) RANK.w = d.w
    if (Array.isArray(d.c)) RANK.c = d.c
  })
}

function putRank(list, st, value) {
  const i = list.findIndex((r) => r[0] === st.dbId)
  if (i >= 0) {
    if (list[i][2] === value && list[i][1] === st.name) return false
    list.splice(i, 1)
  }
  if (value > 0) list.push([st.dbId, st.name, value])
  list.sort((a, b) => b[2] - a[2])
  if (list.length > 10) list.length = 10
  return true
}

function updateRank(st) {
  if (!RANK.loaded) return
  const a = putRank(RANK.w, st, st.save.w)
  const b = putRank(RANK.c, st, st.save.c)
  if (a || b) RANK.dirty = true
}

function tickRank(now) {
  if (!RANK.loaded) {
    loadRank()
    if (RANK.loaded) RANK.dirty = true
    return
  }
  if (!RANK.dirty || now - RANK.savedAt < 5000) return
  RANK.dirty = false
  RANK.savedAt = now
  call("setLobbyDbValue", RANK_KEY, JSON.stringify({ w: RANK.w, c: RANK.c }))
  refreshRankBoards()
}

// ---- 管理者判定 ----
function isAdmin(pid) {
  const st = P[pid]
  if (!st) return false
  if (CFG.adminDbIds.indexOf(st.dbId) >= 0) return true
  try {
    if (api.ownerDbId && api.ownerDbId === st.dbId) return true
    return api.getClientOption(pid, "canEditCode") === true
  } catch (_) {
    return false   // 権限を確認できない場合は一般プレイヤーとして扱う
  }
}


// ======================================================================
//  5. 称号 / コスメ / 装備 / ショップ
// ======================================================================

const TITLES = [
  { id: "challenger", name: "挑戦者", cost: 100, color: "#c8c8c8", icon: "Stone Sword" },
  { id: "survivor", name: "生存者", cost: 300, color: "#66e066", icon: "Iron Chestplate" },
  { id: "prophet", name: "予言者", cost: 1000, color: "#c080ff", icon: "Beacon" },
  { id: "pvpdemon", name: "PvPの鬼", cost: 1500, color: "#ff5050", icon: "Diamond Sword" },
  { id: "overlord", name: "デスゲームの覇者", cost: 3000, color: "#ffcc33", icon: "Gold Trophy" },
  { id: "tycoon", name: "大富豪", cost: 5000, color: "#66d9ff", icon: "Block of Diamond" },
]

const COSMETICS = [
  { id: "speed1", kind: "speed", name: "移動速度アップ I", cost: 500, mult: 1.2, icon: "Speed", note: "ロビーでの移動速度 x1.2" },
  { id: "speed2", kind: "speed", name: "移動速度アップ II", cost: 1200, mult: 1.4, icon: "Speed", note: "ロビーでの移動速度 x1.4" },
  { id: "hat_red", kind: "hat", name: "深紅の結晶", cost: 600, block: "Red Glass", icon: "Red Glass", note: "ロビーで頭上に赤い結晶が浮かぶ" },
  { id: "hat_gold", kind: "hat", name: "黄金の冠石", cost: 2000, block: "Block of Gold", icon: "Block of Gold", note: "ロビーで頭上に金塊が浮かぶ" },
]

// 防具スロット: 46 頭 / 47 胴 / 48 手 / 49 脚 / 50 足
const GEAR = [
  {
    id: "", name: "標準装備", cost: 0, icon: "Wood Sword", note: "木の剣 + 木の防具",
    items: [[0, "Wood Sword"], [47, "Wood Chestplate"], [49, "Wood Leggings"]],
  },
  {
    id: "iron", name: "鉄騎士セット", cost: 600, icon: "Iron Sword", note: "鉄の剣 + 鉄の胴と脚",
    items: [[0, "Iron Sword"], [47, "Iron Chestplate"], [49, "Iron Leggings"]],
  },
  {
    id: "archer", name: "弓兵セット", cost: 900, icon: "Iron Bow", note: "石の剣 + 鉄の弓 + 矢32本 + 木の防具",
    items: [[0, "Stone Sword"], [1, "Iron Bow"], [2, "Arrow", 32], [47, "Wood Chestplate"], [49, "Wood Leggings"]],
  },
  {
    id: "duelist", name: "決闘者セット", cost: 2500, icon: "Diamond Sword", note: "ダイヤの剣 + 鉄の防具一式",
    items: [[0, "Diamond Sword"], [46, "Iron Helmet"], [47, "Iron Chestplate"], [48, "Iron Gauntlets"], [49, "Iron Leggings"], [50, "Iron Boots"]],
  },
]

const byId = (list, id) => list.find((x) => x.id === id) || null

// items: [[スロット, アイテム名, 個数, 属性]]  個数と属性は省略できる
function giveKit(pid, items) {
  for (const it of items) {
    call("setItemSlot", pid, it[0], it[1], it.length > 2 ? it[2] : null, it[3])
  }
  call("setSelectedInventorySlotI", pid, 0)
}

function applyTitle(pid) {
  const st = P[pid]
  if (!st) return
  const t = byId(TITLES, st.save.e)
  const team = TEAMS[st.team]
  const tag = (str, color) => ({ str, style: { color, fontWeight: "700" } })
  const content = []
  if (team) content.push(tag("[" + team.name + "] ", team.color))
  if (t) content.push(tag("[" + t.name + "] ", t.color))
  content.push(team ? tag(st.name, team.color) : { str: st.name, style: { color: COL.white } })
  call("setTargetedPlayerSettingForEveryone", pid, "nameTagInfo", content.length > 1 ? { content } : null, true)
}

// チーム戦のチーム。番号の順に割り当てる (2 チーム戦は赤と青だけ)。dye はブロックと防具の色名
const TEAMS = [
  { name: "赤", color: "#ff5a5a", rgb: [230, 40, 40], dye: "Red" },
  { name: "青", color: "#5aa8ff", rgb: [50, 110, 240], dye: "Blue" },
  { name: "黄", color: "#ffd84a", rgb: [240, 200, 40], dye: "Yellow" },
  { name: "緑", color: "#62e062", rgb: [80, 220, 80], dye: "Lime" },
]

// 名札をチームの色にする。-1 で元に戻す
function setTeam(pid, i) {
  if (!P[pid] || P[pid].team === i) return
  P[pid].team = i
  applyTitle(pid)
}

const inLobbyArea = (st) => st.zone === "lobby"

// ロビー専用の特典。本戦と観戦エリアでは外す。
function applyLobbyPerks(pid) {
  const st = P[pid]
  if (!st) return
  const speed = byId(COSMETICS, st.save.s)
  setOpt(pid, "speedMultiplier", st.locked ? 0 : inLobbyArea(st) && speed ? speed.mult : 1)
  setOpt(pid, "jumpAmount", st.locked ? 0 : 8)
  const hat = byId(COSMETICS, st.save.h)
  const want = inLobbyArea(st) && hat ? hat.block : ""
  if (st.hatOn === want || (!want && !st.hatOn)) return
  st.hatOn = want
  if (want) {
    call("updateEntityNodeMeshAttachment", pid, "HeadMesh", "BloxdBlock", { blockName: want, size: 0.35 }, [0, 0.9, 0], [0, 0, 0])
  } else {
    call("updateEntityNodeMeshAttachment", pid, "HeadMesh", null)
  }
}

// 開始前演出の間、移動とジャンプを止める
function setMoveLock(pid, on) {
  if (!P[pid]) return
  P[pid].locked = on
  applyLobbyPerks(pid)
}

// ゲーム中だけ変えるクライアントオプション。place() でエリアを移す時に必ずここの値へ戻す。
const GAME_OPTS = { healthRegenAmount: 0.05, cameraTint: null, canChange: (pid) => isAdmin(pid) }

// 部屋の雰囲気 (CFG.moods)。key が空なら元の空と無音に戻す
const MOOD_OPTS = { music: null, fogColourOverride: null, fogOnSkybox: false, fogBlockDistanceOverride: null, skyLightColourOverride: null }

function applyMood(pid, key) {
  const st = P[pid]
  const m = CFG.moods[key] || {}
  const want = { music: m.music, fogColourOverride: m.sky, fogOnSkybox: !!m.sky, fogBlockDistanceOverride: m.fog, skyLightColourOverride: m.light }
  for (const k in MOOD_OPTS) {
    const v = want[k] === undefined ? MOOD_OPTS[k] : want[k]
    if (st && (st.opt[k] !== undefined || v !== MOOD_OPTS[k])) setOpt(pid, k, v)
  }
}

function resetGameOpts(pid) {
  const st = P[pid]
  if (!st) return
  for (const k in GAME_OPTS) {
    const v = GAME_OPTS[k]
    if (st.opt[k] !== undefined) setOpt(pid, k, typeof v === "function" ? v(pid) : v)
  }
}

// お互いの姿を見えなくしている組み合わせ。HIDDEN[a][b] = true なら a と b は見えない
const HIDDEN = {}

function setPairHidden(a, b, hide) {
  if (!!(HIDDEN[a] && HIDDEN[a][b]) === hide) return
  for (const [x, y] of [[a, b], [b, a]]) {
    HIDDEN[x] = HIDDEN[x] || {}
    if (hide) HIDDEN[x][y] = true
    else delete HIDDEN[x][y]
    if (P[x] && P[y]) call("setOtherEntitySetting", x, y, "canSee", !hide)
  }
}

function revealPlayer(pid) {
  for (const q of Object.keys(HIDDEN[pid] || {})) setPairHidden(pid, q, false)
  delete HIDDEN[pid]
}

// ---- ショップ定義 ----
function setupShop() {
  const cat = (key, title, prio, desc) =>
    call("configureShopCategory", key, { customTitle: title, sortPriority: prio, description: desc })

  call("createShopItem", "join", "deck", {
    image: "eye", customTitle: "[観戦エリアへ行く]", buyButtonText: "移動する", sortPriority: 2,
    description: "上空の観戦席、脱落者アスレ、脱落者PvP、優勝予想ベットで遊べます",
  })
  call("createShopItem", "join", "lobby", {
    image: "house", customTitle: "[ロビーで待つ]", buyButtonText: "移動する", sortPriority: 1,
    description: "次の試合が始まるまでメインロビーで待機します",
  })
  cat("join", "観戦 / 待機", 60, "試合中の居場所を選べます")

  CFG.betAmounts.forEach((amount, i) => {
    call("createShopItem", "bet", "bet" + amount, {
      image: "Gold Trophy", amount, customTitle: amount + " Coins を賭ける",
      buyButtonText: "賭ける", canBuy: false, sortPriority: 10 - i,
      description: "優勝すると思う生存者を選んでください",
      userInput: { type: "dropdown", dropdownOptions: [BET_NONE], shouldResetSelectionOnOptionsChange: true },
    })
  })
  cat("bet", "優勝予想ベット", 50, "早く賭けるほど高倍率。最終戦の開始直前まで受付")

  TITLES.forEach((t, i) => {
    call("createShopItem", "titles", t.id, {
      image: t.icon, customTitle: [txt("[" + t.name + "]", t.color, 0, true)], buyButtonText: t.cost + " Coins",
      description: "名前とチャットに称号が付きます", sortPriority: 100 - i,
    })
  })
  cat("titles", "称号", 40, "装備中の称号をもう一度押すと外れます")

  COSMETICS.forEach((c, i) => {
    call("createShopItem", "cosmetics", c.id, {
      image: c.icon, customTitle: c.name, buyButtonText: c.cost + " Coins", description: c.note, sortPriority: 100 - i,
    })
  })
  cat("cosmetics", "ロビーコスメ", 30, "ロビーにいる間だけ有効です")

  GEAR.forEach((g, i) => {
    call("createShopItem", "gear", "gear_" + g.id, {
      image: g.icon, customTitle: g.name, buyButtonText: g.cost + " Coins", description: g.note, sortPriority: 100 - i,
    })
  })
  cat("gear", "観戦PvP装備", 20, "脱落者専用PvPアリーナで使う装備です")

  MISSIONS.forEach((m, i) => {
    call("createShopItem", "missions", m.id, {
      image: m.icon, customTitle: m.name, buyButtonText: "0 / " + m.goal, canBuy: false,
      description: "報酬 " + m.reward + " Coins (達成すると自動で受け取れます)", sortPriority: 100 - i,
    })
  })
  cat("missions", "ミッション", 10, "毎日 0 時にリセットされます")
}

// 個人ごとの表示 (価格 / 装備中 / 進捗)。変わった項目だけ送る。
function shopFor(pid, category, key, changes) {
  const st = P[pid]
  const id = category + "/" + key
  const sig = JSON.stringify(changes)
  if (st.shopSig[id] === sig) return
  st.shopSig[id] = sig
  call("updateShopItemForPlayer", pid, category, key, changes)
}

function ownButton(st, owned, equipped, cost) {
  if (equipped) return { buyButtonText: "装備中", isSelected: true, canBuy: true }
  if (owned) return { buyButtonText: "装備する", isSelected: false, canBuy: true }
  return { buyButtonText: cost + " Coins", isSelected: false, canBuy: st.save.c >= cost }
}

function syncShop(pid) {
  const st = P[pid]
  if (!st || !st.loaded || !BOOT.done) return
  const s = st.save
  for (const t of TITLES) shopFor(pid, "titles", t.id, ownButton(st, s.t.indexOf(t.id) >= 0, s.e === t.id, t.cost))
  for (const c of COSMETICS) {
    shopFor(pid, "cosmetics", c.id, ownButton(st, s.o.indexOf(c.id) >= 0, s.h === c.id || s.s === c.id, c.cost))
  }
  for (const g of GEAR) {
    shopFor(pid, "gear", "gear_" + g.id, ownButton(st, !g.cost || s.g.indexOf(g.id) >= 0, s.ge === g.id, g.cost))
  }
  for (const m of MISSIONS) {
    const done = s.f.indexOf(m.id) >= 0
    shopFor(pid, "missions", m.id, {
      buyButtonText: done ? "達成済み" : numOr(s.m[m.id], 0) + " / " + m.goal, isSelected: done, canBuy: false,
    })
  }
  const inMatch = M.phase !== "LOBBY"
  const free = inMatch && st.mode !== "alive"
  shopFor(pid, "join", "deck", { canBuy: free, buyButtonText: free ? "移動する" : inMatch ? "生存中" : "試合中のみ" })
  shopFor(pid, "join", "lobby", { canBuy: free, buyButtonText: free ? "移動する" : inMatch ? "生存中" : "試合中のみ" })
  const canBet = betOpen() && canPlayerBet(st)
  for (const amount of CFG.betAmounts) {
    shopFor(pid, "bet", "bet" + amount, { canBuy: canBet && s.c >= amount })
  }
}

function shopInfo(pid, message) {
  call("sendOverShopInfo", pid, message)
  say(pid, message, COL.gold)
}

// 未購入なら購入して装備、購入済みなら装備と解除を切り替える
function buyOrEquip(pid, item, owned, isOn, equip) {
  const st = P[pid]
  if (item.cost && owned.indexOf(item.id) < 0) {
    if (!spendCoins(pid, item.cost)) {
      shopInfo(pid, "コインが足りません (必要 " + item.cost + " / 所持 " + st.save.c + ")")
      return
    }
    owned.push(item.id)
    equip(true)
    shopInfo(pid, item.name + " を購入して装備しました")
    sound(pid, "cashRegister", 0.6, 1)
  } else {
    equip(!isOn)
    shopInfo(pid, item.name + (isOn ? " を外しました" : " を装備しました"))
  }
  st.dirty = true
  savePlayer(st, true)
  syncShop(pid)
}

function onShop(pid, category, key, userInput) {
  const st = P[pid]
  if (!st) return
  if (category === "core") {       // コア防衛戦の拠点ショップ (コインは使わない)
    if (M.ctx) runHook(M.ctx.game, "onBuy", M.ctx, pid, key)
    return
  }
  if (!st.loaded) {
    shopInfo(pid, "データを読み込み中です。少し待ってからお試しください")
    return
  }
  const s = st.save
  if (category === "titles") {
    const t = byId(TITLES, key)
    if (!t) return
    buyOrEquip(pid, t, s.t, s.e === t.id, (on) => { s.e = on ? t.id : "" })
    applyTitle(pid)
  } else if (category === "cosmetics") {
    const c = byId(COSMETICS, key)
    if (!c) return
    const slot = c.kind === "speed" ? "s" : "h"
    buyOrEquip(pid, c, s.o, s[slot] === c.id, (on) => { s[slot] = on ? c.id : "" })
    applyLobbyPerks(pid)
  } else if (category === "gear") {
    const g = byId(GEAR, String(key).replace("gear_", ""))
    if (!g) return
    buyOrEquip(pid, g, s.g, false, () => { s.ge = g.id })
    if (st.zone === "pvp") equipArena(pid)
  } else if (category === "bet") {
    placeBet(pid, Number(String(key).replace("bet", "")), userInput)
  } else if (category === "join") {
    if (M.phase === "LOBBY" || st.mode === "alive") {
      shopInfo(pid, "試合中の脱落者と途中参加者だけが使えます")
    } else if (key === "deck") {
      goDeck(pid)
    } else {
      st.mode = "waiting"
      place(pid, "lobby")
      say(pid, "次の試合が始まるまでロビーで待機します", COL.gray)
    }
  }
}


// ======================================================================
//  6. 戦闘管理  (同じグループの、味方ではない相手だけ攻撃できる)
// ======================================================================

// COMBAT[pid] = { group, mode, team }      team が同じ人どうしは攻撃できない (-1 はチームなし)
//   mode: "damage" 通常戦闘 / "push" ダメージなしで突き飛ばす / "touch" ダメージなしでゲームの onHit を呼ぶ
const COMBAT = {}

function setPair(a, b, on) {
  call("setOtherEntitySetting", a, b, "canAttack", on)
  call("setOtherEntitySetting", b, a, "canAttack", on)
}

const sameTeam = (a, b) => a.team >= 0 && a.team === b.team

function joinCombat(pid, group, mode, team) {
  if (!P[pid]) return
  leaveCombat(pid)
  const me = { group, mode: mode || "damage", team: typeof team === "number" ? team : -1 }
  for (const q in COMBAT) if (COMBAT[q].group === group && !sameTeam(COMBAT[q], me)) setPair(pid, q, true)
  COMBAT[pid] = me
  setOpt(pid, "invincible", false)
}

function leaveCombat(pid) {
  const c = COMBAT[pid]
  if (c) {
    delete COMBAT[pid]
    for (const q in COMBAT) if (COMBAT[q].group === c.group) setPair(pid, q, false)
  }
  setOpt(pid, "invincible", true)
}

// onPlayerDamagingOtherPlayer の本体
function judgeDamage(attacker, victim, withItem) {
  const a = COMBAT[attacker]
  const v = COMBAT[victim]
  if (!v) return "preventDamage"
  if (M.ctx && (M.ctx.down[attacker] || M.ctx.down[victim])) return "preventDamage"   // 倒されて復活を待っている
  if (attacker === victim) return v.mode === "damage" ? undefined : "preventDamage"
  if (!a || a.group !== v.group || sameTeam(a, v)) return "preventDamage"
  const now = nowMs()
  const sa = P[attacker]
  const sv = P[victim]
  if (!sa || !sv || now < sv.protectUntil) return "preventDamage"
  if (M.ctx && (M.ctx.pending[attacker] || M.ctx.pending[victim])) return "preventDamage"
  if (sv.zone === "stage" && !(M.ctx && M.ctx.started)) return "preventDamage"   // 開始前演出中は攻撃できない
  sa.protectUntil = 0   // 攻撃したら復活無敵は解除
  sv.hitBy = { pid: attacker, at: now }
  if (v.mode === "push" || (v.mode === "damage" && withItem === "Stick")) {      // ノックバック棒
    if (now - (sv.pushedAt || 0) >= 350) {
      sv.pushedAt = now
      const p = callOr(null, "getPosition", attacker)
      const q = callOr(null, "getPosition", victim)
      if (p && q) {
        const dx = q[0] - p[0]
        const dz = q[2] - p[2]
        const len = Math.max(0.1, Math.sqrt(dx * dx + dz * dz))
        const k = CFG.knockout
        call("applyImpulse", victim, (dx / len) * k.power, k.lift, (dz / len) * k.power)
        sound(victim, "hit1", 0.5, 1)
      }
    }
    return "preventDamage"
  }
  if (v.mode === "touch") {
    if (M.ctx) runHook(M.ctx.game, "onHit", M.ctx, attacker, victim)
    return "preventDamage"
  }
  return undefined
}

function healFull(pid) {
  call("setHealth", pid, 100)
}

function findKiller(pid, attacker) {
  const st = P[pid]
  if (attacker && attacker !== pid && P[attacker]) return attacker
  if (st && st.hitBy && nowMs() - st.hitBy.at < 8000 && P[st.hitBy.pid]) return st.hitBy.pid
  return null
}

// 死亡画面を出さずに、脱落または即時リスポーンとして処理する
function handleDeath(pid, attacker) {
  const st = P[pid]
  if (!st) return
  const now = nowMs()
  if (now - st.deathAt < 400) return
  st.deathAt = now
  const killer = findKiller(pid, attacker)
  st.hitBy = null
  if (st.zone === "pvp") {
    if (killer) creditKill(killer, pid, CFG.specKillReward, "アリーナでキル")
    st.protectUntil = now + 500
    later(0, () => { if (P[pid] && P[pid].zone === "pvp") place(pid, "pvp") }, "arena")
  } else if (st.mode === "alive" && M.phase === "PLAY" && M.ctx && M.ctx.started && !M.ctx.down[pid]) {
    if (killer) {
      creditKill(killer, pid, CFG.killReward, "本戦でキル")
      runHook(M.ctx.game, "onKill", M.ctx, killer, pid)
    }
    if (runHook(M.ctx.game, "onDeath", M.ctx, pid, killer) === true) return   // 復活などをゲーム側で処理した
    M.ctx.eliminate(pid, killer ? P[killer].name + " に倒された" : "倒れた")
  }
}

function creditKill(killer, victim, reward, label) {
  const st = P[killer]
  if (!st) return
  st.save.k++
  st.dirty = true
  addCoins(killer, reward, label)
  progressMission(killer, "kill", 1)
  sound(killer, "successfulBowHit", 0.7, 1)
  center(killer, "", (P[victim] ? P[victim].name : "相手") + " を倒した", 1500)
}


// ======================================================================
//  7. 自動建築
//     1 エリア = 1 グループ。グループは「座標 -> ブロック名」の関数で表し、
//     1 tick に CFG.build.blocksPerTick マスずつ走査して、違うブロックだけ置き換える。
//     未読み込みチャンク ("Unloaded") に当たったら、その場所で待って必ず続きから再開する。
//     ゲームの部屋 (fast) は同じブロックを長方形にまとめて一気に置き、読み込み済みの区画から先に建てる。
// ======================================================================

const BUILDER = { groups: [], job: null }   // job: 管理者コマンドで実行中の建築

// regions: [{ min: [x,y,z], max: [x,y,z], at: (x,y,z) => ブロック名 | null(触らない) }]
function enqueueBuild(key, regions, opts) {
  const o = opts || {}
  BUILDER.groups = BUILDER.groups.filter((g) => g.key !== key)
  let total = 0
  for (const r of regions) {
    total += (r.max[0] - r.min[0] + 1) * (r.max[1] - r.min[1] + 1) * (r.max[2] - r.min[2] + 1)
  }
  const g = {
    key, regions, total, label: o.label || key, priority: o.priority || 0, onDone: o.onDone || null,
    initiator: o.initiator || null, precheck: o.precheck || null, skipped: false, waitAt: null, ri: 0, pos: null, visited: 0, placed: 0,
    blockedAt: 0, retryAt: 0, failCount: 0,
    plan: o.plan || (o.fast ? makePlan(regions) : null), steps: null,
  }
  BUILDER.groups.push(g)
  BUILDER.groups.sort((a, b) => b.priority - a.priority)
  return g
}

function isBuilding(key) {
  return BUILDER.groups.some((g) => g.key === key)
}

// ---- 高速生成 ----
// 16 x 16 x 16 以内の区画に分ける。区画はチャンク (32 マス) をまたがないので、読み込み済みかどうかは 1 マス見れば分かる。
function makePlan(regions) {
  const tiles = []
  const cut = (lo, hi) => {
    const list = []
    for (let v = lo; v <= hi; v = (Math.floor(v / 16) + 1) * 16) list.push([v, Math.min(hi, Math.floor(v / 16) * 16 + 15)])
    return list
  }
  for (const r of regions) {
    for (const y of cut(r.min[1], r.max[1])) {
      for (const x of cut(r.min[0], r.max[0])) {
        for (const z of cut(r.min[2], r.max[2])) {
          tiles.push({ min: [x[0], y[0], z[0]], max: [x[1], y[1], z[1]], at: r.at, ops: null })
        }
      }
    }
  }
  return tiles
}

// 区画を「長方形 1 つ = 1 回の設置」の一覧 [min, max, ブロック名] に直す
function compileTile(t) {
  const [x0, y0, z0] = t.min
  const nx = t.max[0] - x0 + 1
  const ny = t.max[1] - y0 + 1
  const nz = t.max[2] - z0 + 1
  const cells = []
  const ops = []
  const add = (x, y, z, w, h, d, block) =>
    ops.push([[x0 + x, y0 + y, z0 + z], [x0 + x + w - 1, y0 + y + h - 1, z0 + z + d - 1], block])
  const idx = (x, y, z) => (y * nx + x) * nz + z
  // 各段で一番多いブロックを下地として先に敷く。同じ下地が続く段は 1 回にまとめる
  let from = 0
  let prev = null
  for (let y = 0; y <= ny; y++) {
    let base = null
    if (y < ny) {
      const count = {}
      let empty = false
      for (let x = 0; x < nx; x++) {
        for (let z = 0; z < nz; z++) {
          const b = t.at(x0 + x, y0 + y, z0 + z) || null
          cells.push(b)
          if (b) count[b] = (count[b] || 0) + 1
          else empty = true            // 触らないマスがある段には下地を敷かない
        }
      }
      if (!empty) base = Object.keys(count).reduce((a, b) => (count[b] > count[a] ? b : a))
    }
    if (y > 0 && base !== prev) {
      if (prev) add(0, from, 0, nx, y - from, nz, prev)
      from = y
    }
    prev = base
    if (base) for (let i = idx(0, y, 0); i < idx(0, y + 1, 0); i++) if (cells[i] === base) cells[i] = null
  }
  // 残りを z -> x -> y の順に広げて長方形にする
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      for (let z = 0; z < nz; z++) {
        const b = cells[idx(x, y, z)]
        if (!b) continue
        const same = (w, h, d) => {
          for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) for (let k = 0; k < d; k++) if (cells[idx(x + i, y + j, z + k)] !== b) return false
          return true
        }
        let d = 1
        let w = 1
        let h = 1
        while (z + d < nz && cells[idx(x, y, z + d)] === b) d++
        while (x + w < nx && same(w + 1, 1, d)) w++
        while (y + h < ny && same(w, h + 1, d)) h++
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) for (let k = 0; k < d; k++) cells[idx(x + i, y + j, z + k)] = null
        add(x, y, z, w, h, d, b)
      }
    }
  }
  t.ops = ops
}

// 戻り値は残りの設置回数。読み込み済みの区画だけを進め、未読み込みの区画は後回しにする
function stepPlan(g, budget, now) {
  if (!g.steps) g.steps = g.plan.map(() => 0)
  let left = 0
  let moved = false
  let wait = null
  for (let i = 0; i < g.plan.length; i++) {
    const t = g.plan[i]
    if (g.steps[i] < 0) continue
    left++
    if (budget <= 0) continue
    if (callOr("Unloaded", "getBlock", t.min[0], t.min[1], t.min[2]) === "Unloaded") {
      wait = wait || t.min
      continue
    }
    moved = true
    if (!t.ops) {
      if (call("isNearInterrupt") === true) budget = 0
      else compileTile(t)
    }
    while (budget > 0 && g.steps[i] < t.ops.length) {
      const [a, b, block] = t.ops[g.steps[i]]
      try {
        if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) api.setBlock(a[0], a[1], a[2], block)
        else api.setBlockRect(a, b, block)
        g.placed += (b[0] - a[0] + 1) * (b[1] - a[1] + 1) * (b[2] - a[2] + 1)
      } catch (e) {
        logError("build " + block, e)
        if (++g.failCount % 5 !== 0) {     // 一時的な失敗は 4 回まで、次の tick に同じ所からやり直す
          budget = 0
          break
        }
      }
      g.steps[i]++
      budget--
      if (budget % 20 === 0 && call("isNearInterrupt") === true) budget = 0
    }
    if (t.ops && g.steps[i] >= t.ops.length) {
      g.steps[i] = -1
      left--
    }
  }
  g.waitAt = moved ? null : wait
  g.blockedAt = moved || !wait ? 0 : g.blockedAt || now
  if (!left) g.ri = g.regions.length
  return budget
}

// 部屋の設計図は毎回同じなので、手の空いている tick に 1 区画ずつ先に計算しておく
const PLANS = {}

function roomPlan(key) {
  return PLANS[key] || (PLANS[key] = makePlan(ROOM_TEMPLATES[key](CFG.arenas[key])))
}

function warmPlans() {
  for (const key in ROOM_TEMPLATES) {
    if (!CFG.arenas[key]) continue
    const t = roomPlan(key).find((x) => !x.ops)
    if (t) return compileTile(t)
  }
}

// 部屋の場所が未読み込みの間だけ、一番近い 1 人の読み込み距離を最大 (4 チャンク) に広げる。
// 全員を広げないのは、性能の低い端末が重くなるのを避けるため。
let FAR_PID = null

function tickFarLoad() {
  const g = BUILDER.groups.find((x) => x.plan && x.blockedAt && x.waitAt)
  const active = M.phase === "INTER" || !!BUILDER.job
  if (FAR_PID && (!active || !P[FAR_PID])) {
    if (P[FAR_PID]) setOpt(FAR_PID, "minChunkAddDist", [2, 2])
    FAR_PID = null
  }
  if (FAR_PID || !active || !g) return
  let best = Infinity
  for (const pid in P) {
    const p = call("getPosition", pid)
    if (!p) continue
    const d = Math.max(Math.abs(p[0] - g.waitAt[0]), Math.abs(p[2] - g.waitAt[2]))
    if (d < best) {
      best = d
      FAR_PID = pid
    }
  }
  if (FAR_PID) setOpt(FAR_PID, "minChunkAddDist", [4, 4])
}

function tickBuilder() {
  tickFarLoad()
  if (!BUILDER.groups.length) return warmPlans()
  const now = nowMs()
  let budget = CFG.build.blocksPerTick
  let rects = CFG.build.rectsPerTick
  for (const g of BUILDER.groups.slice()) {
    if (g.retryAt > now) continue
    // ラウンド用の床や壁は、部屋そのものができてから。先に床を張ると、自作の部屋と間違えて壁が建たなくなる
    if (g.key.startsWith("stage:") && isBuilding("room:" + g.key.slice(6))) continue
    if (g.plan) {
      if (rects > 0 && checkBuild(g, now)) rects = stepPlan(g, rects, now)
    } else if (budget > 0 && checkBuild(g, now)) budget = stepBuild(g, budget, now)
    if (g.ri >= g.regions.length) {
      BUILDER.groups.splice(BUILDER.groups.indexOf(g), 1)
      if (g.onDone) guard("build:" + g.key, () => g.onDone(g))
    }
  }
  assistBuild(now)
}

// 建築前の確認。true なら建築を進めてよい
function checkBuild(g, now) {
  if (!g.precheck) return true
  const r = g.precheck(g)      // "wait" 未読み込み / "skip" 建てない / "go" 建てる
  if (r === "wait") {
    if (!g.blockedAt) g.blockedAt = now
    if (!g.plan) g.retryAt = now + 250
    return false
  }
  g.precheck = null
  g.waitAt = null
  g.blockedAt = 0
  if (r === "go") return true
  g.skipped = true
  g.ri = g.regions.length
  return false
}

function stepBuild(g, budget, now) {
  let sinceCheck = 0
  while (budget > 0 && g.ri < g.regions.length) {
    const r = g.regions[g.ri]
    if (!g.pos) g.pos = r.min.slice()
    const x = g.pos[0]
    const y = g.pos[1]
    const z = g.pos[2]
    const want = r.at(x, y, z)
    if (want) {
      let ok = false
      try {
        const cur = api.getBlock(x, y, z)
        if (cur === "Unloaded") {
          if (!g.blockedAt) g.blockedAt = now
          g.retryAt = now + 250
          return budget
        }
        if (cur !== want) {
          api.setBlock(x, y, z, want)
          g.placed++
        }
        ok = true
      } catch (e) {
        logError("build " + want, e)
      }
      if (!ok && ++g.failCount % 5 !== 0) {
        // 一時的な失敗は同じ座標を 4 回まで再試行する
        g.retryAt = now + 250
        return budget
      }
      g.blockedAt = 0
    }
    budget--
    g.visited++
    // 次のマスへ (z -> x -> y の順)
    if (++g.pos[2] > r.max[2]) {
      g.pos[2] = r.min[2]
      if (++g.pos[0] > r.max[0]) {
        g.pos[0] = r.min[0]
        if (++g.pos[1] > r.max[1]) {
          g.pos = null
          g.ri++
        }
      }
    }
    if (++sinceCheck >= 100) {
      sinceCheck = 0
      if (call("isNearInterrupt") === true) return 0
    }
  }
  return budget
}

// 建築先のチャンクが読み込まれない時、実行した管理者を近くまで運んで読み込ませる
function assistBuild(now) {
  const job = BUILDER.job
  if (!job || !job.pid || !P[job.pid] || P[job.pid].mode === "alive") return
  const g = BUILDER.groups.find((q) => q.initiator === job.pid && q.blockedAt)
  const goal = g && (g.waitAt || g.pos)
  if (goal && now - g.blockedAt >= CFG.build.assistAfterMs) {
    job.hold = [goal[0] + 0.5, goal[1] + 14, goal[2] + 0.5]
    job.holdKey = g.key
  }
  if (!job.hold) return
  if (!isBuilding(job.holdKey)) {
    job.hold = null
    return
  }
  call("setPosition", job.pid, job.hold[0], job.hold[1], job.hold[2])
  call("setVelocity", job.pid, 0, 0, 0)
  P[job.pid].tpAt = now
}

// areas: [{ key, label, regions, precheck? }] を順番に建て、すべて終わったら onFinish(job) を呼ぶ
function runBuildJob(pid, areas, onFinish) {
  const job = { pid: pid || null, left: areas.length, placed: 0, hold: null, holdKey: "" }
  BUILDER.job = job
  let total = 0
  areas.forEach((a, i) => {
    const g = enqueueBuild(a.key, a.regions, {
      label: a.label, priority: 10 - i, initiator: pid || null, precheck: a.precheck, plan: a.plan,
      onDone: (done) => {
        job.left--
        job.placed += done.placed
        const text = done.skipped ? " は既にあるため変更しませんでした" : " 完了"
        if (job.pid) say(job.pid, "[BUILD] " + done.label + text + " (" + (areas.length - job.left) + "/" + areas.length + ")", COL.gray)
        if (job.left > 0) return
        BUILDER.job = null
        onFinish(job)
        for (const q in P) if (P[q].zone === "lobby") place(q, "lobby")
        if (job.pid) say(job.pid, "[BUILD] 変更したブロック数: " + job.placed, COL.gray)
      },
    })
    total += g.total
  })
  if (pid) say(pid, "[BUILD] 対象 " + total + " マス / 1 tick あたり " + CFG.build.blocksPerTick, COL.gray)
}

function buildBusy(pid) {
  if (BUILDER.job && pid) say(pid, "[BUILD] すでに建築中です", COL.gray)
  return !!BUILDER.job
}

// 管理者コマンド !buildlobby の本体。何度実行しても壊れた部分だけを直す。
function startLobbyBuild(pid) {
  if (buildBusy(pid)) return false
  sayAll("[BUILD] ロビー・観戦エリアの建築を開始しました", COL.gold)
  runBuildJob(pid, [
    { key: "area:lobby", label: "メインロビー", regions: lobbyRegions() },
    { key: "area:deck", label: "観戦ロビー", regions: deckRegions() },
    { key: "area:parkour", label: "脱落者専用タワーアスレ", regions: parkourRegions() },
    { key: "area:arena", label: "脱落者専用PvPアリーナ", regions: arenaRegions() },
  ], (job) => {
    READY.lobby = true
    READY.deck = true
    sayAll("[BUILD] ロビー・観戦エリアの建築が完了しました！", COL.gold)
    resetNpcs()
    RANK.dirty = true
    if (job.pid) say(job.pid, "[BUILD] ゲームの部屋は、抽選で選ばれた時に自動で建ちます", COL.gray)
  })
  return true
}

// 管理者コマンド !buildrooms の本体。まだ無い部屋をすべて先に建てておく。
// !buildrooms <部屋のキー> と指定した時だけ、自作の部屋も上書きして建て直す。
function startRoomBuild(pid, only) {
  if (buildBusy(pid)) return false
  if (M.phase !== "LOBBY") {
    if (pid) say(pid, "[BUILD] 試合中は部屋を建築できません", COL.gray)
    return false
  }
  const keys = Object.keys(ROOM_TEMPLATES).filter((k) => CFG.arenas[k] && (!only || k.toLowerCase() === only))
  if (!keys.length) {
    if (pid) say(pid, "[BUILD] 指定できる部屋: " + Object.keys(ROOM_TEMPLATES).join(", "), COL.gray)
    return false
  }
  sayAll("[BUILD] ゲームの部屋の建築を開始しました", COL.gold)
  runBuildJob(pid, keys.map((k) => ({
    key: "room:" + k, label: CFG.arenas[k].name + "の部屋", regions: ROOM_TEMPLATES[k](CFG.arenas[k]), plan: roomPlan(k),
    precheck: roomCheck(k, !!only),
  })), () => {
    for (const k of keys) roomBuilt(k)
    sayAll("[BUILD] ゲームの部屋の建築が完了しました！", COL.gold)
  })
  return true
}

// 抽選で選ばれたゲームの部屋を 1 つだけ建てる。もう完成している部屋なら何もしない。
function generateRoom(key) {
  if (!ROOM_TEMPLATES[key] || isBuilding("room:" + key)) return
  if (refreshRoom(key) === true && (roomFlag(key) === "" || roomFlag(key) === ROOM_DONE)) return
  enqueueBuild("room:" + key, ROOM_TEMPLATES[key](CFG.arenas[key]), {
    plan: roomPlan(key), label: CFG.arenas[key].name + "の部屋", priority: 110, precheck: roomCheck(key, false), onDone: () => roomBuilt(key),
  })
}

// 自動生成した部屋の記録。"building" 建築中 / ROOM_DONE 完成。記録の無い部屋は自作とみなす。
// 記録が今の ROOM_DONE と違う部屋 (前の見た目で建てた部屋) は、次に選ばれた時に建て直す。
const ROOM_KEY = "dg_rooms_v1"
const ROOM_DONE = "done2"
let ROOM_FLAGS = null

function roomFlags() {
  if (!ROOM_FLAGS) {
    ROOM_FLAGS = guard("roomFlags", () => JSON.parse(String(callOr("{}", "getLobbyDbValue", ROOM_KEY))), null) || {}
  }
  return ROOM_FLAGS
}

const roomFlag = (key) => roomFlags()[key] || ""

function setRoomFlag(key, value) {
  roomFlags()[key] = value
  call("setLobbyDbValue", ROOM_KEY, JSON.stringify(ROOM_FLAGS))
}

function roomBuilt(key) {
  if (roomFlag(key) === "building") setRoomFlag(key, ROOM_DONE)
  refreshRoom(key)
}

// 建ててよいかを建築の直前に確かめる。何も無い場所と、自動生成した部屋の作りかけや破損だけを建てる。
function roomCheck(key, force) {
  const spots = roomSpots(key)
  let i = 0
  let found = 0
  return (g) => {
    for (; !force && i < spots.length; i++) {
      const b = floorBlock(spots[i])
      if (b === "Unloaded") {
        g.waitAt = floor3(spots[i])
        return "wait"
      }
      if (b !== "Air") found++
    }
    const flag = roomFlag(key)
    const broken = flag !== "" && (flag !== ROOM_DONE || found < spots.length)
    if (!force && found > 0 && !broken) return "skip"
    setRoomFlag(key, "building")
    return "go"
  }
}

// 小さな範囲を今すぐ書き換える (ゲーム中の床の変化など)
function setCells(cells, block) {
  for (const c of cells) call("setBlock", c[0], c[1], c[2], block)
}

function box(min, max, fn) {
  return { min, max, at: fn }
}

// ---- (1) メインロビー : 25 x 25 / 高さ 10 + ドーム屋根 ----
function lobbyRegions() {
  const c = floor3(CFG.lobbyPos)
  const fy = c[1] - 2   // 床の高さ。台座の上面が lobbyPos の足元になる
  const shop = floor3(CFG.npc.shop)
  const mission = floor3(CFG.npc.mission)
  const near = (x, z, n, r) => Math.abs(x - n[0]) <= r && Math.abs(z - n[2]) <= r
  return [box([c[0] - 12, fy, c[2] - 12], [c[0] + 12, fy + 12, c[2] + 12], (x, y, z) => {
    const dx = x - c[0]
    const dz = z - c[2]
    const dy = y - fy
    const ax = Math.abs(dx)
    const az = Math.abs(dz)
    const r = Math.max(ax, az)

    if (dy === 0) {                       // 床の幾何学模様
      if (r >= 12) return "Obsidian"
      if (r === 11) return "Black Concrete"
      if (r === 10) return "Red Concrete"
      if (ax === az) return "Block of Gold"
      if (ax === 0 || az === 0) return "Red Concrete"
      if ((ax + az) % 4 === 0) return "Dark Red Stone"
      return (ax + az) % 2 === 0 ? "Black Concrete" : "Gray Concrete"
    }
    if (dy === 10) {                      // 屋根 (階段状のドーム)
      if (r < 8) return "Air"
      if (r === 8) return "Block of Gold"
      return r === 10 && dx % 5 === 0 && dz % 5 === 0 ? "Beacon" : "Black Concrete"
    }
    if (dy === 11) {
      if (r > 8 || r < 5) return "Air"
      return r === 5 ? "Block of Gold" : "Darkstone Bricks"
    }
    if (dy === 12) {
      if (r > 5) return "Air"
      if (ax === 0 && az === 0) return "Beacon"
      return ax === 0 || az === 0 ? "Obsidian" : "Red Glass"
    }
    if (ax >= 10 && az >= 10) {           // 四隅の柱と照明
      if (ax === 10 && az === 10 && (dy === 3 || dy === 7)) return "Beacon"
      return dy === 1 || dy === 9 ? "Obsidian" : "Darkstone Bricks"
    }
    if (dz === -12 && ax <= 9) {          // 背面のランキング壁
      if (dy === 9) return "Darkstone Bricks"
      if (dy === 1 || dy === 8 || ax === 9 || ax === 0) return "Block of Gold"
      return "Black Concrete"
    }
    if (dz === 12 && dy <= 6) {           // NPC の背景パネル
      for (const n of [shop, mission]) {
        const nx = Math.abs(x - n[0])
        if (nx <= 2) return nx === 2 || dy === 6 ? "Block of Gold" : "Red Concrete"
      }
    }
    if (r === 12) {                       // 外周のガラス壁
      if (dy === 1) return "Obsidian"
      if (dy === 9) return "Darkstone Bricks"
      if (ax === 6 || az === 6) return "Obsidian"
      return dy === 5 ? "Red Glass" : "Black Glass"
    }
    if (dy === 1) {
      if (r <= 2) {                       // 中央のスポーン台座
        if (r === 0) return "Block of Gold"
        if (r === 1) return "Red Concrete"
        return ax === az ? "Block of Gold" : "Obsidian"
      }
      for (const n of [shop, mission]) {  // NPC 専用台座
        if (near(x, z, n, 1)) return x === n[0] && z === n[2] ? "Block of Gold" : "Obsidian"
      }
    }
    return "Air"
  })]
}

// ---- (2) 観戦ロビー : 15 x 15 のガラス床デッキ ----
function deckRegions() {
  const c = floor3(CFG.spectatorLobbyPos)
  const fy = c[1] - 1
  const bet = floor3(CFG.npc.bet)
  const toParkour = floor3(CFG.pads.deckToParkour)
  const toPvp = floor3(CFG.pads.deckToPvp)
  const dist = (x, z, n) => Math.max(Math.abs(x - n[0]), Math.abs(z - n[2]))
  return [box([c[0] - 7, fy, c[2] - 7], [c[0] + 7, fy + 6, c[2] + 7], (x, y, z) => {
    const ax = Math.abs(x - c[0])
    const az = Math.abs(z - c[2])
    const dy = y - fy
    const r = Math.max(ax, az)
    if (dy === 0) {
      if (dist(x, z, toParkour) <= 1) return dist(x, z, toParkour) === 0 ? "Lime Neon" : "Lime Concrete"
      if (dist(x, z, toPvp) <= 1) return dist(x, z, toPvp) === 0 ? "Red Neon" : "Red Concrete"
      if (r === 7) return "Obsidian"
      if (r === 0) return "Block of Gold"
      if (r === 1) return "Black Concrete"
      if (ax === az) return "Red Glass"
      return "Glass"
    }
    if (ax >= 6 && az >= 6) {                       // 四隅の柱
      if (ax === 7 && az === 7) return dy === 6 ? "Beacon" : dy === 5 ? "Block of Gold" : "Darkstone Bricks"
      return dy <= (r === 7 ? 4 : 1) ? "Darkstone Bricks" : "Air"
    }
    if (r === 7) return dy <= 4 ? "Glass" : "Air"   // 見晴らしを保つガラス柵
    if (y === bet[1] - 1 && dist(x, z, bet) <= 1) return dist(x, z, bet) === 0 ? "Block of Gold" : "Obsidian"
    return "Air"
  })]
}

// ---- (3) 脱落者専用アスレチック : 中心の柱のまわりを登るタワー ----
const STEP_COLORS = ["Red Concrete", "Orange Concrete", "Yellow Concrete", "Blue Concrete", "Purple Concrete"]

// 足元座標 pos の真下に、半径 half の足場を作る
function platform(pos, half, blockAt) {
  const c = floor3(pos)
  return box([c[0] - half, c[1] - 1, c[2] - half], [c[0] + half, c[1] - 1, c[2] + half],
    (x, y, z) => blockAt(Math.max(Math.abs(x - c[0]), Math.abs(z - c[2]))))
}

const stepPos = (p) => add3(CFG.specParkourStart, p[0], p[1], p[2])
// チェックポイントの足元座標 (登る順)
const CHECKPOINTS = CFG.specParkourSteps.filter((p) => p[4] === "CP").map(stepPos)

function parkourRegions() {
  const start = CFG.specParkourStart
  const list = [
    platform(start, 2, (r) => (r === 2 ? "Green Concrete" : "Lime Concrete")),
    platform(CFG.pads.parkourToDeck, 1, (r) => (r === 0 ? "Light Blue Neon" : "Light Blue Concrete")),
  ]
  CFG.specParkourSteps.forEach((p, i) => {
    list.push(p[4] === "CP"
      ? platform(stepPos(p), p[3], (r) => (r === 0 ? "Light Blue Neon" : "Lime Concrete"))
      : platform(stepPos(p), p[3], () => STEP_COLORS[i % STEP_COLORS.length]))
  })
  list.push(platform(CFG.specParkourGoal, 2, (r) => (r === 1 ? "Yellow Neon" : "Block of Gold")))
  // 足場を 1 枚の表にまとめ、範囲内のそれ以外は空気にする (改修前のアスレもこの範囲に入るので消える)
  const cells = {}
  for (const b of list) {
    for (let x = b.min[0]; x <= b.max[0]; x++) {
      for (let z = b.min[2]; z <= b.max[2]; z++) cells[x + "," + b.min[1] + "," + z] = b.at(x, b.min[1], z)
    }
  }
  const c = floor3(CFG.specParkourPillar)
  const top = floor3(CFG.specParkourGoal)[1] + 3
  const bands = CHECKPOINTS.map((p) => floor3(p)[1] - 1)
  return [box([c[0] - 13, c[1] - 1, c[2] - 11], [c[0] + 13, top, c[2] + 12], (x, y, z) => {
    const ax = Math.abs(x - c[0])
    const az = Math.abs(z - c[2])
    if (ax <= 1 && az <= 1) {                       // 中心の柱
      if (y === top) return ax + az === 0 ? "Beacon" : "Air"
      if (y === top - 1 || bands.indexOf(y) >= 0) return "Block of Gold"
      if (ax + az === 2) return "Obsidian"
      return (y - c[1]) % 6 === 2 ? "Red Neon" : "Black Concrete"
    }
    return cells[x + "," + y + "," + z] || "Air"
  })]
}

// ---- (4) 闘技場 : 21 x 21 の八角形 (脱落者用と最終戦で共用) ----
function octagonArena(center3, radius, opts) {
  const look = {
    light: "Gray Concrete", ring: "Red Concrete", diagonal: "Dark Red Stone", pillar: "Obsidian", lamp: "Red Neon", step: "Dark Red Brick", wall: "Darkstone Bricks", ...opts,
  }
  const c = floor3(center3)
  const fy = c[1] - 1
  const cut = Math.floor(radius * 1.4)
  const inside = (dx, dz) => {
    const ax = Math.abs(dx)
    const az = Math.abs(dz)
    return Math.max(ax, az) <= radius && ax + az <= cut
  }
  const isEdge = (dx, dz) => inside(dx, dz) &&
    !(inside(dx + 1, dz) && inside(dx - 1, dz) && inside(dx, dz + 1) && inside(dx, dz - 1))
  return [box([c[0] - radius, fy, c[2] - radius], [c[0] + radius, fy + 6, c[2] + radius], (x, y, z) => {
    const dx = x - c[0]
    const dz = z - c[2]
    const dy = y - fy
    const ax = Math.abs(dx)
    const az = Math.abs(dz)
    if (!inside(dx, dz)) return "Air"
    const edge = isEdge(dx, dz)
    if (dy === 0) {
      if (edge) return "Obsidian"
      const r = Math.max(ax, az)
      if (r <= 1) return r === 0 ? "Block of Gold" : "Red Concrete"
      if (ax === az) return look.diagonal
      if (r === 6) return look.ring
      return (ax + az) % 2 === 0 ? "Black Concrete" : look.light
    }
    if (edge) {                                   // 高い外壁と観戦用のガラス窓
      if (dy <= 2) return look.wall
      if (dy === 6) return (ax + az) % 3 === 0 ? "Beacon" : "Obsidian"
      if (dy === 5) return "Block of Gold"
      return look.window
    }
    if (ax === 4 && az === 4 && dy <= 3) return dy === 3 ? look.lamp : look.pillar   // 柱 4 本
    if (az === 4 && ax <= 1 && dy === 1) return look.step                      // 段差 2 か所
    return "Air"
  })]
}

function arenaRegions() {
  return octagonArena(CFG.specPvpArena, 10, { window: "Red Glass" })
}

// ---- ゲームの部屋 ----
// ラウンドごとの自動生成 (ゲームの prepare / cleanup から使う)
function buildStage(key, regions) {
  enqueueBuild("stage:" + key, regions, { priority: 100, fast: true })
}

// 指定範囲を空気に戻す
function clearStage(key, min, max) {
  enqueueBuild("stage:" + key, [box(min, max, () => "Air")], { priority: 90, fast: true })
}

// 迷路のスタートとゴール (角の 3 x 3 の中心) と、実際に使う大きさ
function mazePoints(a) {
  const n = a.size % 2 ? a.size : a.size - 1
  const c = floor3(a.corner)
  const p = (i) => [c[0] + i + 0.5, c[1], c[2] + i + 0.5]
  return { n, corner: c, start: p(2), goal: p(n - 3) }
}

// 床が必要な地点の一覧。床を自動生成する部屋 (auto) は確認しない。
function roomSpots(key) {
  const a = CFG.arenas[key]
  if (!a || a.auto) return []
  if (a.corner) {
    const m = mazePoints(a)
    return [m.start, m.goal]
  }
  if (a.start) {
    const spots = [a.start].concat(a.checkpoints || [], [a.goal])
    return a.lanes ? [].concat(...a.lanes.map((z) => spots.map((p) => add3(p, 0, 0, z)))) : spots
  }
  return a.spawns || [a.center]
}

// 足元座標の床にあるブロック名
function floorBlock(pos) {
  return callOr("Unloaded", "getBlock", Math.floor(pos[0]), Math.floor(pos[1] - 0.1), Math.floor(pos[2]))
}

const ROOMS = {}   // 部屋のキー -> { state: true 建築済み / false 床が無い / null 未確認, missing: [床が無い地点], found: 床がある地点の数, known: 地点ごとの結果 }

// 部屋は広く、全地点が同時に読み込まれるとは限らないので、地点ごとに最後の確認結果 (known) を覚えておく
function refreshRoom(key) {
  const spots = roomSpots(key)
  const r = ROOMS[key] || (ROOMS[key] = { state: null, missing: [], found: 0, known: spots.map(() => null) })
  spots.forEach((p, i) => {
    const b = floorBlock(p)
    if (b !== "Unloaded") r.known[i] = b !== "Air"
  })
  r.found = r.known.filter((k) => k === true).length
  r.missing = spots.filter((p, i) => r.known[i] === false)
  r.state = r.missing.length ? false : r.found === spots.length ? true : null
  return r.state
}

// 使っている最中の部屋は、床が変化していることがあるので確認しない
function checkRooms() {
  for (const key in CFG.arenas) {
    if (M.ctx && !M.ctx.over && M.ctx.game.arena === key) continue
    if (!isBuilding("stage:" + key) && !isBuilding("room:" + key)) refreshRoom(key)
  }
}

// 床が無くても、自動生成できる部屋なら抽選に入れる
const canGenerate = (key) => !!ROOM_TEMPLATES[key] && (!ROOMS[key].found || roomFlag(key) !== "")
const roomUsable = (game) => !game.arena || !ROOMS[game.arena] || ROOMS[game.arena].state !== false || canGenerate(game.arena)

function listRooms(pid) {
  checkRooms()
  for (const key in CFG.arenas) {
    const a = CFG.arenas[key]
    const r = ROOMS[key]
    const pos = a.corner || a.start || a.center
    const text = a.auto ? "床は自動生成" : r.state === null ? "未確認 (近くへ行くと確認できます)" : r.state ? "建築済み"
      : canGenerate(key) ? "未建築 (選ばれた時に自動生成)"
      : "床が無い地点: " + r.missing.map((p) => "(" + p.join(", ") + ")").join(" ")
    say(pid, "[" + key + "] " + a.name + "  " + pos.join(", ") + "  " + text, r.state === false && !canGenerate(key) ? COL.red : COL.white)
  }
}

// ---- 部屋の設計図  CFG.arenas の座標に合わせて建てる ----
// ---- 部屋の見た目 ----
// 部屋はゲームごとにテーマを決めて作る。空の色と BGM は CFG.moods。
// 見た目を変えた時は ROOM_DONE の数字を増やすと、前の見た目で自動生成された部屋が次に選ばれた時に建て直される。

// 位置だけで決まる 0 〜 n-1 の値。石のまだら模様などに使う (毎回同じ結果になる)
function grain(x, y, z, n) {
  const v = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453
  return Math.floor((v - Math.floor(v)) * n)
}

const hazard = (n) => (((n % 4) + 4) % 4 < 2 ? "Yellow Concrete" : "Black Concrete")      // 黄と黒の警戒模様
const wave = (x, z) => Math.sin(x * 0.55) + Math.cos(z * 0.6) + Math.sin((x + z) * 0.35)   // なだらかな濃淡 (-3 〜 3)
const cornerTeam = (dx, dz) => (dx < 0 ? (dz < 0 ? 0 : 3) : dz < 0 ? 2 : 1)                // 四隅のどのチームの側か

// 落ちた先に見える溶岩の池。落下判定より下に置くので、触れることはない
function lavaPool(center, half, y) {
  const c = floor3(center)
  return box([c[0] - half, y, c[2] - half], [c[0] + half, y, c[2] + half], (x, _, z) => {
    const v = wave(x, z)
    return v > 1.2 ? "Yellow Neon" : v > 0 ? "Orange Neon" : v > -1.2 ? "Orange Concrete" : "Dark Red Stone"
  })
}

// 落ちた先に見える雲海 (同じく触れることはない)
function cloudSea(min, max, bright, shade) {
  return box(min, max, (x, _, z) => {
    const v = wave(x * 0.6, z * 0.7)
    return v > 1 ? bright : v > 0.3 ? shade : null
  })
}

// 浮島の足場。表面の下に、ひと回り小さい土台を付ける
function floatingPlatform(pos, half, top, under) {
  const list = [platform(pos, half, top)]
  for (let i = 1; i <= Math.min(2, half + 1); i++) list.push(platform(add3(pos, 0, -i, 0), Math.max(0, half - i), () => under))
  return list
}

// ゴールの四隅の柱
function goalPillars(pos, block, lamp) {
  const c = floor3(pos)
  return [-2, 2].reduce((list, i) => list.concat([-2, 2].map((j) =>
    box([c[0] + i, c[1], c[2] + j], [c[0] + i, c[1] + 3, c[2] + j], (x, y) => (y === c[1] + 3 ? lamp : block)))), [])
}

// 壁に囲まれた部屋。中心からの位置で見た目を決める (dx, dz = ずれ / ax, az = その絶対値 / dy = 床が 0)
//   edge 壁の下の床 / floor(ax, az, dx, dz) 床 / wall(u, dy, dx, dz) 壁 (u = 壁に沿った、中央からの距離) / inner(ax, az, dy, dx, dz) 中の物
function themedRoom(a, hx, hz, height, look) {
  const c = floor3(a.center)
  return [box([c[0] - hx, c[1] - 1, c[2] - hz], [c[0] + hx, c[1] - 1 + height, c[2] + hz], (x, y, z) => {
    const dx = x - c[0]
    const dz = z - c[2]
    const dy = y - c[1] + 1
    const ax = Math.abs(dx)
    const az = Math.abs(dz)
    const side = ax === hx || az === hz
    if (dy === 0) return side ? look.edge : look.floor(ax, az, dx, dz)
    return (side ? look.wall(ax === hx ? az : ax, dy, dx, dz) : look.inner(ax, az, dy, dx, dz)) || "Air"
  })]
}

// 本戦アスレの足場。スタートからの [x, y, z, 半径]。間隔は 2-3 マス
const RACE_STEPS = [
  [6, 0, 0, 1], [11, 1, 2, 1], [16, 1, -1, 1],
  [27, 2, 1, 0], [30, 2, -1, 0], [34, 2, 1, 1], [39, 1, 3, 1],
  [52, 2, -2, 1], [56, 3, 0, 0], [59, 3, 2, 0], [63, 4, 1, 1],
  [74, 4, -1, 0], [78, 4, 1, 1], [82, 5, -1, 0], [85, 5, 1, 0], [89, 4, 0, 1],
]

// 最終戦アスレの足場 (1 レーン分)。スタートからの [x, y, z, 半径]
const FINAL_STEPS = [
  [6, 0, 0, 1], [11, 1, 1, 1], [15, 1, -1, 0], [18, 1, 0, 0],
  [29, 2, 1, 1], [33, 2, -1, 0], [36, 3, 0, 0], [40, 3, 2, 1], [45, 3, 0, 1],
  [57, 4, -1, 1], [61, 4, 1, 0], [64, 5, 0, 0], [67, 5, -2, 0], [71, 4, 0, 1],
]

const ROOM_TEMPLATES = {
  // 火薬倉庫: 黄と黒の警戒線、れんがの壁、赤いダイナマイトの束と木箱
  bomb: (a) => themedRoom(a, a.half, a.half, 6, {
    edge: "Obsidian",
    floor(ax, az, dx, dz) {
      const r = Math.max(ax, az)
      if (r >= a.half - 2) return hazard(dx + dz)
      if (r <= 3) return r === 2 ? "White Concrete" : "Red Concrete"                        // 中央の的
      return ax % 5 === 0 || az % 5 === 0 ? "Light Gray Concrete" : "Gray Concrete"
    },
    wall(u, dy) {
      if (dy === 6) return u % 5 === 0 ? "Red Neon" : "Block of Iron"
      if (u % 5 === 0) return "Block of Iron"
      return dy <= 2 ? hazard(u + dy) : "Bricks"
    },
    inner(ax, az, dy) {
      if (ax >= 6 && ax <= 7 && az >= 6 && az <= 7) return dy <= 3 ? (dy === 2 ? "White Concrete" : "Red Concrete") : dy === 4 && ax === 6 && az === 6 ? "Orange Neon" : null
      if (((az === 4 && ax <= 2) || (ax === 4 && az <= 2)) && dy <= 2) return "Pine Wood Planks"                       // 木箱
      if (((az === 9 && ax >= 2 && ax <= 4) || (ax === 9 && az >= 2 && az <= 4)) && dy === 1) return "Cedar Wood Planks"
      return null
    },
  }),
  // 砂岩のコロッセオ: アーチの並ぶ客席の壁、石柱、たいまつ
  pvp: (a) => themedRoom(a, a.half, a.half, 8, {
    edge: "Sandstone Bricks",
    floor(ax, az) {
      const d = Math.round(Math.sqrt(ax * ax + az * az))
      return d === 9 || d === 15 ? "Red Sandstone" : grain(ax, 0, az, 9) === 0 ? "Sandstone" : "Smooth Sandstone"
    },
    wall(u, dy) {
      const w = u % 6
      if (dy === 8) return u % 2 ? null : "Sandstone Bricks"
      if (dy === 6) return "Engraved Sandstone"
      if (w === 0 && dy < 6) return dy === 4 ? "Orange Neon" : "Smooth Sandstone"
      return (w >= 2 && w <= 4 && dy >= 2 && dy <= 4) || (w === 3 && dy === 5) ? "Black Concrete" : "Sandstone Bricks"
    },
    inner(ax, az, dy) {
      if (ax >= 7 && ax <= 8 && az >= 7 && az <= 8 && dy <= 4) return dy === 4 ? "Engraved Sandstone" : "Smooth Sandstone"
      if (((az === 5 && ax >= 1 && ax <= 4) || (ax === 5 && az >= 1 && az <= 4)) && dy <= 2) return "Red Sandstone Bricks"
      if (((az === 11 && ax <= 2) || (ax === 11 && az <= 2)) && dy <= 2) return "Sandstone Bricks"
      if (ax <= 1 && az <= 1 && dy === 1) return "Block of Gold"
      return null
    },
  }),
  // 空に浮かぶ草の島。下は雲海
  parkourRace: (a) => {
    const c = floor3(a.start)
    const y = Math.floor(a.fallY) - 6
    const dirt = (p, half, top) => floatingPlatform(p, half, top, "Dirt")
    const list = [
      cloudSea([c[0] - 6, y, c[2] - 9], [floor3(a.goal)[0] + 6, y, c[2] + 9], "White Wool", "White Concrete"),
      box([c[0] - 2, c[1] - 1, c[2] - 4], [c[0] + 2, c[1] - 1, c[2] + 4], () => "Lime Concrete"),
      box([c[0] - 1, c[1] - 3, c[2] - 3], [c[0] + 1, c[1] - 2, c[2] + 3], () => "Dirt"),
    ]
    RACE_STEPS.forEach((p) => list.push(...dirt(add3(a.start, p[0], p[1], p[2]), p[3], () => "Grass Block")))
    for (const p of a.checkpoints) list.push(...dirt(p, 2, (r) => (r === 0 ? "Light Blue Neon" : r === 1 ? "Light Blue Concrete" : "Block of Quartz")))
    return list.concat(dirt(a.goal, 2, (r) => (r === 1 ? "Yellow Neon" : "Block of Gold")), goalPillars(a.goal, "Block of Quartz", "Yellow Neon"))
  },
  // 苔むした古代遺跡の床 (壁は迷路ごとに作る)
  maze: (a) => {
    const m = mazePoints(a)
    const [x0, y0, z0] = m.corner
    const near = (x, z, p) => Math.max(Math.abs(x - Math.floor(p[0])), Math.abs(z - Math.floor(p[2]))) <= 1
    return [box([x0, y0 - 1, z0], [x0 + m.n - 1, y0 - 1, z0 + m.n - 1], (x, y, z) =>
      near(x, z, m.start) ? "Lime Concrete" : near(x, z, m.goal) ? "Block of Gold" : ["Messy Stone", "Messy Stone", "Mossy Messy Stone", "Mossy Messy Stone", "Dirt"][grain(x, 1, z, 5)])]
  },
  // ネオンのディスコ: 床を囲む壁が音の波形の形に光る。足場にならないよう、壁は床のすぐ外から垂直に立てる
  colorDash: (a) => dashFloor(a).concat(dashWalls(a)),
  // 校庭: 砂のグラウンド、丘と空と雲を描いた壁、大きな木。手前がスタート (緑)、奥がゴール (黄)、突き当たりの壁に信号
  redLight(a) {
    const c = floor3(a.start)
    const line = Math.floor(a.goal[0])
    const x0 = c[0] - 3
    const x1 = line + 7
    const w = a.halfWidth + 1
    const [s0, s1] = signalRect(a)
    const paint = (u, dy) => {                                    // 壁の絵。u = 壁に沿った位置
      const hill = 2 + Math.round(1.2 + 1.2 * Math.sin(u / 5))
      if (dy <= hill) return dy === hill ? "Lime Concrete" : "Green Concrete"
      const cloud = ((u % 13) + 13) % 13
      return (dy === 6 && cloud >= 4 && cloud <= 7) || (dy === 5 && cloud >= 3 && cloud <= 8 && hill < 4) ? "White Concrete" : "Light Blue Concrete"
    }
    return [box([x0, c[1] - 1, c[2] - w], [x1, c[1] + 6, c[2] + w], (x, y, z) => {
      const dy = y - c[1] + 1
      const az = Math.abs(z - c[2])
      const side = az === w
      const end = x === x0 || x === x1
      if (dy === 0) {
        if (side || end) return "Obsidian"
        if (x === line) return "Block of Gold"
        if (x > line) return "Yellow Concrete"
        if (x <= c[0] + 2) return "Lime Concrete"
        return (line - x) % 10 === 0 ? "White Concrete" : grain(x, 2, z, 10) === 0 ? "Sandstone" : "Smooth Sandstone"     // 10 マスごとに白線
      }
      if (x === x1 && y >= s0[1] && y <= s1[1] && z >= s0[2] && z <= s1[2]) return "Gray Neon"
      if (x === x1 && az >= 5 && az <= 7 && (dy >= 4 || az === 6)) return dy >= 4 ? (dy === 7 && az !== 6 ? "Light Blue Concrete" : "Orange Concrete") : "Brown Concrete"   // 木
      return side ? paint(x, dy) : end ? paint(z, dy) : "Air"
    })]
  },
  // クイズ番組のスタジオ: 幕と電球に囲まれた舞台。左が〇 (緑)、右が× (赤)。正面の壁に大きな〇と×
  ox(a) {
    const c = floor3(a.center)
    const wx = a.aisle + a.side + 1
    const wz = a.halfZ + 1
    const mid = a.aisle + a.side / 2 + 1
    return themedRoom(a, wx, wz, 9, {
      edge: "Obsidian",
      floor: (ax, az, dx) => (ax <= a.aisle ? "White Concrete" : dx < 0 ? "Lime Concrete" : "Red Concrete"),
      wall(u, dy, dx, dz) {
        if (dy === 9) return u % 2 ? "Yellow Neon" : "White Neon"                             // 電球
        if (dz === wz && Math.abs(dx) < wx) {
          if (Math.abs(dx) <= a.aisle) return dx === 0 ? "Black Concrete" : "Yellow Neon"
          const p = Math.abs(Math.abs(dx) - mid)
          const q = Math.abs(dy - 5)
          const ring = Math.max(p, q) === 3 && p + q < 6
          const cross = p === q && p <= 3
          return (dx < 0 ? ring : cross) ? "White Neon" : dx < 0 ? "Green Concrete" : "Dark Red Brick"
        }
        if (dy === 1) return "Black Concrete"
        return Math.floor(u / 2) % 2 ? "Purple Wool" : "Magenta Wool"                          // 幕
      },
      inner: () => null,
    })
  },
  // 火薬の塔: 赤と白の柱に囲まれた 3 層の床。落ちた先は溶岩
  tntRun(a) {
    const c = floor3(a.center)
    const w = a.half + 1
    const low = c[1] - 1 - (a.layers - 1) * a.layerGap
    const walls = box([c[0] - w, low, c[2] - w], [c[0] + w, c[1] + 4, c[2] + w], (x, y, z) => {
      const ax = Math.abs(x - c[0])
      const az = Math.abs(z - c[2])
      const floor = (c[1] - 1 - y) % a.layerGap === 0
      if (Math.max(ax, az) !== w) return y <= c[1] - 1 && floor ? null : "Air"
      if (ax === az) return Math.floor((y - low) / 2) % 2 ? "White Concrete" : "Red Concrete"
      return floor ? hazard(ax + az) : "Red Glass"
    })
    return [lavaPool(a.center, w, Math.floor(a.fallY) - 2), walls].concat(tntFloors(a))
  },
  // 近未来の研究所: 黒い床に青い格子、光る柱
  laser: (a) => themedRoom(a, a.half, a.half, 6, {
    edge: "Block of Iron",
    floor(ax, az) {
      const n = (ax % 5 === 0 ? 1 : 0) + (az % 5 === 0 ? 1 : 0)
      return n === 2 ? "Cyan Neon" : n === 1 ? "Cyan Concrete" : "Black Concrete"
    },
    wall(u, dy) {
      if (dy === 1 || dy === 6) return "Block of Iron"
      return u % 5 === 0 ? "Cyan Neon" : dy === 4 ? "Cyan Concrete" : "Gray Concrete"
    },
    inner: () => null,
  }),
  // 金と真紅の決戦場
  finalPvp: (a) => octagonArena(a.center, a.radius, {
    window: "Yellow Glass", light: "Black Concrete", ring: "Block of Gold", diagonal: "Red Wool", pillar: "Block of Quartz", lamp: "Yellow Neon", step: "Red Wool", wall: "Dark Red Brick",
  }),
  // 運動会: 紅白と青白の幕、砂のグラウンド。目の高さの光るブロックがボタン、頭上に綱
  tugOfWar: (a) => themedRoom(a, a.halfX, a.halfZ, 7, {
    edge: "Maple Wood Planks",
    floor: (ax, az, dx) => (ax === 0 ? "White Concrete" : ax < a.button ? "Smooth Sandstone" : teamBlock(dx < 0 ? 0 : 1, "Concrete")),
    wall(u, dy, dx) {
      if (dy === 7) return u % 3 === 0 ? "Yellow Neon" : "Maple Wood Planks"
      if (dy === 6 || dx === 0) return "Maple Wood Planks"
      return u % 2 ? "White Wool" : teamBlock(dx < 0 ? 0 : 1, "Wool")
    },
    inner(ax, az, dy, dx, dz) {
      if (ax === a.button && dy <= 2) return dy === 2 ? teamBlock(dx < 0 ? 0 : 1, "Neon") : "Maple Wood Planks"
      return dy === 5 && dz === 0 && ax <= a.rope ? (ax ? ROPE_BLOCK : "White Neon") : null
    },
  }),
  // 向かい合う 2 つの城と、間の野原。両端に旗、城壁に門が 2 つ、野原に木とわら束と岩
  ctf: (a) => {
    const f = floor3(a.center)[0] - floor3(a.flags[0])[0]
    const castle = 20                                               // 城壁の位置 (中央からの距離)
    const team = (dx, kind) => teamBlock(dx < 0 ? 0 : 1, kind)
    return themedRoom(a, a.halfX, a.halfZ, 7, {
      edge: "Stone Bricks",
      floor(ax, az, dx) {
        if (Math.max(Math.abs(ax - f), az) <= 1) return "Block of Gold"
        if (ax > castle) return az <= 1 ? team(dx, "Wool") : ax === castle + 1 || ax === a.halfX - 1 || az === a.halfZ - 1 ? team(dx, "Concrete") : "Stone Bricks"
        if (ax === castle) return "Stone Bricks"
        return ax === 0 ? "White Concrete" : (az === 3 || az === 4) && ax > 1 ? "Dirt" : "Grass Block"      // 門へ続く道
      },
      wall(u, dy, dx) {
        const ax = Math.abs(dx)
        if (ax < castle) return dy <= 4 ? (grain(ax, dy, 3, 4) === 0 ? "Mossy Stone Bricks" : "Stone Bricks") : dy === 5 && u % 2 === 0 ? "Stone Bricks" : null
        if (dy === 7) return u % 2 === 0 ? "Stone Bricks" : null
        return u % 4 === 1 && dy >= 3 && dy <= 5 ? team(dx, "Wool") : "Stone Bricks"                         // 城にはチーム色の旗布
      },
      inner(ax, az, dy, dx) {
        if (ax === f && az === 0 && dy <= 3) return team(dx, dy === 3 ? "Neon" : "Wool")                     // 旗
        if (ax === castle && (az <= 2 || (az >= 5 && az <= 11))) return dy <= 3 || (dy === 4 && az % 2 === 0) ? "Stone Bricks" : null
        if (ax === 15 && az === 7 && dy <= 3) return "Maple Log"
        if (ax >= 14 && ax <= 16 && az >= 6 && az <= 8 && dy >= 4 && dy <= 5) return dy === 5 && ax !== 15 && az !== 7 ? null : "Maple Leaves"
        if (ax === 10 && az <= 2 && dy <= 2) return "Hay Bale"
        if (ax >= 5 && ax <= 6 && az >= 8 && az <= 9 && dy <= 3) return dy === 3 ? "Mossy Messy Stone" : "Messy Stone"
        if (ax <= 1 && az >= 6 && az <= 7 && dy <= 2) return "Hay Bale"
        return null
      },
    })
  },
  // 夜の工場跡: 舗装された床、れんがの壁と暗い窓、コンテナと木箱
  teamPvp: (a) => {
    const team = (dx, kind) => teamBlock(dx < 0 ? 0 : 1, kind)
    return themedRoom(a, a.half, a.half, 7, {
      edge: "Block of Iron",
      floor(ax, az, dx) {
        if (ax === a.half - 5) return team(dx, "Neon")
        if (ax > a.half - 5) return team(dx, "Concrete")
        return ax === 0 && az % 4 < 2 ? "White Concrete" : ax === 9 || az === 9 ? "Light Gray Concrete" : "Gray Concrete"
      },
      wall(u, dy) {
        if (dy === 7) return u % 5 === 0 ? "Orange Neon" : "Block of Iron"
        if (dy === 1 || u % 5 === 0) return "Smooth Andesite"
        return dy >= 3 && dy <= 5 && u % 5 !== 1 && u % 5 !== 4 ? "Black Glass" : "Bricks"
      },
      inner(ax, az, dy, dx) {
        if (ax === 12 && az <= 3 && dy <= 3) return az === 3 ? "Block of Iron" : team(dx, "Concrete")                    // 陣地の前のコンテナ
        if (ax >= 6 && ax <= 7 && az >= 6 && az <= 7 && dy <= 4) return dy === 4 ? "Orange Neon" : dy === 2 ? "Orange Concrete" : "Block of Iron"
        if (az === 11 && ax >= 2 && ax <= 9 && dy <= 3) return ax === 2 || ax === 9 ? "Block of Iron" : "Cyan Concrete"      // 上下の通路のコンテナ
        if (ax === 13 && az >= 9 && az <= 14 && dy <= 2) return "Pine Wood Planks"
        if (ax <= 3 && ax >= 2 && az <= 2 && dy <= 2) return (az + dy) % 2 ? "Black Concrete" : "White Concrete"
        if (az === 16 && ax <= 1 && dy <= 2) return "Pine Wood Planks"
        return null
      },
    })
  },
  // 地下の鉱山: 鉱石の光る岩壁と坑道の梁。四隅の拠点にコア、中央にダイヤの広場
  coreDefense: (a) => {
    const c = floor3(a.center)
    const k = Math.abs(floor3(a.cores[0])[0] - c[0])
    const ORES = ["Iron Ore", "Gold Ore", "Diamond Ore", "Coal Ore", "Messy Stone", "Messy Stone"]
    return themedRoom(a, a.half, a.half, 7, {
      edge: "Stone",
      floor(ax, az, dx, dz) {
        const r = Math.max(ax, az)
        if (r <= a.plaza) return r === 0 ? "Block of Diamond" : r === a.plaza ? "Light Blue Neon" : "Light Blue Concrete"
        if (Math.max(Math.abs(ax - k), Math.abs(az - k)) <= 1) return "Block of Gold"
        if (ax >= 9 && az >= 9) return teamBlock(cornerTeam(dx, dz), ax === 9 || az === 9 ? "Neon" : "Concrete")
        return ax === 0 || az === 0 ? "Cedar Wood Planks" : grain(ax, 4, az, 7) === 0 ? "Messy Stone" : "Stone"             // 中央へ続く板の道
      },
      wall(u, dy) {
        if (dy === 7) return u % 6 === 0 ? "Yellow Neon" : "Barkless Cedar Log"
        if (u % 6 === 0) return "Barkless Cedar Log"
        return ORES[grain(u, dy, 5, 18)] || "Stone"
      },
      inner(ax, az, dy, dx, dz) {
        if (ax === k && az === k) return dy === 1 ? teamBlock(cornerTeam(dx, dz), "Neon") : null    // コア
        if (((ax === 9 && az >= 14 && az <= 18) || (az === 9 && ax >= 14 && ax <= 18)) && dy <= 2) return "Stone Bricks"   // 拠点の低い壁
        if (ax >= 6 && ax <= 7 && az >= 6 && az <= 7 && dy <= 3) return dy === 3 ? "Light Blue Neon" : dy === 2 ? "Light Blue Glass" : "Stone"      // 水晶
        if (((ax === 12 && az <= 2) || (az === 12 && ax <= 2)) && dy <= 2) return dy === 2 ? "Block of Coal" : "Block of Iron"                      // 石炭を積んだ荷車
        return null
      },
    })
  },
  // 王の広間: 紫の壁と石英の柱、四隅からじゅうたんが中央の占領エリアへ続く
  koth: (a) => themedRoom(a, a.half, a.half, 7, {
    edge: "Block of Quartz",
    floor(ax, az, dx, dz) {
      const r = Math.max(ax, az)
      if (r <= a.hill) return "White Neon"
      if (r === a.hill + 1) return "Block of Gold"
      if ((ax >= 11 && az >= 11) || Math.abs(ax - az) <= 1) return teamBlock(cornerTeam(dx, dz), ax >= 11 && az >= 11 ? "Concrete" : "Wool")
      return (ax + az) % 4 === 0 ? "Light Gray Concrete" : "Smooth Diorite"
    },
    wall(u, dy) {
      if (dy >= 6) return dy === 7 ? "Block of Gold" : "Block of Quartz"
      if (u % 4 === 0) return "Block of Quartz"
      return u % 4 === 2 && dy >= 2 && dy <= 4 ? "Yellow Glass" : "Purple Concrete"
    },
    inner(ax, az, dy) {
      if (ax >= 7 && ax <= 8 && az >= 7 && az <= 8 && dy <= 4) return dy === 4 ? "Block of Gold" : "Block of Quartz"
      if (((ax === 7 && az <= 2) || (az === 7 && ax <= 2)) && dy <= 2) return dy === 2 ? "Block of Gold" : "Purple Concrete"
      if (((ax === 13 && az <= 3) || (az === 13 && ax <= 3)) && dy <= 2) return "Block of Quartz"
      return null
    },
  }),
  // 夕焼けの天空神殿: 石英の足場。同じ形のコースを 2 本並べ、真ん中の色でレーンを見分ける
  finalParkour: (a) => {
    const c = floor3(a.start)
    const y = Math.floor(a.fallY) - 6
    const list = [cloudSea([c[0] - 5, y, c[2] - 11], [floor3(a.goal)[0] + 5, y, c[2] + 11], "Pink Wool", "White Wool")]
    a.lanes.forEach((lane, n) => {
      const put = (p, half, top) => list.push(...floatingPlatform(add3(p, 0, 0, lane), half, top, "Smooth Diorite"))
      const mark = teamBlock(n, "Neon")
      put(a.start, 2, (r) => (r === 2 ? "Block of Quartz" : "Lime Concrete"))
      for (const p of FINAL_STEPS) put(add3(a.start, p[0], p[1], p[2]), p[3], (r) => (r === 0 ? mark : "Block of Quartz"))
      for (const p of a.checkpoints) put(p, 2, (r) => (r === 0 ? "Light Blue Neon" : r === 1 ? "Light Blue Concrete" : "Block of Quartz"))
      put(a.goal, 2, () => "Block of Gold")
      list.push(...goalPillars(add3(a.goal, 0, 0, lane), "Block of Quartz", mark))
    })
    return list
  },
}


// ======================================================================
//  8. NPC / 看板 / ランキング壁
// ======================================================================

// 足場ができているか (null = チャンク未読み込みで不明)。未建築の場所へ転送しないために使う。
const READY = { lobby: null, deck: null, checkedAt: 0 }

function checkReady(now) {
  if (now - READY.checkedAt < 1000) return
  READY.checkedAt = now
  const test = (pos) => {
    const c = floor3(pos)
    const b = call("getBlock", c[0], c[1] - 1, c[2])
    if (b === undefined || b === "Unloaded") return null
    return b !== "Air"
  }
  const lobby = test(CFG.lobbyPos)
  const deck = test(CFG.spectatorLobbyPos)
  if (lobby !== null) READY.lobby = lobby
  if (deck !== null) READY.deck = deck
}

const YAW = { plusZ: 0, minusZ: Math.PI }

const NPCS = [
  { id: "shop", name: "ショップ・称号NPC", pos: CFG.npc.shop, yaw: YAW.minusZ, skin: "trader_black", prompt: "ショップを開く", open: "titles" },
  { id: "mission", name: "ミッションNPC", pos: CFG.npc.mission, yaw: YAW.minusZ, skin: "general", prompt: "ミッションを見る", open: "missions" },
  { id: "bet", name: "優勝予想ベットNPC", pos: CFG.npc.bet, yaw: YAW.plusZ, skin: "wizard", prompt: "優勝者を予想する", open: "bet" },
]

// ランキング壁は 1 行ごとに見えない点を置き、その名札として大きな文字を出す (0 行目は見出し)
function rankLines(board, pos) {
  const list = []
  for (let i = 0; i <= CFG.rankBoards.rows; i++) {
    list.push({ id: "s_rank_" + board + i, board, pos: add3(pos, 0, -i * CFG.rankBoards.lineGap, 0), color: [10, 10, 12] })
  }
  return list
}

// 浮かぶ看板。小さな箱の名札として文字を出す。
const SIGNS = [
  { id: "s_parkour", text: "脱落者アスレへ", pos: add3(CFG.pads.deckToParkour, 0, 2.6, 0), color: [80, 220, 80] },
  { id: "s_pvp", text: "脱落者PvPへ", pos: add3(CFG.pads.deckToPvp, 0, 2.6, 0), color: [230, 40, 40] },
  { id: "s_back", text: "観戦デッキへ戻る", pos: add3(CFG.pads.parkourToDeck, 0, 2.6, 0), color: [90, 170, 255] },
  { id: "s_start", text: "アスレ スタート", pos: add3(CFG.specParkourStart, 0, 3.2, 0), color: [80, 220, 80] },
  ...CHECKPOINTS.map((p, i) => (
    { id: "s_cp" + i, text: "チェックポイント " + (i + 1) + "/" + CHECKPOINTS.length, pos: add3(p, 0, 2.8, 0), color: [80, 220, 200] })),
  { id: "s_goal", text: "ゴール  +" + CFG.specGoalReward + " Coins", pos: add3(CFG.specParkourGoal, 0, 3.2, 0), color: [255, 204, 51] },
  ...rankLines("w", CFG.rankBoards.wins),
  ...rankLines("c", CFG.rankBoards.coins),
]

const ENT = {}   // 定義 id -> エンティティ id

function supportReady(pos) {
  const c = floor3(pos)
  const b = call("getBlock", c[0], c[1] - 1, c[2])
  return b !== undefined && b !== "Unloaded" && b !== "Air"
}

function sweepOld(pos, r, up) {
  // コードを保存し直した時に残った古い NPC を消す
  const ids = callOr([], "getEntitiesInRect", add3(pos, -r, -r, -r), add3(pos, r, up, r))
  for (const eid of ids) {
    if (!P[eid] && call("getEntityType", eid) !== "Player") call("deleteMeshEntity", eid)
  }
}

function ensureNpcs() {
  if (BUILDER.job) return
  for (const n of NPCS) {
    if (entityAlive(n.id) || !supportReady(n.pos)) continue
    sweepOld(n.pos, 0.6, 1.2)
    const eid = call("attemptCreateMeshEntity", "Person", { size: 1, pose: "standing", textures: { head: n.skin } }, n.name)
    if (!eid) continue
    ENT[n.id] = eid
    call("setPosition", eid, n.pos[0], n.pos[1], n.pos[2])
    call("setTargetedPlayerSettingForEveryone", eid, "canAttack", false, true)
    call("setTargetedPlayerSettingForEveryone", eid, "interactable", true, true)
    call("setTargetedPlayerSettingForEveryone", eid, "interactionPrompt", n.prompt, true)
    call("setTargetedPlayerSettingForEveryone", eid, "lockHeadToBody", true, true)
    call("setEntityRotation", eid, 0, n.yaw, 0)
  }
  for (const s of SIGNS) {
    const ready = s.board ? READY.lobby : READY.deck
    const c = floor3(s.pos)
    if (entityAlive(s.id) || !ready || call("getBlock", c[0], c[1], c[2]) === "Unloaded") continue
    sweepOld(s.pos, 0.3, 0.3)   // すぐ上下の行を消さない範囲
    const rgb = s.color
    const size = s.board ? 0.02 : 0.22
    const eid = call("attemptCreateMeshEntity", "Box", {
      width: size, height: size, depth: size, diffuseColor: rgb, emissiveColor: rgb, autoRotate: !s.board, hideDist: 48,
    }, s.text || "")
    if (!eid) continue
    ENT[s.id] = eid
    call("setPosition", eid, s.pos[0], s.pos[1], s.pos[2])
    if (s.board) RANK.dirty = true
  }
}

function entityAlive(id) {
  if (!ENT[id]) return false
  try {
    if (api.getPosition(ENT[id])) return true
  } catch (_) { /* 消えたエンティティは作り直す */ }
  delete ENT[id]
  return false
}

function resetNpcs() {
  for (const id in ENT) {
    call("deleteMeshEntity", ENT[id])
    delete ENT[id]
  }
  ensureNpcs()
}

const rankTitle = (board) => (board === "w" ? "優勝回数ランキング" : "所持コインランキング")
const rankUnit = (board) => (board === "w" ? " 回" : " Coins")

function refreshRankBoards() {
  const c = CFG.rankBoards
  for (const board of ["w", "c"]) {
    const list = RANK[board]
    for (let i = 0; i <= c.rows; i++) {
      const eid = ENT["s_rank_" + board + i]
      if (!eid) continue
      const r = list[i - 1]
      let line = null
      if (i === 0) line = txt(rankTitle(board), COL.gold, c.titleSize, true)
      else if (r) line = txt(i + "位  " + Array.from(r[1]).slice(0, 12).join("") + "  " + r[2] + rankUnit(board), i === 1 ? COL.gold : COL.white, c.rowSize, true)
      else if (i === 1) line = txt("記録なし", COL.gray, c.rowSize, true)
      call("setTargetedPlayerSettingForEveryone", eid, "nameTagInfo",
        line ? { content: [line], backgroundColor: "rgba(0, 0, 0, 0)", minLighting: 1 } : null, true)
    }
  }
}

// ボタンまたは !rank で、上位 10 人をチャットに出す
function sayRanking(pid) {
  for (const board of ["w", "c"]) {
    say(pid, "[" + rankTitle(board) + "]", COL.gold)
    if (!RANK[board].length) say(pid, "記録なし", COL.gray)
    RANK[board].forEach((r, i) => say(pid, (i + 1) + "位  " + r[1] + "  " + r[2] + rankUnit(board), i < 3 ? COL.gold : COL.white))
  }
}


// ======================================================================
//  9. エリア移動
// ======================================================================

function teleport(pid, pos, face) {
  const st = P[pid]
  if (!st) return
  if (call("isAlive", pid) === false) call("forceRespawn", pid, pos)
  else call("setPosition", pid, pos[0], pos[1], pos[2])
  call("setVelocity", pid, 0, 0, 0)
  if (face) call("setCameraDirection", pid, face)
  st.tpAt = nowMs()
}

const jitter = (r) => (Math.random() * 2 - 1) * r

function zoneSpawn(pid, zone) {
  if (zone === "deck") return [add3(CFG.spectatorLobbyPos, jitter(1), 0, jitter(1)), CFG.spectatorFace]
  if (zone === "parkour") {
    // 直前のチェックポイントへ、次の足場の方向を向いて戻る
    const cp = P[pid] ? P[pid].cp : 0
    const pos = cp ? CHECKPOINTS[cp - 1] : CFG.specParkourStart
    const c = CFG.specParkourPillar
    return [pos, [c[2] - pos[2] + (c[0] - pos[0]) * 0.4, 0, pos[0] - c[0] + (c[2] - pos[2]) * 0.4]]
  }
  if (zone === "pvp") {
    const pos = safestSpawn(pid)
    return [pos, [CFG.specPvpArena[0] - pos[0], 0, CFG.specPvpArena[2] - pos[2]]]
  }
  return [add3(CFG.lobbyPos, jitter(1.3), 0, jitter(1.3)), CFG.lobbyFace]
}

// アリーナの 4 地点のうち、他の人から最も遠い場所を選ぶ
function safestSpawn(pid) {
  let best = null
  let bestDist = -1
  for (const s of shuffled(CFG.specPvpSpawns)) {
    let d = 9999
    for (const q in P) {
      if (q === pid || P[q].zone !== "pvp") continue
      const p = call("getPosition", q)
      if (p) d = Math.min(d, Math.abs(p[0] - s[0]) + Math.abs(p[2] - s[2]))
    }
    if (d > bestDist) {
      best = s
      bestDist = d
    }
  }
  return best
}

// プレイヤーをエリアへ移し、装備・体力・戦闘状態・特典をまとめて切り替える
function place(pid, zone, pos, face) {
  const st = P[pid]
  if (!st) return
  if (zone === "deck" && READY.deck === false) zone = "lobby"
  st.zone = zone
  st.benched = false
  if (zone === "lobby") setTeam(pid, -1)
  st.locked = false
  st.hitBy = null
  leaveCombat(pid)
  revealPlayer(pid)
  resetGameOpts(pid)
  applyMood(pid, zone === "stage" && M.ctx ? M.ctx.game.arena : "")
  call("clearInventory", pid)
  healFull(pid)
  applyLobbyPerks(pid)
  if (pos) {
    teleport(pid, pos, face)
  } else if (zone !== "lobby" || READY.lobby !== false) {
    const s = zoneSpawn(pid, zone)
    teleport(pid, s[0], s[1])
  }
  if (zone === "pvp") {
    st.protectUntil = nowMs() + CFG.specPvpProtectMs
    equipArena(pid)
    joinCombat(pid, "arena", "damage")
  }
  refreshButtons(pid)
  syncShop(pid)
}

function equipArena(pid) {
  const st = P[pid]
  if (!st) return
  call("clearInventory", pid)
  giveKit(pid, (byId(GEAR, st.save.ge) || GEAR[0]).items)
}

function goDeck(pid) {
  const st = P[pid]
  if (!st || M.phase === "LOBBY" || st.mode === "alive") return
  st.mode = "spectator"
  place(pid, "deck")
}

function refreshButtons(pid) {
  const st = P[pid]
  if (!st) return
  const list = []
  if (st.mode !== "alive") {
    list.push({ id: "dg_shop", icon: "store", keycode: "KeyJ", description: st.mode === "lobby" ? "ショップ" : "ショップ / ベット" })
    list.push({ id: "dg_rank", icon: "trophy", keycode: "KeyL", description: "ランキング" })
    if (st.mode === "spectator" && st.zone !== "deck") {
      list.push({ id: "dg_deck", icon: "eye", keycode: "KeyK", description: "観戦デッキへ戻る" })
    }
  }
  const g = M.ctx && !M.ctx.over ? M.ctx.game : null
  if (st.mode === "alive" && st.zone === "stage" && g && g.button) list.push({ id: "dg_game", ...g.button })   // ゲーム専用のボタン
  setOpt(pid, "customButtons", list)
}

const onPad = (p, pad, half) =>
  Math.abs(p[0] - pad[0]) <= half && Math.abs(p[2] - pad[2]) <= half && Math.abs(p[1] - pad[1]) <= 0.9

// ワープ床 / ゴール / 落下の判定 (本戦の生存者は試合エンジン側で判定)
function tickZones(now) {
  for (const pid in P) {
    const st = P[pid]
    if (st.zone === "stage" || now - st.tpAt < 500) continue
    const p = call("getPosition", pid)
    if (!p) continue
    if (st.zone === "deck") {
      if (p[1] < CFG.spectatorLobbyPos[1] - 5) {
        const bench = st.benched
        place(pid, "deck")
        st.benched = bench
      } else if (st.benched) continue      // 結果待ちの人は、アスレや PvP へは行かない
      else if (onPad(p, CFG.pads.deckToParkour, 1.5)) {
        st.cp = 0
        place(pid, "parkour")
        say(pid, "脱落者タワーアスレ: 最上階のゴールで +" + CFG.specGoalReward + " Coins。落ちても直前のチェックポイントから再開できます", COL.green)
      } else if (onPad(p, CFG.pads.deckToPvp, 1.5)) {
        place(pid, "pvp")
        say(pid, "脱落者PvP: 1キルごとに +" + CFG.specKillReward + " Coins。何度でも復活できます", COL.red)
      }
    } else if (st.zone === "parkour") {
      const cp = st.cp ? CHECKPOINTS[st.cp - 1] : CFG.specParkourStart
      const reached = CHECKPOINTS.findIndex((c, i) => i >= st.cp && onPad(p, c, 1.6))
      if (p[1] < cp[1] - CFG.specParkourFallDepth) {
        place(pid, "parkour")
        sound(pid, "fallsmall", 0.5, 1)
      } else if (reached >= 0) {
        st.cp = reached + 1
        center(pid, "チェックポイント到達！ (" + st.cp + "/" + CHECKPOINTS.length + ")", "落ちてもここから再開できます", 2000, COL.green, [44, 20])
        sound(pid, "levelup", 0.5, 1.3)
      } else if (onPad(p, CFG.pads.parkourToDeck, 1.5)) {
        place(pid, "deck")
      } else if (onPad(p, CFG.specParkourGoal, 2.6)) {
        parkourGoal(pid, now)
      }
    } else if (st.zone === "pvp") {
      const a = CFG.specPvpArena
      if (p[1] < a[1] - 5 || Math.abs(p[0] - a[0]) > 14 || Math.abs(p[2] - a[2]) > 14) place(pid, "pvp")
    } else if (READY.lobby && p[1] < CFG.lobbyPos[1] - 10) {
      if (st.mode === "lobby" && isAdmin(pid)) continue   // 管理者は建築のため外へ出られる
      place(pid, "lobby")
    }
  }
}

function parkourGoal(pid, now) {
  const st = P[pid]
  st.cp = 0
  if (now >= st.goalReadyAt) {
    st.goalReadyAt = now + CFG.specGoalCooldownSec * 1000
    addCoins(pid, CFG.specGoalReward, "脱落者タワーアスレ クリア")
    progressMission(pid, "parkour", 1)
    sound(pid, "levelup", 0.6, 1)
    center(pid, "GOAL", "+" + CFG.specGoalReward + " Coins  スタートへ戻ります", 2000, COL.gold)
  } else {
    center(pid, "GOAL", "次の報酬まで " + Math.ceil((st.goalReadyAt - now) / 1000) + " 秒", 2000, COL.gray)
  }
  place(pid, "parkour")
}


// ======================================================================
//  10. 優勝予想ベット
// ======================================================================

const BET_NONE = "(受付停止中)"
const BETS = { list: [], options: {}, sig: "" }   // list: { dbId, name, target, targetName, amount, odds }

const betOpen = () => (M.phase === "INTER" || inRound()) && !M.betClosed

// 賭けられるのは脱落者と途中参加者だけ
const canPlayerBet = (st) => st.mode === "spectator" || st.mode === "waiting"

function currentOdds() {
  if (M.phase === "INTER" && M.next && M.next.isFinal) return CFG.betOddsFinal
  const n = M.phase === "INTER" ? M.round + 1 : M.round
  return CFG.betOdds[clamp(n - 1, 0, CFG.betOdds.length - 1)]
}

// 生存者が変わるたびに、選択肢と倍率を更新する
function refreshBetShop() {
  BETS.options = {}
  const names = []
  if (betOpen()) {
    M.alive.forEach((pid, i) => {
      if (!P[pid]) return
      const label = (i + 1) + ". " + P[pid].name
      BETS.options[label] = pid
      names.push(label)
    })
  }
  const odds = currentOdds()
  const sig = JSON.stringify([names, odds])
  if (sig !== BETS.sig) {
    BETS.sig = sig
    for (const amount of CFG.betAmounts) {
      call("updateShopItem", "bet", "bet" + amount, {
        buyButtonText: names.length ? "賭ける (x" + odds.toFixed(1) + ")" : BET_NONE,
        description: names.length ? "的中で " + Math.floor(amount * odds) + " Coins" : "試合中の脱落者と途中参加者が賭けられます",
        userInput: { type: "dropdown", dropdownOptions: names.length ? names : [BET_NONE], shouldResetSelectionOnOptionsChange: true },
      })
    }
  }
  for (const pid in P) syncShop(pid)
}

function placeBet(pid, amount, label) {
  const st = P[pid]
  if (!st || CFG.betAmounts.indexOf(amount) < 0) return
  if (!betOpen()) return shopInfo(pid, "現在ベットは受け付けていません")
  if (!canPlayerBet(st)) return shopInfo(pid, "生存中のプレイヤーは賭けられません")
  const target = BETS.options[label]
  if (!target || M.alive.indexOf(target) < 0 || !P[target]) return shopInfo(pid, "生存者を選び直してください")
  const active = BETS.list.find((b) => b.dbId === st.dbId && M.alive.indexOf(b.target) >= 0)
  if (active && active.target !== target) return shopInfo(pid, "すでに " + active.targetName + " に賭けています (1人だけ選べます)")
  if (!spendCoins(pid, amount)) return shopInfo(pid, "コインが足りません (所持 " + st.save.c + ")")
  const odds = currentOdds()
  BETS.list.push({ dbId: st.dbId, name: st.name, target, targetName: P[target].name, amount, odds })
  savePlayer(st, true)
  syncShop(pid)
  shopInfo(pid, P[target].name + " に " + amount + " Coins (x" + odds.toFixed(1) + ") を賭けました")
  sound(pid, "coinsDrop", 0.6, 1)
}

// 生存者ごとの賭け金を集計した人気順
function betRanking() {
  const sum = {}
  for (const b of BETS.list) {
    if (M.alive.indexOf(b.target) < 0) continue
    const s = sum[b.target] || (sum[b.target] = { name: b.targetName, coins: 0, count: 0 })
    s.coins += b.amount
    s.count++
  }
  return Object.keys(sum).map((k) => sum[k]).sort((a, b) => b.coins - a.coins || b.count - a.count)
}

function settleBets(winner) {
  const list = BETS.list
  BETS.list = []
  const total = {}
  for (const b of list) {
    const t = total[b.dbId] || (total[b.dbId] = { win: 0, hit: false })
    if (b.target === winner) {
      t.hit = true
      t.win += Math.floor(b.amount * b.odds)
    }
  }
  for (const dbId in total) {
    const online = Object.keys(P).find((pid) => P[pid].dbId === dbId)
    if (total[dbId].hit) {
      payByDbId(dbId, total[dbId].win, "優勝予想 的中")
      if (online) {
        center(online, "予想的中", "+" + total[dbId].win + " Coins", 4000, COL.gold)
        sound(online, "cashRegister", 0.8, 1)
        progressMission(online, "bet", 1)
      }
    } else if (online) {
      say(online, "優勝予想は外れました", COL.gray)
    }
  }
}

// 試合が成立しなかった時や敗者復活した時の返金
function refundBets(dbId, label) {
  const rest = []
  const sum = {}
  for (const b of BETS.list) {
    if (dbId && b.dbId !== dbId) rest.push(b)
    else sum[b.dbId] = (sum[b.dbId] || 0) + b.amount
  }
  BETS.list = rest
  for (const id in sum) payByDbId(id, sum[id], label)
}


// ======================================================================
//  11. 試合進行エンジン
//      LOBBY -> INTER (15 秒インターバル) -> starting (5 秒の開始前演出) -> PLAY -> INTER -> ... -> WIN -> LOBBY
// ======================================================================

const M = {
  phase: "LOBBY",
  countdownEnd: 0, countShown: -1,
  alive: [],           // 生存者の pid
  out: [],             // 脱落者 { pid, name, round }
  round: 0, maxRounds: 0,
  step: null,          // evaluateNextStep() の結果 { kind, aliveCount, round }
  roundEliminationOrder: [],   // このラウンドの脱落者を時刻順に記録 { pid, name, at, rank, left }
  retriedA: false,
  next: null,          // 次のゲーム { game, category, isFinal, target }
  ctx: null,           // 進行中ゲームのコンテキスト
  lastGameId: "", broken: {}, forced: "",   // forced: !next で指定された次のゲーム
  interStart: 0, interStep: 0, rouletteIdx: -1, waitSince: 0,
  betClosed: false,
  result: null,
  winner: null, winAt: 0, fxAt: 0,
}

// 部屋にいる間 (開始前演出とゲーム中)
const inRound = () => M.phase === "starting" || M.phase === "PLAY"

// ゲーム中の告知を見せる相手。タワーアスレや PvP で遊んでいる脱落者の画面には割り込まない。
function centerRoom(upper, lower, ms, color, size) {
  for (const pid in P) if (P[pid].mode === "alive" || P[pid].zone === "deck") center(pid, upper, lower, ms, color, size)
}

function soundRoom(name, vol, rate) {
  for (const pid in P) if (P[pid].mode === "alive" || P[pid].zone === "deck") sound(pid, name, vol, rate)
}

const REGISTRIES = [
  ["A", () => GAMES_TYPE_A], ["B", () => GAMES_TYPE_B], ["TEAM2", () => GAMES_TEAM_2],
  ["TEAM4", () => GAMES_TEAM_4], ["FINAL", () => GAMES_FINAL],
]

function runHook(game, hook, ...args) {
  if (!game || typeof game[hook] !== "function") return undefined
  return guard("game " + game.id + "." + hook, () => game[hook](...args))
}

function roundsFor(n) {
  for (const r of CFG.roundsByPlayers) if (n <= r[0]) return r[1]
  return 5
}

// ---- 抽選 ----
function gamePool(category, aliveCount) {
  const reg = REGISTRIES.find((r) => r[0] === category)[1]()
  return reg.filter((g) => g && g.id && !M.broken[g.id] && roomUsable(g) &&
    aliveCount >= (g.minPlayers || 0) && aliveCount <= (g.maxPlayers || 9999))
    .map((game) => ({ game, category }))
}

// ---- 次の分岐の判定 (必ず 2 人を残して最終戦へつなぐ) ----
// ラウンド終了時、インターバルに入る直前に必ず呼ぶ。インターバル中に人数が変わった時も呼び直す。
//   champion  1 人     : その人の優勝
//   final     2 人     : ラウンド数に関係なく最終戦
//   normal    3 人以上 : 通常ラウンド
//   semifinal 3 人以上 : 最終戦の直前。タイプ A で必ず 2 人に絞る
//   overtime  3 人以上 : 準決勝で絞りきれなかった時の延長戦。2 人になるまで最終戦へ進まない
//   abort     0 人     : 救済できる人もいない (全員退出)
function evaluateNextStep() {
  if (!M.alive.length) rescueLastTwo()
  const n = M.alive.length
  const round = M.round + 1
  const kind = n === 0 ? "abort" : n === 1 ? "champion" : n === 2 ? "final"
    : round < M.maxRounds ? "normal" : round === M.maxRounds ? "semifinal" : "overtime"
  const before = M.step ? M.step.kind : ""
  M.step = { kind, aliveCount: n, round }
  if (kind === "final" && before !== "final") {
    sayAll("[最終戦] 残り 2 人。次は 1対1 の最終戦です", COL.red)
    sayAll("[ベット] 最終戦の開始と同時に締め切ります。予想はインターバル中にどうぞ", COL.gold)
  } else if (kind === "overtime") {
    sayAll("[延長戦] まだ " + n + " 人残っています。2 人になるまで続きます", COL.red)
  }
  return kind
}

// 全員脱落の救済。最後に脱落した上位 2 人 (同着ならランダム) を生存に戻す。退出した人は対象外。
function rescueLastTwo() {
  const list = shuffled(M.roundEliminationOrder.filter((e) => !e.left && P[e.pid]))
    .sort((a, b) => b.at - a.at || b.rank - a.rank)
  for (const e of list.slice(0, 2)) {
    revive(e.pid, "救済")
    place(e.pid, "lobby")
  }
}

// 判定の結果、試合が続くなら true。優勝や中止ならここで処理する。
function proceed() {
  const kind = evaluateNextStep()
  if (kind === "champion") champion(M.alive[0])
  else if (kind === "abort") abortMatch("生存者がいなくなったため試合を終了しました")
  else return true
  return false
}

const mustNarrow = () => M.step && (M.step.kind === "semifinal" || M.step.kind === "overtime")
const STEP_NAME = { final: "最終戦", semifinal: "準決勝", overtime: "延長戦" }

// 今の生存人数で抽選できるゲームの一覧
function candidates() {
  const n = M.alive.length
  if (n <= 2) return gamePool("FINAL", n)
  let typeA = gamePool("A", n)
  if (mustNarrow()) {                       // 準決勝と延長戦はタイプ A だけ
    if (!typeA.length && !M.retriedA) {     // 使えないと判定したタイプ A を、1 度だけ候補に戻して試す
      M.retriedA = true
      for (const g of GAMES_TYPE_A) if (g && g.id) delete M.broken[g.id]
      typeA = gamePool("A", n)
    }
    if (typeA.length) return typeA
  }
  let pool = typeA.concat(gamePool("B", n))
  if (n >= CFG.teamMinPlayers.TEAM2) pool = pool.concat(gamePool("TEAM2", n))
  if (n >= CFG.teamMinPlayers.TEAM4) pool = pool.concat(gamePool("TEAM4", n))
  return pool
}

// 最終ラウンドはタイプ A 限定なので、そこから逆算して「この先も同じゲームが連続しない」候補だけを残す
function planAhead(pool, n) {
  let ok = gamePool("A", n).map((c) => c.game.id)
  if (!ok.length || pool[0].category === "FINAL") return pool
  for (let r = M.maxRounds - 1; r > M.round; r--) {
    const later = ok
    ok = pool.map((c) => c.game.id).filter((id) => later.some((x) => x !== id))
    if (!ok.length) return pool
  }
  const rest = pool.filter((c) => ok.indexOf(c.game.id) >= 0)
  return rest.length ? rest : pool
}

// 準備だけして使わなかったステージを片付ける
function discardNext() {
  if (!M.next) return
  const g = M.next.game
  M.next = null
  runHook(g, "cleanup", { game: g, arena: CFG.arenas[g.arena] || null, data: {} })
}

// タイプ A で残す人数。通常は生存者の半分、最終戦の直前ラウンドは必ず 2 人。
function targetFor(n, round) {
  return round >= M.maxRounds ? 2 : Math.max(2, Math.floor(n / 2))
}

function chooseNext() {
  discardNext()
  const n = M.alive.length
  const pool = candidates()
  if (!pool.length) {
    M.next = null
    return
  }
  const notLast = (c) => c.game.id !== M.lastGameId
  const planned = planAhead(pool, n).filter(notLast)
  const fresh = planned.length ? planned : pool.filter(notLast)
  const forced = pool.find((c) => c.game.id === M.forced)
  if (forced) M.forced = ""
  const picked = forced || pickRandom(fresh.length ? fresh : pool)
  M.next = {
    game: picked.game, category: picked.category, isFinal: picked.category === "FINAL",
    target: picked.category === "A" ? targetFor(n, M.round + 1) : picked.category === "FINAL" ? 1 : 0,
    step: M.step.kind,
    names: pool.map((c) => c.game.name),
  }
  M.waitSince = 0
  M.waitPos = null
  generateRoom(picked.game.arena)
  runHook(picked.game, "prepare", CFG.arenas[picked.game.arena])
}

// 退出で人数が変わった時に、選んだゲームがまだ成立するか確認する
function nextStillValid() {
  const n = M.alive.length
  const x = M.next
  if (!x) return false
  if (x.isFinal !== (n <= 2) || x.step !== M.step.kind) return false
  if (x.category === "A") x.target = targetFor(n, M.round + 1)
  if (x.category === "TEAM2" && n < CFG.teamMinPlayers.TEAM2) return false
  if (x.category === "TEAM4" && n < CFG.teamMinPlayers.TEAM4) return false
  return n >= (x.game.minPlayers || 0)
}

// ---- ロビー ----
function tickLobby(now) {
  const n = Object.keys(P).length
  const ok = READY.lobby === true && READY.deck !== false && !BUILDER.job && gamePool("FINAL", 2).length > 0
  if (!ok || n < CFG.minPlayers) {
    if (M.countdownEnd) {
      M.countdownEnd = 0
      for (const pid in P) clearCenter(pid)
      sayAll("人数が足りないためカウントダウンを中止しました (" + n + "/" + CFG.minPlayers + ")", COL.gray)
    }
    return
  }
  if (!M.countdownEnd) {
    M.countdownEnd = now + CFG.lobbySec * 1000
    M.countShown = -1
    sayAll("まもなくデスゲームが始まります (" + CFG.lobbySec + "秒後)", COL.red)
  }
  const left = Math.ceil((M.countdownEnd - now) / 1000)
  if (left !== M.countShown) {
    M.countShown = left
    if (left <= 0) return startMatch()
    if (left <= 5 || left === 10 || left === 20 || left === 30) {
      centerAll(String(left), "デスゲーム開始まで", 1100, left <= 5 ? COL.red : COL.white)
      soundAll(left <= 3 ? "game_start_countdown_0" + (4 - left) : "beep", 0.5, 1)
    }
  }
}

function startMatch() {
  cancelTimers("match")
  M.alive = Object.keys(P)
  M.out = []
  M.round = 0
  M.maxRounds = roundsFor(M.alive.length)
  M.next = null
  M.ctx = null
  M.lastGameId = ""
  M.step = null
  M.roundEliminationOrder = []
  M.retriedA = false
  M.broken = {}
  M.betClosed = false
  M.result = null
  M.winner = null
  M.countdownEnd = 0
  BETS.list = []
  for (const pid of M.alive) {
    P[pid].mode = "alive"
    refreshButtons(pid)
  }
  sayAll("デスゲーム開始。参加者 " + M.alive.length + " 人 / 最大 " + M.maxRounds + " ラウンド + 最終戦", COL.red)
  soundAll("ominousBellHit", 0.7, 1)
  enterInter(true)
}

// ---- 15 秒インターバル ----
// first = true の時は、結果とベットを飛ばして抽選 (残り 5 秒) から始める
function enterInter(first) {
  if (!proceed()) return
  if (M.step.kind === "overtime") first = true      // 延長戦はすぐに抽選へ進む
  M.phase = "INTER"
  M.ctx = null
  M.interStart = nowMs() - (first ? CFG.intermission.betSec * 1000 : 0)
  M.interStep = first ? 2 : 0
  M.rouletteIdx = -1
  M.waitSince = 0
  chooseNext()
  refreshBetShop()
  if (!first) showResult()
}

function showResult() {
  const r = M.result
  if (!r) return
  sayAll("[結果] 第" + M.round + "ゲーム " + r.name + " 終了  生存 " + M.alive.length + " 人 / 脱落 " + r.outCount + " 人", COL.red)
  if (r.outNames.length) sayAll("脱落: " + r.outNames.join(", "), COL.gray)
  for (const pid in P) {
    const alive = P[pid].mode === "alive"
    center(pid, alive ? "突破" : "ラウンド終了",
      "生存者 " + M.alive.length + " 人 / 脱落者 " + r.outCount + " 人" + (alive ? "   突破ボーナス +" + CFG.roundReward : ""),
      CFG.intermission.resultSec * 1000, alive ? COL.green : COL.red)
  }
  soundAll("lowDrum1", 0.7, 1)
}

function showBetRanking() {
  const top = betRanking().slice(0, 3)
  const odds = currentOdds()
  const lines = top.map((t, i) => (i + 1) + "位 " + t.name + "  " + t.coins + " Coins (" + t.count + "口)")
  sayAll("[優勝予想 人気ランキング]  現在の倍率 x" + odds.toFixed(1), COL.gold)
  if (!lines.length) sayAll("まだベットはありません", COL.gray)
  for (const line of lines) sayAll(line, COL.white)
  centerAll("優勝予想 人気 TOP3", lines.length ? lines.join("\n") : "まだベットはありません",
    (CFG.intermission.betSec - CFG.intermission.resultSec) * 1000, COL.gold)
  soundAll("coinsDrop", 0.5, 1)
}

// 抽選ルーレット。t は抽選開始からのミリ秒、全体の 7 割で決定表示に切り替える。
function tickRoulette(t) {
  const span = (CFG.intermission.totalSec - CFG.intermission.betSec) * 1000
  const decideAt = span * 0.7
  const stage = STEP_NAME[M.step.kind] || "第" + (M.round + 1) + "ゲーム"
  const title = stage + " 抽選中"
  if (t < decideAt) {
    const f = t / decideAt
    const idx = Math.floor((1 - (1 - f) * (1 - f)) * 26)   // だんだん遅くなる
    if (idx === M.rouletteIdx) return
    M.rouletteIdx = idx
    const names = M.next.names
    centerAll(names[idx % names.length], title, 1000, idx % 2 ? COL.white : COL.red)
    soundAll("uiClick", 0.4, 1.2)
  } else if (M.rouletteIdx !== 999) {
    M.rouletteIdx = 999
    const label = M.next.game.name + (M.next.category === "A" ? "  (残り" + M.next.target + "人まで)" : "")
    if (mustNarrow()) {          // 準決勝と延長戦の特別演出
      centerAll("【" + stage + "】 生き残れるのは2人だけ！", "次のゲーム: " + M.next.game.name, 2000, COL.red, [44, 26])
      sayAll("【" + stage + "】 生き残れるのは2人だけ！", COL.red)
      soundAll("ominousBellHit", 0.8, 0.8)
    } else {
      centerAll(M.next.game.name, stage + " 決定" + (M.next.category === "A" ? "  残り" + M.next.target + "人になるまで" : ""), 2000, COL.gold)
    }
    sayAll("[抽選] 次のゲームは " + label, COL.gold)
    soundAll("horrorAccent1", 0.6, 1)
  }
}

function tickInter(now) {
  // 途中退出で人数が変わったら、分岐を判定し直す
  if (M.alive.length !== M.step.aliveCount && !proceed()) return
  if (!nextStillValid()) {
    chooseNext()
    M.rouletteIdx = -1
    refreshBetShop()
  }
  if (!M.next) return abortMatch("抽選できるゲームがないため試合を終了しました")
  const t = now - M.interStart
  if (M.interStep < 1 && t >= CFG.intermission.resultSec * 1000) {
    M.interStep = 1
    showBetRanking()
  }
  if (M.interStep < 2 && t >= CFG.intermission.betSec * 1000) M.interStep = 2
  if (t >= CFG.intermission.totalSec * 1000) {
    if (stageReady(now)) startRound()
    return
  }
  if (M.interStep === 2) tickRoulette(t - CFG.intermission.betSec * 1000)
}

// 通常はインターバル中に自動生成と部屋の確認が終わっている。
// チャンクが未読み込みの時だけ、生存者を部屋の開始位置で待たせて読み込ませる。
function stageReady(now) {
  const key = M.next.game.arena
  const a = CFG.arenas[key]
  if (!a) return true
  const room = refreshRoom(key)
  const job = BUILDER.groups.find((g) => g.key === "room:" + key || g.key === "stage:" + key)
  if (room === false && !job) {
    M.broken[M.next.game.id] = true
    reroll("「" + M.next.game.name + "」の部屋に床が無いため、抽選をやり直します")
    return false
  }
  if (room === true && !job) return true
  if (!M.waitSince) M.waitSince = now
  if (now - M.waitSince > CFG.stageWaitSec * 1000) {
    M.broken[M.next.game.id] = true
    reroll("「" + M.next.game.name + "」の部屋を準備できなかったため、抽選をやり直します")
    return false
  }
  // 建築が止まっている場所、または未確認の地点へ寄せる。どちらも無い間はその場で待つ
  const wait = job && job.blockedAt && (job.waitAt || job.pos)
  const spots = roomSpots(key)
  const unknown = spots.find((p, i) => ROOMS[key].known[i] === null)
  if (wait) M.waitPos = [wait[0] + 0.5, wait[1] + 6, wait[2] + 0.5]
  else if (!M.waitPos || !job) M.waitPos = unknown || spots[0] || a.center
  const pos = M.waitPos
  for (const pid of M.alive) {
    teleport(pid, pos)
    center(pid, "", "部屋を準備しています", 600)
  }
  return false
}

// 使えない部屋に当たった時は、ロビーへ戻して抽選 (5 秒) からやり直す
function reroll(message) {
  sayAll(message, COL.gray)
  for (const pid of M.alive) place(pid, "lobby")
  enterInter(true)
}

// ---- ゲーム開始 ----
function startRound() {
  const x = M.next
  M.next = null
  M.lastGameId = x.game.id
  M.roundEliminationOrder = []
  if (x.isFinal) {
    M.betClosed = true
    sayAll("[ベット] 受付を締め切りました", COL.gold)
  } else M.round++
  if (x.category === "A") x.target = targetFor(M.alive.length, M.round)   // 抽選後に退出した人の分を反映

  const teams = x.category === "TEAM2" ? makeTeams(2) : x.category === "TEAM4" ? makeTeams(4) : null
  const ctx = makeCtx(x, teams)
  if (teams) teams.forEach((t, i) => { for (const pid of t) setTeam(pid, i) })
  M.ctx = ctx
  M.phase = "starting"
  for (const pid of M.alive) {
    P[pid].mode = "alive"
    P[pid].zone = "stage"
    refreshButtons(pid)
    applyLobbyPerks(pid)
  }
  let failed = false
  try {
    x.game.init(ctx)
  } catch (e) {
    logError("game " + x.game.id + ".init", e)
    failed = true
  }
  if (failed) {
    // 開始に失敗したゲームは今回の試合では使わず、抽選からやり直す
    M.broken[x.game.id] = true
    if (x.isFinal) M.betClosed = false
    else M.round--
    leaveStage(ctx)
    enterInter(true)
    return
  }
  const rule = typeof x.game.rule === "function" ? guard("rule", () => x.game.rule(ctx), "") : x.game.rule || ""
  sayAll("[" + (STEP_NAME[x.step] || "第" + M.round + "ゲーム") + "] " + x.game.name + (rule ? "  -  " + rule : ""), COL.red)
  ctx.ruleText = rule
  if (teams) teams.forEach((t, i) => sayAll("[" + TEAMS[i].name + "チーム] " + t.map(ctx.name).join(", "), TEAMS[i].color))
  for (const pid of M.alive) setMoveLock(pid, true)
  refreshBetShop()
}

// ゲーム側に渡す操作一式。ゲームはこの ctx だけを使えば動く。
function makeCtx(x, teams) {
  const now = nowMs()
  const ctx = {
    game: x.game, category: x.category, isFinal: x.isFinal, step: x.step, targetSurvivors: x.target,
    arena: CFG.arenas[x.game.arena] || null,
    round: M.round, teams, data: {}, score: {}, teamScore: [0, 0, 0, 0],
    startAt: now + CFG.startingSec * 1000, started: false, countShown: -1,
    endAt: x.category === "A" ? x.target : x.isFinal ? 1 : 2,   // この人数になったら終了
    floor: x.category === "A" ? x.target : x.isFinal ? 1 : 2,   // これより下には減らさない
    pending: {}, down: {}, extraMs: 0, spawnOf: {}, outNames: [], over: false, cleared: false, tickErrors: 0,
    ruleText: "", status: "", statusOf: {}, hudDirty: false,

    now: () => nowMs(),
    elapsed: () => nowMs() - ctx.startAt,          // START! からの経過ミリ秒
    players: () => M.alive.filter((pid) => P[pid] && !ctx.pending[pid]),
    name: (pid) => (P[pid] ? P[pid].name : "?"),
    position: (pid) => call("getPosition", pid) || null,
    teamOf: (pid) => (teams ? teams.findIndex((t) => t.indexOf(pid) >= 0) : -1),

    // 開始位置へ配置する。開始前演出の間はここから動けない。
    spawn(pid, pos, face) {
      ctx.spawnOf[pid] = [pos, face || null]
      place(pid, "stage", pos, face)
    },
    teleport: (pid, pos, face) => teleport(pid, pos, face),
    give: (pid, items) => giveKit(pid, items),
    // mode: "damage" 通常戦闘 / "push" 突き飛ばし / "touch" 殴ると onHit(ctx, 殴った人, 殴られた人)
    // チーム戦では、味方への攻撃は自動で無効になる
    enableCombat(pids, mode, group) {
      for (const pid of pids) joinCombat(pid, group || "main", mode || "damage", ctx.teamOf(pid))
    },
    disableCombat(pids) {
      for (const pid of pids || M.alive) leaveCombat(pid)
    },
    // 脱落の申告。同じ tick に重なった時は rank が小さい人から順に脱落する。
    eliminate(pid, reason, rank) {
      if (ctx.over || ctx.pending[pid] || M.alive.indexOf(pid) < 0) return
      ctx.pending[pid] = { reason: reason || "", rank: typeof rank === "number" ? rank : 0 }
    },
    // チーム戦で倒された時の処理 (onDeath から呼び、onDeath は true を返す)。
    // respawnSec 秒後に自陣で復活して onRespawn(ctx, pid) を呼ぶ。0 ならラウンドの終わりまで観戦デッキで待つ (チームが勝てば生存)
    // text = [大きい文字, 小さい文字] で、待っている間の表示を変えられる
    knockDown(pid, respawnSec, text) {
      const old = ctx.down[pid]
      if (old && (!old.until || respawnSec)) return
      ctx.down[pid] = { until: respawnSec ? nowMs() + respawnSec * 1000 : 0, at: nowMs(), moved: false, shown: -1, text }
    },
    active: () => ctx.players().filter((pid) => !ctx.down[pid]),                    // 今動ける人
    // チームごとの残り人数に数える人 (復活を待っている人は含む。もう復活しない人は含まない)
    standing: (i) => teams[i].filter((pid) => P[pid] && M.alive.indexOf(pid) >= 0 && !(ctx.down[pid] && !ctx.down[pid].until)),
    // 制限時間を今から sec 秒後までに延ばす (サドンデス)。その時間も切れたら onTimeout がもう一度呼ばれる
    extend(sec) {
      ctx.extraMs = ctx.elapsed() + sec * 1000 - (ctx.game.timeLimitSec || 180) * 1000
      ctx.timedOut = false
    },
    // order (良い順の pid) の上位 targetSurvivors 人だけを残し、ほかは脱落させる
    keepTop(order, reason) {
      const keep = order.slice(0, ctx.targetSurvivors)
      for (const pid of ctx.players()) {
        const i = order.indexOf(pid)
        if (keep.indexOf(pid) < 0) ctx.eliminate(pid, reason, i < 0 ? -9999 : -i)
      }
    },
    // 全員生存制: 今残っている全員を突破扱いにして終える
    finish() { ctx.cleared = true },
    // チーム戦: 勝ったチーム以外を全員脱落させて終える
    finishTeams(winners) {
      if (!teams || ctx.over) return
      const win = Array.isArray(winners) ? winners : [winners]
      ctx.floor = win.some((i) => teams[i] && teams[i].some((pid) => M.alive.indexOf(pid) >= 0)) ? 1 : 2   // 勝ったチームがいなければ 2 人残す
      teams.forEach((t, i) => {
        if (win.indexOf(i) < 0) for (const pid of t) ctx.eliminate(pid, "チーム敗北")
      })
      ctx.cleared = true
    },
    rewardGoal(pid) {
      addCoins(pid, CFG.goalReward, "アスレチック ゴール")
    },
    announce(upper, lower, ms, color, size) { centerRoom(upper, lower, ms, color, size) },   // 生存者と観戦デッキの人へ
    tell(pid, upper, lower, ms, color, size) { center(pid, upper, lower, ms, color, size) },
    chat: (message, color) => sayAll(message, color),
    sound: (name, vol, rate) => soundRoom(name, vol, rate),
    // 右側の情報欄 (全員)。[文字, 色] の配列を渡すと、複数の行を色分けして出せる
    setStatus(text) {
      if (JSON.stringify(ctx.status) === JSON.stringify(text)) return
      ctx.status = text
      ctx.hudDirty = true
    },
    setStatusOf(pid, text) { ctx.statusOf[pid] = text || "" },   // 右側の情報欄 (その人だけに追加する行。空で消える)
    setCells: (cells, block) => setCells(cells, block),
    fill: (min, max, block) => call("setBlockRect", min, max, block),   // 直方体をまとめて置く
    // ゲーム中だけの設定 (GAME_OPTS にあるもの)。脱落時と終了時に自動で元へ戻る
    setOption: (pid, name, value) => setOpt(pid, name, value),
    // 生存者どうしの姿を隠す / 見せる。脱落時と終了時は自動で見えるように戻る
    hidePlayers(on) {
      const ids = ctx.players()
      ids.forEach((a, i) => { for (const b of ids.slice(i + 1)) setPairHidden(a, b, on) })
    },
  }
  return ctx
}

// ---- チーム分けと敗者復活 ----
function makeTeams(count) {
  const need = (count - (M.alive.length % count)) % count
  if (need > 0) {
    const pool = shuffled(Object.keys(P).filter((pid) => {
      if (M.alive.indexOf(pid) >= 0) return false
      // 観戦エリアの人と、この試合の脱落者が対象
      return P[pid].mode === "spectator" || M.out.some((o) => o.pid === pid)
    }))
    for (const pid of pool.slice(0, need)) revive(pid)
  }
  const teams = []
  for (let i = 0; i < count; i++) teams.push([])
  shuffled(M.alive).forEach((pid, i) => teams[i % count].push(pid))
  return teams
}

function revive(pid, label) {
  const tag = label || "敗者復活"
  const st = P[pid]
  if (!st) return
  M.out = M.out.filter((o) => o.pid !== pid)
  M.alive.push(pid)
  st.mode = "alive"
  leaveCombat(pid)
  refundBets(st.dbId, tag + "のためベット返金")
  sayAll("[" + tag + "] " + st.name + " が復帰！", COL.green)
  centerAll("[" + tag + "]", st.name + " が復帰！", 2500, COL.green)
  soundAll("trumpetFlare", 0.6, 1)
}

// ---- ゲーム進行 ----
function tickPlay(now, ms) {
  const ctx = M.ctx
  if (!ctx) return abortMatch("試合データがないため終了しました")
  if (!ctx.started) {
    tickStarting(ctx, now)
  } else {
    tickDown(ctx, now)
    try {
      if (typeof ctx.game.tick === "function") ctx.game.tick(ctx, ms)
      ctx.tickErrors = 0
    } catch (e) {
      logError("game " + ctx.game.id + ".tick", e)
      ctx.tickErrors++
    }
    const limit = (ctx.game.timeLimitSec || 180) * 1000 + ctx.extraMs
    if (!ctx.cleared && (ctx.tickErrors >= 40 || now - ctx.startAt >= limit)) resolveTimeout(ctx)
  }
  resolveEliminations(ctx)
}

// チーム戦で倒された人を動かす。復活を待つ人は自陣で足止めし、復活しない人は観戦デッキへ送る
function tickDown(ctx, now) {
  for (const pid of Object.keys(ctx.down)) {
    const d = ctx.down[pid]
    const st = P[pid]
    if (!st || M.alive.indexOf(pid) < 0) {
      delete ctx.down[pid]
      continue
    }
    if (!d.moved) {
      d.moved = true
      if (d.until) {
        place(pid, "stage", ctx.spawnOf[pid][0], ctx.spawnOf[pid][1])
        setMoveLock(pid, true)
      } else {
        place(pid, "deck")
        st.benched = true
        const text = d.text || ["倒された", "チームが勝てば生き残れる"]
        center(pid, text[0], text[1], 3500, COL.gold, [48, 24])
      }
    }
    if (!d.until) continue
    const left = Math.ceil((d.until - now) / 1000)
    if (left > 0) {
      if (left !== d.shown) center(pid, (d.text ? d.text[0] : "復活まで") + " " + left, d.text ? d.text[1] : "", 1100, COL.gold, [56, 24])
      d.shown = left
      continue
    }
    delete ctx.down[pid]
    setMoveLock(pid, false)
    clearCenter(pid)
    st.protectUntil = now + CFG.team.protectMs
    runHook(ctx.game, "onRespawn", ctx, pid)
  }
}

// 開始前演出 (全ゲーム共通)。5-4 秒前: ゲーム名とルール / 3, 2, 1 / START! で移動と攻撃を解禁
const BIG = { rule: 28, count: 130, start: 100, title: (name) => Math.min(76, Math.floor(820 / (name.length + 2))) }

function tickStarting(ctx, now) {
  const left = Math.ceil((ctx.startAt - now) / 1000)
  if (left > 0) {
    if (left !== ctx.countShown) {
      const first = ctx.countShown < 0
      ctx.countShown = left
      if (left <= 3) {
        centerRoom(String(left), "", 1100, left === 1 ? COL.red : COL.white, [BIG.count, BIG.rule])
        soundRoom("beep", 0.6, 1)
      } else if (first) {
        centerRoom("【" + ctx.game.name + "】", ctx.ruleText, (CFG.startingSec - 3) * 1000 + 100, COL.gold, [BIG.title(ctx.game.name), BIG.rule])
        if (ctx.teams) ctx.teams.forEach((t, i) => {
          for (const pid of t) center(pid, "【" + ctx.game.name + "】", ctx.ruleText + "\nあなたは " + TEAMS[i].name + "チーム", (CFG.startingSec - 3) * 1000 + 100, TEAMS[i].color, [BIG.title(ctx.game.name), BIG.rule])
        })
        soundRoom("ominousBellHit", 0.6, 1.2)
      }
    }
    // 押されたり落ちたりした人は開始位置へ戻す
    for (const pid in ctx.spawnOf) {
      const s = ctx.spawnOf[pid][0]
      const p = P[pid] && M.alive.indexOf(pid) >= 0 ? call("getPosition", pid) : null
      if (p && (Math.abs(p[0] - s[0]) > 0.8 || Math.abs(p[2] - s[2]) > 0.8 || Math.abs(p[1] - s[1]) > 1.2)) teleport(pid, s)
    }
    return
  }
  ctx.started = true
  M.phase = "PLAY"
  for (const pid of M.alive) setMoveLock(pid, false)
  centerRoom("START!", "", 1000, COL.red, [BIG.start, BIG.rule])
  for (const pid of M.alive) call("sendFlyingMiddleMessage", pid, [txt("START!", COL.gold, 48, true)], 100, 1000)
  soundRoom("game_start_countdown_final", 0.7, 1)
}

// 制限時間切れ (またはゲーム側の異常) の決着
function resolveTimeout(ctx) {
  if (typeof ctx.game.onTimeout === "function" && !ctx.timedOut) {
    ctx.timedOut = true
    runHook(ctx.game, "onTimeout", ctx)
    if (ctx.cleared || Object.keys(ctx.pending).length) return
    if (!ctx.timedOut && ctx.tickErrors < 40) return      // ctx.extend() でサドンデスに入った
    ctx.timedOut = true
  }
  const alive = shuffled(ctx.players())
  if (ctx.category === "B") {
    ctx.finish()
  } else if (ctx.teams) {
    // 2 チーム戦は上位 1 チーム、4 チーム戦は上位 2 チームが残る (同点はランダム)
    const order = shuffled(ctx.teams.map((_, i) => i)).sort((a, b) => ctx.teamScore[b] - ctx.teamScore[a])
    ctx.finishTeams(order.slice(0, ctx.teams.length / 2))
  } else {
    // 得点が低い順、同点なら体力が低い順、それも同じならランダム
    const key = (pid) => (ctx.score[pid] || 0) * 1000 + callOr(0, "getHealth", pid)
    alive.sort((a, b) => key(a) - key(b))
    alive.slice(0, Math.max(0, alive.length - ctx.floor)).forEach((pid, i) => ctx.eliminate(pid, "時間切れ", i))
  }
}

// この tick に申告された脱落をまとめて処理する。
// floor の人数で必ず止めるため、全員が同時に落ちても最後まで残っていた上位者が生存扱いになる。
function resolveEliminations(ctx) {
  const ids = Object.keys(ctx.pending)
  if (ids.length) {
    const order = shuffled(ids).sort((a, b) => ctx.pending[a].rank - ctx.pending[b].rank)
    for (const pid of order) {
      if (M.alive.length <= ctx.floor) {
        if (P[pid]) sayAll(P[pid].name + " は最後まで残ったため生存扱いになります", COL.green)
        continue
      }
      knockOut(ctx, pid, ctx.pending[pid].reason, ctx.pending[pid].rank)
    }
    ctx.pending = {}
    refreshBetShop()
  }
  checkRoundEnd()
}

function knockOut(ctx, pid, reason, rank) {
  const i = M.alive.indexOf(pid)
  if (i < 0) return
  M.alive.splice(i, 1)
  const st = P[pid]
  const name = st ? st.name : "?"
  M.out.push({ pid, name, round: M.round })
  M.roundEliminationOrder.push({ pid, name, at: nowMs(), rank: rank || 0, left: false })
  ctx.outNames.push(name)
  runHook(ctx.game, "onEliminate", ctx, pid, reason)
  sayAll("[脱落] " + name + (reason ? "  (" + reason + ")" : "") + "   残り " + M.alive.length + " 人", COL.red)
  soundAll("cannonFire1", 0.4, 0.8)
  if (!st) return
  st.mode = "spectator"
  setTeam(pid, -1)
  place(pid, "deck")
  center(pid, "脱落", ctx.isFinal ? "準優勝です" : "観戦エリアで優勝予想ベットに参加できます", 4000, COL.red)
}

function checkRoundEnd() {
  const ctx = M.ctx
  if (!inRound() || !ctx || ctx.over) return
  const n = M.alive.length
  if (ctx.isFinal) {
    if (n <= 1) proceed()          // 1 人なら優勝 (相手の退出による不戦勝も同じ)
    return
  }
  if (ctx.cleared || n <= ctx.endAt) endRound()
}

function leaveStage(ctx) {
  ctx.over = true
  runHook(ctx.game, "cleanup", ctx)
  for (const pid of M.alive) if (P[pid]) place(pid, "lobby")
}

function endRound() {
  const ctx = M.ctx
  // 延長戦を上限まで行っても絞れない時だけの最後の保険
  if (M.round >= M.maxRounds + CFG.maxOvertime) {
    while (M.alive.length > 2) knockOut(ctx, pickRandom(M.alive), "延長戦の人数調整")
  }
  leaveStage(ctx)
  M.result = { name: ctx.game.name, outCount: ctx.outNames.length, outNames: ctx.outNames }
  for (const pid of M.alive) {
    const st = P[pid]
    if (!st) continue
    st.save.r++
    addCoins(pid, CFG.roundReward, "第" + M.round + "ゲーム 突破ボーナス")
    progressMission(pid, "round", 1)
    savePlayer(st, true)
  }
  enterInter(false)     // この中の evaluateNextStep() で、優勝 / 最終戦 / 準決勝 / 延長戦 / 通常 に分かれる
}

// ---- 優勝 ----
function champion(pid) {
  M.phase = "WIN"
  M.winner = pid
  M.winAt = nowMs()
  M.fxAt = 0
  M.betClosed = true
  if (M.ctx) M.ctx.over = true
  const st = P[pid]
  leaveCombat(pid)
  setMoveLock(pid, false)
  healFull(pid)
  const name = st ? st.name : "?"
  sayAll("[優勝] " + name + " がデスゲームを制しました！", COL.gold)
  centerAll("優勝  " + name, "賞金 " + CFG.winReward + " Coins", CFG.victorySec * 1000, COL.gold)
  soundAll("crowdCheer", 0.8, 1)
  if (st) {
    st.save.w++
    addCoins(pid, CFG.winReward, "優勝賞金")
    progressMission(pid, "win", 1)
    savePlayer(st, true)
  }
  settleBets(pid)
  refreshBetShop()
}

function tickWin(now) {
  if (now - M.winAt >= CFG.victorySec * 1000) return resetToLobby()
  if (now < M.fxAt) return
  M.fxAt = now + 700
  const p = P[M.winner] ? call("getPosition", M.winner) : null
  if (!p) return
  soundAll("firecracker" + (1 + Math.floor(Math.random() * 4)), 0.5, 1)
  burst(p, [200, 20, 20, 1], [255, 210, 60, 1])
}

function abortMatch(message) {
  sayAll(message, COL.gray)
  refundBets(null, "試合中止のためベット返金")
  resetToLobby()
}

function resetToLobby() {
  const ctx = M.ctx
  if (ctx) {
    ctx.over = true
    runHook(ctx.game, "cleanup", ctx)
  }
  discardNext()
  M.phase = "LOBBY"
  M.ctx = null
  M.alive = []
  M.out = []
  M.step = null
  M.roundEliminationOrder = []
  M.round = 0
  M.result = null
  M.winner = null
  M.countdownEnd = 0
  M.betClosed = false
  M.forced = ""
  for (const pid in P) {
    P[pid].mode = "lobby"
    clearCenter(pid)
    place(pid, "lobby")
  }
  refreshBetShop()
  saveAll(true)
}

function tickMatch(now, ms) {
  if (M.phase === "LOBBY") tickLobby(now)
  else if (M.phase === "INTER") tickInter(now)
  else if (inRound()) tickPlay(now, ms)
  else if (M.phase === "WIN") tickWin(now)
}

// ---- 右側の情報表示 ----
function updateHud(pid) {
  const st = P[pid]
  if (!st) return
  const L = [txt("DEATH GAME\n", COL.red, 18, true)]
  if (M.phase === "LOBBY") {
    const n = Object.keys(P).length
    if (READY.lobby === false) L.push(txt("ロビー未建築 (管理者: !buildlobby)\n", COL.gray, 13))
    else if (!gamePool("FINAL", 2).length) L.push(txt("最終戦の部屋の床が足りません (管理者: !rooms)\n", COL.gray, 13))
    else L.push(txt("参加者 " + n + " / " + CFG.minPlayers + "人以上で開始\n", COL.white, 14))
    if (M.countdownEnd) L.push(txt("開始まで " + Math.max(0, Math.ceil((M.countdownEnd - nowMs()) / 1000)) + " 秒\n", COL.gold, 14, true))
  } else {
    const c = M.ctx
    const title = c && inRound() ? (STEP_NAME[c.step] || "第" + M.round + "ゲーム") + "  " + c.game.name
      : M.phase === "WIN" ? "優勝者決定" : "インターバル"
    L.push(txt(title + "\n", COL.gold, 15, true))
    L.push(txt("ラウンド " + Math.min(M.round, M.maxRounds) + " / 最大 " + M.maxRounds + "\n", COL.white, 13))
    L.push(txt("生存者 " + M.alive.length + " 人" + (c && c.category === "A" ? "  (残り" + c.targetSurvivors + "人で終了)" : "") + "\n", COL.white, 14))
    const team = c && c.teams && inRound() ? TEAMS[c.teamOf(pid)] : null
    if (team) L.push(txt("あなたは " + team.name + "チーム\n", team.color, 15, true))
    if (c && c.status && inRound()) {
      for (const line of Array.isArray(c.status) ? c.status : [[c.status, COL.blue]]) L.push(txt(line[0] + "\n", line[1], 14, !!team))
    }
    if (c && c.statusOf[pid] && inRound()) L.push(txt(c.statusOf[pid] + "\n", COL.gold, 15, true))
    const role = st.benched ? ["倒された (結果待ち)", COL.gray] : st.mode === "alive" ? ["生存中", COL.green] : st.mode === "waiting" ? ["ロビーで待機中", COL.gray] : ["観戦中", COL.red]
    L.push(txt(role[0] + "\n", role[1], 14, true))
    if (st.mode !== "alive") {
      const bets = BETS.list.filter((b) => b.dbId === st.dbId && M.alive.indexOf(b.target) >= 0)
      if (bets.length) {
        const pay = bets.reduce((s, b) => s + Math.floor(b.amount * b.odds), 0)
        L.push(txt("予想 " + bets[0].targetName + "  的中で " + pay + "\n", COL.gold, 13))
      } else if (betOpen()) {
        L.push(txt("ベット受付中 x" + currentOdds().toFixed(1) + "\n", COL.gold, 13))
      }
    }
  }
  L.push(txt("Coins " + st.save.c + "\n", COL.gold, 15, true))
  L.push(txt("優勝 " + st.save.w + "  キル " + st.save.k + "  突破 " + st.save.r, COL.gray, 12))
  setOpt(pid, "RightInfoText", L)
}


// ======================================================================
//  12. ゲーム本体
//      タイプ A : 爆弾ゲーム / 横型アスレチックレース / ノックアウト / 自動生成迷路 / PvPサバイバル
//      タイプ B : だるまさんがころんだ / カラーダッシュ / ステルス〇×ゲーム / TNTラン / レーザー回避
//      2 チーム : 綱引き / キャプチャー・ザ・フラッグ / チームPvP
//      4 チーム : コア防衛戦 / キング・オブ・ザ・ヒル
//      最終戦   : 1対1 PvP / 1対1 アスレチックレース
// ======================================================================

// ---- 共通の部品 ----

// 中心のまわりに円形に並べた開始位置へ全員を配置する
function spawnCircle(ctx, pids, radius) {
  const c = ctx.arena.center
  pids.forEach((pid, i) => {
    const a = (Math.PI * 2 * i) / Math.max(1, pids.length)
    ctx.spawn(pid, [c[0] + Math.cos(a) * radius, c[1], c[2] + Math.sin(a) * radius], [-Math.cos(a), 0, -Math.sin(a)])
  })
}

// CFG の spawns へ割り当て、部屋の中心を向かせる。人数の方が多い時は同じ地点で少しずらす。
function spawnAtPoints(ctx) {
  const points = shuffled(ctx.arena.spawns)
  const c = ctx.arena.center
  shuffled(ctx.players()).forEach((pid, i) => {
    const s = points[i % points.length]
    const n = Math.floor(i / points.length)
    const pos = n ? add3(s, Math.cos(n * 2.1) * 1.1, 0, Math.sin(n * 2.1) * 1.1) : s
    ctx.spawn(pid, pos, [c[0] - pos[0], 0, c[2] - pos[2]])
  })
}

// fallY より下に落ちた人を脱落にする。高い位置にいた人ほど長く残った扱い。
function eliminateFallen(ctx) {
  for (const pid of ctx.players()) {
    const p = ctx.position(pid)
    if (p && p[1] < ctx.arena.fallY) ctx.eliminate(pid, "落下", p[1])
  }
}

// 落下で脱落しないゲーム用。部屋の外へ落ちた人を開始位置へ戻す。
function returnFallen(ctx) {
  for (const pid of ctx.players()) {
    const p = ctx.position(pid)
    if (p && p[1] < ctx.arena.fallY && ctx.spawnOf[pid]) ctx.teleport(pid, ctx.spawnOf[pid][0], ctx.spawnOf[pid][1])
  }
}

const secondsLeft = (ctx) => Math.max(0, Math.ceil(ctx.game.timeLimitSec + (ctx.extraMs - ctx.elapsed()) / 1000))

// ---- 先着順のゲーム (レースと迷路) の共通処理 ----
function goalIn(ctx, pid) {
  const list = ctx.data.goal
  list.push(pid)
  ctx.chat("[ゴール] " + ctx.name(pid) + "  (" + list.length + "/" + ctx.targetSurvivors + ")", COL.gold)
  ctx.tell(pid, "GOAL", ctx.isFinal ? "先にゴールした！" : list.length + "位  生き残り確定", 3000, COL.gold, [64, 24])
  ctx.setStatusOf(pid, "ゴール済み (" + list.length + "位)")
  sound(pid, "levelup", 0.7, 1)
}

// ゴールした人数を確認し、先着 targetSurvivors 人がそろったら終了させる。まだなら true を返す。
function raceOpen(ctx) {
  const alive = ctx.players()
  ctx.data.goal = ctx.data.goal.filter((pid) => alive.indexOf(pid) >= 0)
  const n = ctx.data.goal.length
  ctx.setStatus("ゴール " + n + "/" + ctx.targetSurvivors + "  残り時間 " + secondsLeft(ctx) + " 秒")
  if (n < ctx.targetSurvivors) return true
  ctx.keepTop(ctx.data.goal, "ゴールできなかった")
  return false
}

// 時間切れ: ゴール済みの人、続いて betterFirst の順で上位を残す
function raceTimeout(ctx, betterFirst) {
  const rest = ctx.players().filter((pid) => ctx.data.goal.indexOf(pid) < 0).sort(betterFirst)
  ctx.keepTop(ctx.data.goal.concat(rest), "時間切れ")
}

// ---- GAMES_TYPE_A (1) : 爆弾ゲーム ----
const BOMB_ARMOR = [
  [46, "Red Wood Helmet"], [47, "Red Wood Chestplate"], [48, "Red Wood Gauntlets"], [49, "Red Wood Leggings"], [50, "Red Wood Boots"],
]

function holdBomb(ctx, bomb, pid, from) {
  if (bomb.pid) {
    for (const a of BOMB_ARMOR) call("setItemSlot", bomb.pid, a[0], "Air", null)
    ctx.setStatusOf(bomb.pid, "")
  }
  bomb.pid = pid
  bomb.from = from
  bomb.at = ctx.elapsed()
  ctx.give(pid, BOMB_ARMOR)
  warnBomb(ctx, bomb)
  sound(pid, "horrorAccent1", 0.7, 1.4)
}

function warnBomb(ctx, bomb) {
  const left = Math.max(0, Math.ceil((bomb.explodeAt - ctx.elapsed()) / 1000))
  ctx.tell(bomb.pid, "あなたが爆弾持ち！", "残り " + left + " 秒  殴って押し付けろ！", 1300, COL.red, [52, 26])
  ctx.setStatusOf(bomb.pid, "あなたが爆弾持ち！")
}

GAMES_TYPE_A.push({
  id: "bomb_tag",
  name: "爆弾ゲーム",
  category: "A",
  arena: "bomb",
  timeLimitSec: 600,   // 15 秒ごとに必ず脱落者が出るので、ここまで長引くことはない
  rule: (ctx) => "爆弾を殴って押し付けろ！ 残り" + ctx.targetSurvivors + "人で終了！",

  init(ctx) {
    ctx.data.bombs = []      // { pid, from, at, explodeAt }
    ctx.data.shown = -1
    spawnAtPoints(ctx)
    ctx.enableCombat(ctx.players(), "touch")
  },

  tick(ctx) {
    const d = ctx.data
    const t = ctx.elapsed()
    returnFallen(ctx)
    d.bombs = d.bombs.filter((b) => ctx.players().indexOf(b.pid) >= 0)   // 退出した人の爆弾は消える
    for (const b of d.bombs) {
      if (t < b.explodeAt) continue
      const p = ctx.position(b.pid)
      if (p) burst(p, [255, 60, 0, 1], [255, 220, 80, 1])
      ctx.sound("cannonFire2", 0.8, 0.7)
      ctx.eliminate(b.pid, "爆発")
    }
    d.bombs = d.bombs.filter((b) => t < b.explodeAt)

    // 爆弾が無くなり、まだ人数が多ければ次の人へ (最初の 1 秒は START! を見せる)
    const alive = ctx.players()
    if (!d.bombs.length && alive.length > ctx.targetSurvivors && t >= 1000) {
      const want = alive.length >= CFG.bombTag.twoBombsFrom ? 2 : 1
      const holders = shuffled(alive).slice(0, Math.min(want, alive.length - ctx.targetSurvivors))
      for (const pid of holders) {
        const b = { pid: null, explodeAt: t + CFG.bombTag.fuseSec * 1000 }
        d.bombs.push(b)
        holdBomb(ctx, b, pid, null)
      }
      ctx.chat("[爆弾] " + holders.map(ctx.name).join(", ") + " が爆弾持ちになった", COL.red)
      d.shown = -1
    }
    if (!d.bombs.length) return
    const left = Math.ceil((d.bombs[0].explodeAt - t) / 1000)
    if (left === d.shown) return
    d.shown = left
    d.bombs.forEach((b) => warnBomb(ctx, b))
    ctx.setStatus("爆弾 " + d.bombs.map((b) => ctx.name(b.pid)).join(", ") + "  残り " + left + " 秒")
    if (left <= 5) ctx.sound("beep", 0.5, left <= 2 ? 1.6 : 1.2)
  },

  // 爆弾持ちが殴ると相手へ移る。爆発までの残り時間は引き継ぐ。
  onHit(ctx, attacker, victim) {
    const b = ctx.data.bombs.find((q) => q.pid === attacker)
    if (!b || ctx.data.bombs.some((q) => q.pid === victim)) return
    if (b.from === victim && ctx.elapsed() - b.at < CFG.bombTag.tagbackSec * 1000) return   // 即やり返し禁止
    holdBomb(ctx, b, victim, attacker)
    ctx.data.shown = -1
    ctx.tell(attacker, "", ctx.name(victim) + " に爆弾を押し付けた！", 1500, COL.green, [34, 24])
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) {},
})

// ---- GAMES_TYPE_A (2) : 横型アスレチックレース ----
const flatDist = (p, q) => Math.sqrt((p[0] - q[0]) * (p[0] - q[0]) + (p[2] - q[2]) * (p[2] - q[2]))

const PARKOUR_RACE = {
  id: "parkour_race",
  name: "横型アスレチックレース",
  category: "A",
  arena: "parkourRace",
  timeLimitSec: 120,
  rule: (ctx) => "落ちずに走れ！ 先着" + ctx.targetSurvivors + "人がゴールで終了！",

  init(ctx) {
    const a = ctx.arena
    ctx.data.goal = []       // ゴールした順の pid
    ctx.data.cp = {}         // pid -> 到達したチェックポイント数
    ctx.data.lane = {}       // pid -> 自分のレーンの z のずれ (レーンのない部屋では 0)
    shuffled(ctx.players()).forEach((pid, i) => {
      ctx.data.cp[pid] = 0
      ctx.data.lane[pid] = a.lanes ? a.lanes[i % a.lanes.length] : 0
      ctx.spawn(pid, add3(this.on(ctx, pid, a.start), jitter(a.startSpread[0]), 0, jitter(a.startSpread[1])), [a.goal[0] - a.start[0], 0, a.goal[2] - a.start[2]])
    })
  },

  // 座標を自分のレーンに合わせる
  on: (ctx, pid, p) => add3(p, 0, 0, ctx.data.lane[pid] || 0),

  tick(ctx) {
    const a = ctx.arena
    const d = ctx.data
    if (!raceOpen(ctx)) return
    const touch = (p, q) => flatDist(p, q) <= a.touch && Math.abs(p[1] - q[1]) <= 1.2
    for (const pid of ctx.players()) {
      const p = ctx.position(pid)
      if (!p) continue
      const done = d.goal.indexOf(pid) >= 0
      if (p[1] < a.fallY) {
        const goal = this.on(ctx, pid, a.goal)
        const back = done ? goal : d.cp[pid] ? this.on(ctx, pid, a.checkpoints[d.cp[pid] - 1]) : ctx.spawnOf[pid][0]
        ctx.teleport(pid, back, [goal[0] - back[0] || 1, 0, goal[2] - back[2]])
        sound(pid, "fallsmall", 0.5, 1)
        continue
      }
      if (done) continue
      const reached = a.checkpoints.findIndex((c, i) => i >= d.cp[pid] && touch(p, this.on(ctx, pid, c)))
      if (reached >= 0) {
        d.cp[pid] = reached + 1
        ctx.tell(pid, "チェックポイント " + d.cp[pid] + "/" + a.checkpoints.length, "", 1500, COL.green, [40, 20])
        ctx.setStatusOf(pid, "チェックポイント " + d.cp[pid] + "/" + a.checkpoints.length)
        sound(pid, "levelup", 0.5, 1.3)
      } else if (touch(p, this.on(ctx, pid, a.goal))) {
        goalIn(ctx, pid)
        ctx.rewardGoal(pid)
        if (!raceOpen(ctx)) return
      }
    }
  },

  // 到達したチェックポイントが多い順、同じならゴールに近い順
  onTimeout(ctx) {
    const d = ctx.data
    const dist = {}
    for (const pid of ctx.players()) dist[pid] = flatDist(ctx.position(pid) || ctx.arena.start, this.on(ctx, pid, ctx.arena.goal))
    raceTimeout(ctx, (x, y) => d.cp[y] - d.cp[x] || dist[x] - dist[y])
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) {},
}
GAMES_TYPE_A.push(PARKOUR_RACE)

// ---- GAMES_TYPE_A (3) : ノックアウト ----
const KNOCKBACK_STICK = [
  [0, "Stick", 1, { customDisplayName: "ノックバック棒", customDescription: "殴った相手を強く突き飛ばす (ダメージなし)" }],
]

function ringFloor(a) {
  const c = floor3(a.center)
  const r = a.radius
  return [box([c[0] - r, c[1] - 1, c[2] - r], [c[0] + r, c[1] - 1, c[2] + r], (x, y, z) => {
    const d = Math.sqrt((x - c[0]) * (x - c[0]) + (z - c[2]) * (z - c[2]))
    if (d > r + 0.4) return null
    if (d < 1) return "Block of Gold"
    return Math.floor(d) % 4 === 0 ? "Dark Red Stone" : "Darkstone Bricks"
  })]
}

// 処刑台のまわりの景色: 下に溶岩の池、四隅に火のともる柱 (床から 5 マス以上離れていて、乗ることはできない)
function lavaPit(a) {
  const c = floor3(a.center)
  const r = a.radius + 4
  const y = Math.floor(a.fallY) - 3
  const list = [lavaPool(a.center, r, y)]
  for (const i of [-r, r - 1]) for (const j of [-r, r - 1]) {
    list.push(box([c[0] + i, y + 1, c[2] + j], [c[0] + i + 1, c[1] + 6, c[2] + j + 1], (x, h) => ((h - y) % 5 === 0 ? "Orange Neon" : "Darkstone Bricks")))
  }
  return list
}

// 半径が from より大きく to 以下の床のマス
function ringCells(a, from, to) {
  const c = floor3(a.center)
  const cells = []
  for (let dx = -to; dx <= to; dx++) {
    for (let dz = -to; dz <= to; dz++) {
      const d = Math.sqrt(dx * dx + dz * dz)
      if (d <= to + 0.4 && (from < 0 || d > from + 0.4)) cells.push([c[0] + dx, c[1] - 1, c[2] + dz])
    }
  }
  return cells
}

GAMES_TYPE_A.push({
  id: "knockout",
  name: "ノックアウト",
  category: "A",
  arena: "knockout",
  timeLimitSec: 180,   // 半径 13 なら 105 秒で床がすべて消えるため、必ずその前に決着する
  rule: (ctx) => "棒で殴って落とせ！ 残り" + ctx.targetSurvivors + "人で終了！",

  // 床はラウンドのたびに自動で張り直す
  prepare(arena) { buildStage("knockout", lavaPit(arena).concat(ringFloor(arena))) },

  init(ctx) {
    ctx.data.radius = ctx.arena.radius
    ctx.data.nextAt = CFG.knockout.shrinkSec * 1000
    ctx.data.warned = null
    spawnCircle(ctx, ctx.players(), ctx.arena.radius * 0.6)
    for (const pid of ctx.players()) ctx.give(pid, KNOCKBACK_STICK)
    ctx.enableCombat(ctx.players(), "push")
  },

  tick(ctx) {
    const k = CFG.knockout
    const d = ctx.data
    const t = ctx.elapsed()
    if (d.radius >= 0) {
      if (!d.warned && t >= d.nextAt - k.warnSec * 1000) {
        // 予告: 次に消える外周を赤くする
        const inner = d.radius - k.shrink
        d.warned = { inner, cells: ringCells(ctx.arena, inner, d.radius) }
        ctx.setCells(d.warned.cells, "Red Concrete")
        ctx.sound("beep", 0.5, 0.7)
      } else if (d.warned && t >= d.nextAt) {
        ctx.setCells(d.warned.cells, "Air")
        d.radius = d.warned.inner
        d.warned = null
        d.nextAt += k.shrinkSec * 1000
        ctx.announce("足場が縮小した！", "", 1800, COL.red, [56, 22])
        ctx.sound("cannonFire2", 0.4, 0.8)
      }
    }
    ctx.setStatus(d.radius >= 0 ? "次の縮小まで " + Math.max(0, Math.ceil((d.nextAt - t) / 1000)) + " 秒" : "足場はもう無い")
    eliminateFallen(ctx)
  },

  onEliminate(ctx, pid, reason) {},

  // 消えた床を元に戻す
  cleanup(ctx) { buildStage("knockout", ringFloor(ctx.arena)) },
})

// ---- GAMES_TYPE_A (4) : 自動生成迷路 ----
// open[x][z] = 通路なら true / dist[x][z] = ゴールまでの道のり (マス数)
const MAZE = { open: null, dist: null }

// 深さ優先探索 (穴掘り法)。すべての通路がつながるので、必ずスタートからゴールまで行ける。
function digMaze(n) {
  const open = []
  for (let x = 0; x < n; x++) open.push(new Array(n).fill(false))
  open[1][1] = true
  const stack = [[1, 1]]
  while (stack.length) {
    const [x, z] = stack[stack.length - 1]
    const next = shuffled([[2, 0], [-2, 0], [0, 2], [0, -2]]).find(([dx, dz]) =>
      x + dx > 0 && x + dx < n - 1 && z + dz > 0 && z + dz < n - 1 && !open[x + dx][z + dz])
    if (!next) {
      stack.pop()
      continue
    }
    open[x + next[0] / 2][z + next[1] / 2] = true
    open[x + next[0]][z + next[1]] = true
    stack.push([x + next[0], z + next[1]])
  }
  // 全員が立てるように、スタートとゴールの角は 3 x 3 に広げる
  for (let i = 1; i <= 3; i++) {
    for (let j = 1; j <= 3; j++) {
      open[i][j] = true
      open[n - 1 - i][n - 1 - j] = true
    }
  }
  return open
}

function mazeDistances(open, gx, gz) {
  const dist = open.map((col) => col.map(() => 9999))
  dist[gx][gz] = 0
  const queue = [[gx, gz]]
  for (let i = 0; i < queue.length; i++) {
    const [x, z] = queue[i]
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!open[x + dx][z + dz] || dist[x + dx][z + dz] < 9999) continue
      dist[x + dx][z + dz] = dist[x][z] + 1
      queue.push([x + dx, z + dz])
    }
  }
  return dist
}

GAMES_TYPE_A.push({
  id: "auto_maze",
  name: "自動生成迷路",
  category: "A",
  arena: "maze",
  timeLimitSec: 90,
  rule: (ctx) => "迷路を抜けろ！ 先着" + ctx.targetSurvivors + "人がゴールで終了！",

  // 抽選で選ばれるたびに新しい迷路を作る
  prepare(arena) {
    const { n, corner: [x0, y0, z0] } = mazePoints(arena)
    const open = digMaze(n)
    MAZE.open = open
    MAZE.dist = mazeDistances(open, n - 3, n - 3)
    const top = y0 + arena.height - 1
    buildStage("maze", [box([x0, y0, z0], [x0 + n - 1, top, z0 + n - 1], (x, y, z) => {
      const i = x - x0
      const j = z - z0
      if (open[i][j]) return "Air"
      if (i >= n - 5 && j >= n - 5) return "Block of Gold"      // ゴールのまわりは金の壁
      if (i <= 4 && j <= 4) return "Lime Concrete"              // スタートのまわりは緑の壁
      if (y === top && grain(x, 6, z, 4) === 0) return "Jungle Leaves"
      return ["Cracked Stone Bricks", "Mossy Stone Bricks", "Mossy Stone Bricks", "Stone Bricks", "Stone Bricks"][grain(x, 7, z, 5)]
    })])
  },

  init(ctx) {
    const m = mazePoints(ctx.arena)
    ctx.data.goal = []
    ctx.players().forEach((pid, i) => {
      ctx.spawn(pid, add3(m.start, (i % 3) - 1, 0, (Math.floor(i / 3) % 3) - 1), [1, 0, 1])
    })
  },

  tick(ctx) {
    const goal = mazePoints(ctx.arena).goal
    returnFallen(ctx)
    if (!raceOpen(ctx)) return
    for (const pid of ctx.players()) {
      if (ctx.data.goal.indexOf(pid) >= 0) continue
      const p = ctx.position(pid)
      if (!p || Math.abs(p[0] - goal[0]) > 1.5 || Math.abs(p[2] - goal[2]) > 1.5 || Math.abs(p[1] - goal[1]) > 1.5) continue
      goalIn(ctx, pid)
      if (!raceOpen(ctx)) return
    }
  },

  // ゴールまでの道のりが短い順
  onTimeout(ctx) {
    const c = floor3(ctx.arena.corner)
    const dist = {}
    for (const pid of ctx.players()) {
      const p = floor3(ctx.position(pid) || ctx.arena.corner)
      const col = MAZE.dist && MAZE.dist[p[0] - c[0]]
      dist[pid] = col && col[p[2] - c[2]] !== undefined ? col[p[2] - c[2]] : 9999
    }
    raceTimeout(ctx, (x, y) => dist[x] - dist[y])
  },

  onEliminate(ctx, pid, reason) {},

  cleanup(ctx) {
    const { n, corner: [x0, y0, z0] } = mazePoints(ctx.arena)
    clearStage("maze", [x0, y0, z0], [x0 + n - 1, y0 + ctx.arena.height - 1, z0 + n - 1])
  },
})

// ---- GAMES_TYPE_A (5) : PvPサバイバル ----
const IRON_ARMOR = [
  [46, "Iron Helmet"], [47, "Iron Chestplate"], [48, "Iron Gauntlets"], [49, "Iron Leggings"], [50, "Iron Boots"],
]
const PVP_KIT = [[0, "Iron Sword"], [1, "Iron Bow"], [2, "Instant Healing Potion", 1], [3, "Arrow", 16], ...IRON_ARMOR]

GAMES_TYPE_A.push({
  id: "pvp_survival",
  name: "PvPサバイバル",
  category: "A",
  arena: "pvp",
  timeLimitSec: 120,   // 時間切れは残り体力の多い順に生存 (onTimeout を書かない時の共通処理)
  rule: (ctx) => "最後まで生き残れ！ 残り" + ctx.targetSurvivors + "人で終了！",

  init(ctx) {
    ctx.data.shown = -1
    spawnAtPoints(ctx)
    for (const pid of ctx.players()) ctx.give(pid, PVP_KIT)
  },

  tick(ctx) {
    const d = ctx.data
    returnFallen(ctx)
    ctx.setStatus("残り時間 " + secondsLeft(ctx) + " 秒")
    if (d.fighting) return
    // 散開タイム: 戦闘を有効にするまではダメージを受けない
    const left = Math.max(0, Math.ceil(CFG.pvpSafeSec - ctx.elapsed() / 1000))
    if (left === d.shown) return
    const first = d.shown < 0
    d.shown = left
    if (left > 0) {
      const text = left + "秒後にPvP開始！"
      if (first) ctx.announce("START!", text, 1100, COL.red, [BIG.start, 40])
      else ctx.announce(text, "", 1100, COL.gold, [56, 22])
      return
    }
    d.fighting = true
    ctx.enableCombat(ctx.players(), "damage")
    ctx.announce("PvP開始！", "", 1200, COL.red, [64, 22])
    ctx.sound("ominousBellHit", 0.7, 1)
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) {},
})

// ---- GAMES_TYPE_B (1) : だるまさんがころんだ ----
const LIGHT = {
  green: { text: "動け！（緑）", color: "#50e050", neon: "Lime Neon" },
  red: { text: "止まれ！（赤）", color: "#ff3030", neon: "Red Neon" },
}
const between = (range) => range[0] + Math.random() * (range[1] - range[0])

// コース奥の壁にある信号の範囲 (ブロック座標)
function signalRect(a) {
  const x = Math.floor(a.goal[0]) + 7
  const y = Math.floor(a.goal[1])
  const z = Math.floor(a.goal[2])
  return [[x, y + 2, z - 3], [x, y + 5, z + 3]]
}

// 信号の前に立つ大きな人形。緑の間は向こうを向き、赤になると振り返る
function turnDoll(ctx) {
  const d = ctx.data
  const pos = add3(ctx.arena.goal, 5, 0, 0)
  if (!d.doll && supportReady(pos)) {
    sweepOld(pos, 1, 3)
    d.doll = call("attemptCreateMeshEntity", "Person", { size: 2.2, pose: "standing", textures: { head: "tentacle_girl" }, hideDist: 120 }) || null
    if (d.doll) call("setPosition", d.doll, pos[0], pos[1], pos[2])
  }
  if (d.doll) call("setEntityRotation", d.doll, 0, d.light === "red" ? -Math.PI / 2 : Math.PI / 2, 0)
}

GAMES_TYPE_B.push({
  id: "red_light_green_light",
  name: "だるまさんがころんだ",
  category: "B",
  arena: "redLight",
  timeLimitSec: 60,
  rule: "緑で進め、赤で止まれ！ 60秒以内にゴールへ！",

  init(ctx) {
    const a = ctx.arena
    ctx.data = { light: "", nextAt: 1000, checkAt: 0, still: null, goal: [], doll: null }   // 最初の 1 秒は START! を見せる
    for (const pid of ctx.players()) ctx.spawn(pid, add3(a.start, jitter(a.startSpread[0]), 0, jitter(a.startSpread[1])), [1, 0, 0])
  },

  tick(ctx) {
    const c = CFG.redLight
    const d = ctx.data
    const t = ctx.elapsed()
    const line = Math.floor(ctx.arena.goal[0])
    returnFallen(ctx)
    const pos = {}
    for (const pid of ctx.players()) pos[pid] = ctx.position(pid)

    // 赤: 猶予のあとの位置を基準にして、そこから動いた距離を見る (ゴール済みの人は対象外)
    if (d.light === "red" && t >= d.checkAt) {
      if (!d.still) d.still = pos
      for (const pid in pos) {
        const p = pos[pid]
        const q = d.still[pid]
        if (!p || !q || d.goal.indexOf(pid) >= 0) continue
        if (flatDist(p, q) >= c.moveLimit) ctx.eliminate(pid, "赤で動いた", p[0])
      }
    }
    for (const pid of ctx.players()) {
      if (!pos[pid] || pos[pid][0] < line || d.goal.indexOf(pid) >= 0) continue
      d.goal.push(pid)
      ctx.chat("[ゴール] " + ctx.name(pid), COL.gold)
      ctx.tell(pid, "GOAL", "突破確定", 2500, COL.gold, [64, 24])
      ctx.setStatusOf(pid, "ゴール済み")
      sound(pid, "levelup", 0.7, 1)
    }
    const run = ctx.players()
    d.goal = d.goal.filter((pid) => run.indexOf(pid) >= 0)
    ctx.setStatus((d.light ? LIGHT[d.light].text + "  " : "") + "ゴール " + d.goal.length + " 人  残り " + secondsLeft(ctx) + " 秒")
    if (d.goal.length === run.length) return ctx.finish()

    // 奥の信号。コースが長く、スタート直後はまだ読み込まれていないことがあるので、読み込まれてから点ける
    const [min, max] = signalRect(ctx.arena)
    if (d.light && d.signal !== d.light && call("getBlock", min[0], min[1], min[2]) !== "Unloaded") {
      d.signal = d.light
      ctx.fill(min, max, LIGHT[d.light].neon)
      if (!d.doll) turnDoll(ctx)
    }

    if (t < d.nextAt) return
    d.light = d.light === "green" ? "red" : "green"
    turnDoll(ctx)
    const ms = Math.round(between(d.light === "green" ? c.greenSec : c.redSec) * 1000)
    d.nextAt = t + ms
    d.checkAt = t + c.graceMs
    d.still = null
    const look = LIGHT[d.light]
    for (const pid in P) {
      if ((P[pid].mode === "alive" || P[pid].zone === "deck") && d.goal.indexOf(pid) < 0) center(pid, look.text, "", ms, look.color, [76, 24])
    }
    ctx.sound(d.light === "green" ? "beep" : "reverseBeep", 0.7, d.light === "green" ? 1.4 : 1)
  },

  // ゴールしていない人は脱落。全員未ゴールなら、前に進んでいた上位 2 人が残る
  onTimeout(ctx) {
    for (const pid of ctx.players()) {
      if (ctx.data.goal.indexOf(pid) < 0) ctx.eliminate(pid, "時間内にゴールできなかった", (ctx.position(pid) || ctx.arena.start)[0])
    }
    ctx.finish()
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) {
    if (ctx.data.doll) call("deleteMeshEntity", ctx.data.doll)
    ctx.data.doll = null
    const [min, max] = signalRect(ctx.arena)
    buildStage("redLight", [box(min, max, () => "Gray Neon")])
  },
})

// ---- GAMES_TYPE_B (2) : カラーダッシュ ----
// 指定された色以外の床が消える。全ラウンドを耐えた全員が突破。
const DASH_COLORS = [
  { name: "赤", block: "Red Concrete", color: "#ff4040" },
  { name: "青", block: "Blue Concrete", color: "#5080ff" },
  { name: "黄", block: "Yellow Concrete", color: "#ffe040" },
  { name: "緑", block: "Lime Concrete", color: "#60e060" },
  { name: "紫", block: "Purple Concrete", color: "#c060ff" },
  { name: "白", block: "White Concrete", color: "#ffffff" },
]
const DASH = { safe: 0, layout: null }     // 今の床。safe = 次に指定する色、layout = タイルごとの色番号

function dashBounds(a) {
  const size = a.tiles * a.tileSize
  const c = floor3(a.center)
  const x0 = c[0] - size / 2
  const z0 = c[2] - size / 2
  return { x0, z0, size, y: c[1] - 1 }
}

// 次に指定する色とタイルの色を決める。指定色は必ず safeCount 枚ある。
function dashShuffle(a, round) {
  const safe = Math.floor(Math.random() * DASH_COLORS.length)
  const others = DASH_COLORS.map((_, i) => i).filter((i) => i !== safe)
  const list = []
  for (let i = 0; i < a.tiles * a.tiles; i++) list.push(i < CFG.colorDash.safeTiles[round] ? safe : pickRandom(others))
  DASH.safe = safe
  DASH.layout = shuffled(list)
}

function dashPaint(a, layout, blockOf) {
  const b = dashBounds(a)
  layout.forEach((color, i) => {
    const x = b.x0 + Math.floor(i / a.tiles) * a.tileSize
    const z = b.z0 + (i % a.tiles) * a.tileSize
    const block = blockOf(color)
    if (block) call("setBlockRect", [x, b.y, z], [x + a.tileSize - 1, b.y, z + a.tileSize - 1], block)
  })
}

// colorAt(タイルの行, 列) で色番号を返す床
function dashRegion(a, colorAt) {
  const b = dashBounds(a)
  return [box([b.x0, b.y, b.z0], [b.x0 + b.size - 1, b.y, b.z0 + b.size - 1], (x, y, z) =>
    DASH_COLORS[colorAt(Math.floor((x - b.x0) / a.tileSize), Math.floor((z - b.z0) / a.tileSize))].block)]
}

// ゲームの無い時の床。部屋の生成と、終了後の修復に使う。
const dashFloor = (a) => dashRegion(a, (i, j) => (i + j) % DASH_COLORS.length)

// 床を囲む壁。音の波形のように光る
function dashWalls(a) {
  const b = dashBounds(a)
  const x1 = b.x0 + b.size
  const z1 = b.z0 + b.size
  const at = (u, y) => {
    const level = [2, 4, 6, 3, 5, 7, 4][((u % 7) + 7) % 7]
    return y - b.y <= level && y > b.y ? ["Magenta Neon", "Cyan Neon", "Yellow Neon", "Lime Neon"][((Math.floor(u / 7) % 4) + 4) % 4] : "Black Concrete"
  }
  return [
    box([b.x0 - 1, b.y, b.z0 - 1], [b.x0 - 1, b.y + 8, z1], (x, y, z) => at(z, y)), box([x1, b.y, b.z0 - 1], [x1, b.y + 8, z1], (x, y, z) => at(z, y)),
    box([b.x0, b.y, b.z0 - 1], [x1 - 1, b.y + 8, b.z0 - 1], (x, y) => at(x, y)), box([b.x0, b.y, z1], [x1 - 1, b.y + 8, z1], (x, y) => at(x, y)),
  ]
}

GAMES_TYPE_B.push({
  id: "color_dash",
  name: "カラーダッシュ",
  category: "B",
  arena: "colorDash",
  timeLimitSec: 90,
  rule: "指定された色の床に乗れ！ ほかの床は消える！",

  // 開始時の床をランダムに塗る
  prepare(arena) {
    dashShuffle(arena, 0)
    const layout = DASH.layout
    buildStage("colorDash", dashRegion(arena, (i, j) => layout[i * arena.tiles + j]))
  },

  init(ctx) {
    ctx.data = { wave: 0, step: "next", at: 1000, safe: DASH.safe, layout: DASH.layout }   // 最初の 1 秒は START! を見せる
    spawnCircle(ctx, ctx.players(), ctx.arena.tiles * ctx.arena.tileSize * 0.25)
  },

  tick(ctx) {
    const c = CFG.colorDash
    const d = ctx.data
    const t = ctx.elapsed()
    eliminateFallen(ctx)
    if (t < d.at) return
    if (d.step === "next") {
      if (d.wave >= c.limitSec.length) return ctx.finish()
      if (d.wave > 0) {
        dashShuffle(ctx.arena, d.wave)
        d.safe = DASH.safe
        d.layout = DASH.layout
        dashPaint(ctx.arena, d.layout, (i) => DASH_COLORS[i].block)
      }
      const sec = c.limitSec[d.wave]
      d.wave++
      const color = DASH_COLORS[d.safe]
      ctx.announce(color.name + "に乗れ！", "ラウンド " + d.wave + " / " + c.limitSec.length + "   猶予 " + sec.toFixed(1) + " 秒", sec * 1000, color.color, [72, 24])
      ctx.setStatus("指定色: " + color.name + "  (" + d.wave + " / " + c.limitSec.length + ")")
      for (const pid of ctx.players()) ctx.give(pid, [[0, color.block, 1]])
      ctx.sound("beep", 0.6, 1.3)
      d.step = "drop"
      d.at = t + sec * 1000
    } else {
      dashPaint(ctx.arena, d.layout, (i) => (i === d.safe ? null : "Air"))
      ctx.sound("cannonFire3", 0.4, 0.9)
      d.step = "next"
      d.at = t + c.dropSec * 1000
    }
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) { buildStage("colorDash", dashFloor(ctx.arena)) },
})

// ---- GAMES_TYPE_B (3) : ステルス〇×ゲーム ----
// 固定問題。ans: true = 〇 / false = ×
const OX_QUESTIONS = [
  // Bloxd.io とブロックゲーム
  { q: "Bloxd.io はブラウザで遊べるゲームである", ans: true },
  { q: "Bloxd.io のワールドコードは JavaScript で書く", ans: true },
  { q: "Bloxd.io は専用のゲーム機がないと遊べない", ans: false },
  { q: "Bloxd.io ではほかのプレイヤーと一緒に遊べない", ans: false },
  { q: "マイクラのクリーパーは近づくと爆発する", ans: true },
  { q: "マイクラのクリーパーは日光を浴びると燃える", ans: false },
  { q: "マイクラのゾンビは日光を浴びると燃える", ans: true },
  { q: "マイクラのエンダーマンは水が苦手である", ans: true },
  { q: "マイクラのエンダーマンは目を合わせても怒らない", ans: false },
  { q: "マイクラのダイヤは木のツルハシで手に入る", ans: false },
  { q: "マイクラの黒曜石は石のツルハシで手に入る", ans: false },
  { q: "マイクラのネザーでベッドを使うと爆発する", ans: true },
  { q: "マイクラのネザーではバケツの水を置ける", ans: false },
  { q: "マイクラの村人はエメラルドで取引する", ans: true },
  { q: "マイクラのオオカミは魚で手なずける", ans: false },
  { q: "マイクラの TNT は火薬と砂で作る", ans: true },
  { q: "マイクラのベッドは羊毛がなくても作れる", ans: false },
  { q: "マイクラの砂ブロックは支えがないと落ちる", ans: true },
  { q: "マイクラのエンダードラゴンはネザーにいる", ans: false },
  // 科学と生き物
  { q: "太陽は惑星である", ans: false },
  { q: "月は自分で光を出している", ans: false },
  { q: "太陽系で一番大きい惑星は木星である", ans: true },
  { q: "火星は「赤い惑星」と呼ばれる", ans: true },
  { q: "光は音より速い", ans: true },
  { q: "音は真空の中でも伝わる", ans: false },
  { q: "氷は水に浮く", ans: true },
  { q: "ダイヤモンドは炭素でできている", ans: true },
  { q: "磁石はアルミ缶にくっつく", ans: false },
  { q: "鉄の元素記号は Fe である", ans: true },
  { q: "金の元素記号は Ag である", ans: false },
  { q: "クモは昆虫である", ans: false },
  { q: "クジラは魚の仲間である", ans: false },
  { q: "コウモリは鳥の仲間である", ans: false },
  { q: "ペンギンは鳥の仲間である", ans: true },
  { q: "タコには心臓が 3 つある", ans: true },
  { q: "キリンの首の骨の数は人間と同じ 7 個である", ans: true },
  { q: "陸上で一番足が速い動物はライオンである", ans: false },
  { q: "昆虫の足は 8 本である", ans: false },
  // 地理
  { q: "日本の都道府県は全部で 47 ある", ans: true },
  { q: "日本で一番高い山は富士山である", ans: true },
  { q: "日本で一番大きい湖は琵琶湖である", ans: true },
  { q: "日本で一番長い川は利根川である", ans: false },
  { q: "日本で一番面積が小さい都道府県は大阪府である", ans: false },
  { q: "沖縄県の県庁所在地は那覇市である", ans: true },
  { q: "世界で一番面積が大きい国はロシアである", ans: true },
  { q: "世界で一番広い海は大西洋である", ans: false },
  { q: "オーストラリアの首都はシドニーである", ans: false },
  { q: "カナダの首都はトロントである", ans: false },
  { q: "アメリカの首都はニューヨークである", ans: false },
  { q: "ブラジルで主に話されるのはポルトガル語である", ans: true },
  { q: "エジプトはアフリカ大陸にある", ans: true },
  { q: "南極は大陸である", ans: true },
  // 一般常識と雑学
  { q: "1 時間は 3600 秒である", ans: true },
  { q: "うるう年は 1 年が 365 日である", ans: false },
  { q: "1 ダースは 10 個である", ans: false },
  { q: "1 キロメートルは 100 メートルである", ans: false },
  { q: "三角形の内角の和は 360 度である", ans: false },
  { q: "1 から 10 まで全部足すと 55 になる", ans: true },
  { q: "アルファベットは全部で 26 文字である", ans: true },
  { q: "サッカーは 1 チーム 11 人で試合をする", ans: true },
  { q: "野球で守備につくのは 1 チーム 10 人である", ans: false },
  { q: "オリンピックのマークの輪は 6 つである", ans: false },
  { q: "チェス盤のマス目は 64 マスである", ans: true },
  { q: "将棋では取った相手の駒を使える", ans: true },
  { q: "干支には「ねこ」が入っている", ans: false },
  { q: "豆腐の原料は小麦である", ans: false },
  { q: "チーズは動物の乳から作られる", ans: true },
  { q: "1 バイトは 8 ビットである", ans: true },
  { q: "10 円玉には平等院鳳凰堂が描かれている", ans: true },
  { q: "5 円玉には穴があいていない", ans: false },
]

const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1))

// 計算問題。正解と惜しい不正解を 50% ずつ作る
function calcQuestion() {
  const type = pickRandom(["+", "-", "x"])
  let a = type === "x" ? randInt(3, 12) : randInt(11, 79)
  let b = type === "x" ? randInt(3, 9) : randInt(11, 79)
  if (type === "-" && a < b) [a, b] = [b, a]
  const real = type === "+" ? a + b : type === "-" ? a - b : a * b
  const ans = Math.random() < 0.5
  let shown = real
  if (!ans) {
    const near = type === "x" ? [a, -a, b, -b, 1, -1, 2, -2] : [1, -1, 2, -2, 10, -10]
    shown = real + pickRandom(near.filter((v) => real + v >= 0))
  }
  return { q: a + " " + type + " " + b + " = " + shown, ans }
}

// 固定問題 70 問 + 計算問題 40 問 = 110 問の中から、重複なしで選ぶ
function drawQuestions(count) {
  const seen = {}
  const calc = []
  while (calc.length < CFG.ox.calcPool) {
    const x = calcQuestion()
    if (seen[x.q]) continue
    seen[x.q] = true
    calc.push(x)
  }
  return shuffled(OX_QUESTIONS.concat(calc)).slice(0, count)
}

// 床の範囲 { o: 〇側, x: ×側, aisle: 通路 }。それぞれ [最小の角, 最大の角, 床のブロック]
function oxFloors(a) {
  const c = floor3(a.center)
  const y = c[1] - 1
  const strip = (x0, x1, block) => [[c[0] + x0, y, c[2] - a.halfZ], [c[0] + x1, y, c[2] + a.halfZ], block]
  return {
    o: strip(-a.aisle - a.side, -a.aisle - 1, "Lime Concrete"),
    x: strip(a.aisle + 1, a.aisle + a.side, "Red Concrete"),
    aisle: strip(-a.aisle, a.aisle, "White Concrete"),
  }
}

const oxFloorRegions = (a) => Object.values(oxFloors(a)).map((f) => box(f[0], f[1], () => f[2]))

GAMES_TYPE_B.push({
  id: "stealth_ox",
  name: "ステルス〇×ゲーム",
  category: "B",
  arena: "ox",
  timeLimitSec: 120,
  rule: "全4問！ 回答中はほかの人が見えない。正しい床へ走れ！",

  prepare(arena) { buildStage("ox", oxFloorRegions(arena)) },

  init(ctx) {
    ctx.data = { n: 0, step: "ask", at: 1000, shown: -1, wrong: [], quiz: drawQuestions(CFG.ox.questions) }
    const c = ctx.arena.center
    // 通路に 3 列で並べる
    ctx.players().forEach((pid, i) => {
      const row = Math.floor(i / 3) % 8
      ctx.spawn(pid, [c[0] + (i % 3) - 1, c[1], c[2] - 7 + row * 2], [0, 0, 1])
    })
  },

  tick(ctx) {
    const c = CFG.ox
    const d = ctx.data
    const t = ctx.elapsed()
    const floors = oxFloors(ctx.arena)
    eliminateFallen(ctx)

    if (d.step === "ask") {
      if (t < d.at) return
      // 前の問題で間違えた側に、落ちずに残っている人も脱落させる
      for (const pid of d.wrong) ctx.eliminate(pid, "不正解")
      d.wrong = []
      if (d.n >= d.quiz.length) return ctx.finish()
      for (const k in floors) ctx.fill(...floors[k])
      d.n++
      ctx.hidePlayers(true)
      ctx.chat("[第" + d.n + "問] " + d.quiz[d.n - 1].q + "  〇か×か？", COL.gold)
      ctx.sound("beep", 0.6, 1.2)
      d.step = "answer"
      d.at = t + c.answerSec * 1000
      d.shown = -1
    }
    const quiz = d.quiz[d.n - 1]

    if (d.step === "answer") {
      const left = Math.ceil((d.at - t) / 1000)
      if (left > 0) {
        if (left === d.shown) return
        d.shown = left
        ctx.announce(quiz.q, "〇 = 緑の床    × = 赤の床    残り " + left + " 秒", 1200, left <= 3 ? COL.red : COL.white,
          [clamp(Math.floor(820 / quiz.q.length), 22, 44), 24])
        ctx.setStatus("第" + d.n + "問 / 全" + d.quiz.length + "問  残り " + left + " 秒")
        if (left <= 3) ctx.sound("beep", 0.5, 1)
        return
      }
      // 締切: 姿を見えるように戻し、不正解側の床と通路を消す
      ctx.hidePlayers(false)
      const good = quiz.ans ? "o" : "x"
      for (const pid of ctx.players()) {
        const p = ctx.position(pid)
        const x = p ? Math.floor(p[0]) : 0
        if (!p || x < floors[good][0][0] || x > floors[good][1][0]) d.wrong.push(pid)
      }
      ctx.fill(floors[quiz.ans ? "x" : "o"][0], floors[quiz.ans ? "x" : "o"][1], "Air")
      ctx.fill(floors.aisle[0], floors.aisle[1], "Air")
      ctx.announce("正解は " + (quiz.ans ? "〇" : "×"), quiz.q, c.revealSec * 1000 - 200, quiz.ans ? COL.green : COL.red, [84, 22])
      ctx.chat("[正解] " + (quiz.ans ? "〇" : "×") + "   正解 " + (ctx.players().length - d.wrong.length) + " 人 / 不正解 " + d.wrong.length + " 人", COL.gold)
      ctx.setStatus("第" + d.n + "問 / 全" + d.quiz.length + "問  正解発表")
      ctx.sound("cannonFire3", 0.4, 0.9)
      d.step = "ask"
      d.at = t + c.revealSec * 1000
    }
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) {
    for (const pid in HIDDEN) revealPlayer(pid)      // 途中で終わっても必ず見える状態へ戻す
    buildStage("ox", oxFloorRegions(ctx.arena))
  },
})

// ---- GAMES_TYPE_B (4) : TNTラン ----
const TNT_COLORS = ["Light Gray Concrete", "Yellow Concrete", "Black Concrete", "Purple Concrete"]

function tntFloors(a) {
  const c = floor3(a.center)
  const list = []
  for (let i = 0; i < a.layers; i++) {
    const y = c[1] - 1 - i * a.layerGap
    list.push(box([c[0] - a.half, y, c[2] - a.half], [c[0] + a.half, y, c[2] + a.half], () => TNT_COLORS[i % TNT_COLORS.length]))
  }
  return list
}

GAMES_TYPE_B.push({
  id: "tnt_run",
  name: "TNTラン",
  category: "B",
  arena: "tntRun",
  timeLimitSec: 50,
  rule: "踏んだ床は消える！ 走り続けて50秒耐えろ！",

  prepare(arena) { buildStage("tntRun", tntFloors(arena)) },

  init(ctx) {
    ctx.data = { marked: {} }           // "x,y,z" -> { cell, at: 消える時刻 }
    spawnCircle(ctx, ctx.players(), ctx.arena.half * 0.7)
  },

  tick(ctx) {
    const a = ctx.arena
    const d = ctx.data
    const t = ctx.elapsed()
    const c = floor3(a.center)
    ctx.setStatus("残り時間 " + secondsLeft(ctx) + " 秒")
    eliminateFallen(ctx)
    if (t >= CFG.tntRun.startMs) {
      const isFloor = (b) => Math.abs(b[0] - c[0]) <= a.half && Math.abs(b[2] - c[2]) <= a.half &&
        (c[1] - 1 - b[1]) % a.layerGap === 0 && b[1] <= c[1] - 1 && b[1] > c[1] - 1 - a.layers * a.layerGap
      for (const pid of ctx.players()) {
        const p = ctx.position(pid)
        const on = callOr([], "getBlockCoordinatesPlayerStandingOn", pid).map(floor3).filter(isFloor)
        if (!p || !on.length) continue
        // 体の中心の真下を優先する。縁に立っている時は、触れているブロックすべてが対象
        const under = on.filter((b) => b[0] === Math.floor(p[0]) && b[2] === Math.floor(p[2]))
        for (const cell of under.length ? under : on) {
          const key = cell.join(",")
          if (d.marked[key]) continue
          d.marked[key] = { cell, at: t + CFG.tntRun.breakMs }
          ctx.setCells([cell], "Red Concrete")        // 予告
        }
      }
    }
    for (const key in d.marked) {
      if (t < d.marked[key].at) continue
      ctx.setCells([d.marked[key].cell], "Air")
      delete d.marked[key]
    }
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) { buildStage("tntRun", tntFloors(ctx.arena)) },
})

// ---- GAMES_TYPE_B (5) : レーザー回避 ----
// レーザーの形。[横位置の始まり, 終わり, 高さ] の一覧で、横位置は 0〜width-1
const LASER_SHAPES = {
  // 下段: 全幅で高さ 1。ジャンプで越える
  low: (width) => [[0, width - 1, 1]],
  // 中段: 高さ 3 の壁に、幅 4 の隙間が 3 か所
  gap(width) {
    const list = []
    let from = 0
    for (let i = 0; i < 3; i++) {
      const part = Math.floor(width / 3)
      const open = i * part + randInt(1, part - 5)
      if (open > from) list.push([from, open - 1, 3])
      from = open + 4
    }
    if (from < width) list.push([from, width - 1, 3])
    return list
  },
  // 縦: 幅 3 の柱が等間隔に並ぶ。左右に避ける
  column(width) {
    const list = []
    for (let u = randInt(0, 6); u < width; u += 7) list.push([u, Math.min(width - 1, u + 2), 3])
    return list
  },
}

// レーザー 1 本が今ある範囲 [最小の角, 最大の角] の一覧
function laserRects(a, l) {
  const c = floor3(a.center)
  const half = a.half - 1
  const side = l.axis === 0 ? 2 : 0
  const plane = c[l.axis] + l.dir * (l.i - half)
  return l.shape.map(([from, to, h]) => {
    const min = [0, c[1], 0]
    const max = [0, c[1] + h - 1, 0]
    min[l.axis] = plane
    max[l.axis] = plane
    min[side] = c[side] - half + from
    max[side] = c[side] - half + to
    return [min, max]
  })
}

// 体 (幅 0.6、高さ 1.8) がブロックの範囲に触れているか。固いブロックに押し付けられた時も当たるよう少し広げる
function touchesRect(p, [min, max]) {
  const m = 0.05
  return p[0] + 0.3 + m > min[0] && p[0] - 0.3 - m < max[0] + 1 &&
    p[2] + 0.3 + m > min[2] && p[2] - 0.3 - m < max[2] + 1 &&
    p[1] + 1.8 > min[1] && p[1] - m < max[1] + 1
}

GAMES_TYPE_B.push({
  id: "laser_dodge",
  name: "レーザー回避",
  category: "B",
  arena: "laser",
  timeLimitSec: 45,
  rule: "赤い壁を避けろ！ 当たると" + CFG.laser.damage + "ダメージ、回復なし！",

  init(ctx) {
    ctx.data = { lasers: [], nextAt: 1500, hp: {}, hitAt: {}, healAt: 0 }
    spawnCircle(ctx, ctx.players(), 7)
    for (const pid of ctx.players()) {
      ctx.data.hp[pid] = CFG.laser.hp
      ctx.setOption(pid, "healthRegenAmount", 0)       // 自然回復なし (place() で自動的に戻る)
      call("setHealth", pid, CFG.laser.hp)
    }
  },

  tick(ctx) {
    const c = CFG.laser
    const d = ctx.data
    const a = ctx.arena
    const t = ctx.elapsed()
    const width = a.half * 2 - 1
    const f = clamp(t / (ctx.game.timeLimitSec * 1000), 0, 1)
    const mix = (r) => r[0] + (r[1] - r[0]) * f         // 時間とともに速く、多くなる
    returnFallen(ctx)
    ctx.setStatus("残り時間 " + secondsLeft(ctx) + " 秒")

    // 新しいレーザー。壁際に予告を出してから動き始める
    if (t >= d.nextAt) {
      d.nextAt = t + mix(c.everyMs)
      d.lasers.push({
        axis: pickRandom([0, 2]), dir: pickRandom([1, -1]), i: 0, speed: mix(c.speed), moveAt: t + c.warnMs, moving: false,
        shape: LASER_SHAPES[pickRandom(Object.keys(LASER_SHAPES))](width), drawn: false,
      })
      ctx.sound("indicatorTick", 0.6, 1)
    }
    // 移動。古い位置を消してから、動いていないものも含めて描き直す (重なった所が欠けないように)
    let dirty = false
    for (const l of d.lasers) {
      const i = Math.max(0, Math.floor(((t - l.moveAt) / 1000) * l.speed))
      const moving = t >= l.moveAt
      if (l.drawn && i === l.i && moving === l.moving) continue
      if (l.drawn && i !== l.i) for (const r of laserRects(a, l)) ctx.fill(r[0], r[1], "Air")
      l.i = i
      l.moving = moving
      l.drawn = true
      dirty = true
    }
    d.lasers = d.lasers.filter((l) => l.i < width)
    if (dirty) for (const l of d.lasers) for (const r of laserRects(a, l)) ctx.fill(r[0], r[1], l.moving ? c.block : c.warnBlock)

    // 当たり判定。体力はここで管理し、表示用の体力もそろえる
    const live = d.lasers.filter((l) => l.moving).map((l) => laserRects(a, l))
    const sync = t >= d.healAt
    if (sync) d.healAt = t + 1000
    for (const pid of ctx.players()) {
      const since = d.hitAt[pid] === undefined ? Infinity : t - d.hitAt[pid]
      if (since >= 250) ctx.setOption(pid, "cameraTint", null)
      const p = ctx.position(pid)
      if (p && since >= c.invulnMs && live.some((rects) => rects.some((r) => touchesRect(p, r)))) {
        d.hitAt[pid] = t
        d.hp[pid] = Math.max(0, d.hp[pid] - c.damage)
        if (d.hp[pid] <= 0) {
          ctx.eliminate(pid, "レーザーに焼かれた")
          continue
        }
        call("setHealth", pid, d.hp[pid])
        ctx.setOption(pid, "cameraTint", [1, 0, 0, 0.45])   // 画面が赤く光る
        ctx.tell(pid, "", "-" + c.damage + "   残り HP " + d.hp[pid], 700, COL.red, [34, 26])
        sound(pid, "stunZap", 0.7, 1)
      } else if (sync) call("setHealth", pid, d.hp[pid])
      ctx.setStatusOf(pid, "HP " + d.hp[pid])
    }
  },

  onEliminate(ctx, pid, reason) {},
  // 残ったレーザーを消す
  cleanup(ctx) {
    const c = floor3(ctx.arena.center)
    const h = ctx.arena.half - 1
    clearStage("laser", [c[0] - h, c[1], c[2] - h], [c[0] + h, c[1] + 2, c[2] + h])
  },
})

// ---- チーム戦の共通部品 ----
const SPREAD = [[0, 0], [1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5], [1.5, 1.5], [-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5]]

// 自分のチームの陣地へ、少しずつずらして配置する (復活地点も同じ場所)
function spawnTeams(ctx) {
  const c = ctx.arena.center
  ctx.teams.forEach((t, i) => t.forEach((pid, n) => {
    const d = SPREAD[n % SPREAD.length]
    const pos = add3(ctx.arena.spawns[i], d[0], 0, d[1])
    ctx.spawn(pid, pos, [c[0] - pos[0], 0, c[2] - pos[2]])
  }))
}

// チームの色の防具 (一番軽い防具)
const teamArmor = (i) => ["Helmet", "Chestplate", "Gauntlets", "Leggings", "Boots"].map((part, n) => [46 + n, TEAMS[i].dye + " Wood " + part])
const teamBlock = (i, kind) => TEAMS[i].dye + " " + kind
const countBy = (list, i, team) => list.filter((pid) => team(pid) === i).length

// 部屋の外へ落ちた人を自陣へ戻し、残り人数のあるチームの番号を返す
function teamsLeft(ctx) {
  returnFallen(ctx)
  return ctx.teams.map((_, i) => i).filter((i) => ctx.standing(i).length > 0)
}

function winTeam(ctx, i, why) {
  if (ctx.cleared) return
  ctx.announce(TEAMS[i].name + "チームの勝利！", why || "", 2500, TEAMS[i].color, [64, 26])
  ctx.chat("[勝利] " + TEAMS[i].name + "チーム" + (why ? "  (" + why + ")" : ""), TEAMS[i].color)
  ctx.sound("trumpetFlare", 0.6, 1)
  ctx.finishTeams(i)
}

function suddenDeath(ctx, text, sec) {
  ctx.extend(sec)
  ctx.announce("サドンデス！", text, 2500, COL.red, [76, 28])
  ctx.chat("[サドンデス] " + text, COL.red)
  ctx.sound("ominousBellHit", 0.8, 0.8)
}

// ---- GAMES_TEAM_2 (1) : 綱引き ----
// 押されたブロックがどちらのチームのボタンか (ボタンでなければ -1)
function tugButton(a, pos) {
  const c = floor3(a.center)
  if (pos[1] !== c[1] + 1 || Math.abs(pos[2] - c[2]) >= a.halfZ) return -1
  const dx = pos[0] - c[0]
  return dx === -a.button ? 0 : dx === a.button ? 1 : -1
}

const ROPE_BLOCK = "Rope Block"
const tugRope = (a) => {
  const c = floor3(a.center)
  return [[c[0] - a.rope, c[1] + 4, c[2]], [c[0] + a.rope, c[1] + 4, c[2]]]
}

// 綱ゲージ。優勢なチームの側へ真ん中の印が動く
function tugBar(d, size) {
  const at = clamp(Math.round(10 - ((d.push[0] - d.push[1]) / CFG.tug.pull) * 10), 0, 20)
  const t = (str, color) => txt(str, color, size, true)
  return [t("赤 [", TEAMS[0].color), t("=".repeat(at), TEAMS[0].color), t("|", COL.white), t("=".repeat(20 - at), TEAMS[1].color), t("] 青", TEAMS[1].color)]
}

GAMES_TEAM_2.push({
  id: "tug_of_war",
  name: "綱引き",
  category: "TEAM2",
  arena: "tugOfWar",
  timeLimitSec: 30,
  rule: "自分の陣地のボタンを連打して綱を引け！ 30秒勝負！",

  init(ctx) {
    ctx.data = { push: [0, 0], win: -1, sudden: false, at: {}, shown: "", drawAt: ctx.startAt + 700, mark: 0 }
    spawnTeams(ctx)
  },

  // ボタンを 1 回叩くごとに、綱が自陣側へ 1 動く
  onClick(ctx, pid, pos) {
    const d = ctx.data
    const i = tugButton(ctx.arena, pos)
    const now = ctx.now()
    if (i < 0 || i !== ctx.teamOf(pid) || d.win >= 0 || now - (d.at[pid] || 0) < CFG.tug.clickMs) return
    d.at[pid] = now
    d.push[i]++
    sound(pid, "uiClick", 0.4, 1.2)
    if (d.sudden ? d.push[i] >= CFG.tug.suddenPull : d.push[i] - d.push[1 - i] >= CFG.tug.pull) d.win = i
  },

  tick(ctx) {
    const d = ctx.data
    const left = teamsLeft(ctx)
    if (left.length === 1) return winTeam(ctx, left[0], "相手チームがいなくなった")
    const diff = d.push[0] - d.push[1]
    // 頭上の綱の印も動かす
    const mark = d.sudden ? d.mark : clamp(Math.round((diff / CFG.tug.pull) * ctx.arena.rope), -ctx.arena.rope, ctx.arena.rope)
    if (mark !== d.mark) {
      const [a] = tugRope(ctx.arena)
      const cell = (m) => [[a[0] + ctx.arena.rope - m, a[1], a[2]]]
      ctx.setCells(cell(d.mark), ROPE_BLOCK)
      ctx.setCells(cell(mark), "White Neon")
      d.mark = mark
    }
    if (d.win >= 0) return winTeam(ctx, d.win, d.sudden ? "サドンデスを制した" : "綱を引き切った")
    const text = d.sudden ? "赤 " + d.push[0] + " / " + CFG.tug.suddenPull + "    青 " + d.push[1] + " / " + CFG.tug.suddenPull : ""
    ctx.setStatus([
      d.sudden ? ["サドンデス  " + text, COL.red] : [tugBar(d).map((q) => q.str).join(""), COL.white],
      ["赤 " + d.push[0] + " 回  青 " + d.push[1] + " 回", COL.white], ["残り " + secondsLeft(ctx) + " 秒", COL.blue],
    ])
    const key = d.push.join() + secondsLeft(ctx)
    if (key === d.shown || ctx.now() < d.drawAt) return      // 最初は START! を見せる。その後は 1 秒に 6 回まで書き換える
    d.shown = key
    d.drawAt = ctx.now() + 150
    ctx.announce(d.sudden ? text : tugBar(d, 44), "残り " + secondsLeft(ctx) + " 秒  光るボタンを連打！", 1300, COL.red, [44, 24])
  },

  // 時間切れは優勢なチームの勝ち。同点なら、先に 5 回押した方の勝ち
  onTimeout(ctx) {
    const d = ctx.data
    if (d.push[0] !== d.push[1]) return winTeam(ctx, d.push[0] > d.push[1] ? 0 : 1, "綱を多く引いた")
    if (d.sudden) return winTeam(ctx, pickRandom([0, 1]), "同点のため抽選")
    d.sudden = true
    d.push = [0, 0]
    suddenDeath(ctx, "先に" + CFG.tug.suddenPull + "回押したチームの勝ち", CFG.tug.suddenSec)
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) { buildStage("tugOfWar", [ropeRegion(ctx.arena)]) },
})

// 綱を最初の位置に張る
function ropeRegion(a) {
  const [min, max] = tugRope(a)
  return box(min, max, (x) => (x === min[0] + a.rope ? "White Neon" : ROPE_BLOCK))
}

// ---- GAMES_TEAM_2 (2) : キャプチャー・ザ・フラッグ ----
// 陣地に立つ旗 (3 段のブロック)
function flagCells(a, i) {
  const c = floor3(a.flags[i])
  return [c, [c[0], c[1] + 1, c[2]], [c[0], c[1] + 2, c[2]]]
}

const flagRegions = (a) => a.flags.map((_, i) => {
  const cells = flagCells(a, i)
  return box(cells[0], cells[2], (x, y) => teamBlock(i, y === cells[2][1] ? "Neon" : "Wool"))
})

const flagName = (i) => TEAMS[i].name + "の旗"

function removeFlagMark(ctx, f) {
  if (f.ent) call("deleteMeshEntity", f.ent)
  f.ent = null
  if (f.by && P[f.by]) {
    call("updateEntityNodeMeshAttachment", f.by, "HeadMesh", null)
    ctx.setStatusOf(f.by, "")
  }
  f.by = null
}

// 旗を奪う (落ちている旗の引き継ぎも同じ)
function takeFlag(ctx, i, pid) {
  const f = ctx.data.flags[i]
  if (f.state === "home") ctx.setCells(flagCells(ctx.arena, i), "Air")
  removeFlagMark(ctx, f)
  f.state = "carried"
  f.by = pid
  call("updateEntityNodeMeshAttachment", pid, "HeadMesh", "BloxdBlock", { blockName: teamBlock(i, "Wool"), size: 0.5 }, [0, 1, 0], [0, 0, 0])
  ctx.setStatusOf(pid, flagName(i) + "を運搬中")
  ctx.tell(pid, flagName(i) + "を奪った！", "自陣の旗まで持ち帰れ！", 2500, COL.gold, [52, 26])
  ctx.chat("[旗] " + ctx.name(pid) + " が" + flagName(i) + "を奪った！", TEAMS[1 - i].color)
  ctx.sound("trumpetFlare", 0.5, 1.2)
}

// 旗持ちが倒された: その場に落とす
function dropFlag(ctx, i, pos) {
  const f = ctx.data.flags[i]
  const a = ctx.arena
  const c = a.center
  const inside = pos && pos[1] >= c[1] - 1 && Math.abs(pos[0] - c[0]) < a.halfX && Math.abs(pos[2] - c[2]) < a.halfZ
  if (!inside) return returnFlag(ctx, i, null)
  removeFlagMark(ctx, f)
  f.state = "dropped"
  f.pos = pos.slice()
  const rgb = TEAMS[i].rgb
  f.ent = call("attemptCreateMeshEntity", "Box", { width: 0.4, height: 1.6, depth: 0.4, diffuseColor: rgb, emissiveColor: rgb, autoRotate: true, hideDist: 80 }, flagName(i)) || null
  if (f.ent) call("setPosition", f.ent, pos[0], pos[1] + 0.8, pos[2])
  ctx.chat("[旗] " + flagName(i) + "が落ちた！", COL.gray)
}

// 旗を自陣へ戻す
function returnFlag(ctx, i, pid) {
  const f = ctx.data.flags[i]
  removeFlagMark(ctx, f)
  f.state = "home"
  f.pos = ctx.arena.flags[i]
  // 旗の場所に立っている人は、ブロックに埋まらないように隣へよける
  for (const q of ctx.active()) {
    const p = ctx.position(q)
    if (p && flatDist(p, f.pos) < 1.2) ctx.teleport(q, add3(f.pos, f.pos[0] < ctx.arena.center[0] ? 1.6 : -1.6, 0, 0))
  }
  flagCells(ctx.arena, i).forEach((cell, n) => ctx.setCells([cell], teamBlock(i, n === 2 ? "Neon" : "Wool")))
  ctx.chat("[旗] " + flagName(i) + "が自陣へ戻った" + (pid ? "  (" + ctx.name(pid) + ")" : ""), TEAMS[i].color)
}

// 旗の場所を画面の矢印で示す。旗持ちには、持ち帰る場所を示す
function flagArrows(ctx) {
  const d = ctx.data
  for (const pid of ctx.players()) {
    const t = ctx.teamOf(pid)
    d.flags.forEach((f, i) => {
      const mine = f.by === pid
      const pos = mine ? ctx.arena.flags[t] : f.pos
      const text = mine ? "ここへ持ち帰る" : flagName(i) + (f.state === "carried" ? " (運搬中)" : f.state === "dropped" ? " (落下中)" : "")
      const key = floor3(pos).join() + text
      const id = pid + "/" + i
      if (d.arrows[id] === key) return
      d.arrows[id] = key
      call("setDirectionArrow", pid, "dg_flag" + i, add3(pos, 0, 3, 0), text, true, { color: TEAMS[i].color })
    })
  }
}

function equipCtf(ctx, pid) {
  ctx.give(pid, [[0, "Iron Sword"], [1, "Iron Bow"], [2, "Arrow", 8], ...teamArmor(ctx.teamOf(pid))])
  ctx.enableCombat([pid], "damage")
}

GAMES_TEAM_2.push({
  id: "capture_the_flag",
  name: "キャプチャー・ザ・フラッグ",
  category: "TEAM2",
  arena: "ctf",
  timeLimitSec: 120,
  rule: "敵の旗を自陣へ持ち帰れ！ 2ポイント先取！",

  prepare(arena) { buildStage("ctf", flagRegions(arena)) },

  init(ctx) {
    ctx.data = { flags: ctx.arena.flags.map((pos) => ({ state: "home", by: null, pos, ent: null })), last: {}, arrows: {}, kills: [0, 0], sudden: false, n: 0 }
    spawnTeams(ctx)
    for (const pid of ctx.players()) equipCtf(ctx, pid)
  },

  tick(ctx) {
    const d = ctx.data
    const a = ctx.arena
    const left = teamsLeft(ctx)
    if (left.length === 1) return winTeam(ctx, left[0], "相手チームがいなくなった")
    const near = (p, q, r) => flatDist(p, q) <= r && Math.abs(p[1] - q[1]) <= 3
    for (const pid of ctx.active()) {
      const p = ctx.position(pid)
      if (!p) continue
      d.last[pid] = p
      const t = ctx.teamOf(pid)
      const own = d.flags[t]
      const foe = d.flags[1 - t]
      if (foe.by === pid) foe.pos = p
      if (own.state === "dropped" && near(p, own.pos, a.touch)) returnFlag(ctx, t, pid)
      if (foe.state !== "carried" && near(p, foe.pos, a.touch)) takeFlag(ctx, 1 - t, pid)
      if (foe.by === pid && own.state === "home" && near(p, a.flags[t], a.touch + 0.6)) {
        this.score(ctx, t, pid)
        if (ctx.cleared) return
      }
    }
    if (d.n++ % 5 === 0) flagArrows(ctx)
    const where = (i) => flagName(i) + ": " + (d.flags[i].state === "home" ? "自陣" : d.flags[i].state === "carried" ? ctx.name(d.flags[i].by) + " が運搬中" : "落ちている")
    ctx.setStatus([
      ["赤 " + ctx.teamScore[0] + "  -  " + ctx.teamScore[1] + " 青" + (d.sudden ? "  サドンデス" : "  (" + CFG.ctf.points + "点先取)"), COL.white],
      [where(0), TEAMS[0].color], [where(1), TEAMS[1].color], ["残り " + secondsLeft(ctx) + " 秒", COL.blue],
    ])
  },

  score(ctx, t, pid) {
    ctx.teamScore[t]++
    returnFlag(ctx, 1 - t, null)
    ctx.chat("[得点] " + TEAMS[t].name + "チーム  " + ctx.name(pid) + " が旗を持ち帰った！  赤 " + ctx.teamScore[0] + " - " + ctx.teamScore[1] + " 青", TEAMS[t].color)
    if (ctx.teamScore[t] >= CFG.ctf.points || ctx.data.sudden) return winTeam(ctx, t, "旗を持ち帰った")
    ctx.announce(TEAMS[t].name + "チーム 1ポイント！", "赤 " + ctx.teamScore[0] + " - " + ctx.teamScore[1] + " 青", 2500, TEAMS[t].color, [60, 34])
    ctx.sound("levelup", 0.7, 1)
  },

  // 旗のブロックを叩いても (右クリックでも) 奪える
  onClick(ctx, pid, pos) {
    const i = 1 - ctx.teamOf(pid)
    const p = ctx.position(pid)
    const hit = flagCells(ctx.arena, i).some((c) => c[0] === pos[0] && c[1] === pos[1] && c[2] === pos[2])
    if (hit && p && ctx.data.flags[i].state === "home" && flatDist(p, ctx.arena.flags[i]) <= 6) takeFlag(ctx, i, pid)
  },

  onDeath(ctx, pid, killer) {
    const t = ctx.teamOf(pid)
    if (killer) ctx.data.kills[1 - t]++
    if (ctx.data.flags[1 - t].by === pid) dropFlag(ctx, 1 - t, ctx.position(pid) || ctx.data.last[pid])
    ctx.knockDown(pid, CFG.team.respawnSec)
    return true
  },

  onRespawn(ctx, pid) { equipCtf(ctx, pid) },

  // 時間切れは点の多いチームの勝ち。同点なら、先に 1 点取った方の勝ち
  onTimeout(ctx) {
    const [r, b] = ctx.teamScore
    if (r !== b) return winTeam(ctx, r > b ? 0 : 1, "ポイント差")
    const k = ctx.data.kills
    if (ctx.data.sudden) return winTeam(ctx, k[0] === k[1] ? pickRandom([0, 1]) : k[0] > k[1] ? 0 : 1, k[0] === k[1] ? "同点のため抽選" : "キル数の差")
    ctx.data.sudden = true
    suddenDeath(ctx, "先に1ポイント取ったチームの勝ち", CFG.ctf.suddenSec)
  },

  // 旗持ちが退出した時も、その場に落とす
  onEliminate(ctx, pid, reason) {
    if (ctx.cleared) return
    ctx.data.flags.forEach((f, i) => { if (f.by === pid) dropFlag(ctx, i, ctx.data.last[pid]) })
  },

  cleanup(ctx) {
    for (const f of ctx.data.flags || []) removeFlagMark(ctx, f)
    for (const pid of new Set(Object.keys(ctx.data.arrows || {}).map((k) => k.slice(0, k.lastIndexOf("/"))))) {
      if (P[pid]) call("clearDirectionArrow", pid, null)
    }
    buildStage("ctf", flagRegions(ctx.arena))
  },
})

// ---- GAMES_TEAM_2 (3) : チームPvP ----
GAMES_TEAM_2.push({
  id: "team_pvp",
  name: "チームPvP",
  category: "TEAM2",
  arena: "teamPvp",
  timeLimitSec: 120,
  rule: "相手チームを全滅させろ！ 復活なし！",

  init(ctx) {
    ctx.data = { fighting: false }
    spawnTeams(ctx)
    for (const pid of ctx.players()) ctx.give(pid, PVP_KIT)
  },

  tick(ctx) {
    const d = ctx.data
    const left = teamsLeft(ctx)
    if (left.length === 1) return winTeam(ctx, left[0], "相手チームを全滅させた")
    if (!left.length) return winTeam(ctx, lastDown(ctx, [0, 1])[0], "最後まで残っていた")
    ctx.setStatus([
      ["赤 " + ctx.standing(0).length + " 人  -  " + ctx.standing(1).length + " 人 青", COL.white], ["残り " + secondsLeft(ctx) + " 秒", COL.blue],
    ])
    if (d.fighting || ctx.elapsed() < CFG.teamPvpSafeSec * 1000) return      // 開始直後はダメージを受けない
    d.fighting = true
    ctx.enableCombat(ctx.active(), "damage")
    ctx.announce("戦闘開始！", "", 1200, COL.red, [64, 22])
    ctx.sound("ominousBellHit", 0.7, 1)
  },

  // 倒された人は観戦デッキで待つ。チームが勝てば一緒に生き残る
  onDeath(ctx, pid) {
    ctx.knockDown(pid, 0)
    return true
  },

  // 時間切れは、残り人数、合計 HP の順に多いチームの勝ち
  onTimeout(ctx) {
    const n = [0, 1].map((i) => ctx.standing(i).length)
    const hp = [0, 1].map((i) => ctx.standing(i).reduce((s, pid) => s + callOr(0, "getHealth", pid), 0))
    if (n[0] !== n[1]) return winTeam(ctx, n[0] > n[1] ? 0 : 1, "残り人数の差")
    winTeam(ctx, hp[0] === hp[1] ? pickRandom([0, 1]) : hp[0] > hp[1] ? 0 : 1, hp[0] === hp[1] ? "同点のため抽選" : "残りHPの差")
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) {},
})

// 全員倒されたチームを、最後の 1 人が遅くまで残っていた順に並べる
function lastDown(ctx, teams) {
  const at = (i) => Math.max(0, ...ctx.teams[i].map((pid) => (ctx.down[pid] ? ctx.down[pid].at : 0)))
  return shuffled(teams).sort((a, b) => at(b) - at(a))
}

// ---- GAMES_TEAM_4 (1) : 4チーム・コア防衛戦 ----
// 資源は [鉄, 金, ダイヤ]。ショップの買い物だけに使う
const CORE_RES = ["鉄", "金", "ダイヤ"]
// sword / armor は強さの段階 (下の段階は買えなくなる)。gear は 1 回買えば復活後も持てる道具。give は消耗品
const CORE_SHOP = [
  { id: "stone_sword", name: "石の剣", icon: "Stone Sword", cost: [10, 0, 0], sword: 1, note: "武器" },
  { id: "iron_sword", name: "鉄の剣", icon: "Iron Sword", cost: [0, 5, 0], sword: 2, note: "武器" },
  { id: "diamond_sword", name: "ダイヤの剣", icon: "Diamond Sword", cost: [0, 0, 3], sword: 3, note: "武器" },
  { id: "bow", name: "弓", icon: "Iron Bow", cost: [0, 6, 0], gear: "Iron Bow", note: "武器" },
  { id: "arrows", name: "矢 x8", icon: "Arrow", cost: [12, 0, 0], give: ["Arrow", 8], note: "武器" },
  { id: "iron_armor", name: "鉄防具", icon: "Iron Chestplate", cost: [0, 8, 0], armor: 1, note: "防具一式" },
  { id: "diamond_armor", name: "ダイヤ防具", icon: "Diamond Chestplate", cost: [0, 0, 5], armor: 2, note: "防具一式" },
  { id: "pickaxe", name: "ツルハシ", icon: "Iron Pickaxe", cost: [10, 0, 0], gear: "Iron Pickaxe", note: "強化ブロックを早く壊せる" },
  { id: "blocks", name: "建築用ブロック x16", icon: "White Wool", cost: [8, 0, 0], give: ["Wool", 16], note: "チーム色の羊毛" },
  { id: "strong", name: "強化ブロック x8", icon: "Stone Bricks", cost: [0, 3, 0], give: ["Stone Bricks", 8], note: "壊しにくく、爆発にも耐える" },
  { id: "heal", name: "回復アイテム", icon: "Instant Healing Potion", cost: [0, 3, 0], give: ["Instant Healing Potion", 1], note: "体力をすぐに回復" },
  { id: "speed", name: "スピードポーション", icon: "Speed Potion", cost: [15, 0, 0], give: ["Speed Potion", 1], note: "しばらく足が速くなる" },
  { id: "grenade", name: "グレネード x2", icon: "Frag Grenade", cost: [0, 6, 0], give: ["Frag Grenade", 2], note: "爆発で敵と建築用ブロックを吹き飛ばす" },
]
const CORE_SWORDS = ["Wood Sword", "Stone Sword", "Iron Sword", "Diamond Sword"]
const DIAMOND_ARMOR = IRON_ARMOR.map(([slot, name]) => [slot, name.replace("Iron", "Diamond")])
const CORE = { placed: {}, shop: false }      // placed = 試合中に置かれたブロック { "x,y,z": ブロック名 } / shop = ショップを出しているか

const cellKey = (p) => p[0] + "," + p[1] + "," + p[2]
const priceText = (cost) => cost.map((n, i) => (n ? CORE_RES[i] + " " + n : "")).filter(Boolean).join("  ")

// 置かれたブロックを消し、4 つのコアを元に戻す
function resetCoreRoom(a) {
  const c = floor3(a.center)
  const h = a.half - 1
  const want = {}
  for (const k in CORE.placed) want[k] = "Air"
  a.cores.forEach((p, i) => { want[cellKey(floor3(p))] = teamBlock(i, "Neon") })
  buildStage("coreDefense", [box([c[0] - h, c[1], c[2] - h], [c[0] + h, c[1] + CFG.core.buildHeight - 1, c[2] + h], (x, y, z) => want[x + "," + y + "," + z] || null)])
}

// 拠点ショップはこのゲームの間だけ出す
function openCoreShop(on) {
  if (CORE.shop === on) return
  CORE.shop = on
  for (const pid in P) for (const k in P[pid].shopSig) if (k.startsWith("core/")) delete P[pid].shopSig[k]
  CORE_SHOP.forEach((it, i) => {
    if (!on) return call("deleteShopItem", "core", it.id)
    call("createShopItem", "core", it.id, {
      image: it.icon, amount: it.give ? it.give[1] : 1, customTitle: it.name, buyButtonText: priceText(it.cost), canBuy: false, description: it.note, sortPriority: 100 - i,
    })
  })
  if (on) call("configureShopCategory", "core", { customTitle: "拠点ショップ", sortPriority: 70, description: "コア防衛戦の参加者が、自分の拠点で使えます" })
}

const coreOwned = (gear, it) => (it.sword ? gear.sword >= it.sword : it.armor ? gear.armor >= it.armor : it.gear ? !!gear.items[it.id] : false)

// 買える物の表示と、持っている資源の表示を更新する
function syncCore(ctx, pid) {
  const d = ctx.data
  const res = d.res[pid]
  if (!res || !P[pid]) return
  ctx.setStatusOf(pid, res.map((n, i) => CORE_RES[i] + " " + n).join("  "))
  for (const it of CORE_SHOP) {
    const owned = coreOwned(d.gear[pid], it)
    shopFor(pid, "core", it.id, { canBuy: !owned && it.cost.every((n, i) => res[i] >= n), buyButtonText: owned ? "購入済み" : priceText(it.cost), isSelected: owned })
  }
}

const coreArmor = (ctx, pid) => [teamArmor(ctx.teamOf(pid)), IRON_ARMOR, DIAMOND_ARMOR][ctx.data.gear[pid].armor]

// 開始時と復活時の装備。買った剣、防具、弓、ツルハシは倒されても残る
function equipCore(ctx, pid) {
  ctx.give(pid, [[0, CORE_SWORDS[ctx.data.gear[pid].sword]], ...coreArmor(ctx, pid)])
  for (const it of CORE_SHOP) if (it.gear && ctx.data.gear[pid].items[it.id]) call("giveItem", pid, it.gear, 1)
  ctx.setOption(pid, "canChange", true)
  ctx.enableCombat([pid], "damage")
}

// 敵のコアを叩いた。1 人につき一定の間隔で 1 ずつ減る
function hitCore(ctx, pid, i) {
  const d = ctx.data
  const t = ctx.teamOf(pid)
  const now = ctx.now()
  const p = ctx.position(pid)
  if (d.hp[i] <= 0 || !p || flatDist(p, ctx.arena.cores[i]) > 7 || now - (d.hitAt[pid] || 0) < CFG.core.hitMs) return
  if (i !== t && now - (d.coreAt[i] || 0) < CFG.core.coreMs) return      // 大人数で囲んでも一瞬では壊れない
  d.hitAt[pid] = now
  if (i === t) return ctx.tell(pid, "", "これは自分のチームのコアです", 1200)
  d.coreAt[i] = now
  d.hp[i]--
  ctx.tell(pid, "", TEAMS[i].name + "コア  残り " + d.hp[i], 1200, COL.gold, [34, 26])
  sound(pid, "hit1", 0.6, 1)
  if (d.hp[i] > 0) {
    for (const q of ctx.standing(i)) {
      ctx.tell(q, "コアが攻撃されている！", "残り " + d.hp[i], 1300, COL.red, [44, 26])
      sound(q, "beep", 0.6, 0.8)
    }
    return
  }
  ctx.setCells([floor3(ctx.arena.cores[i])], "Air")
  burst(ctx.arena.cores[i], [...TEAMS[i].rgb, 1], [255, 255, 255, 1])
  ctx.announce(TEAMS[i].name + "のコアが破壊された！", TEAMS[i].name + "チームはもう復活できない", 2500, TEAMS[i].color, [56, 26])
  ctx.chat("[コア破壊] " + ctx.name(pid) + " が" + TEAMS[i].name + "チームのコアを破壊した！", TEAMS[i].color)
  ctx.sound("cannonFire2", 0.8, 0.7)
}

const coreAt = (a, pos) => a.cores.findIndex((c) => cellKey(floor3(c)) === cellKey(pos))

// 強い順。全滅していないチーム (全滅したなら遅い順)、コアの HP、残り人数、キル数の順で比べる
function rankCore(ctx) {
  const d = ctx.data
  const key = (i) => [d.wiped[i] || Infinity, d.hp[i], ctx.standing(i).length, d.kills[i]]
  return shuffled([0, 1, 2, 3]).sort((a, b) => {
    const x = key(a)
    const y = key(b)
    for (let n = 0; n < x.length; n++) if (x[n] !== y[n]) return y[n] - x[n]
    return 0
  })
}

function finishCore(ctx, why) {
  const win = rankCore(ctx).slice(0, 2)
  finishTwoTeams(ctx, win, why)
}

function finishTwoTeams(ctx, win, why) {
  const names = win.map((i) => TEAMS[i].name + "チーム").join("  ")
  ctx.announce("突破: " + names, why, 2500, COL.green, [52, 26])
  ctx.chat("[突破] " + names + "  (" + why + ")", COL.green)
  ctx.sound("trumpetFlare", 0.6, 1)
  ctx.finishTeams(win)
}

// 各拠点のショップ NPC。部屋が読み込まれてから 1 体ずつ置く
function coreNpcs(ctx) {
  const d = ctx.data
  const i = d.npc.findIndex((e, n) => !e && supportReady(ctx.arena.shops[n]))
  if (i < 0) return
  const pos = ctx.arena.shops[i]
  sweepOld(pos, 0.6, 1.2)
  const eid = call("attemptCreateMeshEntity", "Person", { size: 1, pose: "standing", textures: { head: "trader_black" } }, TEAMS[i].name + "チームのショップ")
  if (!eid) return
  d.npc[i] = eid
  call("setPosition", eid, pos[0], pos[1], pos[2])
  call("setTargetedPlayerSettingForEveryone", eid, "canAttack", false, true)
  call("setTargetedPlayerSettingForEveryone", eid, "interactable", true, true)
  call("setTargetedPlayerSettingForEveryone", eid, "interactionPrompt", "ショップを開く", true)
  call("setEntityRotation", eid, 0, pos[0] < ctx.arena.center[0] ? Math.PI / 2 : -Math.PI / 2, 0)
}

GAMES_TEAM_4.push({
  id: "core_defense_4team",
  name: "4チーム・コア防衛戦",
  category: "TEAM4",
  arena: "coreDefense",
  timeLimitSec: 180,
  rule: "コアを守り、敵のコアを壊せ！ 全滅した2チームが脱落！",
  button: { icon: "store", keycode: "KeyJ", description: "拠点ショップ" },

  prepare(arena) { resetCoreRoom(arena) },

  init(ctx) {
    CORE.placed = {}
    ctx.data = {
      hp: [0, 1, 2, 3].map(() => CFG.core.hp), wiped: [0, 0, 0, 0], kills: [0, 0, 0, 0],
      res: {}, gear: {}, hitAt: {}, coreAt: {}, npc: [null, null, null, null], sec: 0,
    }
    openCoreShop(true)
    spawnTeams(ctx)
    for (const pid of ctx.players()) {
      ctx.data.res[pid] = [0, 0, 0]
      ctx.data.gear[pid] = { sword: 0, armor: 0, items: {} }
      equipCore(ctx, pid)
      syncCore(ctx, pid)
    }
  },

  tick(ctx) {
    const d = ctx.data
    const a = ctx.arena
    returnFallen(ctx)
    for (let i = 0; i < 4; i++) {
      if (d.wiped[i] || ctx.standing(i).length) continue
      d.wiped[i] = ctx.now()
      ctx.chat("[全滅] " + TEAMS[i].name + "チーム", TEAMS[i].color)
    }
    if (d.wiped.filter((w) => !w).length <= 2) return finishCore(ctx, "2チームが全滅")

    // 毎秒: 鉄は全員に 1、金は数秒ごとに 1、中央の広場にいる人にはダイヤ
    const sec = Math.floor(ctx.elapsed() / 1000)
    if (sec > d.sec) {
      d.sec = sec
      coreNpcs(ctx)
      for (const pid of ctx.active()) {
        const p = ctx.position(pid)
        const res = d.res[pid]
        res[0]++
        if (sec % CFG.core.goldEverySec === 0) res[1]++
        if (sec % CFG.core.diamondEverySec === 0 && p && Math.max(Math.abs(p[0] - a.center[0]), Math.abs(p[2] - a.center[2])) <= a.plaza + 0.5) {
          res[2]++
          sound(pid, "exp_collect", 0.5, 1.2)
        }
        syncCore(ctx, pid)
      }
    }
    ctx.setStatus([0, 1, 2, 3].map((i) => [
      TEAMS[i].name + "  " + (d.wiped[i] ? "全滅" : (d.hp[i] > 0 ? "コア " + d.hp[i] : "コア破壊") + "  " + ctx.standing(i).length + "人"), TEAMS[i].color,
    ]).concat([["残り " + secondsLeft(ctx) + " 秒", COL.blue]]))
  },

  onClick(ctx, pid, pos) {
    const i = coreAt(ctx.arena, pos)
    if (i >= 0) hitCore(ctx, pid, i)
  },

  // NPC に話しかけた時と、拠点ショップのボタン
  onUse(ctx, pid, eid) {
    if (eid && ctx.data.npc.indexOf(eid) < 0) return
    call("openShop", pid, false, "core")
  },

  onBuy(ctx, pid, key) {
    const it = byId(CORE_SHOP, key)
    const d = ctx.data
    const res = d.res[pid]
    const g = d.gear[pid]
    const p = ctx.position(pid)
    if (!it || !res || !p) return
    if (!playing(pid)) return shopInfo(pid, "開始後に、復活してから買えます")
    if (flatDist(p, ctx.arena.spawns[ctx.teamOf(pid)]) > CFG.core.shopRange) return shopInfo(pid, "自分の拠点に戻ると買えます")
    if (coreOwned(g, it)) return shopInfo(pid, "すでに持っています")
    if (!it.cost.every((n, i) => res[i] >= n)) return shopInfo(pid, "資源が足りません (必要 " + priceText(it.cost) + ")")
    if (it.give || it.gear) {
      const name = it.gear || (it.give[0] === "Wool" ? teamBlock(ctx.teamOf(pid), "Wool") : it.give[0])
      if (!callOr(0, "giveItem", pid, name, it.gear ? 1 : it.give[1])) return shopInfo(pid, "持ち物がいっぱいです")
      if (it.gear) g.items[it.id] = true
    }
    it.cost.forEach((n, i) => { res[i] -= n })
    if (it.sword) {                 // 今の剣と入れ替える (並べ替えた持ち物は動かさない)
      call("removeItemName", pid, CORE_SWORDS[g.sword], 1)
      g.sword = it.sword
      call("giveItem", pid, CORE_SWORDS[g.sword], 1)
    }
    if (it.armor) {
      g.armor = it.armor
      ctx.give(pid, coreArmor(ctx, pid))
    }
    shopInfo(pid, it.name + " を買いました")
    sound(pid, "cashRegister", 0.6, 1)
    syncCore(ctx, pid)
    updateHud(pid)
  },

  // 置けるのは自分で買ったブロックだけ。壊せるのは試合中に置かれたブロックだけ
  canChange(ctx, pid, pos, from, to) {
    const a = ctx.arena
    const core = coreAt(a, pos)
    if (core >= 0) {
      if (to === "Air") hitCore(ctx, pid, core)
      return false
    }
    if (to === "Air") return !!CORE.placed[cellKey(pos)]
    const c = floor3(a.center)
    if (from !== "Air" || (to !== "Stone Bricks" && to !== teamBlock(ctx.teamOf(pid), "Wool"))) return false
    if (pos[1] < c[1] || pos[1] >= c[1] + CFG.core.buildHeight || Math.max(Math.abs(pos[0] - c[0]), Math.abs(pos[2] - c[2])) >= a.half) return false
    // 復活地点とショップのまわりはふさげない
    const mid = [pos[0] + 0.5, pos[1], pos[2] + 0.5]
    return a.spawns.every((s) => flatDist(mid, s) > 3) && a.shops.every((s) => flatDist(mid, s) > 1.5)
  },

  onChange(ctx, pid, pos, from, to) {
    if (to === "Air") delete CORE.placed[cellKey(pos)]
    else CORE.placed[cellKey(pos)] = to
  },

  onExplode(ctx, pos, from) {
    if (!CORE.placed[cellKey(pos)] || from === "Stone Bricks") return false
    delete CORE.placed[cellKey(pos)]
    return true
  },

  // コアがあれば 3 秒後に復活。壊れていたら、ラウンドの終わりまで観戦
  onDeath(ctx, pid, killer) {
    const d = ctx.data
    if (killer) {
      d.kills[ctx.teamOf(killer)]++
      if (d.res[killer]) {
        d.res[killer][0] += CFG.core.killIron
        d.res[killer][1] += CFG.core.killGold
        syncCore(ctx, killer)
      }
    }
    ctx.knockDown(pid, d.hp[ctx.teamOf(pid)] > 0 ? CFG.team.respawnSec : 0)
    return true
  },

  onRespawn(ctx, pid) { equipCore(ctx, pid) },

  onTimeout(ctx) { finishCore(ctx, "時間切れ  コアHPと残り人数で判定") },

  onEliminate(ctx, pid, reason) {},

  cleanup(ctx) {
    openCoreShop(false)
    for (const eid of ctx.data.npc || []) if (eid) call("deleteMeshEntity", eid)
    for (const pid in ctx.data.res || {}) if (P[pid] && call("hasEffect", pid, "Speed") === true) call("removeEffect", pid, "Speed")
    ctx.data.npc = []
    resetCoreRoom(ctx.arena)
  },
})

// ---- GAMES_TEAM_4 (2) : 4チーム・キング・オブ・ザ・ヒル ----
// 占領エリアの床 (ブロック座標)
function hillRect(a) {
  const c = floor3(a.center)
  return [[c[0] - a.hill, c[1] - 1, c[2] - a.hill], [c[0] + a.hill, c[1] - 1, c[2] + a.hill]]
}

function equipKoth(ctx, pid) {
  ctx.give(pid, [[0, "Iron Sword"], [1, ...KNOCKBACK_STICK[0].slice(1)], ...teamArmor(ctx.teamOf(pid))])
  ctx.enableCombat([pid], "damage")
}

// 占領エリアに一番多く乗っているチームの番号。いなければ -1、同数で並んでいれば -2
function hillLeader(ctx, teams) {
  const c = ctx.arena.center
  const r = ctx.arena.hill + 0.5
  const on = ctx.active().filter((pid) => {
    const p = ctx.position(pid)
    return p && Math.abs(p[0] - c[0]) <= r && Math.abs(p[2] - c[2]) <= r && p[1] >= c[1] - 0.5 && p[1] <= c[1] + 3
  })
  const n = teams.map((i) => countBy(on, i, ctx.teamOf))
  const best = Math.max(...n)
  if (!best) return -1
  return n.filter((v) => v === best).length > 1 ? -2 : teams[n.indexOf(best)]
}

GAMES_TEAM_4.push({
  id: "koth_4team",
  name: "4チーム・キング・オブ・ザ・ヒル",
  category: "TEAM4",
  arena: "koth",
  timeLimitSec: 90,
  rule: "中央の光る床を占領しろ！ 下位2チームが脱落！",

  init(ctx) {
    ctx.data = { sec: 0, leader: -1, painted: -1, sudden: null, kills: [0, 0, 0, 0] }
    spawnTeams(ctx)
    for (const pid of ctx.players()) equipKoth(ctx, pid)
  },

  tick(ctx) {
    const d = ctx.data
    returnFallen(ctx)
    const pool = (d.sudden ? d.sudden.tied : [0, 1, 2, 3]).filter((i) => ctx.standing(i).length)
    if (d.sudden) {
      if (d.sudden.sure.length + pool.length <= 2) return this.decide(ctx, d.sudden.sure.concat(pool), "サドンデス")
    } else if (pool.length <= 2) return this.decide(ctx, pool, "相手チームがいなくなった")

    d.leader = hillLeader(ctx, pool)
    // 床を、占領しているチームの色に変える
    if (d.painted !== d.leader) {
      d.painted = d.leader
      const [min, max] = hillRect(ctx.arena)
      ctx.fill(min, max, d.leader >= 0 ? teamBlock(d.leader, "Neon") : "White Neon")
    }
    const sec = Math.floor(ctx.elapsed() / 1000)
    if (sec > d.sec) {
      d.sec = sec
      if (d.leader >= 0) {
        ctx.teamScore[d.leader]++
        for (const pid of ctx.teams[d.leader]) if (P[pid] && !ctx.down[pid]) sound(pid, "exp_collect", 0.4, 1)
        if (d.sudden) return this.advance(ctx, d.leader)
      }
    }
    const state = d.leader >= 0 ? [TEAMS[d.leader].name + "チームが占領中", TEAMS[d.leader].color] : d.leader === -2 ? ["競合中 (加算なし)", COL.white] : ["占領エリアは空き", COL.gray]
    const mark = (i) => (!d.sudden ? "" : d.sudden.sure.indexOf(i) >= 0 ? "  突破確定" : pool.indexOf(i) >= 0 ? "  サドンデス" : "  脱落")
    ctx.setStatus([0, 1, 2, 3].map((i) => [TEAMS[i].name + "  " + ctx.teamScore[i] + " ポイント" + mark(i), TEAMS[i].color]).concat([state, ["残り " + secondsLeft(ctx) + " 秒", COL.blue]]))
  },

  // サドンデスで先に占領したチームの突破が決まる
  advance(ctx, i) {
    const s = ctx.data.sudden
    s.sure.push(i)
    s.tied = s.tied.filter((t) => t !== i)
    if (s.sure.length >= 2) return this.decide(ctx, s.sure, "サドンデス")
    for (const pid of ctx.standing(i)) ctx.knockDown(pid, 0, ["突破確定", "残りの1枠が決まるまで待機"])
  },

  // win が 2 チームに足りない時は、点の高い順に補う
  decide(ctx, win, why) {
    const rest = this.order(ctx).filter((i) => win.indexOf(i) < 0)
    finishTwoTeams(ctx, win.concat(rest).slice(0, 2), why)
  },

  // 点の高い順。人がいなくなったチームは最後
  order(ctx) {
    const p = (i) => (ctx.teams[i].some((pid) => ctx.players().indexOf(pid) >= 0) ? ctx.teamScore[i] : -1)
    return shuffled([0, 1, 2, 3]).sort((a, b) => p(b) - p(a) || ctx.data.kills[b] - ctx.data.kills[a])
  },

  onDeath(ctx, pid, killer) {
    if (killer) ctx.data.kills[ctx.teamOf(killer)]++
    ctx.knockDown(pid, CFG.team.respawnSec)
    return true
  },

  onRespawn(ctx, pid) { equipKoth(ctx, pid) },

  // 下位 2 チームが脱落。2 位と 3 位が同点なら、その点のチームだけでサドンデス
  onTimeout(ctx) {
    const d = ctx.data
    if (d.sudden) return this.decide(ctx, d.sudden.sure, "サドンデスの時間切れ  キル数で判定")
    const p = ctx.teamScore
    const order = this.order(ctx)
    const border = p[order[1]]
    if (p[order[2]] < border || !ctx.standing(order[2]).length) return this.decide(ctx, order.slice(0, 2), "ポイント上位")
    d.sudden = { sure: order.filter((i) => p[i] > border), tied: order.filter((i) => p[i] === border && ctx.standing(i).length) }
    for (let i = 0; i < 4; i++) {
      if (d.sudden.tied.indexOf(i) >= 0) {       // 全員が自陣から同時に再スタートする
        for (const pid of ctx.standing(i)) ctx.knockDown(pid, CFG.team.respawnSec, ["サドンデス", "先に中央を占領したチームが突破"])
        continue
      }
      const safe = d.sudden.sure.indexOf(i) >= 0
      for (const pid of ctx.standing(i)) ctx.knockDown(pid, 0, safe ? ["突破確定", "サドンデスの決着を待っています"] : ["ポイント不足", "サドンデスの決着を待っています"])
    }
    suddenDeath(ctx, d.sudden.tied.map((i) => TEAMS[i].name).join("、") + "  先に中央を占領したチームが突破", CFG.koth.suddenSec)
  },

  onEliminate(ctx, pid, reason) {},
  cleanup(ctx) {
    const [min, max] = hillRect(ctx.arena)
    buildStage("koth", [box(min, max, () => "White Neon")])
  },
})

// ---- GAMES_FINAL (1) : 1 対 1 PvP ----
const FINAL_KIT = [[0, "Diamond Sword"], [1, "Iron Bow"], [2, "Instant Healing Potion", 2], [3, "Arrow", 16], ...IRON_ARMOR]

GAMES_FINAL.push({
  id: "final_pvp",
  name: "1対1 PvP",
  category: "FINAL",
  arena: "finalPvp",
  timeLimitSec: 120,   // 時間切れは残り体力の多い方が勝ち
  rule: "相手を倒した方が優勝！",

  init(ctx) {
    spawnAtPoints(ctx)
    for (const pid of ctx.players()) ctx.give(pid, FINAL_KIT)
  },

  tick(ctx) {
    if (!ctx.data.fighting) {
      ctx.data.fighting = true
      ctx.enableCombat(ctx.players(), "damage")
    }
    ctx.setStatus("残り時間 " + secondsLeft(ctx) + " 秒")
    eliminateFallen(ctx)
  },

  onEliminate(ctx, pid, reason) {},

  cleanup(ctx) {},
})

// ---- GAMES_FINAL (2) : 1 対 1 アスレチックレース ----
// 進行は横型アスレチックレースと同じ。1 人 1 レーンで、落ちたら自分のレーンのチェックポイントへ戻る。PvP はなし
GAMES_FINAL.push({
  ...PARKOUR_RACE,
  id: "final_parkour",
  name: "1対1 アスレチックレース",
  category: "FINAL",
  arena: "finalParkour",
  rule: "先に金のゴールを踏んだ方が優勝！",
})


// ======================================================================
//  13. コールバック
// ======================================================================

const BOOT = { done: false, n: 0 }

function boot() {
  if (BOOT.done) return
  BOOT.done = true
  // 途中で例外が起きても、ダメージや破壊が許可側に倒れないようにする
  call("setCallbackValueFallback", "onPlayerDamagingOtherPlayer", "preventDamage")
  call("setCallbackValueFallback", "onPlayerAttemptChangeBlock", "preventChange")
  call("setJoinsWaitForAds", false)
  setupShop()
  checkRegistries()
  syncPlayers()
}

function checkRegistries() {
  const ids = {}
  for (const r of REGISTRIES) {
    for (const g of r[1]()) {
      if (!g || !g.id || !g.name) logError("registry " + r[0], "id または name がないゲームがあります")
      else if (ids[g.id]) logError("registry " + r[0], "id が重複しています: " + g.id)
      else {
        ids[g.id] = true
        for (const hook of ["init", "tick", "onEliminate", "cleanup"]) {
          if (typeof g[hook] !== "function") logError("registry " + r[0], g.id + " に " + hook + " がありません")
        }
        if (g.arena && !CFG.arenas[g.arena]) logError("registry " + r[0], g.id + " の部屋の座標が CFG.arenas にありません")
      }
    }
  }
}

function handleJoin(pid) {
  if (P[pid]) return
  const st = ensurePlayer(pid)
  const base = {
    canChange: false, canCraft: false, canPickUpItems: false, fallDamage: false, invincible: true,
    maxHealth: 100, initialHealth: 100, autoRespawn: true, secsToRespawn: 1,
  }
  for (const k in base) setOpt(pid, k, base[k])
  if (isAdmin(pid)) setOpt(pid, "canChange", true)
  // 攻撃は戦闘グループに入った相手だけ許可する
  call("setTargetedPlayerSettingForEveryone", pid, "canAttack", false, true)
  call("setEveryoneSettingForPlayer", pid, "canAttack", false, true)
  const inMatch = M.phase !== "LOBBY"
  st.mode = inMatch ? "waiting" : "lobby"
  place(pid, "lobby")
  applyTitle(pid)
  if (inMatch) {
    say(pid, "試合が進行中です。[観戦エリアへ行く] か [ロビーで待つ] を選んでください", COL.gold)
    later(1200, () => { if (P[pid] && P[pid].mode === "waiting") call("openShop", pid, false, "join") }, "join")
  } else {
    say(pid, "デスゲームサーバーへようこそ。" + CFG.minPlayers + "人以上集まると自動で始まります", COL.red)
  }
  if (READY.lobby === false && isAdmin(pid)) {
    say(pid, "[BUILD] ロビーが未建築です。!buildlobby を実行してください", COL.gold)
  }
}

function handleLeave(pid) {
  const st = P[pid]
  if (!st) return
  st.dirty = true
  savePlayer(st, true)
  leaveCombat(pid)
  for (const q in HIDDEN) delete HIDDEN[q][pid]
  delete HIDDEN[pid]
  delete P[pid]
  const i = M.alive.indexOf(pid)
  if (i >= 0 && M.phase !== "LOBBY" && M.phase !== "WIN") {
    M.alive.splice(i, 1)
    M.out.push({ pid, name: st.name, round: M.round })
    M.roundEliminationOrder.push({ pid, name: st.name, at: nowMs(), rank: 0, left: true })
    sayAll("[退出] " + st.name + " が脱落扱いになりました   残り " + M.alive.length + " 人", COL.gray)
    const ctx = M.ctx
    if (inRound() && ctx) {
      ctx.outNames.push(st.name)
      delete ctx.pending[pid]
      delete ctx.down[pid]
      runHook(ctx.game, "onEliminate", ctx, pid, "leave")
      checkRoundEnd()
    }
    refreshBetShop()
  }
}

// コールバックの取りこぼし対策。実際の参加者一覧と照合する。
function syncPlayers() {
  const ids = call("getPlayerIds")
  if (!Array.isArray(ids)) return
  for (const pid of ids) if (!P[pid]) handleJoin(pid)
  for (const pid in P) if (ids.indexOf(pid) < 0) handleLeave(pid)
}

function onceASecond(now) {
  syncPlayers()
  checkReady(now)
  guard("npc", ensureNpcs)
  if (BOOT.n % 100 === 1) guard("rooms", checkRooms)
  guard("rank", () => tickRank(now))
  for (const pid in P) {
    const st = P[pid]
    if (!st.loaded) {
      if (now >= st.loadRetryAt) loadSave(st)
      continue
    }
    if (refreshMissionDay(st)) syncShop(pid)
    savePlayer(st, false)
    guard("hud", () => updateHud(pid))
  }
}

tick = (ms) => {
  guard("boot", boot)
  const now = nowMs()
  const n = ++BOOT.n
  tickTimers(now)
  guard("builder", tickBuilder)
  if (n % 20 === 1) guard("second", () => onceASecond(now))
  if (n % 4 === 0) guard("zones", () => tickZones(now))
  guard("match", () => tickMatch(now, ms || 50))
  if (n % 5 === 0 && M.ctx && M.ctx.hudDirty) {      // ゲージや得点は 1 秒を待たずに反映する
    M.ctx.hudDirty = false
    for (const pid in P) if (P[pid].loaded) guard("hud", () => updateHud(pid))
  }
  if (n % 5 === 0) {
    for (const pid in P) {
      if (P[pid].centerUntil && now >= P[pid].centerUntil) clearCenter(pid)
    }
  }
}

onPlayerJoin = (pid) => {
  guard("join", () => {
    boot()
    handleJoin(pid)
  })
}

onPlayerLeave = (pid) => {
  guard("leave", () => handleLeave(pid))
}

onRespawnRequest = (pid) => guard("respawn", () => {
  const st = P[pid]
  if (!st) return CFG.lobbyPos
  if (st.zone === "pvp") {
    later(50, () => { if (P[pid] && P[pid].zone === "pvp") place(pid, "pvp") }, "arena")
  }
  if (st.zone === "stage") {
    const s = M.ctx && M.ctx.spawnOf[pid]
    return s ? s[0] : CFG.spectatorLobbyPos
  }
  return zoneSpawn(pid, st.zone)[0]
}, CFG.lobbyPos)

onPlayerDamagingOtherPlayer = (attacker, victim, damage, withItem) =>
  guard("damage", () => judgeDamage(attacker, victim, withItem), "preventDamage")

// 死亡画面を出さず、その場で脱落またはリスポーンにする
onAttemptKillPlayer = (pid, attacker) => guard("death", () => {
  if (!P[pid]) return undefined
  handleDeath(pid, attacker)
  healFull(pid)
  return "preventDeath"
})

// 念のため、通常の死亡として届いた場合も同じ処理へ合流させる
onPlayerKilledOtherPlayer = (attacker, victim) => guard("killed", () => {
  handleDeath(victim, attacker)
  return "keepInventory"
}, "keepInventory")

// 本戦で今動いている人なら、進行中ゲームの ctx を返す
function playing(pid) {
  const st = P[pid]
  const ctx = M.ctx
  return st && st.mode === "alive" && st.zone === "stage" && M.phase === "PLAY" && ctx && !ctx.over && !ctx.down[pid] ? ctx : null
}

// ブロックを変えられるのは、ロビーにいる管理者と、ゲームが canChange(ctx, pid, 座標, 前, 後) で許可した時だけ
onPlayerAttemptChangeBlock = (pid, x, y, z, from, to) => guard("change", () => {
  const st = P[pid]
  if (st && st.mode === "lobby" && isAdmin(pid)) return undefined
  const ctx = playing(pid)
  return ctx && runHook(ctx.game, "canChange", ctx, pid, [x, y, z], from, to) === true ? undefined : "preventChange"
}, "preventChange")

onPlayerChangeBlock = (pid, x, y, z, from, to) => guard("changed", () => {
  const ctx = playing(pid)
  if (!ctx) return undefined
  runHook(ctx.game, "onChange", ctx, pid, [x, y, z], from, to)
  return "preventDrop"
})

// 爆発では部屋を壊さない。壊れてよいブロックは、ゲームの onExplode(ctx, 座標, ブロック名) が true を返したものだけ
onWorldAttemptChangeBlock = (x, y, z, from, to, by, info) => {
  if (!info || info.cause !== "Explosion") return undefined
  return guard("explosion", () => {
    const ctx = M.phase === "PLAY" ? M.ctx : null
    return ctx && !ctx.over && runHook(ctx.game, "onExplode", ctx, [x, y, z], from) === true ? undefined : "preventChange"
  }, "preventChange")
}

// ブロックを叩いた時 (左クリック、右クリック、タップ)。ゲームの onClick(ctx, pid, 座標) を呼ぶ
onPlayerClick = (pid, alt, x, y, z) => {
  if (typeof x !== "number") return
  guard("click", () => {
    const ctx = playing(pid)
    if (ctx) runHook(ctx.game, "onClick", ctx, pid, [x, y, z])
  })
}

onPlayerDropItem = () => "preventDrop"

onWorldAttemptSpawnMob = () => "preventSpawn"

onPlayerBoughtShopItem = (pid, category, key, item, userInput) => {
  guard("shop", () => onShop(pid, category, key, userInput))
}

onPlayerPressedButton = (pid, buttonId) => {
  guard("button", () => {
    const st = P[pid]
    if (!st) return
    if (buttonId === "dg_game" && playing(pid)) runHook(M.ctx.game, "onUse", M.ctx, pid, null)
    if (st.mode === "alive") return
    if (buttonId === "dg_shop") call("openShop", pid, false, st.mode === "lobby" ? "titles" : "bet")
    else if (buttonId === "dg_deck") goDeck(pid)
    else if (buttonId === "dg_rank") sayRanking(pid)
  })
}

onPlayerAltAction = (pid, x, y, z, block, targetEId) => {
  if (!targetEId) return
  guard("npcUse", () => {
    const st = P[pid]
    const npc = NPCS.find((n) => ENT[n.id] === targetEId)
    const now = nowMs()
    if (!st || now - st.npcAt < 500) return   // 長押しの連続発火を防ぐ
    st.npcAt = now
    if (!npc) {                               // ゲームの部屋の NPC は onUse(ctx, pid, エンティティ) へ
      if (playing(pid)) runHook(M.ctx.game, "onUse", M.ctx, pid, targetEId)
      return
    }
    call("openShop", pid, false, npc.open)
  })
}

const COMMANDS = {
  "!buildlobby": (pid) => startLobbyBuild(pid),
  "!buildrooms": (pid, room) => startRoomBuild(pid, room),
  "!rooms": (pid) => listRooms(pid),
  // 次の抽選で出すゲームを指定する (動作確認用)。最終ラウンドはタイプ A だけなど、抽選の条件はそのまま。
  "!next": (pid, id) => {
    const ids = [].concat(...REGISTRIES.map((r) => r[1]())).map((g) => g.id)
    if (ids.indexOf(id) < 0) return say(pid, "使い方: !next ゲームID   (" + ids.join(", ") + ")", COL.gray)
    M.forced = id
    say(pid, "次の抽選で " + id + " を選びます", COL.gold)
  },
  "!start": (pid) => {
    if (M.phase !== "LOBBY") return say(pid, "すでに試合中です", COL.gray)
    if (READY.lobby !== true || BUILDER.job) return say(pid, "先に !buildlobby で建築を完了してください", COL.gray)
    if (!gamePool("FINAL", 2).length) return say(pid, "最終戦の部屋の床が足りません。!rooms で確認するか、!buildrooms finalPvp で建て直してください", COL.gray)
    if (Object.keys(P).length < 2) return say(pid, "開始には 2 人以上必要です", COL.gray)
    startMatch()
  },
  "!stop": (pid) => {
    if (M.phase === "LOBBY") return say(pid, "試合は行われていません", COL.gray)
    abortMatch("管理者が試合を中止しました")
  },
  "!errors": (pid) => {
    if (!ERR.list.length) return say(pid, "エラーはありません", COL.green)
    for (const m of ERR.list.slice(-10)) say(pid, m + "  (x" + ERR.seen[m] + ")", COL.gray)
  },
}

onPlayerChat = (pid, message) => guard("chat", () => {
  const st = P[pid]
  const [word, arg] = String(message || "").trim().toLowerCase().split(/\s+/)
  if (word === "!rank" && st) {
    sayRanking(pid)
    return false
  }
  if (word === "!myid" && st) {
    say(pid, "あなたの ID: " + st.dbId, COL.gray)
    return false
  }
  if (Object.prototype.hasOwnProperty.call(COMMANDS, word)) {
    if (isAdmin(pid)) COMMANDS[word](pid, arg)
    else say(pid, "このコマンドは管理者だけが使えます", COL.gray)
    return false
  }
  const t = st && byId(TITLES, st.save.e)
  return t ? [{ str: "[" + t.name + "] ", style: { color: t.color } }] : undefined
})

doPeriodicSave = () => {
  guard("periodicSave", () => saveAll(true))
}

onClose = () => {
  guard("close", () => saveAll(true))
}
