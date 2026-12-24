// index.js を Node 上で動かす検証用シミュレーター。  実行: node test/simulate.js
// 公式ドキュメントの名前一覧 (bloxd-names.json) に無い API / ブロック / アイテム / 設定名を使うと失敗する。
const fs = require("fs")
const path = require("path")
const vm = require("vm")
const assert = require("assert")

const N = JSON.parse(fs.readFileSync(path.join(__dirname, "bloxd-names.json"), "utf8"))
const SRC = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8")
const set = {}
for (const k in N) if (Array.isArray(N[k])) set[k] = new Set(N[k])
const TICK = 50

function need(ok, what) {
  if (!ok) throw new Error("不正な名前または引数: " + what)
}
const num = (...v) => v.every((x) => typeof x === "number" && isFinite(x))

class Sim {
  constructor(opts = {}) {
    this.t = 1_800_000_000_000
    this.world = opts.world || new Map()
    this.db = opts.db || {}
    this.lobbyDb = opts.lobbyDb || {}
    this.alwaysLoaded = opts.alwaysLoaded !== false
    this.players = {}
    this.ents = {}
    this.nextEnt = 1
    this.shop = {}
    this.over = {}
    this.chat = []
    this.setBlockThisTick = 0
    this.maxSetBlock = 0
    this.bots = opts.bots || (() => {})
    this.events = []
    const calls = this.buildApi()
    this.api = new Proxy(calls, {
      get: (o, k) => {
        if (k === "ownerDbId") return "db_owner"
        if (typeof k === "symbol") return undefined
        need(set.api.has(k) || k === "log", "api." + k)
        if (!o[k]) throw new Error("モック未実装: api." + k)
        return o[k]
      },
    })
    this.ctx = vm.createContext({ api: this.api, console, playerId: null, myId: null })
    vm.runInContext(SRC, this.ctx, { filename: "index.js" })
  }
  ev(code) { return vm.runInContext(code, this.ctx) }
  key(x, y, z) { return Math.floor(x) + "," + Math.floor(y) + "," + Math.floor(z) }
  loaded(x, y, z) {
    if (this.alwaysLoaded) return true
    const c = (v) => Math.floor(v / 32)
    return Object.values(this.players).some((p) =>
      Math.abs(c(p.pos[0]) - c(x)) <= 2 && Math.abs(c(p.pos[1]) - c(y)) <= 2 && Math.abs(c(p.pos[2]) - c(z)) <= 2)
  }
  block(x, y, z) { return this.world.get(this.key(x, y, z)) || "Air" }
  styled(v) {
    if (typeof v === "string") return
    need(Array.isArray(v), "CustomTextStyling " + JSON.stringify(v))
    for (const s of v) need(typeof s === "string" || typeof s.str === "string" || typeof s.icon === "string", "styled " + JSON.stringify(s))
  }
  image(v) {
    need(set.items.has(v) || set.blocks.has(v) || set.ingameIcons.has(v) || set.faIcons.has(v), "icon " + v)
  }
  pl(pid) {
    const p = this.players[pid]
    if (!p) throw new Error("player not in game: " + pid)
    return p
  }
  buildApi() {
    const s = this
    const setB = (x, y, z, b) => {
      need(num(x, y, z) && Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(z), "setBlock 座標 " + [x, y, z])
      need(b === "Air" || set.blocks.has(b), "block " + b)
      if (!s.loaded(x, y, z)) throw new Error("chunk not loaded " + [x, y, z])
      if (b === "Air") s.world.delete(s.key(x, y, z))
      else s.world.set(s.key(x, y, z), b)
      s.setBlockThisTick++
    }
    const shopItem = (it) => {
      if (it.image !== undefined) s.image(it.image)
      if (it.customTitle !== undefined) s.styled(it.customTitle)
      if (it.userInput) need(it.userInput.type === "dropdown" && it.userInput.dropdownOptions.every((o) => typeof o === "string"), "userInput")
      if (it.userInput) need(new Set(it.userInput.dropdownOptions).size === it.userInput.dropdownOptions.length, "dropdown 重複")
    }
    return {
      now: () => s.t,
      log: (...a) => s.chat.push(["log", a.join(" ")]),
      isNearInterrupt: () => false,
      getPlayerIds: () => Object.keys(s.players),
      getEntityName: (id) => s.pl(id).name,
      getPlayerDbId: (id) => s.pl(id).dbId,
      getEntityType: (id) => (s.players[id] ? "Player" : s.ents[id] ? "Mesh" : (() => { throw new Error("no entity") })()),
      getPlayerDbValue: (id, k) => { const d = s.db[s.pl(id).dbId]; if (s.dbDown) throw new Error("db down"); return d && k in d ? d[k] : null },
      setPlayerDbValue: (id, k, v) => { need(typeof v === "string" || num(v), "db value"); if (s.dbDown) throw new Error("db down"); const i = s.pl(id).dbId; (s.db[i] = s.db[i] || {})[k] = v },
      getLobbyDbValue: (k) => (k in s.lobbyDb ? s.lobbyDb[k] : null),
      setLobbyDbValue: (k, v) => { need(typeof v === "string" || num(v), "lobby db"); s.lobbyDb[k] = v },
      sendMessage: (id, m) => { s.pl(id); s.styled(m); s.chat.push([id, typeof m === "string" ? m : JSON.stringify(m)]) },
      broadcastMessage: (m) => { s.styled(m); s.chat.push(["*", m, s.t]) },
      setClientOption: (id, k, v) => {
        need(set.clientOptions.has(k), "clientOption " + k)
        if (/^(middleText|RightInfo)/.test(k)) s.styled(v)
        if (k === "customButtons") for (const b of v) { need(set.faIcons.has(b.icon) || set.blocks.has(b.icon), "button icon " + b.icon); need(/^(Key[A-Z]|Digit\d|Space)$/.test(b.keycode), "keycode") }
        s.pl(id).opt[k] = v
      },
      getClientOption: (id, k) => { need(set.clientOptions.has(k) || k === "canEditCode", "clientOption " + k); return s.pl(id).opt[k] },
      setPosition: (id, x, y, z) => {
        const a = Array.isArray(x) ? x : [x, y, z]
        need(num(...a) && a.length === 3, "setPosition " + a)
        if (s.players[id]) { s.players[id].pos = a.slice(); s.players[id].vy = 0 } else if (s.ents[id]) s.ents[id].pos = a.slice()
        else throw new Error("no entity " + id)
      },
      getPosition: (id) => { const e = s.players[id] || s.ents[id]; if (!e) throw new Error("no entity " + id); return e.pos.slice() },
      setVelocity: (id, x, y, z) => { need(num(x, y, z), "velocity"); s.pl(id).vy = y },
      applyImpulse: (id, x, y, z) => { need(num(x, y, z), "impulse"); const p = s.pl(id); p.pos[0] += x * 0.1; p.pos[2] += z * 0.1 },
      setCameraDirection: (id, d) => { s.pl(id); need(num(...d) && d.length === 3, "camera") },
      isAlive: (id) => { s.pl(id); return true },
      forceRespawn: (id, p) => { s.pl(id).pos = p.slice() },
      setHealth: (id, h) => { s.pl(id).hp = h; return true },
      getHealth: (id) => s.pl(id).hp,
      clearInventory: (id) => { s.pl(id).inv = {} },
      setItemSlot: (id, i, item, n) => {
        need(Number.isInteger(i) && i >= 0 && i <= 50, "slot " + i)
        need(set.items.has(item) || set.blocks.has(item), "item " + item)
        need(n === null || n === undefined || Number.isInteger(n), "amount")
        s.pl(id).inv[i] = item
      },
      setSelectedInventorySlotI: (id, i) => { s.pl(id); need(i >= 0 && i <= 9, "slot") },
      setTargetedPlayerSettingForEveryone: (id, k, v) => {
        need(set.entitySettings.has(k), "entitySetting " + k)
        const e = s.players[id] || s.ents[id]
        if (!e) throw new Error("no entity " + id)
        if (v && v.content) s.styled(v.content)
        e.set[k] = v
      },
      setEveryoneSettingForPlayer: (id, k) => { s.pl(id); need(set.entitySettings.has(k), "entitySetting " + k) },
      setOtherEntitySetting: (a, b, k, v) => { s.pl(a); need(set.entitySettings.has(k), "entitySetting " + k); s.pl(b); s.players[a].can[b] = v },
      getBlock: (x, y, z) => (s.loaded(x, y, z) ? s.block(x, y, z) : "Unloaded"),
      setBlock: setB,
      setBlockRect: (a, b, n) => {
        for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) setB(x, y, z, n)
      },
      attemptCreateMeshEntity: (type, o, name) => {
        need(["Box", "Person"].includes(type), "mesh " + type)
        if (type === "Person") need(set.npcSkins.has(o.textures.head), "skin")
        if (type === "Box") need(num(o.width, o.height, o.depth), "box")
        const id = "ent" + s.nextEnt++
        s.ents[id] = { type, name, pos: [0, 0, 0], set: {} }
        return id
      },
      deleteMeshEntity: (id) => delete s.ents[id],
      setEntityRotation: (id, x, y, z) => { need(num(x, y, z), "rot"); s.ents[id].yaw = y },
      getEntitiesInRect: (a, b) => {
        const hit = (e) => e.pos.every((v, i) => v >= a[i] && v <= b[i])
        return Object.keys(s.ents).filter((i) => hit(s.ents[i])).concat(Object.keys(s.players).filter((i) => hit(s.players[i])))
      },
      updateEntityNodeMeshAttachment: (id, node, type, o) => { s.pl(id); need(node === "HeadMesh", "node"); if (type) need(set.blocks.has(o.blockName), "block " + o.blockName); s.players[id].hat = type ? o.blockName : null },
      openShop: (id, toggle, cat) => { s.pl(id).shopOpen = cat; need(!cat || s.shop[cat], "shop category " + cat) },
      createShopItem: (c, k, it) => { shopItem(it); (s.shop[c] = s.shop[c] || {})[k] = { ...it } },
      configureShopCategory: (c, o) => { need(s.shop[c], "category " + c); need(num(o.sortPriority), "prio") },
      updateShopItem: (c, k, ch) => { need(s.shop[c] && s.shop[c][k], "shop item " + c + "/" + k); shopItem(ch); Object.assign(s.shop[c][k], ch) },
      updateShopItemForPlayer: (id, c, k, ch) => {
        s.pl(id); need(s.shop[c] && s.shop[c][k], "shop item " + c + "/" + k); shopItem(ch)
        const o = s.over[id] = s.over[id] || {}
        o[c + "/" + k] = { ...o[c + "/" + k], ...ch }
      },
      sendOverShopInfo: (id, m) => { s.pl(id); s.styled(m) },
      playSound: (id, n, v, r) => { s.pl(id); need(set.sounds.has(n) || N.sounds.some((q) => q.startsWith(n)), "sound " + n); need(num(v, r) && r >= 0.5 && r <= 4, "rate") },
      broadcastSound: (n, v, r) => { need(set.sounds.has(n) || N.sounds.some((q) => q.startsWith(n)), "sound " + n); need(num(v, r) && r >= 0.5 && r <= 4, "rate") },
      playParticleEffect: (o) => { need(o.texture && o.manualEmitCount, "particle") },
      setCallbackValueFallback: (n) => need(set.callbacks.has(n), "callback " + n),
      setJoinsWaitForAds: () => {},
    }
  }
  join(pid, o = {}) {
    this.players[pid] = { name: o.name || pid, dbId: o.dbId || "db_" + pid, pos: [3, 60, 3], vy: 0, hp: 100, inv: {}, opt: {}, set: {}, can: {} }
    this.ctx.onPlayerJoin(pid, false)
  }
  leave(pid) {
    this.ctx.onPlayerLeave(pid, false)
    delete this.players[pid]
    delete this.over[pid]
  }
  say(pid, m) { return this.ctx.onPlayerChat(pid, m, "") }
  buy(pid, cat, key, input) {
    const it = { ...this.shop[cat][key], ...((this.over[pid] || {})[cat + "/" + key] || {}) }
    if (it.canBuy === false) return false
    this.ctx.onPlayerBoughtShopItem(pid, cat, key, it, input)
    return true
  }
  hit(a, b, dmg) {
    const r = this.ctx.onPlayerDamagingOtherPlayer(a, b, dmg, "Iron Sword", null, null, { cause: "Melee" })
    if (r === "preventDamage") return false
    const p = this.players[b]
    p.hp -= typeof r === "number" ? r : dmg
    if (p.hp <= 0) {
      const d = this.ctx.onAttemptKillPlayer(b, a)
      assert.strictEqual(d, "preventDeath")
    }
    return true
  }
  physics() {
    for (const pid in this.players) {
      const p = this.players[pid]
      const solid = (y) => this.block(p.pos[0], y, p.pos[2]) !== "Air"
      if (!this.loaded(...p.pos)) continue
      if (Math.abs(p.pos[1] - Math.round(p.pos[1])) < 1e-6 && solid(Math.round(p.pos[1]) - 1)) { p.vy = 0; continue }
      p.vy = Math.max(-40, p.vy - 20 * TICK / 1000)
      let y = p.pos[1]
      const end = y + p.vy * TICK / 1000
      while (y > end) {
        const next = Math.max(end, Math.ceil(y) - 1)
        if (solid(Math.ceil(y) - 1) && next < Math.ceil(y)) { y = Math.ceil(y); p.vy = 0; break }
        y = next
      }
      p.pos[1] = Math.max(0, y)
    }
  }
  step(n = 1) {
    for (let i = 0; i < n; i++) {
      this.t += TICK
      this.setBlockThisTick = 0
      this.bots(this)
      this.physics()
      this.ctx.tick(TICK)
      this.maxSetBlock = Math.max(this.maxSetBlock, this.setBlockThisTick)
      const phase = this.ev("M.phase")
      if (phase !== this.lastPhase) {
        this.events.push([phase, this.t])
        this.lastPhase = phase
      }
    }
  }
  until(cond, maxSec, label) {
    const end = this.t + maxSec * 1000
    while (!cond()) {
      if (this.t > end) throw new Error("時間切れ: " + (label || cond))
      this.step()
    }
  }
  errors() { return this.ev("ERR.list") }
  save(pid) { return JSON.parse(this.db[this.players[pid] ? this.players[pid].dbId : pid].dg_save_v1) }
}

module.exports = { Sim, SRC, N, set }

// ---- 自動で遊ぶボット ----
function bots(skill) {
  return (s) => {
    if (s.ev("M.phase") !== "PLAY") return
    const M = s.ev("M")
    const c = M.ctx
    if (!c || !c.started) return
    const alive = M.alive
    if (c.game.id === "color_dash" && c.data.step === "drop" && c.data.layout) {
      const st = c.stage
      const x0 = Math.floor(st.center[0]) - 14
      const z0 = Math.floor(st.center[2]) - 14
      alive.forEach((pid) => {
        const p = s.players[pid]
        if (!p || p.wave === c.data.wave) return
        p.wave = c.data.wave
        if (Math.random() > skill) return
        const safe = []
        c.data.layout.forEach((v, i) => { if (v === c.data.safe) safe.push(i) })
        const i = safe[Math.floor(Math.random() * safe.length)]
        p.pos = [x0 + Math.floor(i / 7) * 4 + 2.5, st.center[1], z0 + (i % 7) * 4 + 2.5]
      })
    } else if (c.game.id === "knockout") {
      alive.forEach((pid) => {
        const p = s.players[pid]
        if (p && Math.random() < 0.02) {
          const r = Math.random() * 9
          const a = Math.random() * 6.28
          if (p.pos[1] === c.stage.center[1]) p.pos = [c.stage.center[0] + r * Math.cos(a), c.stage.center[1], c.stage.center[2] + r * Math.sin(a)]
        }
      })
      if (alive.length > 1 && Math.random() < 0.05) s.hit(alive[0], alive[1], 5)
    } else if (c.isFinal && alive.length === 2 && Math.random() < 0.2) {
      const [a, b] = Math.random() < 0.5 ? alive : [alive[1], alive[0]]
      s.hit(a, b, 20)
    }
  }
}

const TESTS = []
const test = (name, fn) => TESTS.push([name, fn])

function builtWorld() {
  const s = new Sim()
  s.join("owner", { dbId: "db_owner" })
  assert.strictEqual(s.say("owner", "!buildlobby"), false)
  s.until(() => s.chat.some((c) => c[1] === "[BUILD] ロビー・観戦エリアの建築が完了しました！"), 60, "建築完了")
  s.step(40)
  assert.deepStrictEqual([...s.errors()], [])
  return s
}
const BASE = builtWorld()
const fresh = (o = {}) => new Sim({ world: new Map(BASE.world), ...o })
const fill = (s, n) => { for (let i = 1; i <= n; i++) s.join("p" + i) }

test("構文と絵文字なし", () => {
  new vm.Script(SRC)
  const bad = SRC.match(/\p{Extended_Pictographic}/gu)
  assert.strictEqual(bad, null, "絵文字: " + bad)
})

test("建築: 1 tick の設置数が 400-800 の範囲、再実行で変更 0", () => {
  assert.ok(BASE.maxSetBlock <= 800 && BASE.maxSetBlock >= 400, "最大 " + BASE.maxSetBlock)
  const s = fresh()
  s.join("owner", { dbId: "db_owner" })
  s.say("owner", "!buildlobby")
  s.step(200)
  assert.ok(s.chat.some((c) => c[1] === "[BUILD] 変更したブロック数: 0"))
  s.world.delete(s.key(0, 100, 5))   // 壊して修復
  s.say("owner", "!buildlobby")
  s.step(200)
  assert.ok(s.chat.some((c) => c[1] === "[BUILD] 変更したブロック数: 1"))
  assert.notStrictEqual(s.block(0, 100, 5), "Air")
  s.join("guest")
  s.say("guest", "!buildlobby")
  assert.ok(s.chat.some((c) => c[0] === "guest" && /管理者だけ/.test(c[1])))
  assert.deepStrictEqual([...s.errors()], [])
})

test("建築: 未読み込みチャンクを待って、全ブロックが同じ結果になる", () => {
  const s = new Sim({ alwaysLoaded: false })
  s.join("owner", { dbId: "db_owner" })
  s.players.owner.pos = [900, 60, 900]
  s.say("owner", "!buildlobby")
  s.until(() => s.chat.some((c) => /建築が完了/.test(c[1])), 120, "分散チャンクの建築")
  assert.strictEqual(s.world.size, BASE.world.size)
  for (const [k, v] of BASE.world) assert.strictEqual(s.world.get(k), v, k)
  assert.deepStrictEqual([...s.errors()], [])
})

test("座標: すべての出現地点に足場があり、体が埋まらない", () => {
  const s = BASE
  const C = s.ev("CFG")
  const spots = { lobby: C.lobbyPos, deck: C.spectatorLobbyPos, start: C.specParkourStart, goal: C.specParkourGoal,
    shop: C.npc.shop, mission: C.npc.mission, bet: C.npc.bet, ...C.pads }
  C.specPvpSpawns.forEach((p, i) => { spots["pvp" + i] = p })
  spots.arena = C.specPvpArena
  C.specParkourSteps.forEach((p, i) => { spots["step" + i] = [C.specParkourStart[0] + p[0], C.specParkourStart[1] + p[1], C.specParkourStart[2] + p[2]] })
  for (const k in spots) {
    const [x, y, z] = spots[k]
    assert.notStrictEqual(s.block(x, y - 1, z), "Air", k + " の足場がない")
    assert.strictEqual(s.block(x, y, z), "Air", k + " の足元が埋まっている")
    assert.strictEqual(s.block(x, y + 1, z), "Air", k + " の頭が埋まっている")
  }
  assert.strictEqual(s.block(...[C.specParkourGoal[0], C.specParkourGoal[1] - 1, C.specParkourGoal[2]]), "Block of Gold")
  for (const j of [-1.3, 1.3]) for (const i of [-1.3, 1.3]) assert.notStrictEqual(s.block(C.lobbyPos[0] + i, C.lobbyPos[1] - 1, C.lobbyPos[2] + j), "Air")
})

test("アスレ: 全ステップが 1 マス以下の段差と 2-3 マスの間隔", () => {
  const C = BASE.ev("CFG")
  const s = C.specParkourStart
  const goal = C.specParkourGoal.map((v, i) => v - s[i])
  const steps = [[0, 0, 0, 2], ...C.specParkourSteps, [...goal, 2]]
  assert.ok(steps.length - 1 >= 12 && steps.length - 1 <= 15, "ステップ数 " + (steps.length - 1))
  for (let i = 1; i < steps.length; i++) {
    const [a, b] = [steps[i - 1], steps[i]]
    const gx = Math.max(0, Math.abs(a[0] - b[0]) - a[3] - b[3] - 1)
    const gz = Math.max(0, Math.abs(a[2] - b[2]) - a[3] - b[3] - 1)
    const gap = Math.hypot(gx, gz)
    assert.ok(gap >= 2 && gap <= 3, "ステップ " + i + " の間隔 " + gap)
    assert.ok(b[1] - a[1] <= 1, "ステップ " + i + " の段差")
    if (b[1] - a[1] === 1) assert.ok(gap <= 2, "上り段差は間隔 2 まで (" + i + ")")
  }
})

test("アリーナとロビーが閉じている (外へ歩いて出られない)", () => {
  const s = BASE
  const C = s.ev("CFG")
  // 高さ 2 マスの体が、ジャンプ 1 段を含めて到達できる範囲を幅優先で調べる
  const flood = (start, lim) => {
    const q = [start.map(Math.floor)]
    const seen = new Set([q[0].join()])
    while (q.length) {
      const [x, y, z] = q.pop()
      if (lim(x, y, z)) return [x, y, z]
      const next = [[x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]]
      if (s.block(x, y - 1, z) !== "Air") for (const up of [1, 2]) next.push([x, y + up, z])
      else next.push([x, y - 1, z])
      if (s.block(x, y - 1, z) === "Air") for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) next.push([x + d[0], y, z + d[1]])
      for (const n of next) {
        const k = n.join()
        if (seen.has(k) || s.block(...n) !== "Air" || s.block(n[0], n[1] + 1, n[2]) !== "Air") continue
        seen.add(k)
        q.push(n)
      }
    }
    return null
  }
  const out = (c, r) => (x, y, z) => Math.max(Math.abs(x - Math.floor(c[0])), Math.abs(z - Math.floor(c[2]))) > r || y < c[1] - 3
  assert.strictEqual(flood(C.lobbyPos, out(C.lobbyPos, 12)), null, "ロビーに穴")
  assert.strictEqual(flood(C.specPvpArena, out(C.specPvpArena, 10)), null, "アリーナに穴")
  assert.strictEqual(flood(C.spectatorLobbyPos, out(C.spectatorLobbyPos, 7)), null, "観戦デッキに穴")
})

test("4 人未満では始まらず、カウント中に減ると中止", () => {
  const s = fresh()
  fill(s, 3)
  s.step(20 * 40)
  assert.strictEqual(s.ev("M.phase"), "LOBBY")
  s.join("p4")
  s.step(20 * 10)
  assert.ok(s.ev("M.countdownEnd") > 0)
  s.leave("p4")
  s.step(5)
  assert.strictEqual(s.ev("M.countdownEnd"), 0)
  s.join("p4")
  const t0 = s.t
  s.until(() => s.ev("M.phase") !== "LOBBY", 40)
  assert.ok(Math.abs(s.t - t0 - 30000) <= 150, "カウント " + (s.t - t0))
})

for (const n of [4, 5, 7, 11, 16, 24]) {
  test(n + " 人で 15 試合: 毎回 1 人が優勝しロビーへ戻る", () => {
    const want = n <= 6 ? 2 : n <= 10 ? 3 : n <= 15 ? 4 : 5
    for (let g = 0; g < 15; g++) {
      const s = fresh({ bots: bots(0.55 + Math.random() * 0.45) })
      fill(s, n)
      const seq = []
      let last = null
      let lastRound = 0
      s.until(() => {
        const M = s.ev("M")
        if (M.phase !== "LOBBY") assert.strictEqual(M.maxRounds, want)
        if (M.ctx && M.ctx !== last) {
          last = M.ctx
          seq.push(last.game.id)
          if (!last.isFinal) {
            lastRound = M.round
            assert.ok(M.round <= want, "ラウンド超過")
            if (last.category === "A") assert.strictEqual(last.target, M.round === want ? 2 : Math.max(2, Math.floor(M.alive.length / 2)))
            if (M.round === want) assert.strictEqual(last.category, "A")
          }
        }
        if (M.phase === "PLAY") assert.ok(M.alive.length >= (last.isFinal ? 1 : 2), "生存者が下限を割った")
        return M.phase === "WIN"
      }, 900, "優勝まで")
      assert.strictEqual(seq[seq.length - 1], "final_pvp")
      for (let i = 1; i < seq.length; i++) assert.notStrictEqual(seq[i], seq[i - 1], "同じゲームが連続: " + seq)
      const champ = s.ev("M.winner")
      const t0 = s.t
      s.until(() => s.ev("M.phase") === "LOBBY", 20)
      assert.ok(Math.abs(s.t - t0 - 8000) <= 100)
      s.step(100)
      assert.strictEqual(s.save(champ).w, 1)
      assert.ok(s.save(champ).c >= 1500)
      assert.deepStrictEqual([...s.errors()], [])
      const C = s.ev("CFG")
      for (const pid in s.players) assert.ok(Math.abs(s.players[pid].pos[0] - C.lobbyPos[0]) < 3 && s.players[pid].pos[1] === C.lobbyPos[1], pid + " がロビーにいない " + s.players[pid].pos)
      // インターバルは 15 秒ちょうど (初回の抽選だけ 5 秒)
      let first = true
      s.events.forEach(([ph, t], i) => {
        if (ph !== "INTER") return
        const d = s.events[i + 1][1] - t
        assert.ok(Math.abs(d - (first ? 5000 : 15000)) <= 50, "インターバル " + d)
        first = false
      })
      // ステージの残骸なし
      const extra = [...s.world.keys()].filter((k) => !BASE.world.has(k))
      assert.strictEqual(extra.length, 0, "残骸 " + extra.slice(0, 3))
    }
  })
}

test("インターバルの順番: 結果 -> ベット TOP3 -> 抽選", () => {
  const s = fresh({ bots: bots(0.9) })
  fill(s, 12)
  s.until(() => s.ev("M.phase") === "INTER" && s.ev("M.round") === 1, 200)
  const t0 = s.t
  s.chat.length = 0
  s.step(20 * 14.9 | 0)
  const at = (re) => (s.chat.find((c) => c[0] === "*" && re.test(c[1])) || [0, 0, -1])[2] - t0
  assert.ok(Math.abs(at(/優勝予想 人気/) - 5000) <= 50, "ベット表示 " + at(/優勝予想 人気/))
  assert.ok(at(/^\[抽選\]/) > 10000 && at(/^\[抽選\]/) < 15000)
})

test("全員が同時に落ちても上位 2 人が残る (タイプ B の安全装置)", () => {
  for (let i = 0; i < 10; i++) {
    const s = fresh()
    fill(s, 6)
    s.until(() => s.ev("M.phase") === "INTER", 60)
    s.ev('discardNext(); M.next = { game: GAMES_TYPE_B[0], category: "B", isFinal: false, target: 0, names: ["x"] }; GAMES_TYPE_B[0].prepare(CFG.stages.colorDash)')
    s.until(() => s.ev("M.ctx && M.ctx.started"), 30)
    for (let k = 1; k <= 6; k++) s.players["p" + k].pos[1] = 80 + k * 0.1
    s.step(1)
    const alive = [...s.ev("M.alive")].sort()
    assert.deepStrictEqual(alive, ["p5", "p6"], "生存 " + alive)
    assert.strictEqual(s.ev("M.next.isFinal"), true)
  }
})

test("開始カウント中に落ちても開始位置へ戻る", () => {
  const s = fresh()
  fill(s, 4)
  s.until(() => s.ev("M.phase") === "PLAY", 60)
  s.players.p1.pos[1] = 90
  s.step(2)
  assert.ok(s.players.p1.pos[1] >= 100)
  assert.strictEqual(s.ev("M.alive.length"), 4)
})

test("ベット: 倍率、制限、的中の配当、返金", () => {
  let hits = 0
  for (let g = 0; g < 6; g++) {
    const s = fresh({ bots: bots(0.8) })
    fill(s, 5)
    s.until(() => s.ev("M.phase") === "PLAY", 60)
    s.join("late")
    s.step(40)
    assert.strictEqual(s.players.late.shopOpen, "join")
    assert.ok(s.buy("late", "join", "deck"))
    assert.strictEqual(s.ev('P.late.mode'), "spectator")
    assert.ok(Math.abs(s.players.late.pos[1] - 126) < 0.01)
    assert.strictEqual(s.buy("p1", "bet", "bet50", s.shop.bet.bet50.userInput.dropdownOptions[0]), false, "生存者は賭けられない")
    const targets = s.shop.bet.bet50.userInput.dropdownOptions
    assert.strictEqual(targets.length, s.ev("M.alive.length"))
    s.ev("P.late.save.c = 1000; syncShop('late')")
    assert.ok(s.buy("late", "bet", "bet100", targets[1]))
    assert.ok(s.buy("late", "bet", "bet50", targets[1]))
    s.buy("late", "bet", "bet50", targets[0])          // 2 人目は断られる
    assert.strictEqual(s.ev("P.late.save.c"), 850)
    assert.strictEqual(s.ev("BETS.list.length"), 2)
    assert.strictEqual(s.ev("BETS.list[0].odds"), 4)
    const target = s.ev("BETS.list[0].target")
    s.until(() => s.ev("M.phase") === "INTER" && s.ev("M.next.isFinal"), 400)
    assert.strictEqual(s.ev("currentOdds()"), 1.5)
    s.until(() => s.ev("M.phase") === "PLAY", 30)
    assert.strictEqual(s.ev("betOpen()"), false)
    const loser = Object.keys(s.players).find((p) => s.ev("P")[p].mode === "spectator" && p !== "late")
    assert.strictEqual(s.buy(loser, "bet", "bet50", "1. p1"), false, "最終戦中は受付終了")
    const before = s.ev("P.late.save.c")
    s.until(() => s.ev("M.phase") === "WIN", 200)
    if (s.ev("M.winner") === target) {
      hits++
      assert.strictEqual(s.ev("P.late.save.c"), before + 600 + 200, "配当 + ミッション")
    } else assert.strictEqual(s.ev("P.late.save.c"), before)
    assert.deepStrictEqual([...s.errors()], [])
  }
  const s = fresh()
  s.join("owner", { dbId: "db_owner" })
  fill(s, 4)
  s.until(() => s.ev("M.phase") === "PLAY", 60)
  s.join("late")
  s.step(5)
  const opt = s.shop.bet.bet100.userInput.dropdownOptions[0]
  assert.ok(s.buy("late", "bet", "bet100", opt), "ロビー待機のままでも賭けられる")
  assert.strictEqual(s.ev("P.late.save.c"), 0)
  s.leave("late")
  s.say("owner", "!stop")
  assert.strictEqual(s.ev("M.phase"), "LOBBY")
  s.join("late")
  s.step(5)
  assert.strictEqual(s.ev("P.late.save.c"), 100, "退出中の返金は再参加時に受け取る")
})

test("観戦エリア: ワープ床、アスレ報酬とクールダウン、落下復帰、PvP", () => {
  const s = fresh()
  fill(s, 4)
  s.until(() => s.ev("M.phase") === "PLAY", 60)
  s.join("a"); s.join("b")
  s.step(2)
  s.buy("a", "join", "deck"); s.buy("b", "join", "deck")
  const C = s.ev("CFG")
  const go = (pid, pos) => { s.step(12); s.players[pid].pos = pos.slice(); s.step(4) }
  go("a", C.pads.deckToParkour)
  assert.strictEqual(s.ev("P.a.zone"), "parkour")
  const c0 = s.ev("P.a.save.c")
  go("a", C.specParkourGoal)
  assert.strictEqual(s.ev("P.a.save.c"), c0 + 25)
  assert.deepStrictEqual(s.players.a.pos, [...C.specParkourStart])
  go("a", C.specParkourGoal)
  assert.strictEqual(s.ev("P.a.save.c"), c0 + 25, "クールダウン")
  s.step(20 * 21)
  go("a", C.specParkourGoal)
  assert.strictEqual(s.ev("P.a.save.c"), c0 + 25 + 25 + 80, "2 回目 + ミッション")
  go("a", [C.specParkourStart[0], C.specParkourStart[1] - 7, C.specParkourStart[2]])
  assert.deepStrictEqual(s.players.a.pos, [...C.specParkourStart])
  go("a", C.pads.parkourToDeck)
  assert.strictEqual(s.ev("P.a.zone"), "deck")
  assert.strictEqual(s.hit("a", "b", 50), false, "デッキでは攻撃できない")
  go("a", C.pads.deckToPvp); go("b", C.pads.deckToPvp)
  assert.strictEqual(s.ev("P.b.zone"), "pvp")
  assert.strictEqual(s.players.b.inv[0], "Wood Sword")
  assert.strictEqual(s.players.a.can.b, true)
  s.step(45)
  const k0 = s.ev("P.a.save.c")
  for (let i = 0; i < 4; i++) s.hit("a", "b", 30)
  assert.strictEqual(s.ev("P.a.save.c"), k0 + 15)
  s.step(2)
  assert.strictEqual(s.ev("P.b.zone"), "pvp")
  assert.strictEqual(s.players.b.hp, 100)
  assert.ok([...C.specPvpSpawns].some((p) => p[0] === s.players.b.pos[0] && p[2] === s.players.b.pos[2]))
  assert.strictEqual(s.hit("a", "b", 30), false, "復活直後は無敵")
  assert.strictEqual(s.hit("a", "p1", 30), false, "本戦の生存者は攻撃できない")
  s.ctx.onPlayerPressedButton("b", "dg_deck")
  assert.strictEqual(s.ev("P.b.zone"), "deck")
  assert.strictEqual(s.players.a.can.b, false)
  assert.deepStrictEqual(s.players.b.inv, {})
  assert.deepStrictEqual([...s.errors()], [])
})

test("ショップ、称号、コスメ、保存と再参加", () => {
  const s = fresh()
  s.join("p1")
  s.step(5)
  assert.strictEqual(s.ev("P.p1.save.c"), 100)
  assert.ok(s.buy("p1", "titles", "challenger"))
  assert.strictEqual(s.ev("P.p1.save.c"), 0)
  assert.strictEqual(s.players.p1.set.nameTagInfo.content[0].str, "[挑戦者] ")
  assert.strictEqual(s.say("p1", "こんにちは")[0].str, "[挑戦者] ")
  assert.strictEqual(s.buy("p1", "titles", "tycoon"), false)
  s.ctx.onPlayerBoughtShopItem("p1", "titles", "tycoon", {}, "")   // 改造クライアント相当
  assert.strictEqual(s.save("p1").t.length, 1)
  s.ev("addCoins('p1', 9000, '')")
  s.buy("p1", "cosmetics", "speed1"); s.buy("p1", "cosmetics", "hat_gold"); s.buy("p1", "gear", "gear_iron")
  assert.strictEqual(s.players.p1.opt.speedMultiplier, 1.2)
  assert.strictEqual(s.players.p1.hat, "Block of Gold")
  const coins = s.ev("P.p1.save.c")
  assert.strictEqual(coins, 9000 - 500 - 2000 - 600)
  s.leave("p1")
  const s2 = fresh({ db: s.db, lobbyDb: s.lobbyDb })
  s2.join("p1")
  s2.step(200)
  assert.strictEqual(s2.ev("P.p1.save.c"), coins)
  assert.strictEqual(s2.players.p1.set.nameTagInfo.content[0].str, "[挑戦者] ")
  assert.strictEqual(s2.players.p1.opt.speedMultiplier, 1.2)
  const board = Object.values(s2.ents).find((e) => e.set.multilineTextBox && /コイン/.test(e.set.multilineTextBox.content[0].str))
  assert.ok(/p1/.test(board.set.multilineTextBox.content[1].str))
  assert.deepStrictEqual([...s.errors(), ...s2.errors()], [])
})

test("DB が読めない間は上書きせず、復旧後に合算する", () => {
  const db = { db_p1: { dg_save_v1: JSON.stringify({ c: 777, w: 3 }) } }
  const s = fresh({ db })
  s.dbDown = true
  s.join("p1")
  s.step(100)
  s.ev("addCoins('p1', 50, '')")
  assert.strictEqual(JSON.parse(db.db_p1.dg_save_v1).c, 777)
  s.dbDown = false
  s.step(200)
  assert.strictEqual(s.save("p1").c, 827)
  assert.strictEqual(s.save("p1").w, 3)
})

test("ミッションは日付が変わるとリセット", () => {
  const s = fresh()
  s.join("p1")
  s.step(5)
  s.ev("progressMission('p1','kill',1); progressMission('p1','kill',2); progressMission('p1','kill',5)")
  assert.strictEqual(s.ev("P.p1.save.c"), 220)
  s.t += 86400000
  s.step(25)
  assert.strictEqual(s.ev("P.p1.save.f.length"), 0)
})

test("NPC 3 体と看板が配置され、話しかけるとショップが開く", () => {
  const s = fresh()
  s.join("p1")
  s.step(60)
  const npc = Object.keys(s.ents).filter((e) => s.ents[e].type === "Person")
  assert.strictEqual(npc.length, 3)
  assert.strictEqual(Object.keys(s.ents).length, 10)
  const bet = npc.find((e) => /ベット/.test(s.ents[e].name))
  s.ctx.onPlayerAltAction("p1", undefined, undefined, undefined, "Air", bet)
  assert.strictEqual(s.players.p1.shopOpen, "bet")
  delete s.ents[bet]
  s.step(40)
  assert.strictEqual(Object.values(s.ents).filter((e) => e.type === "Person").length, 3, "消えたら復活")
})

const TEAM = (n) => ({
  id: "team" + n, name: "テスト" + n + "チーム戦", category: "TEAM" + n, stage: "knockout",
  prepare(st) { this.p = true }, init(ctx) { ctx.teams.forEach((t, i) => t.forEach((pid) => ctx.spawn(pid, [i * 3, 102, 0.5]))) },
  tick(ctx) { if (ctx.elapsed() > 2000) ctx.finishTeams(0) }, onEliminate() {}, cleanup() {},
})

test("チーム戦: 端数は敗者復活で補充、対象がいなければそのまま開始", () => {
  for (const n of [2, 4]) {
    const s = fresh()
    s.ctx.TEAM = TEAM(n)
    s.ev(n === 2 ? "GAMES_TEAM_2.push(TEAM)" : "GAMES_TEAM_4.push(TEAM)")
    fill(s, 9)
    s.until(() => s.ev("M.phase") === "INTER", 60)
    for (const w of ["s1", "s2", "s3", "s4"]) s.join(w)
    s.step(2)
    for (const w of ["s1", "s2", "s3"]) s.buy(w, "join", "deck")     // s4 はロビー待機なので対象外
    s.ev("discardNext(); M.next = { game: TEAM, category: 'TEAM" + n + "', isFinal: false, target: 0, names: ['x'] }")
    s.until(() => s.ev("M.phase") === "PLAY", 30)
    const teams = s.ev("M.ctx.teams")
    const want = n === 2 ? 10 : 12
    assert.strictEqual(s.ev("M.alive.length"), want)
    assert.ok(teams.every((t) => t.length === want / n))
    assert.ok(!s.ev("M.alive.indexOf('s4') >= 0"))
    assert.strictEqual(s.chat.filter((c) => c[0] === "*" && /^\[敗者復活\] s\d が復帰！$/.test(c[1])).length, want - 9)
    s.until(() => s.ev("M.phase") === "INTER", 20)
    assert.strictEqual(s.ev("M.alive.length"), want / n, "勝利チームだけが残る")
    assert.deepStrictEqual([...s.errors()], [])
  }
  const s = fresh()
  s.ctx.TEAM = TEAM(2)
  s.ev("GAMES_TEAM_2.push(TEAM)")
  fill(s, 5)
  s.until(() => s.ev("M.phase") === "INTER", 60)
  s.ev("discardNext(); M.next = { game: TEAM, category: 'TEAM2', isFinal: false, target: 0, names: ['x'] }")
  s.until(() => s.ev("M.phase") === "PLAY", 30)
  assert.deepStrictEqual([...s.ev("M.ctx.teams")].map((t) => t.length).sort(), [2, 3])
  const c = s.ev("candidates().map(c => c.category)")
  assert.ok(!c.includes("TEAM4"))
})

test("壊れたゲームが混ざっても進行が止まらない", () => {
  for (let i = 0; i < 12; i++) {
    const s = fresh({ bots: bots(0.7) })
    s.ctx.BAD1 = { id: "bad1", name: "壊れ1", category: "A", init() { throw new Error("x") }, tick() {}, onEliminate() {}, cleanup() {} }
    s.ctx.BAD2 = { id: "bad2", name: "壊れ2", category: "B", stage: "knockout", init() {}, tick() { throw new Error("y") }, onEliminate() { throw new Error("z") }, cleanup() { throw new Error("w") } }
    s.ctx.BAD3 = { id: "bad3", name: "壊れ3", category: "A", init() {} }
    s.ev("GAMES_TYPE_A.push(BAD1, BAD3); GAMES_TYPE_B.push(BAD2)")
    fill(s, 9)
    s.until(() => s.ev("M.phase") === "WIN", 1500)
    s.until(() => s.ev("M.phase") === "LOBBY", 20)
  }
})

test("ランダムな入退室を繰り返しても必ずロビーへ戻る (40 試合)", () => {
  for (let i = 0; i < 40; i++) {
    const b = bots(0.7)
    let k = 100
    const s = fresh({
      bots: (q) => {
        b(q)
        const ids = Object.keys(q.players)
        if (q.ev("M.phase") !== "LOBBY") {
          if (Math.random() < 0.006 && ids.length) q.leave(ids[Math.floor(Math.random() * ids.length)])
          if (Math.random() < 0.004 && ids.length < 20) q.join("n" + k++)
          if (Math.random() < 0.01 && ids.length) q.buy(ids[Math.floor(Math.random() * ids.length)], "join", Math.random() < 0.7 ? "deck" : "lobby")
          if (Math.random() < 0.02 && ids.length) {
            const o = q.shop.bet.bet50.userInput.dropdownOptions
            q.buy(ids[Math.floor(Math.random() * ids.length)], "bet", "bet50", o[Math.floor(Math.random() * o.length)])
          }
        }
      },
    })
    fill(s, 4 + Math.floor(Math.random() * 10))
    s.until(() => s.ev("M.phase") !== "LOBBY", 60)
    s.until(() => s.ev("M.phase") === "LOBBY", 1500, "ロビー復帰")
    assert.strictEqual(s.ev("BETS.list.length"), 0)
    const errs = [...s.errors()].filter((e) => !/player not in game/.test(e))
    assert.deepStrictEqual(errs, [])
  }
})

test("全員退出しても止まらず、次の参加者を迎えられる", () => {
  const s = fresh()
  fill(s, 4)
  s.until(() => s.ev("M.phase") === "PLAY", 60)
  for (const p of Object.keys(s.players)) s.leave(p)
  s.step(20 * 12)
  assert.strictEqual(s.ev("M.phase"), "LOBBY")
  fill(s, 4)
  s.until(() => s.ev("M.phase") === "PLAY", 60)
})

test("未読み込みチャンク環境でも試合が 1 周する", () => {
  const s = fresh({ alwaysLoaded: false, bots: bots(0.8) })
  fill(s, 6)
  s.until(() => s.ev("M.phase") === "WIN", 900)
  s.until(() => s.ev("M.phase") === "LOBBY", 20)
  assert.deepStrictEqual([...s.errors()], [])
})

if (require.main === module) {
  let fail = 0
  const only = process.argv[2]
  for (const [name, fn] of TESTS) {
    if (only && !name.includes(only)) continue
    try {
      fn()
      console.log("OK    " + name)
    } catch (e) {
      fail++
      console.log("FAIL  " + name + "\n      " + (e.stack || e).split("\n").slice(0, 6).join("\n      "))
    }
  }
  console.log(fail ? fail + " 件失敗" : "すべて成功")
  process.exit(fail ? 1 : 0)
}
