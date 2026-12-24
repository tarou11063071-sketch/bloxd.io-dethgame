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
    this.songLog = []
    this.nextEnt = 1
    this.shop = {}
    this.over = {}
    this.chat = []
    this.setBlockThisTick = 0
    this.maxSetBlock = 0
    this.bots = opts.bots || (() => {})
    this.events = []
    this.fly = []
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
    return Object.values(this.players).some((p) => {
      const [h, v] = p.opt.minChunkAddDist || [2, 2]
      return Math.abs(c(p.pos[0]) - c(x)) <= h && Math.abs(c(p.pos[1]) - c(y)) <= v && Math.abs(c(p.pos[2]) - c(z)) <= h
    })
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
        if (k === "music") { need(v === null || set.songs.has(v), "song " + v); s.songLog.push([id, v]) }
        if (/Colour/.test(k)) need(v === null || /^#[0-9a-f]{6}$/.test(v), "colour " + v)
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
      sendFlyingMiddleMessage: (id, m, d, ms) => { s.pl(id); s.styled(m); need(num(d) && (ms === undefined || num(ms)), "flying"); s.fly.push([id, m, s.t]) },
      setCameraDirection: (id, d) => { s.pl(id); need(num(...d) && d.length === 3, "camera") },
      isAlive: (id) => { s.pl(id); return true },
      forceRespawn: (id, p) => { s.pl(id).pos = p.slice() },
      setHealth: (id, h) => { s.pl(id).hp = h; return true },
      getHealth: (id) => s.pl(id).hp,
      clearInventory: (id) => { s.pl(id).inv = {}; s.players[id].bag = {} },
      giveItem: (id, item, n) => { need(set.items.has(item) || set.blocks.has(item), "item " + item); need(Number.isInteger(n) && n > 0, "amount"); const b = s.pl(id).bag; b[item] = (b[item] || 0) + n; return n },
      removeItemName: (id, item, n) => {
        const p = s.pl(id)
        if (p.bag[item]) { p.bag[item] -= n; if (p.bag[item] <= 0) delete p.bag[item]; return }
        const i = Object.keys(p.inv).find((k) => p.inv[k] === item)
        if (i !== undefined) delete p.inv[i]
      },
      hasEffect: (id) => { s.pl(id); return false },
      removeEffect: (id) => { s.pl(id) },
      setDirectionArrow: (id, k, pos, text, dist, style) => { need(num(...pos) && pos.length === 3 && typeof dist === "boolean" && style.color, "arrow"); s.pl(id).arrows[k] = { pos: pos.slice(), text } },
      clearDirectionArrow: (id, k) => { need(k === null, "arrow id"); s.pl(id).arrows = {} },
      deleteShopItem: (c, k) => { need(s.shop[c] && s.shop[c][k], "shop item " + c + "/" + k); delete s.shop[c][k]; if (!Object.keys(s.shop[c]).length) delete s.shop[c]; for (const id in s.over) delete s.over[id][c + "/" + k] },
      setItemSlot: (id, i, item, n, attr) => {
        need(Number.isInteger(i) && i >= 0 && i <= 50, "slot " + i)
        need(item === "Air" || set.items.has(item) || set.blocks.has(item), "item " + item)
        for (const k in attr || {}) need(["customDisplayName", "customDescription", "customAttributes"].includes(k), "item attribute " + k)
        need(n === null || n === undefined || Number.isInteger(n), "amount")
        if (item === "Air") delete s.pl(id).inv[i]
        else { s.pl(id).inv[i] = item; s.players[id].amt[i] = n || 1 }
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
      setOtherEntitySetting: (a, b, k, v) => { s.pl(a); need(set.entitySettings.has(k), "entitySetting " + k); s.pl(b); need(typeof v === "boolean", "boolean"); (k === "canSee" ? s.players[a].see : s.players[a].can)[b] = v },
      getBlockCoordinatesPlayerStandingOn: (id) => {
        const p = s.pl(id).pos
        if (Math.abs(p[1] - Math.round(p[1])) > 1e-6) return []
        const y = Math.round(p[1]) - 1
        const out = []
        for (const x of new Set([Math.floor(p[0] - 0.3), Math.floor(p[0] + 0.3)])) for (const z of new Set([Math.floor(p[2] - 0.3), Math.floor(p[2] + 0.3)])) if (s.block(x, y, z) !== "Air") out.push([x, y, z])
        return out
      },
      getBlock: (x, y, z) => (s.loaded(x, y, z) ? s.block(x, y, z) : "Unloaded"),
      setBlock: setB,
      setBlockRect: (a, b, n) => {
        const before = s.setBlockThisTick
        for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) setB(x, y, z, n)
        s.setBlockThisTick = before + 1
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
      setEntityRotation: (id, x, y, z) => { need(num(x, y, z), "rotation"); if (s.ents[id]) s.ents[id].yaw = y; else s.pl(id) },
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
    this.players[pid] = { name: o.name || pid, dbId: o.dbId || "db_" + pid, pos: [3, 60, 3], vy: 0, hp: 100, inv: {}, amt: {}, bag: {}, arrows: {}, opt: {}, set: {}, can: {}, see: {} }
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
  // ブロックを叩く (左クリック)。壁などで届かない場合は考えない
  click(pid, pos) { this.ctx.onPlayerClick(pid, false, pos[0], pos[1], pos[2], this.block(...pos), null) }
  // ブロックを置く / 壊す。許可された時だけ世界が変わる
  change(pid, pos, to) {
    if (this.players[pid].opt.canChange !== true) return false
    const from = this.block(...pos)
    if (this.ctx.onPlayerAttemptChangeBlock(pid, ...pos, from, to, null, null, null) === "preventChange") return false
    assert.strictEqual(this.ctx.onPlayerChangeBlock(pid, ...pos, from, to, null, null, null, false), "preventDrop")
    this.world[to === "Air" ? "delete" : "set"](this.key(...pos), to)
    return true
  }
  explode(pos) {
    const from = this.block(...pos)
    if (this.ctx.onWorldAttemptChangeBlock(...pos, from, "Air", null, { cause: "Explosion" }) === "preventChange") return false
    this.world.delete(this.key(...pos))
    return true
  }
  hit(a, b, dmg, item) {
    const r = this.ctx.onPlayerDamagingOtherPlayer(a, b, dmg, item || "Iron Sword", null, null, { cause: "Melee" })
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
  // 画面中央に今出ている文字 [upper, lower]
  mid(pid) {
    const f = (v) => (Array.isArray(v) ? v.map((q) => q.str || q).join("") : v || "")
    return [f(this.pl(pid).opt.middleTextUpper), f(this.pl(pid).opt.middleTextLower)]
  }
  save(pid) { return JSON.parse(this.db[this.players[pid] ? this.players[pid].dbId : pid].dg_save_v1) }
}

module.exports = { Sim, SRC, N, set }

// ---- 自動で遊ぶボット ----
function teamBots(s, c, id, R, skill) {
  const a = c.arena
  const act = [...c.active()]
  const near = (pid, p, r) => { const q = s.players[pid].pos; return Math.hypot(q[0] - p[0], q[2] - p[2]) <= r }
  const go = (pid, p, step) => { const q = s.players[pid].pos; const d = Math.hypot(p[0] - q[0], p[2] - q[2]); const k = Math.min(1, step / Math.max(d, 0.01)); s.players[pid].pos = [q[0] + (p[0] - q[0]) * k, a.center[1], q[2] + (p[2] - q[2]) * k] }
  const fight = () => { for (const x of act) for (const y of act) if (x !== y && near(x, s.players[y].pos, 3) && R() < 0.05) s.hit(x, y, 20) }
  for (const pid of act) {
    const t = c.teamOf(pid)
    if (id === "tug_of_war") {
      if (R() < 0.3 * skill) { const b = s.ev("floor3")(a.center); s.click(pid, [b[0] + (t ? a.button : -a.button), b[1] + 1, b[2] + 1]) }
    } else if (id === "capture_the_flag") {
      const foe = c.data.flags[1 - t]
      go(pid, foe.by === pid ? a.flags[t] : foe.state === "carried" ? a.flags[1 - t] : foe.pos, 0.3)
    } else if (id === "team_pvp") {
      const foes = act.filter((q) => c.teamOf(q) !== t)
      if (foes.length) go(pid, s.players[foes[0]].pos, 0.3)
    } else if (id === "koth_4team") {
      go(pid, [a.center[0] + (R() - 0.5) * 6, 0, a.center[2] + (R() - 0.5) * 6], 0.3)
    } else if (id === "core_defense_4team") {
      const goal = [0, 1, 2, 3].filter((i) => i !== t && c.data.hp[i] > 0)
      const i = goal.length ? goal[(t + act.indexOf(pid)) % goal.length] : -1
      if (i < 0) { const f = act.filter((q) => c.teamOf(q) !== t); if (f.length) go(pid, s.players[f[0]].pos, 0.3) } else {
        go(pid, a.cores[i], 0.3)
        if (near(pid, a.cores[i], 3)) { s.click(pid, s.ev("floor3")(a.cores[i])); s.players[pid].pos[0] += 1.5 * Math.sign(a.center[0] - a.cores[i][0]) }
      }
    }
  }
  if (id !== "tug_of_war") fight()
}

function bots(skill) {
  const R = Math.random
  return (s) => {
    if (s.ev("M.phase") !== "PLAY") return
    const M = s.ev("M")
    const c = M.ctx
    if (!c || !c.started) return
    const alive = M.alive.filter((p) => s.players[p])
    const a = c.arena
    const id = c.game.id
    const two = () => { const i = Math.floor(R() * alive.length); return [alive[i], alive[(i + 1 + Math.floor(R() * (alive.length - 1))) % alive.length]] }
    if (id === "color_dash" && c.data.step === "drop" && c.data.layout) {
      const x0 = Math.floor(a.center[0]) - 14
      const z0 = Math.floor(a.center[2]) - 14
      alive.forEach((pid) => {
        const p = s.players[pid]
        if (p.wave === c.data.wave) return
        p.wave = c.data.wave
        if (R() > skill) return
        const safe = []
        c.data.layout.forEach((v, i) => { if (v === c.data.safe) safe.push(i) })
        const i = safe[Math.floor(R() * safe.length)]
        p.pos = [x0 + Math.floor(i / 7) * 4 + 2.5, a.center[1], z0 + (i % 7) * 4 + 2.5]
      })
    } else if (id === "knockout") {
      alive.forEach((pid) => {
        const p = s.players[pid]
        if (R() < 0.03 && p.pos[1] === a.center[1]) {
          const r = R() * Math.max(2, c.data.radius + 1)
          const t = R() * 6.28
          p.pos = [a.center[0] + r * Math.cos(t), a.center[1], a.center[2] + r * Math.sin(t)]
        }
      })
      if (R() < 0.05) s.hit(...two(), 5)
    } else if (id === "bomb_tag") {
      if (R() < 0.1) s.hit(...two(), 5)
    } else if (id === "red_light_green_light") {
      for (const pid of alive) {
        const p = s.players[pid]
        if (c.data.goal.includes(pid)) continue
        if (c.data.light !== "red" || R() < 0.004 * (1 - skill)) p.pos[0] += 0.25
      }
    } else if (id === "stealth_ox" && c.data.step === "answer") {
      const q = c.data.quiz[c.data.n - 1]
      for (const pid of alive) {
        const p = s.players[pid]
        if (p.quiz === q) continue
        p.quiz = q
        const right = R() < 0.4 + skill * 0.6 ? q.ans : !q.ans
        p.pos = [a.center[0] + (right ? -7 : 7) + (R() - 0.5) * 6, a.center[1], a.center[2] + (R() - 0.5) * 12]
      }
    } else if (id === "tnt_run") {
      for (const pid of alive) {
        const p = s.players[pid]
        if (R() > skill) continue
        const t = R() * 6.28
        const next = [p.pos[0] + Math.cos(t) * 0.8, p.pos[1], p.pos[2] + Math.sin(t) * 0.8]
        if (Math.max(Math.abs(next[0] - a.center[0]), Math.abs(next[2] - a.center[2])) < a.half) p.pos = next
      }
    } else if (id === "laser_dodge") {
      // 上手いボットは当たる直前に跳ぶ (体を上へ逃がす)
      for (const pid of alive) {
        const p = s.players[pid]
        const near = c.data.lasers.some((l) => l.moving && s.ev("laserRects")(a, l).some((r) => s.ev("touchesRect")(p.pos, [r[0].map((v, i) => v - (i === 1 ? 0 : 1)), r[1].map((v, i) => v + (i === 1 ? 0 : 1))])))
        if (near && R() < skill) p.pos[1] = a.center[1] + 3.2
      }
    } else if (id === "pvp_survival" || id === "final_pvp") {
      if (alive.length > 1 && R() < 0.2) s.hit(...two(), 20)
    } else if (c.teams) {
      teamBots(s, c, id, R, skill)
    } else if (id === "parkour_race" || id === "final_parkour") {
      alive.forEach((pid) => {
        if (R() > 0.012 * skill || c.data.goal.includes(pid)) return
        const n = c.data.cp[pid]
        s.players[pid].pos = R() < 0.25 ? [a.start[0] + 4, a.fallY - 1, a.start[2]] : (a.checkpoints[n] || a.goal).map((v, i) => v + (i === 2 ? c.data.lane[pid] : 0))
      })
    } else if (id === "auto_maze") {
      const m = s.ev("mazePoints(CFG.arenas.maze)")
      const D = s.ev("MAZE.dist")
      alive.forEach((pid) => {
        if (R() > 0.15 * skill || c.data.goal.includes(pid)) return
        const p = s.players[pid]
        const x = Math.floor(p.pos[0]) - m.corner[0]
        const z = Math.floor(p.pos[2]) - m.corner[2]
        const next = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([i, j]) => D[x + i] && D[x + i][z + j] < D[x][z])[0]
        if (next) p.pos = [p.pos[0] + next[0], p.pos[1], p.pos[2] + next[1]]
        assert.strictEqual(s.block(...p.pos), "Air", "迷路の壁にめり込んだ")
      })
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
const LOBBY_ONLY = builtWorld()      // ロビーと観戦エリアだけ
const BASE = builtWorld()            // ゲームの部屋も建てた状態
BASE.say("owner", "!buildrooms")
BASE.until(() => BASE.chat.some((c) => c[1] === "[BUILD] ゲームの部屋の建築が完了しました！"), 60, "部屋の建築")
BASE.step(40)
// ノックアウトの床と迷路は、試合で一度使うと「ノックアウトの床だけ」が残る
BASE.ev('GAMES_TYPE_A.find((g) => g.id === "knockout").prepare(CFG.arenas.knockout)')
BASE.step(40)
assert.deepStrictEqual([...BASE.errors()], [])
const gameOf = (id) => `[].concat(GAMES_TYPE_A, GAMES_TYPE_B, GAMES_TEAM_2, GAMES_TEAM_4, GAMES_FINAL).find((g) => g.id === "${id}")`
// 指定したゲームで START! まで進める
function startGame(s, id, n) {
  fill(s, n)
  s.until(() => s.ev("M.phase") === "INTER", 60)
  s.ev(`M.forced = "${id}"; chooseNext()`)
  assert.strictEqual(s.ev("M.next.game.id"), id)
  s.until(() => s.ev("M.phase") === "PLAY", 40)
  return s.ev("M.ctx")
}
const fresh = (o = {}) => new Sim({ world: new Map(BASE.world), ...o })
const noRooms = (o = {}) => new Sim({ world: new Map(LOBBY_ONLY.world), ...o })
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
  assert.strictEqual(s.world.size, LOBBY_ONLY.world.size)
  for (const [k, v] of LOBBY_ONLY.world) assert.strictEqual(s.world.get(k), v, k)
  assert.deepStrictEqual([...s.errors()], [])
})

test("座標: すべての出現地点に足場があり、体が埋まらない", () => {
  const s = BASE
  const C = s.ev("CFG")
  const spots = { lobby: C.lobbyPos, deck: C.spectatorLobbyPos, start: C.specParkourStart, goal: C.specParkourGoal,
    shop: C.npc.shop, mission: C.npc.mission, bet: C.npc.bet, ...C.pads }
  C.specPvpSpawns.forEach((p, i) => { spots["pvp" + i] = p })
  s.ev("CHECKPOINTS").forEach((p, i) => { spots["cp" + i] = p })
  for (const k in C.arenas) for (const [i, p] of [...s.ev("roomSpots")(k)].entries()) spots[k + i] = p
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

const gapOf = (a, b) => Math.hypot(Math.max(0, Math.abs(a[0] - b[0]) - a[3] - b[3] - 1), Math.max(0, Math.abs(a[2] - b[2]) - a[3] - b[3] - 1))
function checkJumps(steps) {
  for (let i = 1; i < steps.length; i++) {
    const [a, b] = [steps[i - 1], steps[i]]
    const gap = gapOf(a, b)
    assert.ok(gap >= 2 && gap <= 3, "ステップ " + i + " の間隔 " + gap)
    assert.ok(b[1] - a[1] <= 1, "ステップ " + i + " の段差")
    if (b[1] - a[1] === 1) assert.ok(gap <= 2, "上り段差は間隔 2 まで (" + i + ")")
  }
}

test("タワーアスレ: 上へ登るだけの足場、跳べる間隔、頭上の空き、CP 3 か所", () => {
  const C = BASE.ev("CFG")
  const s = C.specParkourStart
  const goal = C.specParkourGoal.map((v, i) => v - s[i])
  const steps = [[0, 0, 0, 2], ...C.specParkourSteps, [...goal, 2]]
  checkJumps(steps)
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i][1] >= steps[i - 1][1], "下りがある " + i)
  assert.strictEqual(goal[1], 25)
  // 中心の柱のまわりを一方向に 2 周以上する
  const c = [C.specParkourPillar[0] - s[0], C.specParkourPillar[2] - s[2]]
  let turn = 0
  for (let i = 1; i < steps.length; i++) {
    const ang = (p) => Math.atan2(p[2] - c[1], p[0] - c[0])
    const d = ((ang(steps[i]) - ang(steps[i - 1]) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI
    assert.ok(d > 0, "逆回り " + i)
    turn += d
  }
  assert.ok(turn > 4 * Math.PI)
  // 各足場の上 5 マスに何もない (ジャンプで頭をぶつけない)
  for (const [i, p] of steps.entries()) {
    for (let dx = -p[3]; dx <= p[3]; dx++) for (let dz = -p[3]; dz <= p[3]; dz++) for (let y = 0; y < 5; y++) {
      assert.strictEqual(BASE.block(s[0] + p[0] + dx, s[1] + p[1] + y, s[2] + p[2] + dz), "Air", "ステップ " + i + " の頭上")
    }
  }
  assert.strictEqual(BASE.ev("CHECKPOINTS.length"), 3)
  for (const p of BASE.ev("CHECKPOINTS")) {
    assert.strictEqual(BASE.block(p[0], p[1] - 1, p[2]), "Light Blue Neon")
    assert.strictEqual(BASE.block(p[0] + 1, p[1] - 1, p[2]), "Lime Concrete")
  }
})

test("タワーアスレ: 改修前のアスレの足場は !buildlobby で消える", () => {
  const s = noRooms()
  s.join("owner", { dbId: "db_owner" })
  const old = [[0, 1, 6, 1], [0, 1, 12, 1], [0, 2, 16, 0], [4, 3, 16, 1], [10, 3, 16, 1], [15, 4, 16, 1], [19, 3, 16, 0], [19, 4, 12, 1],
    [19, 4, 6, 1], [19, 5, 2, 0], [15, 6, 2, 1], [10, 7, 2, 1], [10, 8, 6, 0], [0, 0, 0, 2], [10, 9, 11, 2], [-4, 0, 0, 1]]
  for (const [x, y, z, h] of old) for (let i = -h; i <= h; i++) for (let j = -h; j <= h; j++) s.world.set(s.key(14 + x + i, 125 + y, 78 + z + j), "Red Concrete")
  s.say("owner", "!buildlobby")
  s.until(() => s.chat.some((c) => /建築が完了/.test(c[1])), 60)
  assert.strictEqual(s.world.size, LOBBY_ONLY.world.size)
  for (const [k, v] of LOBBY_ONLY.world) assert.strictEqual(s.world.get(k), v, k)
})

test("仮のレース部屋: 全区間が跳べる間隔", () => {
  const C = BASE.ev("CFG").arenas.parkourRace
  const rel = (p) => [p[0] - C.start[0], p[1] - C.start[1], p[2] - C.start[2], 2]
  const all = [[0, 0, 0, 2], ...BASE.ev("RACE_STEPS"), ...C.checkpoints.map(rel), rel(C.goal)].sort((a, b) => a[0] - b[0])
  checkJumps(all)
})

test("アリーナとロビーが閉じている (外へ歩いて出られない)", () => {
  const s = BASE
  const C = s.ev("CFG")
  // 高さ 2 マスの体が、ジャンプ 1 段を含めて到達できる範囲を幅優先で調べる
  const flood = (start, lim, ups = [1, 2]) => {
    const q = [start.map(Math.floor)]
    const seen = new Set([q[0].join()])
    while (q.length) {
      const [x, y, z] = q.pop()
      if (lim(x, y, z)) return [x, y, z]
      const next = [[x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]]
      if (s.block(x, y - 1, z) !== "Air") for (const up of ups) next.push([x, y + up, z])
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
  const A = C.arenas
  for (const k of ["bomb", "pvp", "laser"]) {
    assert.strictEqual(flood(A[k].spawns ? A[k].spawns[0] : A[k].center, out(A[k].center, A[k].half), [1]), null, k + " に穴")
    for (const p of (A[k].spawns || []).slice(1)) {
      const t = p.map(Math.floor)
      assert.ok(flood(A[k].spawns[0], (x, y, z) => x === t[0] && y === t[1] && z === t[2], [1]), k + " の出現地点どうしがつながっていない")
    }
  }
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
            if (last.category === "A") assert.strictEqual(last.targetSurvivors, M.round === want ? 2 : Math.max(2, Math.floor(M.alive.length / 2)))
            if (M.round === want) assert.strictEqual(last.category, "A")
          }
        }
        if (M.phase === "PLAY") assert.ok(M.alive.length >= (last.isFinal ? 1 : 2), "生存者が下限を割った")
        return M.phase === "WIN"
      }, 900, "優勝まで")
      assert.ok(/^final_(pvp|parkour)$/.test(seq[seq.length - 1]))
      assert.ok(!s.chat.some((c) => /延長戦|救済|人数調整/.test(c[1])), "通常の試合で保険が動いた")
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
    s.ev('M.forced = "color_dash"; chooseNext()')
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
  s.until(() => s.ev("M.phase") === "starting", 60)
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
    assert.strictEqual(s.buy(s.ev("M.alive[0]"), "bet", "bet50", s.shop.bet.bet50.userInput.dropdownOptions[0]), false, "生存者は賭けられない")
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
  assert.ok(/p1/.test(s2.ents[s2.ev("ENT").s_rank_c1].set.nameTagInfo.content[0].str))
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
  assert.strictEqual(Object.keys(s.ents).length, 23)
  const bet = npc.find((e) => /ベット/.test(s.ents[e].name))
  s.ctx.onPlayerAltAction("p1", undefined, undefined, undefined, "Air", bet)
  assert.strictEqual(s.players.p1.shopOpen, "bet")
  delete s.ents[bet]
  s.step(40)
  assert.strictEqual(Object.values(s.ents).filter((e) => e.type === "Person").length, 3, "消えたら復活")
})

const TEAM = (n) => ({
  id: "team" + n, name: "テスト" + n + "チーム戦", category: "TEAM" + n, arena: "knockout",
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
    s.ev("discardNext(); M.next = { game: TEAM, category: 'TEAM" + n + "', isFinal: false, target: 0, step: M.step.kind, names: ['x'] }")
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
  s.ev("discardNext(); M.next = { game: TEAM, category: 'TEAM2', isFinal: false, target: 0, step: M.step.kind, names: ['x'] }")
  s.until(() => s.ev("M.phase") === "PLAY", 30)
  assert.deepStrictEqual([...s.ev("M.ctx.teams")].map((t) => t.length).sort(), [2, 3])
  const c = s.ev("candidates().map(c => c.category)")
  assert.ok(!c.includes("TEAM4"))
})

test("壊れたゲームが混ざっても進行が止まらない", () => {
  for (let i = 0; i < 12; i++) {
    const s = fresh({ bots: bots(0.7) })
    s.ctx.BAD1 = { id: "bad1", name: "壊れ1", category: "A", init() { throw new Error("x") }, tick() {}, onEliminate() {}, cleanup() {} }
    s.ctx.BAD2 = { id: "bad2", name: "壊れ2", category: "B", arena: "knockout", init() {}, tick() { throw new Error("y") }, onEliminate() { throw new Error("z") }, cleanup() { throw new Error("w") } }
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

// ---- 開始前演出 ----
test("開始前演出: 全 17 ゲームで 5 秒間、ゲーム名とルール -> 3 -> 2 -> 1 -> START!、その間は移動と攻撃ができない", () => {
  for (const id of ["bomb_tag", "parkour_race", "knockout", "auto_maze", "pvp_survival", "red_light_green_light", "color_dash", "stealth_ox", "tnt_run", "laser_dodge", "tug_of_war", "capture_the_flag", "team_pvp", "core_defense_4team", "koth_4team", "final_pvp", "final_parkour"]) {
    const s = fresh()
    fill(s, /^final/.test(id) ? 4 : /4team/.test(id) ? 8 : 6)
    s.until(() => s.ev("M.phase") === "INTER", 60)
    if (/^final/.test(id)) { s.ev("M").forced = id; s.leave("p4"); s.leave("p3"); s.step(1) } else s.ev(`M.forced = "${id}"; chooseNext()`)
    s.until(() => s.ev("M.phase") === "starting", 40)
    const c = s.ev("M.ctx")
    assert.strictEqual(c.game.id, id)
    const t0 = s.t
    const seen = {}
    const start = {}
    for (const p in s.players) start[p] = s.players[p].pos.slice()
    while (s.ev("M.phase") === "starting") {
      const sec = Math.floor((s.t - t0) / 1000)
      if (s.t > t0) (seen[sec] = seen[sec] || new Set()).add(s.mid("p1").join(" | "))
      assert.strictEqual(s.players.p1.opt.speedMultiplier, 0)
      assert.strictEqual(s.players.p1.opt.jumpAmount, 0)
      assert.strictEqual(s.hit("p1", "p2", 10), false)
      assert.strictEqual(s.players.p2.hp, 100)
      if (sec === 1) s.players.p1.pos = [start.p1[0] + 2, start.p1[1], start.p1[2]]
      s.step()
    }
    assert.strictEqual(s.t - t0, 5000)
    for (const p in start) assert.ok(Math.hypot(s.players[p].pos[0] - start[p][0], s.players[p].pos[2] - start[p][2]) < 0.9, id + " で開始位置から動けた")
    const own = c.teams ? "\nあなたは " + "赤青黄緑"[c.teamOf("p1")] + "チーム" : ""
    const title = "【" + c.game.name + "】 | " + c.ruleText + own
    assert.ok(c.ruleText.length > 5)
    if (c.category === "A") assert.ok(c.ruleText.includes(c.targetSurvivors + "人"), c.ruleText)
    assert.deepStrictEqual([...seen[0]], [title])
    assert.deepStrictEqual([...seen[1]], [title])
    // 表示は 1 秒ごとに切り替わる (境目の 1 tick だけ前の表示が見える)
    assert.deepStrictEqual([[...seen[2]].pop(), [...seen[3]].pop(), [...seen[4]].pop()], ["3 | ", "2 | ", "1 | "])
    assert.strictEqual(s.mid("p1")[0], "START!")
    assert.strictEqual(s.fly.filter((f) => f[0] === "p1").length, 1)
    assert.strictEqual(s.players.p1.opt.speedMultiplier, 1)
    assert.strictEqual(s.players.p1.opt.jumpAmount, 8)
    s.step(10)
    if (id !== "color_dash") assert.strictEqual(s.mid("p1")[0], "START!", id + " で START! がすぐ消えた")
    assert.deepStrictEqual([...s.errors()], [])
  }
})

test("開始前演出の途中で退出しても進み、終了後はロビーで動ける", () => {
  const s = fresh()
  fill(s, 4)
  s.until(() => s.ev("M.phase") === "starting", 60)
  s.step(20)
  s.leave("p1"); s.leave("p2")
  s.until(() => s.ev("M.phase") === "starting" && s.ev("M.ctx.isFinal"), 40)
  s.step(20)
  s.leave("p3")
  s.step(2)
  assert.strictEqual(s.ev("M.phase"), "WIN")
  assert.strictEqual(s.players.p4.opt.speedMultiplier, 1)
  s.until(() => s.ev("M.phase") === "LOBBY", 20)
  assert.strictEqual(s.players.p4.opt.jumpAmount, 8)
  assert.deepStrictEqual([...s.errors()], [])
})

// ---- タワーアスレ ----
test("タワーアスレ: チェックポイントの表示、落下復帰、ゴールの報酬と通知、クールダウン", () => {
  const s = fresh()
  startGame(s, "auto_maze", 4)
  s.join("a")
  s.step(2)
  s.buy("a", "join", "deck")
  const C = s.ev("CFG")
  const cps = s.ev("CHECKPOINTS")
  const go = (pos) => { s.step(12); s.players.a.pos = pos.slice(); s.step(4) }
  const near = (p) => assert.deepStrictEqual(s.players.a.pos, [...p])
  go(C.pads.deckToParkour)
  near(C.specParkourStart)
  for (let i = 0; i < 3; i++) {
    go(cps[i])
    assert.strictEqual(s.mid("a")[0], `チェックポイント到達！ (${i + 1}/3)`)
    s.step(60)
    assert.strictEqual(s.mid("a")[0], "", "踏み続けても表示は 1 回だけ")
    go([cps[i][0] + 9, cps[i][1] - 4, cps[i][2]])       // 5 マスまでは戻さない (落下中)
    s.step(20)
    near(cps[i])
  }
  go(cps[0])                                            // 下の CP を踏んでも戻らない
  assert.strictEqual(s.ev("P.a.cp"), 3)
  const c0 = s.ev("P.a.save.c")
  s.chat.length = 0
  go(C.specParkourGoal)
  assert.strictEqual(s.ev("P.a.save.c"), c0 + 25)
  assert.ok(s.chat.some((c) => c[0] === "a" && /^\+25 Coins/.test(c[1])))
  near(C.specParkourStart)
  assert.strictEqual(s.ev("P.a.cp"), 0)
  go(C.specParkourGoal)
  assert.strictEqual(s.ev("P.a.save.c"), c0 + 25, "クールダウン")
  go(cps[1])
  s.ctx.onPlayerPressedButton("a", "dg_deck")
  assert.strictEqual(s.ev("P.a.zone"), "deck")
  go(C.pads.deckToParkour)
  near(C.specParkourStart)
  assert.deepStrictEqual([...s.errors()], [])
})

// ---- 爆弾ゲーム ----
test("爆弾ゲーム: 付与、押し付け、1 秒のやり返し禁止、15 秒で爆発、目標人数で終了", () => {
  const s = fresh()
  const c = startGame(s, "bomb_tag", 6)
  assert.strictEqual(c.targetSurvivors, 3)
  s.step(21)
  const b = () => s.ev("M.ctx.data.bombs[0]")
  assert.strictEqual(s.ev("M.ctx.data.bombs.length"), 1)
  const red = (p) => [46, 47, 48, 49, 50].filter((i) => /^Red Wood/.test(s.players[p].inv[i] || "")).length
  const h = b().pid
  const t0 = s.t
  const others = Object.keys(s.players).filter((p) => p !== h)
  assert.strictEqual(red(h), 5)
  assert.strictEqual(s.mid(h)[0], "あなたが爆弾持ち！")
  assert.strictEqual(s.hit(others[0], others[1], 20), false)
  assert.strictEqual(b().pid, h, "爆弾を持たない人が殴っても移らない")
  s.hit(h, others[0], 20)
  assert.strictEqual(b().pid, others[0])
  assert.deepStrictEqual([red(h), red(others[0]), s.players[others[0]].hp], [0, 5, 100])
  s.step(10)
  s.hit(others[0], h, 20)
  assert.strictEqual(b().pid, others[0], "0.5 秒後のやり返しは不可")
  s.hit(others[0], others[1], 20)
  assert.strictEqual(b().pid, others[1], "別の人へは渡せる")
  s.hit(others[1], h, 20)
  s.step(21)
  s.hit(h, others[1], 20)
  assert.strictEqual(b().pid, others[1], "1 秒後はやり返せる")
  const last = others[1]
  s.until(() => s.ev("M.alive.length") === 5, 20)
  assert.ok(Math.abs(s.t - t0 - 15000) <= 100, "爆発まで " + (s.t - t0))
  assert.strictEqual(s.ev("P")[last].mode, "spectator")
  assert.strictEqual(s.ev("P")[last].zone, "deck")
  s.step(2)
  assert.strictEqual(s.ev("M.ctx.data.bombs.length"), 1, "次の人へ付与")
  // 爆弾持ちが退出しても続く
  s.leave(b().pid)
  s.step(2)
  assert.strictEqual(s.ev("M.alive.length"), 4)
  assert.strictEqual(s.ev("M.ctx.data.bombs.length"), 1)
  s.until(() => s.ev("M.phase") === "INTER", 20)
  assert.strictEqual(s.ev("M.alive.length"), 3)
  assert.deepStrictEqual([...s.errors()], [])
  for (const [n, want] of [[7, 1], [8, 2], [12, 2]]) {
    const q = fresh()
    startGame(q, "bomb_tag", n)
    q.step(21)
    assert.strictEqual(q.ev("M.ctx.data.bombs.length"), want, n + " 人の爆弾数")
  }
})

// ---- レース ----
test("横型アスレチックレース: CP 復帰、PvP OFF、先着 target 人で終了", () => {
  const s = fresh()
  const c = startGame(s, "parkour_race", 8)
  assert.strictEqual(c.targetSurvivors, 4)
  const a = s.ev("CFG").arenas.parkourRace
  const go = (p, pos) => { s.players[p].pos = pos.slice(); s.step(1) }
  assert.strictEqual(s.hit("p1", "p2", 20), false)
  go("p1", a.checkpoints[0])
  assert.strictEqual(s.mid("p1")[0], "チェックポイント 1/3")
  go("p1", [a.start[0] + 30, a.fallY - 0.5, a.start[2]])
  assert.deepStrictEqual(s.players.p1.pos, [...a.checkpoints[0]])
  go("p2", [a.start[0] + 5, a.fallY - 0.5, a.start[2]])
  assert.ok(Math.abs(s.players.p2.pos[0] - a.start[0]) <= 1.5 && s.players.p2.pos[1] === a.start[1])
  const c0 = s.ev("P.p1.save.c")
  for (const p of ["p1", "p2", "p3"]) go(p, a.goal)
  assert.strictEqual(s.ev("P.p1.save.c"), c0 + 80)
  s.step(20)
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  s.players.p5.pos = a.goal.slice()                      // 同じ tick に 2 人が入っても枠は 1 つ
  s.players.p6.pos = a.goal.slice()
  s.step(1)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  const alive = [...s.ev("M.alive")].sort()
  assert.strictEqual(alive.length, 4)
  assert.deepStrictEqual(alive.filter((p) => !["p5", "p6"].includes(p)), ["p1", "p2", "p3"])
  assert.deepStrictEqual([...s.errors()], [])
})

test("横型アスレチックレース: 120 秒で時間切れなら ゴール -> CP 数 -> ゴールまでの距離 の順", () => {
  const s = fresh()
  startGame(s, "parkour_race", 8)
  const t0 = s.t
  const a = s.ev("CFG").arenas.parkourRace
  const go = (p, pos) => { s.players[p].pos = pos.slice(); s.step(1) }
  go("p8", a.goal)
  go("p7", a.checkpoints[1])
  go("p6", a.checkpoints[0])
  go("p6", [a.checkpoints[0][0] + 16, a.start[1] + 2, a.start[2]].map((v, i) => (i === 0 ? a.start[0] + 39 : i === 1 ? a.start[1] + 1 : v)))
  go("p5", a.checkpoints[0])
  go("p4", [a.start[0] + 16, a.start[1] + 1, a.start[2]])
  s.until(() => s.ev("M.phase") === "INTER", 130)
  assert.ok(Math.abs(s.t - t0 - 120000) <= 100, "制限時間 " + (s.t - t0))
  assert.deepStrictEqual([...s.ev("M.alive")].sort(), ["p5", "p6", "p7", "p8"])
  const out = s.ev("M.out").map((o) => o.pid)
  assert.strictEqual([...out].pop(), "p4", "惜しい人ほど後に脱落する")
})

// ---- ノックアウト ----
test("ノックアウト: 棒の配布、15 秒ごとの縮小と通知、落下で脱落、床の復元", () => {
  const s = fresh()
  const c = startGame(s, "knockout", 8)
  const t0 = s.t
  const a = s.ev("CFG").arenas.knockout
  const floor = () => [...s.world.keys()].filter((k) => { const [x, y, z] = k.split(",").map(Number); return y === a.center[1] - 1 && Math.hypot(x + 0.5 - a.center[0], z + 0.5 - a.center[2]) <= 13.4 }).length
  const full = floor()
  assert.ok(full > 500)
  assert.strictEqual(s.players.p1.inv[0], "Stick")
  s.players.p2.pos = [s.players.p1.pos[0] + 1, s.players.p1.pos[1], s.players.p1.pos[2]]
  const x0 = s.players.p2.pos[0]
  s.hit("p1", "p2", 5)
  assert.strictEqual(s.players.p2.hp, 100)
  assert.ok(s.players.p2.pos[0] > x0 + 0.5, "突き飛ばされる")
  for (const p in s.players) s.players[p].pos = a.center.slice()
  for (let i = 1; i <= 3; i++) {
    s.until(() => s.mid("p1")[0] === "足場が縮小した！", 20)
    assert.ok(Math.abs(s.t - t0 - i * 15000) <= 50, i + " 回目 " + (s.t - t0))
    assert.strictEqual(s.ev("M.ctx.data.radius"), 13 - 2 * i)
    assert.strictEqual(s.block(a.center[0] + 13 - 2 * i + 1, a.center[1] - 1, a.center[2]), "Air")
    assert.notStrictEqual(s.block(a.center[0] + 13 - 2 * i, a.center[1] - 1, a.center[2]), "Air")
    s.step(40)
  }
  for (const p of ["p1", "p2", "p3"]) { s.players[p].pos = [a.center[0], a.fallY - 0.1, a.center[2]]; s.step(1) }
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  s.players.p4.pos = [a.center[0], a.fallY - 0.1, a.center[2]]
  s.step(1)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual([...s.ev("M.alive")].sort(), ["p5", "p6", "p7", "p8"])
  s.step(20)
  assert.strictEqual(floor(), full)
  assert.strictEqual(c.over, true)
  // 誰も落とされなくても、床が全部消えて必ず決着する
  const q = fresh()
  startGame(q, "knockout", 5)
  q.until(() => q.ev("M.phase") === "INTER", 125)
  assert.strictEqual(q.ev("M.alive.length"), 2)
  assert.deepStrictEqual([...s.errors(), ...q.errors()], [])
})

// ---- 迷路 ----
test("自動生成迷路: 500 回すべて解けて、毎回違う形になる", () => {
  const s = fresh()
  const shapes = new Set()
  for (let i = 0; i < 500; i++) {
    const n = 21
    const open = s.ev("digMaze(21)")
    const dist = s.ev("mazeDistances")(open, n - 3, n - 3)
    assert.ok(dist[2][2] > 20 && dist[2][2] < 9999, "スタートから解けない")
    for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) {
      if (x === 0 || z === 0 || x === n - 1 || z === n - 1) assert.ok(!open[x][z], "外周に穴")
      else if (open[x][z]) assert.ok(dist[x][z] < 9999, "行けない通路")
    }
    shapes.add(open.map((c) => [...c].map(Number).join("")).join())
  }
  assert.ok(shapes.size > 495)
})

test("自動生成迷路: 壁の生成と撤去、PvP OFF、先着で終了、90 秒で時間切れ", () => {
  const s = fresh()
  startGame(s, "auto_maze", 8)
  const m = s.ev("mazePoints(CFG.arenas.maze)")
  const walls = () => { let n = 0; for (let x = 0; x < 21; x++) for (let z = 0; z < 21; z++) for (let y = 0; y < 3; y++) if (s.block(m.corner[0] + x, m.corner[1] + y, m.corner[2] + z) !== "Air") n++; return n }
  const open = s.ev("MAZE.open")
  for (let x = 0; x < 21; x++) for (let z = 0; z < 21; z++) for (let y = 0; y < 3; y++) {
    assert.strictEqual(s.block(m.corner[0] + x, m.corner[1] + y, m.corner[2] + z) === "Air", open[x][z], "壁のずれ")
  }
  for (const p in s.players) assert.strictEqual(s.block(...s.players[p].pos), "Air")
  assert.strictEqual(s.hit("p1", "p2", 20), false)
  assert.strictEqual(s.ctx.onPlayerAttemptChangeBlock("p1", 0, 0, 0, "Air", "Stone"), "preventChange")
  for (const p of ["p3", "p5", "p7", "p8"]) { assert.strictEqual(s.ev("M.phase"), "PLAY"); s.players[p].pos = m.goal.slice(); s.step(1) }
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual([...s.ev("M.alive")].sort(), ["p3", "p5", "p7", "p8"])
  s.ev('M.forced = "bomb_tag"; chooseNext()')
  s.step(20)
  assert.strictEqual(walls(), 0, "壁が残っている")

  const q = fresh()
  startGame(q, "auto_maze", 6)
  const t0 = q.t
  const D = q.ev("MAZE.dist")
  const cells = []
  for (let x = 1; x < 20; x++) for (let z = 1; z < 20; z++) if (D[x][z] < 9999 && D[x][z] > 4) cells.push([x, z, D[x][z]])
  cells.sort((x, y) => x[2] - y[2])
  const at = (p, c) => { q.players[p].pos = [m.corner[0] + c[0] + 0.5, m.corner[1], m.corner[2] + c[1] + 0.5] }
  at("p2", cells[0]); at("p4", cells[20]); at("p6", cells[40]); at("p1", cells[80]); at("p3", cells[100]); at("p5", cells[120])
  q.until(() => q.ev("M.phase") === "INTER", 100)
  assert.ok(Math.abs(q.t - t0 - 90000) <= 100)
  assert.deepStrictEqual([...q.ev("M.alive")].sort(), ["p2", "p4", "p6"])
  assert.deepStrictEqual([...s.errors(), ...q.errors()], [])
})

// ---- PvP ----
test("PvPサバイバル: 装備、5 秒の無敵、キル報酬とミッション、目標人数で終了、時間切れは体力順", () => {
  const s = fresh()
  const c = startGame(s, "pvp_survival", 6)
  const t0 = s.t
  assert.deepStrictEqual(Object.values(s.players.p1.inv).sort(), ["Arrow", "Instant Healing Potion", "Iron Boots", "Iron Bow", "Iron Chestplate", "Iron Gauntlets", "Iron Helmet", "Iron Leggings", "Iron Sword"])
  s.step(1)
  assert.deepStrictEqual(s.mid("p1"), ["START!", "5秒後にPvP開始！"])
  while (s.t - t0 < 4950) { assert.strictEqual(s.hit("p1", "p2", 30), false, "散開タイム中 " + (s.t - t0)); s.step() }
  s.step(3)
  assert.strictEqual(s.mid("p1")[0], "PvP開始！")
  const c0 = s.ev("P.p1.save.c")
  for (let i = 0; i < 4; i++) s.hit("p1", "p2", 30)
  assert.strictEqual(s.ev("P.p1.save.c"), c0 + 40)
  assert.strictEqual(s.ev("P.p1.save.m.kill3"), 1)
  s.step(1)
  assert.strictEqual(s.ev("P.p2.zone"), "deck", "リスポーンなしで観戦へ")
  for (let i = 0; i < 4; i++) s.hit("p1", "p3", 30)
  s.step(1)
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  for (let i = 0; i < 4; i++) s.hit("p4", "p1", 30)
  s.step(1)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual([...s.ev("M.alive")].sort(), ["p4", "p5", "p6"])
  assert.strictEqual(c.targetSurvivors, 3)

  const q = fresh()
  startGame(q, "pvp_survival", 6)
  const q0 = q.t
  q.step(110)
  const hp = { p1: 10, p2: 90, p3: 40, p4: 70, p5: 20, p6: 80 }
  for (const p in hp) q.players[p].hp = hp[p]
  q.until(() => q.ev("M.phase") === "INTER", 130)
  assert.ok(Math.abs(q.t - q0 - 120000) <= 100)
  assert.deepStrictEqual([...q.ev("M.alive")].sort(), ["p2", "p4", "p6"])
  assert.deepStrictEqual([...s.errors(), ...q.errors()], [])
})

// ---- 部屋 ----
test("部屋は選ばれたゲームの分だけ、その場で自動生成される", () => {
  const ids = { bomb: "bomb_tag", parkourRace: "parkour_race", maze: "auto_maze", pvp: "pvp_survival", colorDash: "color_dash", redLight: "red_light_green_light", ox: "stealth_ox", tntRun: "tnt_run", laser: "laser_dodge",
    tugOfWar: "tug_of_war", ctf: "capture_the_flag", teamPvp: "team_pvp", coreDefense: "core_defense_4team", koth: "koth_4team" }
  for (const alwaysLoaded of [true, false]) for (const key in ids) {
    const s = noRooms({ alwaysLoaded })
    s.ev("M").forced = ids[key]
    fill(s, /4team/.test(ids[key]) ? 8 : 6)
    s.until(() => s.ev("M.phase") === "PLAY", 90)
    const c = s.ev("M.ctx")
    assert.strictEqual(c.game.id, ids[key])
    assert.strictEqual(s.ev("roomFlag")(key), s.ev("ROOM_DONE"))
    const T = s.ev("ROOM_TEMPLATES")
    const A = s.ev("CFG").arenas
    if (key !== "colorDash") for (const r of T[key](A[key])) for (let x = r.min[0]; x <= r.max[0]; x++) for (let y = r.min[1]; y <= r.max[1]; y++) for (let z = r.min[2]; z <= r.max[2]; z++) {
      if (r.at(x, y, z)) assert.strictEqual(s.block(x, y, z), r.at(x, y, z), key + " の設計図と違う")
    }
    for (const k in T) if (k !== key) assert.strictEqual(s.ev("floorBlock")(s.ev("roomSpots")(k)[0]).replace("Unloaded", "Air"), "Air", k + " まで建っている")
    s.step(20)
    assert.strictEqual(s.ev("M.phase"), "PLAY")
    assert.deepStrictEqual([...s.errors()], [])
  }
})

test("自動生成だけで 1 周でき、作りかけや壊れた部屋は次に直る", () => {
  for (let i = 0; i < 12; i++) {
    const s = noRooms({ alwaysLoaded: i % 2 === 0, bots: bots(0.8) })
    fill(s, 4 + i)
    s.until(() => { const c = s.ev("M.next"); if (s.ev("M.round") === 1) s.ev("M").forced = "final_pvp"; return s.ev("M.step && M.step.kind") === "final" || s.ev("M.phase") === "WIN" }, 1500)
    s.until(() => s.ev("M.phase") === "WIN", 1500)
    s.until(() => s.ev("M.phase") === "LOBBY", 20)
    assert.deepStrictEqual([i, ...new Set(s.chat.map((c) => c[1]).filter((t) => /抽選をやり直します/.test(t)))], [i])
    assert.strictEqual(s.ev("roomFlag('finalPvp')"), s.ev("ROOM_DONE"))
    assert.deepStrictEqual([...s.errors()], [])
  }
  const lobbyDb = { dg_rooms_v1: JSON.stringify({ bomb: "building", pvp: BASE.ev("ROOM_DONE") }) }
  const s = fresh({ lobbyDb })
  const A = s.ev("CFG").arenas
  s.world.delete(s.key(A.bomb.center[0] + 15, 102, A.bomb.center[2]))         // 作りかけの壁
  s.world.delete(s.key(A.pvp.spawns[0][0], 99, A.pvp.spawns[0][2]))            // 壊れた床
  s.ev("generateRoom('bomb'); generateRoom('pvp')")
  s.step(80)
  for (const [k, v] of BASE.world) assert.strictEqual(s.world.get(k), v, k)
})

test("雰囲気: 全ゲームに専用の空の色と BGM があり、部屋にいる間だけ変わる。復活しても曲は途切れない", () => {
  const C = BASE.ev("CFG")
  const all = [...BASE.ev("[].concat(GAMES_TYPE_A, GAMES_TYPE_B, GAMES_TEAM_2, GAMES_TEAM_4, GAMES_FINAL)")]
  assert.deepStrictEqual(all.map((g) => g.arena).sort(), Object.keys(C.moods).sort())
  assert.strictEqual(new Set(all.map((g) => C.moods[g.arena].music)).size, 17, "曲が重複")
  assert.strictEqual(new Set(all.map((g) => C.moods[g.arena].sky)).size, 17, "空の色が重複")
  for (const id of ["auto_maze", "capture_the_flag", "team_pvp"]) {
    const s = fresh()
    fill(s, 6)
    s.until(() => s.ev("M.phase") === "INTER", 60)
    assert.strictEqual(s.players.p1.opt.music, undefined, "ロビーでは何も変えない")
    s.ev(`M.forced = "${id}"; chooseNext()`)
    s.until(() => s.ev("M.phase") === "PLAY", 40)
    const c = s.ev("M.ctx")
    const m = C.moods[c.game.arena]
    const now = (p) => { const o = s.players[p].opt; return [o.music, o.fogColourOverride, o.fogOnSkybox, o.fogBlockDistanceOverride || null, o.skyLightColourOverride || null] }
    for (const p in s.players) assert.deepStrictEqual(now(p), [m.music, m.sky, true, m.fog || null, m.light || null])
    s.step(80)
    if (c.teams) {
      const [a] = c.teams[0]
      const [b] = c.teams[1]
      s.songLog.length = 0
      kill(s, a, b)
      s.step(3)
      if (id === "team_pvp") assert.deepStrictEqual(now(b), [null, null, false, null, null], "観戦デッキでは元の空")
      else { s.step(70); assert.strictEqual(s.songLog.length, 0, "復活で曲が始めからになった"); assert.strictEqual(now(b)[0], m.music) }
    }
    s.until(() => s.ev("M.phase") !== "PLAY", 200)
    s.step(5)
    for (const p in s.players) assert.deepStrictEqual(now(p), [null, null, false, null, null], "元の空と無音に戻る")
    clean(s)
  }
})

test("前の見た目で自動生成された部屋は、次に選ばれた時に建て直される。自作の部屋はそのまま", () => {
  for (const mine of [false, true]) {
    const s = fresh({ lobbyDb: { dg_rooms_v1: JSON.stringify(mine ? {} : { pvp: "done" }) } })
    const a = s.ev("CFG").arenas.pvp
    for (const [k] of [...s.world]) { const [x, y, z] = k.split(",").map(Number); if (Math.abs(x + 0.5 - a.center[0]) <= a.half && Math.abs(z + 0.5 - a.center[2]) <= a.half && y >= 99 && y < 110) s.world.set(k, "Obsidian") }
    startGame(s, "pvp_survival", 6)
    if (mine) assert.strictEqual(s.block(a.center[0], 99, a.center[2]), "Obsidian")
    else {
      for (const [k, v] of BASE.world) if (s.world.get(k) !== v) assert.fail("新しい見た目になっていない " + k)
      assert.strictEqual(s.ev("roomFlag('pvp')"), s.ev("ROOM_DONE"))
    }
    clean(s)
  }
})

test("部屋のテーマ: 床の動くマスや目印を隠さず、溶岩と雲海は落下判定より下にある", () => {
  const s = BASE
  const C = s.ev("CFG").arenas
  for (const k of ["parkourRace", "finalParkour", "tntRun"]) {
    const deep = [...s.ev("ROOM_TEMPLATES")[k](C[k])].filter((r) => r.max[1] < C[k].fallY)
    assert.strictEqual(deep.length, 1, k)
    assert.ok(deep[0].max[1] + 1 < C[k].fallY, k + " の景色に着地できてしまう")
  }
  assert.ok(s.ev("lavaPit")(C.knockout)[0].max[1] + 1 < C.knockout.fallY)
  // ノックアウトの柱には、床の端から届かない
  for (const r of [...s.ev("lavaPit")(C.knockout)].slice(1)) {
    const dx = Math.min(...[r.min[0], r.max[0] + 1].map((x) => Math.abs(x - C.knockout.center[0])))
    const dz = Math.min(...[r.min[2], r.max[2] + 1].map((z) => Math.abs(z - C.knockout.center[2])))
    assert.ok(Math.hypot(dx, dz) - C.knockout.radius >= 5)
  }
  // カラーダッシュの壁は床のすぐ外から垂直で、途中に足場がない
  const b = s.ev("dashBounds")(C.colorDash)
  for (let u = -1; u <= b.size; u++) for (const [x, z] of [[-1, u], [b.size, u], [u, -1], [u, b.size]]) for (let y = 0; y <= 8; y++) assert.notStrictEqual(s.block(b.x0 + x, b.y + y, b.z0 + z), "Air")
})

test("自作の部屋: そろっていれば触らず使い、床が足りなければ抽選から外す", () => {
  const s = noRooms()
  const A = s.ev("CFG").arenas
  for (const p of A.bomb.spawns) for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) s.world.set(s.key(p[0] + x, 99, p[2] + z), "Dirt")
  s.world.set(s.key(A.pvp.spawns[2][0], 99, A.pvp.spawns[2][2]), "Dirt")
  startGame(s, "bomb_tag", 6)
  assert.strictEqual(s.block(A.bomb.center[0], 99, A.bomb.center[2]), "Air", "自作の部屋を上書きした")
  const ids = [...s.ev("gamePool('A', 6).map((c) => c.game.id)")]
  assert.ok(ids.includes("bomb_tag") && !ids.includes("pvp_survival"), ids.join())
})

test("ランキング壁: 1 行ずつ大きな名札で壁の枠内に並び、!rank とボタンでも見られる", () => {
  const s = fresh()
  fill(s, 3)
  s.ev("addCoins('p1', 5000, ''); addCoins('p2', 300, ''); P.p3.save.w = 2; P.p3.dirty = true")
  s.step(300)
  const row = (b, i) => s.ents[s.ev("ENT")["s_rank_" + b + i]]
  const text = (b, i) => row(b, i).set.nameTagInfo && row(b, i).set.nameTagInfo.content[0]
  assert.strictEqual(text("c", 0).str, "所持コインランキング")
  assert.strictEqual(text("c", 1).str, "1位  p1  5100 Coins")
  assert.strictEqual(text("c", 2).str, "2位  p2  400 Coins")
  assert.strictEqual(text("w", 1).str, "1位  p3  2 回")
  assert.strictEqual(text("w", 2), null)
  assert.ok(parseInt(text("c", 1).style.fontSize) >= 80)
  for (const b of ["w", "c"]) for (let i = 0; i <= 5; i++) {
    const [x, y, z] = row(b, i).pos
    assert.strictEqual(s.block(x, y, z), "Air")
    assert.strictEqual(s.block(x, y, -11.5), "Black Concrete", "枠からはみ出している")
  }
  s.chat.length = 0
  assert.strictEqual(s.say("p2", "!rank"), false)
  s.ctx.onPlayerPressedButton("p1", "dg_rank")
  assert.ok(s.chat.some((c) => c[0] === "p2" && /1位  p1/.test(c[1])) && s.chat.some((c) => c[0] === "p1" && /1位  p3/.test(c[1])))
  assert.deepStrictEqual([...s.errors()], [])
})

test("!buildrooms は既にある部屋に触らず、指定した部屋だけ上書きする", () => {
  const s = noRooms()
  s.join("owner", { dbId: "db_owner" })
  const b = s.ev("CFG").arenas.bomb.spawns[3]
  s.world.set(s.key(b[0], b[1] - 1, b[2]), "Dirt")          // 自作の部屋がある想定
  const race = s.ev("CFG").arenas.parkourRace.goal
  s.world.set(s.key(race[0], race[1] - 1, race[2]), "Dirt")
  s.say("owner", "!buildrooms")
  s.until(() => s.chat.some((c) => /部屋の建築が完了/.test(c[1])), 60)
  assert.strictEqual(s.chat.filter((c) => /既にあるため/.test(c[1])).length, 2)
  assert.strictEqual(s.block(b[0] + 1, b[1] - 1, b[2]), "Air")
  assert.strictEqual(s.block(b[0], b[1] - 1, b[2]), "Dirt")
  assert.strictEqual(s.ev("ROOMS.bomb.state"), false)
  assert.strictEqual(s.ev("ROOMS.pvp.state"), true)
  s.chat.length = 0
  s.say("owner", "!buildrooms bomb")
  s.until(() => s.chat.some((c) => /部屋の建築が完了/.test(c[1])), 60)
  assert.strictEqual(s.ev("ROOMS.bomb.state"), true)
  assert.deepStrictEqual([...s.errors()], [])
})

test("!buildrooms は未読み込みチャンクでも全部屋を完成させる", () => {
  const s = noRooms({ alwaysLoaded: false })
  s.join("owner", { dbId: "db_owner" })
  s.players.owner.pos = [900, 60, 900]
  s.say("owner", "!buildrooms")
  s.until(() => s.chat.some((c) => /部屋の建築が完了/.test(c[1])), 200, "部屋の建築")
  const extra = [...BASE.world].filter(([k, v]) => s.world.get(k) !== v)
  const ring = s.ev("ringCells(CFG.arenas.knockout, -1, 13)").length
  const pit = [...s.ev("lavaPit(CFG.arenas.knockout)")].reduce((n, r) => n + [0, 1, 2].reduce((v, i) => v * (r.max[i] - r.min[i] + 1), 1), 0)
  assert.strictEqual(extra.length, ring + pit, "ノックアウトの床と景色 (試合の時に作る) 以外は同じ")
  assert.deepStrictEqual([...s.errors()], [])
})

test("高速生成: ロビーにいる間に全種類の部屋が 1 秒以内で設計図どおりに完成する", () => {
  for (const alwaysLoaded of [true, false]) for (const id of ["bomb_tag", "parkour_race", "auto_maze", "pvp_survival", "red_light_green_light", "color_dash", "stealth_ox", "tnt_run", "laser_dodge", "tug_of_war", "capture_the_flag", "team_pvp", "core_defense_4team", "koth_4team"]) {
    const s = noRooms({ alwaysLoaded })
    s.step(20)
    s.ev("M").forced = id
    fill(s, /4team/.test(id) ? 8 : 6)
    s.until(() => s.ev("M.phase") === "INTER", 60)
    let ticks = 0
    while (s.ev("BUILDER.groups.length") && ticks < 200) { s.step(1); ticks++ }
    assert.ok(ticks <= 20, id + " " + ticks + " tick")
    assert.strictEqual(s.ev("M.phase"), "INTER")
    const key = s.ev("M.next.game.arena")
    s.alwaysLoaded = true
    for (const r of s.ev("ROOM_TEMPLATES")[key](s.ev("CFG").arenas[key])) for (let x = r.min[0]; x <= r.max[0]; x++) for (let y = r.min[1]; y <= r.max[1]; y++) for (let z = r.min[2]; z <= r.max[2]; z++) {
      if (key === "colorDash" && y === r.max[1] && y === r.min[1]) assert.ok(/Concrete/.test(s.block(x, y, z)))      // 床の色は開始時にランダム
      else if (r.at(x, y, z)) assert.strictEqual(s.block(x, y, z), r.at(x, y, z), key)
    }
    s.alwaysLoaded = alwaysLoaded
    const far = () => Object.values(s.players).filter((p) => p.opt.minChunkAddDist && p.opt.minChunkAddDist[0] === 4).length
    assert.ok(far() <= 1, "読み込み距離を広げるのは 1 人だけ")
    s.until(() => s.ev("M.phase") === "PLAY", 40)
    s.step(2)
    assert.strictEqual(far(), 0, "読み込み距離を元に戻す")
    assert.deepStrictEqual([...s.errors()], [])
  }
})

test("高速生成: 区画を分けて長方形にまとめても、触らないマスを含めて元の形と一致する", () => {
  const s = fresh()
  const names = ["Air", "Obsidian", "Dirt", null]
  for (let k = 0; k < 60; k++) {
    const size = [0, 0, 0].map(() => 1 + Math.floor(Math.random() * 20))
    const min = [-20 + k % 9, 90 + k % 7, -9]
    const grid = {}
    const mode = k % 3
    const at = (x, y, z) => (grid[[x, y, z]] === undefined ? (grid[[x, y, z]] = names[Math.floor(Math.random() * (mode === 0 ? 4 : mode === 1 ? 3 : 2))]) : grid[[x, y, z]])
    const out = {}
    const plan = s.ev("makePlan")([{ min, max: min.map((v, i) => v + size[i] - 1), at }])
    for (const t of plan) {
      s.ev("compileTile")(t)
      for (const [a, b, block] of t.ops) for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) out[[x, y, z]] = block
    }
    for (const c in grid) assert.strictEqual(out[c] || null, grid[c], c)
    assert.ok(Object.keys(out).every((c) => c in grid))
  }
})

// ---- タイプ B ----
// 次のゲームの準備 (迷路の壁や床の塗り替え) を取り消してから、片付けの完了を待つ
const settle = (s) => { s.ev("M").forced = "bomb_tag"; s.ev("chooseNext()"); s.step(40) }

test("だるまさんがころんだ: 信号の長さ、0.4 秒の猶予、0.3 マスで脱落、ゴールで突破、60 秒", () => {
  const s = fresh()
  const c = startGame(s, "red_light_green_light", 7)
  const d = c.data
  const x = (p, v) => { s.players[p].pos[0] = v }
  assert.strictEqual(s.hit("p1", "p2", 20), false, "PvP OFF")
  s.until(() => d.light === "green", 3)
  s.step(1)
  assert.strictEqual(s.mid("p1")[0], "動け！（緑）")
  let t0 = s.t
  s.step(5)
  x("p1", 0); x("p2", 34)
  s.step(1)
  assert.deepStrictEqual([...d.goal], ["p2"])
  assert.strictEqual(s.mid("p2")[0], "GOAL")
  s.until(() => d.light === "red", 6)
  assert.ok(s.t - t0 >= 2900 && s.t - t0 <= 5100, "緑 " + (s.t - t0))
  t0 = s.t
  assert.strictEqual(s.mid("p1")[0], "止まれ！（赤）")
  s.step(6)
  x("p1", 2)                                       // 猶予中 (0.3 秒) に動くのは平気
  s.step(4)
  x("p1", 2.25); x("p3", s.players.p3.pos[0] + 0.35); x("p2", 36)
  s.step(1)
  const alive = () => [...s.ev("M.alive")].sort().join()
  assert.strictEqual(alive(), "p1,p2,p4,p5,p6,p7", "0.25 は平気、0.35 は脱落、ゴール済みは対象外")
  assert.strictEqual(s.players.p3.pos[1], 126)
  x("p1", 2.35)                                    // 少しずつ動いても合計で判定する
  s.step(1)
  assert.strictEqual(alive(), "p2,p4,p5,p6,p7")
  s.until(() => d.light === "green", 4)
  assert.ok(s.t - t0 >= 1900 && s.t - t0 <= 3100, "赤 " + (s.t - t0))
  s.step(2)
  x("p4", 33.1); x("p5", 33.1); x("p6", 20)
  s.step(1)
  const names = s.chat.length
  s.until(() => s.ev("M.phase") === "INTER", 70)
  assert.ok(Math.abs(s.t - c.startAt - 60000) <= 100)
  assert.strictEqual(alive(), "p2,p4,p5", "60 秒後はゴールした全員")
  s.step(40)
  const [a, b] = s.ev("signalRect(CFG.arenas.redLight)")
  assert.strictEqual(s.block(...a), "Gray Neon")
  assert.deepStrictEqual([...s.errors()], [])
  // 全員がゴールすれば 60 秒を待たずに終わる。誰もゴールしなければ前の 2 人が残る
  for (const all of [true, false]) {
    const q = fresh()
    const k = startGame(q, "red_light_green_light", 5)
    q.until(() => k.data.light === "green", 3)
    q.step(1)
    for (let i = 1; i <= 5; i++) q.players["p" + i].pos[0] = all ? 35 : i
    q.step(3)
    if (!all) q.until(() => q.ev("M.phase") === "INTER", 70)
    assert.strictEqual(q.ev("M.phase"), "INTER")
    assert.strictEqual([...q.ev("M.alive")].sort().join(), all ? "p1,p2,p3,p4,p5" : "p4,p5")
  }
})

test("だるまさんがころんだの人形: 緑では背を向け、赤でコース側へ振り返り、終わると消える", () => {
  const s = fresh()
  const c = startGame(s, "red_light_green_light", 4)
  const doll = () => Object.values(s.ents).filter((e) => e.type === "Person" && Math.abs(e.pos[0] - c.arena.goal[0] - 5) < 0.1)
  for (const [light, yaw] of [["green", Math.PI / 2], ["red", -Math.PI / 2], ["green", Math.PI / 2]]) {
    s.until(() => c.data.light === light, 8)
    s.step(1)
    assert.strictEqual(doll().length, 1)
    assert.strictEqual(doll()[0].yaw, yaw, light)
  }
  for (const p in s.players) s.players[p].pos = c.arena.goal.slice()
  s.step(3)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.strictEqual(doll().length, 0)
  clean(s)
})

test("カラーダッシュ: 5 ラウンド、猶予 4.0 -> 2.0 秒、指定色以外が消滅、3 秒後に再生成", () => {
  const s = fresh({ bots: bots(1) })
  const c = startGame(s, "color_dash", 6)
  const A = s.ev("CFG").arenas.colorDash
  const col = s.ev("DASH_COLORS")
  const b = s.ev("dashBounds")(A)
  const floor = () => { const n = {}; for (let x = 0; x < b.size; x++) for (let z = 0; z < b.size; z++) { const k = s.block(b.x0 + x, b.y, b.z0 + z); n[k] = (n[k] || 0) + 1 } return n }
  assert.strictEqual(Object.keys(floor()).length, 6, "開始時から 6 色")
  const first = c.data.layout
  for (let w = 0; w < 5; w++) {
    s.until(() => c.data.step === "drop" && c.data.wave === w + 1, 10)
    const t0 = s.t
    if (w === 0) assert.strictEqual(c.data.layout, first, "最初は開始時の床のまま")
    const safe = col[c.data.safe]
    assert.strictEqual(s.mid("p1")[0], safe.name + "に乗れ！")
    assert.strictEqual(floor()[safe.block], c.data.layout.filter((v) => v === c.data.safe).length * 16)
    assert.ok(!floor().Air)
    s.until(() => c.data.step === "next", 10)
    assert.ok(Math.abs(s.t - t0 - [4000, 3500, 3000, 2500, 2000][w]) <= 50, "猶予 " + (s.t - t0))
    assert.deepStrictEqual(Object.keys(floor()).sort(), ["Air", safe.block].sort())
    const t1 = s.t
    s.until(() => c.data.step === "drop" || s.ev("M.phase") === "INTER", 10)
    assert.ok(Math.abs(s.t - t1 - 3000) <= 50)
  }
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.strictEqual(s.ev("M.alive.length"), 6)
  settle(s)
  for (const [k, v] of BASE.world) if (s.world.get(k) !== v) assert.fail("床が戻っていない " + k)
  assert.deepStrictEqual([...s.errors()], [])
})

test("ステルス〇×: 問題は 100 問以上で重複なし、計算の答えが正しく、正解と不正解がほぼ半々", () => {
  const s = fresh()
  const Q = s.ev("OX_QUESTIONS")
  assert.ok(Q.length >= 60 && Q.length <= 70 && Q.length + s.ev("CFG").ox.calcPool >= 100)
  assert.strictEqual(new Set(Q.map((q) => q.q)).size, Q.length)
  assert.ok(Q.every((q) => typeof q.ans === "boolean" && q.q.length <= 34), "長すぎる問題")
  let yes = 0
  for (let i = 0; i < 4000; i++) {
    const { q, ans } = s.ev("calcQuestion()")
    const [, a, op, b, v] = q.match(/^(\d+) ([-+x]) (\d+) = (\d+)$/)
    const real = op === "+" ? +a + +b : op === "-" ? a - b : a * b
    assert.strictEqual(real === +v, ans, q)
    assert.ok(Math.abs(real - v) <= 12, "惜しくない " + q)
    yes += ans
  }
  assert.ok(yes > 1800 && yes < 2200, "正解の割合 " + yes)
  let calc = 0
  for (let i = 0; i < 300; i++) {
    const d = s.ev("drawQuestions(4)")
    assert.strictEqual(new Set(d.map((q) => q.q)).size, 4)
    calc += d.filter((q) => / = \d+$/.test(q.q)).length
  }
  assert.ok(calc > 300 && calc < 580, "計算問題の割合 " + calc)
})

test("ステルス〇×: 回答中は見えず、発表で見える。不正解側と通路が消えて脱落、4 問で終了", () => {
  const s = fresh()
  const c = startGame(s, "stealth_ox", 9)
  const d = c.data
  const A = c.arena
  const ids = Object.keys(s.players)
  s.join("late")
  const go = (pid, o) => { s.players[pid].pos = [A.center[0] + (o ? -8 : 8), 100, A.center[2]] }
  const hidden = (a, b) => s.players[a].see[b] === false
  assert.ok(!hidden("p1", "p2"))
  const allSee = () => ids.every((a) => ids.every((b) => a === b || !hidden(a, b)))
  for (let n = 1; n <= 4; n++) {
    s.until(() => d.n === n && d.step === "answer", 10)
    const t0 = s.t
    const live = [...s.ev("M.alive")]
    for (const a of live) for (const b of live) if (a !== b) assert.ok(hidden(a, b), "見えている " + a + b)
    for (const a of ids) if (!live.includes(a)) for (const b of ids) assert.ok(!hidden(a, b) && !hidden(b, a), "脱落者は見える")
    const q = d.quiz[n - 1]
    assert.strictEqual(s.mid("p1")[0].length > 0, true)
    if (n === 1) assert.strictEqual(s.mid("p1")[0], q.q)
    for (const a of live) go(a, q.ans)
    if (n === 1) { go("p9", !q.ans); s.players.p8.pos = A.center.slice() }      // 不正解 / 通路
    s.until(() => d.step === "ask", 11)
    assert.ok(Math.abs(s.t - t0 - 10000) <= 50, "回答時間")
    assert.ok(allSee(), "発表中は見える")
    const f = s.ev("oxFloors")(A)
    assert.strictEqual(s.block(...f[q.ans ? "x" : "o"][0]), "Air")
    assert.strictEqual(s.block(...f.aisle[0]), "Air")
    assert.notStrictEqual(s.block(...f[q.ans ? "o" : "x"][0]), "Air")
    if (n === 1) assert.strictEqual(s.mid("p1")[0], "正解は " + (q.ans ? "〇" : "×"))
    const t1 = s.t
    s.until(() => d.step === "answer" || s.ev("M.phase") !== "PLAY", 5)
    assert.ok(Math.abs(s.t - t1 - 4000) <= 50, "発表の時間")
    assert.strictEqual(s.ev("M.alive.length"), 7)
  }
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.ok(allSee())
  settle(s)
  for (const [k, v] of BASE.world) if (s.world.get(k) !== v) assert.fail("床が戻っていない " + k)
  assert.deepStrictEqual([...s.errors()], [])
  // 回答中に中止、退出、脱落しても見える状態へ戻る
  const q = fresh()
  startGame(q, "stealth_ox", 6)
  q.join("owner", { dbId: "db_owner" })
  q.step(60)
  assert.strictEqual(q.players.p1.see.p2, false)
  q.leave("p6")
  q.ev("M.ctx.eliminate('p5', 'x')")
  q.step(1)
  assert.ok(q.players.p5.see.p1 && q.players.p1.see.p5)
  q.say("owner", "!stop")
  for (const a of ["p1", "p2", "p3", "p4"]) for (const b of ["p1", "p2", "p3", "p4"]) assert.ok(a === b || q.players[a].see[b])
  assert.strictEqual(q.ev("Object.keys(HIDDEN).length"), 0)
  assert.deepStrictEqual([...q.errors()], [])
})

test("ステルス〇×: 不正解側から走って戻っても脱落、全員不正解なら 2 人残して最終戦", () => {
  const s = fresh()
  const c = startGame(s, "stealth_ox", 6)
  s.until(() => c.data.step === "answer", 5)
  const q = c.data.quiz[0]
  const pos = (o) => [c.arena.center[0] + (o ? -8 : 8), 100, c.arena.center[2]]
  for (const p in s.players) s.players[p].pos = pos(p === "p1" ? !q.ans : q.ans)
  s.until(() => c.data.step === "ask", 11)
  s.players.p1.pos = pos(q.ans)
  s.step(82)
  assert.ok(!s.ev("M.alive").includes("p1"))
  assert.strictEqual(s.ev("M.alive.length"), 5)
  const q2 = c.data.quiz[1]
  for (const p of s.ev("M.alive")) s.players[p].pos = pos(!q2.ans)
  s.until(() => s.ev("M.phase") === "INTER", 20)
  assert.strictEqual(s.ev("M.alive.length"), 2)
  assert.strictEqual(s.ev("M.step.kind"), "final")
})

test("TNTラン: 0.5 秒で消える、直前に赤くなる、3 層を落ちて脱落、50 秒で終了、床の復元", () => {
  const s = fresh()
  const c = startGame(s, "tnt_run", 6)
  const A = c.arena
  assert.strictEqual(s.hit("p1", "p2", 20), false, "PvP OFF")
  for (const y of [111, 105, 99]) for (const x of [-14, 0, 14]) assert.ok(/Concrete/.test(s.block(A.center[0] + x, y, A.center[2] + x)), "3 層の床")
  s.step(18)
  const p = s.players.p1.pos
  const cell = [Math.floor(p[0]), 111, Math.floor(p[2])]
  assert.notStrictEqual(s.block(...cell), "Red Concrete", "最初の 1 秒は消えない")
  s.until(() => s.block(...cell) === "Red Concrete", 1)
  const t0 = s.t
  s.until(() => s.block(...cell) === "Air", 2)
  assert.strictEqual(s.t - t0, 500)
  // p1 以外を動かし続けて生き残らせる
  let k = 0
  s.bots = () => { k++; for (const q of ["p2", "p3", "p4"]) if (s.ev("M.phase") === "PLAY") { const i = +q[1]; const n = Math.floor(k / 5) % 700; s.players[q].pos = [A.center[0] - 13 + (n % 27), 112 - (i - 2) * 6 , A.center[2] - 13 + Math.floor(n / 27)] } }
  s.until(() => !s.ev("M.alive").includes("p1"), 8)
  assert.ok(s.chat.some((m) => /\[脱落\] p1 {2}\(落下\)/.test(m[1])))
  s.until(() => s.ev("M.phase") === "INTER", 60)
  assert.ok(Math.abs(s.t - c.startAt - 50000) <= 100, "50 秒 " + (s.t - c.startAt))
  assert.deepStrictEqual([...s.ev("M.alive")].sort(), ["p2", "p3", "p4"])
  s.bots = () => {}
  settle(s)
  for (const [key, v] of BASE.world) if (s.world.get(key) !== v) assert.fail("床が戻っていない " + key)
  assert.strictEqual([...s.world.keys()].filter((q) => !BASE.world.has(q)).length, 0)
  assert.deepStrictEqual([...s.errors()], [])
})

test("レーザー回避: 25 ダメージ、0.6 秒の無敵、赤い画面、回復なし、HP 0 で脱落、45 秒で全員突破", () => {
  const s = fresh()
  const c = startGame(s, "laser_dodge", 5)
  const d = c.data
  const A = c.arena
  for (const p in s.players) { assert.strictEqual(s.players[p].hp, 100); assert.strictEqual(s.players[p].opt.healthRegenAmount, 0) }
  d.nextAt = 1e9
  // p1 の体をずっと横切り続ける壁を置いて、当たる間隔を測る
  const wall = () => d.lasers.splice(0, 9, { axis: 0, dir: 1, i: 14, speed: 0, moveAt: -14 / 0.0001 * 0, moving: true, drawn: false, shape: [[0, 28, 3]] })
  for (const p in s.players) s.players[p].pos = [A.center[0] + 9, 100, A.center[2]]
  s.players.p1.pos = A.center.slice()
  wall()
  d.lasers[0].speed = 1
  d.lasers[0].moveAt = c.elapsed() - 14000
  s.step(1)
  assert.strictEqual(s.block(...A.center), "Red Neon", "実際のブロックで描く")
  assert.strictEqual(s.players.p1.hp, 75)
  assert.strictEqual(s.players.p2.hp, 100)
  assert.deepStrictEqual([...s.players.p1.opt.cameraTint], [1, 0, 0, 0.45])
  s.step(6)
  assert.strictEqual(s.players.p1.opt.cameraTint, null)
  assert.strictEqual(s.players.p1.hp, 75)
  s.step(5)
  assert.strictEqual(s.players.p1.hp, 75, "無敵時間中")
  s.step(1)
  assert.strictEqual(s.players.p1.hp, 50)
  s.players.p1.hp = 100                           // 何かで回復しても 1 秒以内に戻す
  s.players.p1.pos[2] += 0
  s.players.p1.pos[0] -= 5
  s.step(21)
  assert.strictEqual(s.players.p1.hp, 50)
  d.hp.p1 = 25
  s.players.p1.pos[0] = A.center[0] + d.lasers[0].i - 14
  s.step(1)
  assert.ok(!s.ev("M.alive").includes("p1"), "HP 0 で脱落")
  assert.strictEqual(s.players.p1.opt.healthRegenAmount, 0.05, "脱落したら回復も元に戻る")
  d.lasers.length = 0
  s.until(() => s.ev("M.phase") === "INTER", 50)
  assert.ok(Math.abs(s.t - c.startAt - 45000) <= 100)
  assert.strictEqual(s.ev("M.alive.length"), 4)
  assert.strictEqual(s.players.p2.opt.healthRegenAmount, 0.05)
  settle(s)
  const extra = [...s.world.keys()].filter((q) => !BASE.world.has(q))
  assert.strictEqual(extra.length, 0, "レーザーの残骸")
  assert.deepStrictEqual([...s.errors()], [])
})

test("レーザー回避: 3 種類の形、予告、加速、どの形にも安全な場所がある、低い壁はジャンプで越えられる", () => {
  const s = fresh()
  const S = s.ev("LASER_SHAPES")
  for (let k = 0; k < 500; k++) for (const n in S) {
    const cells = new Array(29).fill(0)
    for (const [a, b, h] of S[n](29)) { assert.ok(a >= 0 && b < 29 && a <= b && h <= 3, n + [a, b]); for (let u = a; u <= b; u++) cells[u] = h }
    if (n === "low") assert.ok(cells.every((h) => h === 1))
    else {
      let far = 0
      for (let u = 0; u < 29; u++) {      // 体が入る幅 3 以上の隙間までの距離
        let best = 99
        for (let g = 0; g < 27; g++) if (!cells[g] && !cells[g + 1] && !cells[g + 2]) best = Math.min(best, Math.abs(u - g - 1))
        far = Math.max(far, best)
      }
      assert.ok(far <= 9, n + " 隙間まで遠すぎる " + far)
    }
  }
  // 高さ 1 を越える滞空時間 (初速 8、重力 20) が、最も遅いレーザーの通過時間より長い
  const speed = s.ev("CFG").laser.speed[0]
  assert.ok(2 * Math.sqrt(2 * (64 / 40 - 1.05) / 20) > (1 + 0.7) / speed + 1 / speed - 0.2, "跳び越えられない")
  const T = s.ev("touchesRect")
  const low = [[0, 100, 0], [0, 100, 9]]
  assert.ok(T([0.5, 100, 5], low) && T([1.32, 100, 5], low) && !T([1.4, 100, 5], low) && !T([0.5, 101.2, 5], low) && T([0.5, 101, 5], low))
  const c = startGame(s, "laser_dodge", 6)
  const seen = []
  let warn = false
  s.bots = () => { for (const p in s.players) if (s.ev("M.phase") === "PLAY") c.data.hp[p] = 100; for (const l of c.data.lasers) { if (!seen.includes(l)) seen.push(l); if (!l.moving && l.drawn) warn = true } }
  s.until(() => s.ev("M.phase") === "INTER", 60)
  assert.ok(warn)
  assert.ok(seen.length >= 15 && seen.length <= 24, "本数 " + seen.length)
  assert.ok(seen[0].speed < 6.5 && seen[seen.length - 1].speed > 9.4)
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].speed > seen[i - 1].speed)
  s.bots = () => {}
  settle(s)
  assert.strictEqual([...s.world.keys()].filter((q) => !BASE.world.has(q)).length, 0)
  assert.deepStrictEqual([...s.errors()], [])
})

// ---- 必ず 2 人を残して最終戦へつなぐ ----
// 指定した人数まで即座に減らすタイプ A / B のゲーム
const CUT = (id, category, left) => ({
  id, name: id, category, arena: "knockout", init(ctx) { ctx.players().forEach((p, i) => ctx.spawn(p, [i, 100, 60.5])) },
  tick(ctx) { if (ctx.elapsed() > 500) { ctx.floor = 0; ctx.players().slice(left).forEach((p) => ctx.eliminate(p, "test")); ctx.finish() } }, onEliminate() {}, cleanup() {},
})

test("分岐: 人数とラウンドごとの種類、抽選の範囲、目標人数", () => {
  const s = fresh()
  s.ctx.T2 = { ...TEAM(2) }
  s.ctx.T4 = { ...TEAM(4) }
  s.ev("GAMES_TEAM_2.push(T2); GAMES_TEAM_4.push(T4)")
  fill(s, 20)
  s.until(() => s.ev("M.phase") === "INTER", 60)
  const all = Object.keys(s.players)
  const M = s.ev("M")
  for (const max of [1, 2, 3, 5]) for (let round = 0; round < max + 2; round++) for (let n = 1; n <= 20; n++) {
    M.maxRounds = max; M.round = round
    s.ev("M").alive = s.ev("Array.from").call(s.ev("Array"), all.slice(0, n))
    const kind = s.ev("evaluateNextStep()")
    const want = n === 1 ? "champion" : n === 2 ? "final" : round + 1 < max ? "normal" : round + 1 === max ? "semifinal" : "overtime"
    assert.strictEqual(kind, want)
    if (n === 1) continue
    const cats = [...new Set(s.ev("candidates().map((c) => c.category)"))].sort().join()
    const pool = n === 2 ? "FINAL" : want !== "normal" ? "A" : n === 3 ? "A,B" : n < 8 ? "A,B,TEAM2" : "A,B,TEAM2,TEAM4"
    assert.strictEqual(cats, pool, "n=" + n + " " + kind)
    if (n > 2) assert.strictEqual(s.ev(`targetFor(${n}, M.round + 1)`), want === "normal" ? Math.max(2, Math.floor(n / 2)) : 2)
  }
})

test("準決勝: 必ずタイプ A で残り 2 人、特別演出を表示", () => {
  const s = fresh({ bots: bots(0.8) })
  fill(s, 3)
  s.join("p4")
  s.until(() => s.ev("M.phase") === "INTER", 60)
  s.leave("p4")                                   // 4 人開始は最大 2 ラウンド
  s.ev("M").maxRounds = 1
  s.step(1)
  assert.strictEqual(s.ev("M.step.kind"), "semifinal")
  s.until(() => /生き残れるのは2人だけ/.test(s.mid("p1")[0]), 10)
  assert.strictEqual(s.mid("p1")[0], "【準決勝】 生き残れるのは2人だけ！")
  s.until(() => s.ev("M.phase") === "starting", 10)
  assert.strictEqual(s.ev("M.ctx.category + M.ctx.targetSurvivors"), "A2")
  s.until(() => s.ev("M.phase") === "INTER", 200)
  assert.strictEqual(s.ev("M.alive.length"), 2)
  assert.strictEqual(s.ev("M.step.kind"), "final")
  assert.deepStrictEqual([...s.errors()], [])
})

test("延長戦: 準決勝で 3 人以上残ったら、2 人になるまで最終戦へ進まない", () => {
  for (const [lefts, over] of [[[4, 2], 1], [[4, 3, 2], 2], [[5, 5, 5, 5], 3]]) {
    const s = fresh()
    let i = 0
    s.ctx.G = CUT("cut", "A", 0)
    s.ctx.G.tick = (ctx) => { if (ctx.elapsed() > 500 && !ctx.data.done) { ctx.data.done = true; const left = lefts[i++]; ctx.players().slice(left).forEach((p) => ctx.eliminate(p, "test")); ctx.finish() } }
    s.ev("GAMES_TYPE_A.splice(0, 99, G)")
    fill(s, 6)
    s.until(() => s.ev("M.phase") === "INTER", 60)
    s.ev("M").maxRounds = 1
    s.ev("M.step = null; enterInter(true)")
    let kinds = []
    s.until(() => { const c = s.ev("M.ctx"); if (c && c.step !== kinds[kinds.length - 1] + "" || (c && c !== s.last)) { if (c && c !== s.last) { s.last = c; kinds.push(c.step); if (!c.isFinal) assert.strictEqual(c.targetSurvivors, 2) } } return c && c.isFinal }, 200)
    assert.deepStrictEqual(kinds, ["semifinal", ...new Array(over).fill("overtime"), "final"])
    assert.strictEqual(s.ev("M.alive.length"), 2)
    assert.ok(s.chat.some((c) => /^\[延長戦\]/.test(c[1])))
    assert.strictEqual(s.chat.some((c) => /延長戦の人数調整/.test(c[1])), over === 3)
  }
})

test("全員脱落の救済: 時刻順の記録から最後の 2 人、同着はランダム、退出者は除く", () => {
  const picks = {}
  for (let k = 0; k < 40; k++) {
    const s = fresh()
    s.ctx.G = CUT("wipe", "B", 0)
    s.ctx.G.tick = (ctx) => {
      ctx.floor = 0; ctx.endAt = -1
      const t = ctx.elapsed()
      const out = t > 1500 ? ["p3", "p4", "p5", "p6"] : t > 1000 ? ["p2"] : t > 500 ? ["p1"] : []
      for (const p of out) ctx.eliminate(p, "test")
    }
    s.ev("GAMES_TYPE_B.push(G)")
    s.ctx.G.onEliminate = () => {}
    startGame(s, "wipe", 6)
    s.step(12)
    if (k % 2) s.leave("p2")
    s.ev("M.ctx.endAt = -1")
    s.until(() => s.ev("M.alive.length") === 0 || s.ev("M.phase") === "INTER", 5)
    if (s.ev("M.phase") === "PLAY") s.ev("endRound()")
    const alive = [...s.ev("M.alive")].sort()
    assert.strictEqual(alive.length, 2)
    assert.ok(alive.every((p) => ["p3", "p4", "p5", "p6"].includes(p)), alive.join())
    picks[alive.join()] = 1
    assert.strictEqual(s.ev("M.step.kind"), "final")
    assert.strictEqual(s.ev("M.next.isFinal"), true)
    for (const p of alive) { assert.strictEqual(s.ev("P")[p].mode, "alive"); assert.strictEqual(s.ev("P")[p].zone, "lobby") }
    const order = [...s.ev("M.roundEliminationOrder")]
    assert.ok(order.every((e, i) => !i || e.at >= order[i - 1].at), "時刻順")
    s.until(() => s.ev("M.phase") === "PLAY" && s.ev("M.ctx.isFinal"), 40)
    assert.deepStrictEqual([...s.errors()], [])
  }
  assert.ok(Object.keys(picks).length >= 3, "ランダムになっていない")
  // 最後の脱落が 1 人ずつなら、その順番どおりに選ぶ
  const s = fresh()
  fill(s, 6)
  s.until(() => s.ev("M.phase") === "INTER", 60)
  s.ev("M.roundEliminationOrder = ['p4', 'p1', 'p6', 'p2'].map((pid, i) => ({ pid, name: pid, at: i, rank: 0, left: pid === 'p6' })); M.alive = []; evaluateNextStep()")
  assert.deepStrictEqual([...s.ev("M.alive")], ["p2", "p1"])
})

test("途中退出: タイプ A は目標人数で即終了、残り 2 人で最終戦、1 人で優勝", () => {
  const s = fresh()
  const c = startGame(s, "parkour_race", 6)
  assert.strictEqual(c.targetSurvivors, 3)
  s.leave("p1"); s.leave("p2")
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  s.leave("p3")
  assert.strictEqual(s.ev("M.phase"), "INTER", "その瞬間に終了")
  assert.strictEqual(s.ev("M.step.kind"), "semifinal")
  // インターバル中に 2 人になると、次は最終戦
  const t0 = s.t
  s.step(20 * 12)
  s.leave("p4")
  s.step(1)
  assert.strictEqual(s.ev("M.step.kind"), "final")
  assert.strictEqual(s.ev("M.next.isFinal"), true)
  assert.ok(s.chat.some((m) => /^\[ベット\] 最終戦の開始と同時に締め切ります/.test(m[1])))
  s.until(() => s.ev("M.phase") === "starting", 10)
  assert.ok(Math.abs(s.t - t0 - 15000) <= 50)
  assert.ok(s.chat.some((m) => /^\[ベット\] 受付を締め切りました/.test(m[1])))
  // タイプ B の途中で残り 2 人
  const q = fresh()
  startGame(q, "tnt_run", 4)
  q.leave("p1"); q.leave("p2")
  assert.strictEqual(q.ev("M.step.kind"), "final")
  q.leave("p3")
  q.step(1)
  assert.strictEqual(q.ev("M.phase"), "WIN")
  assert.strictEqual(q.ev("M.winner"), "p4")
  assert.deepStrictEqual([...q.errors()], [])
})

test("不戦勝: 最終戦の直前 / 開始前演出 / 最終戦中に片方が抜けても、優勝賞金とベット配当が出る", () => {
  for (const when of ["INTER", "starting", "PLAY"]) {
    const s = fresh()
    startGame(s, "knockout", 5)
    s.ev("M.ctx.eliminate('p5', 'x')")
    s.step(1)
    s.ev("P.p5.save.c = 1000; syncShop('p5')")
    const o = s.shop.bet.bet100.userInput.dropdownOptions.find((x) => /p1$/.test(x))
    assert.ok(s.buy("p5", "bet", "bet100", o))
    const odds = s.ev("BETS.list[0].odds")
    s.ev("M.ctx.eliminate('p3', 'x'); M.ctx.eliminate('p4', 'x')")
    s.step(1)
    assert.strictEqual(s.ev("M.step.kind"), "final")
    s.until(() => s.ev("M.phase") === when, 30)
    const c1 = s.ev("P.p1.save.c")
    const c5 = s.ev("P.p5.save.c")
    s.leave("p2")
    s.step(1)
    assert.strictEqual(s.ev("M.phase"), "WIN")
    assert.strictEqual(s.ev("M.winner"), "p1")
    assert.ok(s.ev("P.p1.save.c") >= c1 + 1500)
    assert.ok(s.ev("P.p5.save.c") >= c5 + 100 * odds, "配当")
    assert.strictEqual(s.ev("P.p1.save.w"), 1)
    s.until(() => s.ev("M.phase") === "LOBBY", 20)
    assert.deepStrictEqual([...s.errors()], [])
  }
})

// ---- チーム戦 (2 チーム 3 種 / 4 チーム 2 種) と最終戦 ----
const status = (c) => (Array.isArray(c.status) ? c.status.map((l) => l[0]).join(" / ") : c.status)
const team = (c, i) => [...c.teams[i]]
const aliveNow = (s) => [...s.ev("M.alive")].sort()
const goTo = (s, p, pos) => { s.players[p].pos = pos.slice(); s.step(1) }
const clean = (s) => assert.deepStrictEqual([...s.errors()], [])
// p を q に倒させる (復活直後の無敵は切っておく)
const kill = (s, q, p) => {
  s.step(9)                                     // 続けて倒された判定を避ける
  s.ev("P")[p].protectUntil = 0
  s.players[p].hp = 100
  assert.strictEqual(s.hit(q, p, 200), true, q + " が " + p + " を攻撃できない")
}
// 部屋のブロックの控え (片付けの確認用)
const snapshot = (s, key) => {
  const out = {}
  for (const r of s.ev("ROOM_TEMPLATES")[key](s.ev("CFG").arenas[key])) {
    for (let x = r.min[0]; x <= r.max[0]; x++) for (let y = r.min[1]; y <= r.max[1]; y++) for (let z = r.min[2]; z <= r.max[2]; z++) if (r.at(x, y, z)) out[[x, y, z]] = [s.block(x, y, z), r.at(x, y, z)]
  }
  return out
}
const roomIsClean = (s, key) => { for (const [k, [now, want]] of Object.entries(snapshot(s, key))) assert.strictEqual(now, want, key + " の片付け忘れ " + k) }

test("登録: 2チーム戦 3 種、4チーム戦 2 種、最終戦 2 種と、抽選に入る人数", () => {
  const s = fresh()
  const ids = (n) => [...s.ev(n + ".map((g) => g.id)")]
  assert.deepStrictEqual(ids("GAMES_TEAM_2"), ["tug_of_war", "capture_the_flag", "team_pvp"])
  assert.deepStrictEqual(ids("GAMES_TEAM_4"), ["core_defense_4team", "koth_4team"])
  assert.deepStrictEqual(ids("GAMES_FINAL"), ["final_pvp", "final_parkour"])
  fill(s, 9)
  s.until(() => s.ev("M.phase") === "INTER", 60)
  const cats = (n) => { s.ev("M").alive = Array.from({ length: n }, (_, i) => "p" + (i + 1)); return new Set(s.ev("candidates().map((c) => c.category)")) }
  assert.deepStrictEqual([3, 4, 7, 8].map((n) => [cats(n).has("TEAM2"), cats(n).has("TEAM4")]), [[false, false], [true, false], [true, false], [true, true]])
  assert.deepStrictEqual([...cats(2)], ["FINAL"])
  const time = Object.fromEntries([...s.ev("GAMES_TEAM_2.concat(GAMES_TEAM_4).map((g) => [g.id, g.timeLimitSec])")].map((x) => [...x]))
  assert.deepStrictEqual(time, { tug_of_war: 30, capture_the_flag: 120, team_pvp: 120, core_defense_4team: 180, koth_4team: 90 })
})

test("新しい部屋: 左右 (四隅) が対称で、外へ出られず、全チームの陣地がつながっている。既存の部屋と重ならない", () => {
  const s = BASE
  const A = s.ev("CFG").arenas
  const T = s.ev("ROOM_TEMPLATES")
  const boxes = {}
  for (const k in T) {
    const rs = [...T[k](A[k])]
    boxes[k] = [0, 1, 2].map((i) => [Math.min(...rs.map((r) => r.min[i])), Math.max(...rs.map((r) => r.max[i]))])
  }
  for (const a of ["tugOfWar", "ctf", "teamPvp", "coreDefense", "koth", "finalParkour"]) for (const b in boxes) {
    if (a !== b) assert.ok([0, 2].some((i) => boxes[a][i][1] + 1 < boxes[b][i][0] || boxes[b][i][1] + 1 < boxes[a][i][0]), a + " と " + b + " が重なる")
  }
  const reach = (from, inside) => {
    const q = [from.map(Math.floor)]
    const seen = new Set([q[0].join()])
    while (q.length) {
      const [x, y, z] = q.pop()
      assert.ok(inside(x, y, z), "外へ出られる " + [x, y, z])
      const next = s.block(x, y - 1, z) === "Air" ? [[x, y - 1, z]] : [[x, y + 1, z]]
      for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) next.push([x + d[0], y, z + d[1]])
      for (const n of next) {
        if (seen.has(n.join()) || s.block(...n) !== "Air" || s.block(n[0], n[1] + 1, n[2]) !== "Air") continue
        seen.add(n.join())
        q.push(n)
      }
    }
    return seen
  }
  for (const k of ["tugOfWar", "ctf", "teamPvp", "coreDefense", "koth"]) {
    const a = A[k]
    const c = a.center.map(Math.floor)
    const hx = a.halfX || a.half
    const hz = a.halfZ || a.half
    const seen = reach(a.spawns[0], (x, y, z) => Math.abs(x - c[0]) < hx && Math.abs(z - c[2]) < hz && y >= c[1])
    // 綱引きだけは、相手の陣地へ行けない
    for (const p of [...a.spawns].slice(1)) assert.strictEqual(seen.has(p.map(Math.floor).join()), k !== "tugOfWar", k + " の陣地のつながり")
    for (const p of [...(a.flags || []), ...(a.cores || []), ...(a.shops || [])]) {
      const f = p.map(Math.floor)
      assert.ok([[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]].some((d) => seen.has([f[0] + d[0], f[1], f[2] + d[1]].join())), k + " の旗、コア、店に近づけない")
    }
    // どのチームにも同じ地形 (色だけ違う)
    const shape = (x, y, z) => s.block(x, y, z).replace(/^(Red|Blue|Yellow|Lime) (?=Concrete|Wool|Neon)/, "")
    for (let dx = 1; dx <= hx; dx++) for (let dz = -hz; dz <= hz; dz++) for (let y = c[1] - 1; y <= c[1] + 7; y++) {
      assert.strictEqual(shape(c[0] + dx, y, c[2] + dz), shape(c[0] - dx, y, c[2] + dz), k + " が左右対称でない")
      assert.strictEqual(shape(c[0] + dx, y, c[2] + dz), shape(c[0] + dx, y, c[2] - dz), k + " が前後対称でない")
    }
  }
})

test("最終戦アスレ: 2 レーンとも全区間が跳べる間隔で、同じ形", () => {
  const C = BASE.ev("CFG").arenas.finalParkour
  const rel = (p) => [p[0] - C.start[0], p[1] - C.start[1], p[2] - C.start[2], 2]
  const all = [[0, 0, 0, 2], ...BASE.ev("FINAL_STEPS"), ...C.checkpoints.map(rel), rel(C.goal)].sort((a, b) => a[0] - b[0])
  checkJumps(all)
  assert.ok(C.lanes[1] - C.lanes[0] >= 9, "レーンの間は跳び移れない")
  for (const l of C.lanes) for (const p of all) assert.notStrictEqual(BASE.block(C.start[0] + p[0], C.start[1] + p[1] - 1, C.start[2] + p[2] + l), "Air")
  for (const l of C.lanes) assert.strictEqual(BASE.block(C.goal[0], C.goal[1] - 1, C.goal[2] + l), "Block of Gold")
})

test("チーム戦の共通ルール: チーム色の名札とチャット、味方への攻撃は無効、端数は敗者復活", () => {
  const s = fresh()
  fill(s, 5)
  s.until(() => s.ev("M.phase") === "INTER", 60)
  s.join("w1"); s.join("w2")
  s.step(2)
  s.buy("w1", "join", "deck")                       // w2 はロビー待機なので対象外
  s.ev('M.forced = "capture_the_flag"; chooseNext()')
  s.until(() => s.ev("M.phase") === "starting", 40)
  const c = s.ev("M.ctx")
  assert.ok(s.chat.some((m) => m[1] === "[敗者復活] w1 が復帰！"))
  assert.deepStrictEqual([team(c, 0).length, team(c, 1).length], [3, 3])
  const [a, b] = team(c, 0)
  const [x] = team(c, 1)
  const tag = (p) => s.players[p].set.nameTagInfo && s.players[p].set.nameTagInfo.content.map((t) => t.str + t.style.color).join("|")
  assert.strictEqual(tag(a), "[赤] #ff5a5a|" + a + "#ff5a5a")
  assert.strictEqual(tag(x), "[青] #5aa8ff|" + x + "#5aa8ff")
  assert.ok(s.chat.some((m) => m[0] === "*" && m[1].startsWith("[青チーム] ") && m[1].includes(x)))
  s.step(2)
  assert.ok(s.mid(x)[1].endsWith("あなたは 青チーム"))
  s.until(() => s.ev("M.phase") === "PLAY", 10)
  assert.strictEqual(s.hit(a, b, 20), false, "味方を攻撃できた")
  assert.notStrictEqual((s.players[a].can || {})[b], true, "味方が攻撃対象になっている")
  assert.strictEqual(s.hit(a, x, 20), true)
  assert.strictEqual(s.hit(x, a, 20), true)
  s.ev("M.ctx.finishTeams(1)")
  s.step(2)
  assert.deepStrictEqual(aliveNow(s), team(c, 1).sort(), "負けたチームは全員脱落")
  for (const p of [a, x]) assert.strictEqual(tag(p), null, "名札が元に戻る")
  clean(s)
})

test("綱引き: 自分のボタンだけが有効、ゲージ表示、差 40 で引き切り、相手陣地へは行けない", () => {
  const s = fresh()
  const c = startGame(s, "tug_of_war", 6)
  const a = c.arena
  const f = a.center.map(Math.floor)
  const btn = (i, z = 0) => [f[0] + (i ? a.button : -a.button), f[1] + 1, f[2] + z]
  assert.strictEqual(s.block(...btn(0)), "Red Neon")
  assert.strictEqual(s.block(...btn(1)), "Blue Neon")
  const [r1, r2] = team(c, 0)
  const [b1] = team(c, 1)
  s.step(20)
  assert.ok(status(c).startsWith("赤 [==========|==========] 青"))
  s.click(r1, btn(0)); s.click(r1, btn(0))           // 同じ瞬間の 2 回目は数えない
  s.click(r2, btn(0, 3))
  s.click(r1, btn(1))                                // 相手のボタンは無効
  s.click(b1, [f[0], f[1] - 1, f[2]])                // ボタンではない
  assert.deepStrictEqual([...c.data.push], [2, 0])
  const ropeAt = () => { for (let x = -a.rope; x <= a.rope; x++) if (s.block(f[0] + x, f[1] + 4, f[2]) === "White Neon") return x }
  assert.strictEqual(ropeAt(), 0)
  for (let i = 0; i < 18; i++) { s.step(2); s.click(r1, btn(0)) }
  s.step(8)
  assert.deepStrictEqual([...c.data.push], [20, 0])
  assert.ok(status(c).startsWith("赤 [=====|===============] 青"), status(c))
  assert.strictEqual(s.mid(b1)[0], "赤 [=====|===============] 青")
  assert.strictEqual(ropeAt(), -4)
  for (let i = 0; i < 10; i++) { s.step(2); s.click(b1, btn(1)) }
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  for (let i = 0; i < 40 && s.ev("M.phase") === "PLAY"; i++) { s.step(2); s.click(r1, btn(0)) }
  assert.deepStrictEqual([...c.data.push], [50, 10])
  s.step(2)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual(aliveNow(s), team(c, 0).sort())
  s.step(5)
  roomIsClean(s, "tugOfWar")
  clean(s)
})

test("綱引き: 30 秒で優勢なチームの勝ち。同点なら先に 5 回、誰も押さなくても必ず終わる", () => {
  for (const mode of ["lead", "sudden", "idle"]) {
    const s = fresh()
    const c = startGame(s, "tug_of_war", 4)
    const t0 = s.t
    const f = c.arena.center.map(Math.floor)
    const press = (i) => { s.step(2); s.click(team(c, i)[0], [f[0] + (i ? c.arena.button : -c.arena.button), f[1] + 1, f[2]]) }
    if (mode === "lead") press(1)
    s.until(() => s.t - t0 >= 29900, 40)
    assert.strictEqual(s.ev("M.phase"), "PLAY")
    s.step(4)
    if (mode === "lead") {
      assert.deepStrictEqual(aliveNow(s), team(c, 1).sort())
    } else {
      assert.strictEqual(s.ev("M.phase"), "PLAY")
      assert.ok(c.data.sudden && s.mid("p1")[0].includes("サドンデス"))
      if (mode === "sudden") {
        for (let i = 0; i < 4; i++) { press(0); press(1) }
        s.step(2)
        assert.strictEqual(s.ev("M.phase"), "PLAY")
        press(1)
        s.step(1)
        assert.deepStrictEqual(aliveNow(s), team(c, 1).sort())
      } else {
        s.until(() => s.ev("M.phase") !== "PLAY", 25, "延長の終了")
        assert.strictEqual(s.ev("M.alive.length"), 2)
      }
    }
    clean(s)
  }
})

test("CTF: 装備、旗を奪う、倒されると落ちる、味方が触れると帰還、敵は引き継ぎ、3 秒後に復活", () => {
  const s = fresh()
  const c = startGame(s, "capture_the_flag", 8)
  const a = c.arena
  const [r1, r2] = team(c, 0)
  const [b1, b2] = team(c, 1)
  assert.strictEqual(s.players[r1].inv[0], "Iron Sword")
  assert.strictEqual(s.players[r1].amt[2], 8)
  assert.strictEqual(s.players[r1].inv[47], "Red Wood Chestplate")
  assert.strictEqual(s.players[b1].inv[47], "Blue Wood Chestplate")
  const blueFlag = [...s.ev("flagCells")(a, 1)].map((x) => [...x])
  const redFlag = [...s.ev("flagCells")(a, 0)].map((x) => [...x])
  const mid = [0.5, a.center[1], a.center[2] + 6]
  assert.strictEqual(s.block(...blueFlag[0]), "Blue Wool")
  goTo(s, r1, [a.flags[0][0] + 1, a.flags[0][1], a.flags[0][2]])                 // 自分の旗に触れても何も起きない
  assert.strictEqual(c.data.flags[0].state, "home")
  goTo(s, r1, [a.flags[1][0] - 1.5, a.flags[1][1], a.flags[1][2]])
  assert.strictEqual(c.data.flags[1].by, r1)
  assert.ok(s.chat.some((m) => m[0] === "*" && m[1] === "[旗] " + r1 + " が青の旗を奪った！"))
  assert.strictEqual(s.block(...blueFlag[0]), "Air")
  goTo(s, r1, mid)
  s.step(6)
  assert.ok(status(c).includes("青の旗: " + r1 + " が運搬中"))
  assert.strictEqual(s.players[r2].arrows.dg_flag1.text, "青の旗 (運搬中)")
  assert.strictEqual(s.players[r1].arrows.dg_flag1.text, "ここへ持ち帰る")
  // 倒されると、その場に落ちる
  kill(s, b1, r1)
  assert.strictEqual(c.data.flags[1].state, "dropped")
  assert.deepStrictEqual([...c.data.flags[1].pos], mid)
  s.step(2)
  assert.strictEqual(s.players[r1].opt.speedMultiplier, 0)
  assert.ok(Math.abs(s.players[r1].pos[0] - a.spawns[0][0]) < 3, "自陣で待つ")
  assert.ok(/^復活まで [23]$/.test(s.mid(r1)[0]), s.mid(r1)[0])
  assert.strictEqual(s.hit(b1, r1, 10), false, "復活待ちの人は攻撃されない")
  s.step(60)
  assert.strictEqual(s.players[r1].opt.speedMultiplier, 1)
  assert.strictEqual(s.players[r1].inv[0], "Iron Sword")
  assert.strictEqual(s.ev("M.alive.length"), 8)
  // 敵が触れると引き継ぎ
  goTo(s, r2, mid)
  assert.strictEqual(c.data.flags[1].by, r2)
  kill(s, b1, r2)
  s.step(1)
  // 旗の持ち主が触れると帰還
  s.players[b1].pos = a.flags[1].slice()                                       // 旗の場所に立っていた人は、埋まらないようによける
  goTo(s, b2, [mid[0] + 1, mid[1], mid[2]])
  assert.ok(Math.abs(s.players[b1].pos[0] - a.flags[1][0]) >= 1.5 && s.block(...s.players[b1].pos) === "Air")
  assert.strictEqual(c.data.flags[1].state, "home")
  assert.strictEqual(s.block(...blueFlag[0]), "Blue Wool")
  assert.strictEqual(s.block(...blueFlag[2]), "Blue Neon")
  // 旗を叩いても奪える
  s.players[b1].pos = [a.flags[0][0] + 4, a.flags[0][1], a.flags[0][2]]
  s.click(b1, redFlag[1])
  assert.strictEqual(c.data.flags[0].by, b1)
  clean(s)
})

test("CTF: 自陣の旗がないと得点できない、2 点先取、旗持ちの退出と場外で旗が戻る、片付け", () => {
  const s = fresh()
  const c = startGame(s, "capture_the_flag", 8)
  const a = c.arena
  const [r1, r2] = team(c, 0)
  const [b1] = team(c, 1)
  const near = (i) => [a.flags[i][0] + (i ? -1.5 : 1.5), a.flags[i][1], a.flags[i][2]]
  goTo(s, r1, near(1))
  goTo(s, b1, near(0))
  goTo(s, r1, near(0))
  s.step(10)
  assert.strictEqual(c.teamScore[0], 0, "自陣の旗が奪われている間は得点できない")
  s.leave(b1)                                                       // 旗持ちの退出: その場 (赤の旗のそば) に落ち、触れた r1 が戻して得点
  s.step(3)
  assert.strictEqual(c.data.flags[0].state, "home")
  assert.strictEqual(c.teamScore[0], 1)
  assert.strictEqual(c.data.flags[1].state, "home")
  assert.ok(s.chat.some((m) => /^\[得点\] 赤チーム .*赤 1 - 0 青$/.test(m[1])))
  // 旗を持ったまま場外へ落ちたら、自陣へ戻された上で旗は持ったまま
  goTo(s, r2, near(1))
  goTo(s, r2, [100, a.fallY - 1, 0])
  s.step(1)
  assert.ok(Math.abs(s.players[r2].pos[0] - a.spawns[0][0]) < 3)
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  goTo(s, r2, near(0))
  s.step(1)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual(aliveNow(s), team(c, 0).sort())
  s.step(10)
  for (const p in s.players) assert.deepStrictEqual(s.players[p].arrows, {})
  assert.ok(!Object.values(s.ents).some((e) => /の旗$/.test(e.name || "")))
  roomIsClean(s, "ctf")
  clean(s)
})

test("CTF: 120 秒でポイント差、同点は先に 1 点のサドンデス、それでも決まらなければキル数", () => {
  for (const mode of ["lead", "score", "kills"]) {
    const s = fresh()
    const c = startGame(s, "capture_the_flag", 4)
    const t0 = s.t
    const a = c.arena
    const [r1] = team(c, 0)
    const [b1] = team(c, 1)
    const run = (p, t) => { goTo(s, p, a.flags[1 - t]); goTo(s, p, a.flags[t]); s.step(1) }
    if (mode === "lead") run(r1, 0)
    if (mode === "kills") kill(s, b1, r1)
    s.until(() => s.t - t0 >= 119900, 130)
    assert.strictEqual(s.ev("M.phase"), "PLAY")
    s.step(4)
    if (mode === "lead") assert.deepStrictEqual(aliveNow(s), team(c, 0).sort())
    else {
      assert.ok(c.data.sudden)
      if (mode === "score") run(b1, 1)
      else s.until(() => s.ev("M.phase") !== "PLAY", 65, "延長の終了")
      assert.deepStrictEqual(aliveNow(s), team(c, 1).sort(), mode)
    }
    clean(s)
  }
})

test("チームPvP: 3 秒の無敵、復活なし、倒されてもチームが勝てば生き残る", () => {
  const s = fresh()
  const c = startGame(s, "team_pvp", 6)
  const t0 = s.t
  const [r1, r2, r3] = team(c, 0)
  const [b1, b2, b3] = team(c, 1)
  const inv = Object.entries(s.players[r1].inv).map(([i, item]) => item + (s.players[r1].amt[i] > 1 ? s.players[r1].amt[i] : ""))
  for (const w of ["Iron Sword", "Iron Bow", "Arrow16", "Iron Chestplate", "Instant Healing Potion"]) assert.ok(inv.includes(w), w + " / " + inv)
  assert.strictEqual(s.hit(r1, b1, 10), false)
  s.until(() => s.t - t0 >= 3100, 5)
  assert.strictEqual(s.hit(r1, r2, 10), false, "味方")
  kill(s, b1, r1)
  s.step(2)
  assert.strictEqual(s.ev("P")[r1].zone, "deck")
  assert.strictEqual(s.ev("P")[r1].mode, "alive")
  s.step(25)
  assert.ok(s.players[r1].opt.RightInfoText.some((t) => /倒された/.test(t.str)))
  assert.strictEqual(s.hit(b1, r1, 10), false)
  assert.strictEqual(s.buy(r1, "bet", "bet50", "x"), false, "結果待ちの人は賭けられない")
  goTo(s, r1, s.ev("CFG").pads.deckToPvp)                       // 結果待ちの間はワープ床が効かない
  s.step(15)
  assert.strictEqual(s.ev("P")[r1].zone, "deck")
  kill(s, r2, b1); kill(s, r3, b2)
  s.step(2)
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  assert.ok(status(c).startsWith("赤 2 人  -  1 人 青"), status(c))
  kill(s, r2, b3)
  s.step(2)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual(aliveNow(s), [r1, r2, r3].sort())
  s.step(5)
  for (const p of [r1, r2, r3]) assert.deepStrictEqual([s.ev("P")[p].zone, s.ev("P")[p].mode, s.ev("P")[p].benched], ["lobby", "alive", false])
  clean(s)
})

test("チームPvP: 時間切れは残り人数 -> 合計 HP、同時に全滅したら最後まで残っていた方", () => {
  for (const mode of ["count", "hp", "wipe"]) {
    const s = fresh()
    const c = startGame(s, "team_pvp", 4)
    const t0 = s.t
    const [r1, r2] = team(c, 0)
    const [b1, b2] = team(c, 1)
    s.step(70)
    if (mode === "count") kill(s, r1, b2)
    if (mode === "hp") s.players[r1].hp = 40
    if (mode === "wipe") {
      kill(s, r1, b1); kill(s, b2, r1)
      s.step(5)
      s.hit(b2, r2, 200)
      s.t += 1
      s.hit(r2, b2, 200)                 // 同じ tick の相打ち (矢など)。倒された側の攻撃は通らないので、直接倒す
      if (!c.down[b2]) s.ctx.onAttemptKillPlayer(b2, null)
      s.step(1)
    } else {
      s.until(() => s.t - t0 >= 119900, 130)
      assert.strictEqual(s.ev("M.phase"), "PLAY")
      s.step(4)
    }
    assert.deepStrictEqual(aliveNow(s), (mode === "count" ? [r1, r2] : [b1, b2]).sort(), mode)
    clean(s)
  }
})

test("コア防衛戦: 資源、コアへの攻撃と間隔、破壊後は復活なし、2 チーム全滅で即終了", () => {
  const s = fresh()
  const c = startGame(s, "core_defense_4team", 8)
  const a = c.arena
  const d = c.data
  const T = [0, 1, 2, 3].map((i) => team(c, i))
  assert.deepStrictEqual([...d.hp], [10, 10, 10, 10])
  T.forEach((t, i) => t.forEach((p) => assert.ok(Math.hypot(s.players[p].pos[0] - a.spawns[i][0], s.players[p].pos[2] - a.spawns[i][2]) < 2.5)))
  s.players[T[0][0]].pos = a.center.slice()
  s.step(20 * 8 + 5)
  assert.deepStrictEqual([...d.res[T[0][0]]], [8, 2, 2], "中央広場ではダイヤも手に入る")
  assert.deepStrictEqual([...d.res[T[1][0]]], [8, 2, 0])
  assert.strictEqual(c.statusOf[T[1][0]], "鉄 8  金 2  ダイヤ 0")
  assert.ok(status(c).startsWith("赤  コア 10  2人 / 青  コア 10  2人 / 黄  コア 10  2人 / 緑  コア 10  2人"), status(c))
  const npc = Object.values(s.ents).filter((e) => /チームのショップ$/.test(e.name || ""))
  assert.strictEqual(npc.length, 4)
  // コア: 自分のチームのコアと、離れた場所からは無効。1 人 0.7 秒に 1 回
  const core = (i) => a.cores[i].map(Math.floor)
  const p = T[0][0]
  s.click(p, core(1))
  assert.strictEqual(d.hp[1], 10)
  s.players[p].pos = [a.cores[0][0] + 1.5, a.cores[0][1], a.cores[0][2]]
  s.click(p, core(0))
  s.step(20)
  assert.strictEqual(d.hp[0], 10)
  s.players[p].pos = [a.cores[1][0] - 1.5, a.cores[1][1], a.cores[1][2]]
  s.players[T[2][0]].pos = s.players[p].pos.slice()
  s.click(p, core(1)); s.click(p, core(1)); s.click(T[2][0], core(1))      // 同時に叩いても 1 しか減らない
  assert.strictEqual(d.hp[1], 9)
  s.players[T[2][0]].pos = a.spawns[2].slice()
  assert.ok(s.mid(T[1][0])[0].includes("コアが攻撃されている"))
  s.step(16)
  assert.strictEqual(s.change(p, core(1), "Air"), false, "コアは掘っても壊れず、HP が減る")
  assert.strictEqual(d.hp[1], 8)
  // コアがある間は復活できる
  kill(s, p, T[1][0])
  assert.deepStrictEqual([...d.res[p]].map((n, i) => n - d.res[T[0][1]][i]), [5, 2, 2], "キル報酬")
  s.step(65)
  assert.strictEqual(s.ev("P")[T[1][0]].zone, "stage")
  assert.strictEqual(s.players[T[1][0]].opt.speedMultiplier, 1)
  for (let i = 0; i < 8; i++) { s.step(16); s.click(p, core(1)) }
  assert.strictEqual(d.hp[1], 0)
  assert.strictEqual(s.block(...core(1)), "Air")
  assert.ok(s.chat.some((m) => m[1] === "[コア破壊] " + p + " が青チームのコアを破壊した！"))
  // 青は復活できない
  for (const q of T[1]) kill(s, p, q)
  s.step(2)
  assert.strictEqual(s.ev("P")[T[1][0]].zone, "deck")
  assert.ok(status(c).includes("青  全滅 / "), status(c))
  assert.strictEqual(s.ev("M.phase"), "PLAY", "1 チームの全滅では終わらない")
  d.hp[2] = 0
  for (const q of T[2]) kill(s, p, q)
  s.step(2)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual(aliveNow(s), [...T[0], ...T[3]].sort())
  s.step(10)
  roomIsClean(s, "coreDefense")
  assert.ok(!Object.values(s.ents).some((e) => /チームのショップ$/.test(e.name || "")), "NPC の消し忘れ")
  assert.ok(!s.shop.core, "ショップの消し忘れ")
  clean(s)
})

test("コア防衛戦のショップ: 拠点でだけ買える、価格と所持、装備は復活後も残り、消耗品は消える", () => {
  const s = fresh()
  const c = startGame(s, "core_defense_4team", 8)
  const d = c.data
  const [p] = team(c, 1)
  const [q] = team(c, 0)
  const inv = () => Object.values(s.players[p].inv)
  const bag = () => s.players[p].bag
  const items = Object.keys(s.shop.core)
  assert.strictEqual(items.length, 13)
  assert.deepStrictEqual(items.map((k) => s.buy(p, "core", k)), items.map(() => false), "資源がなければ買えない")
  s.step(40)
  // J キーのボタンと NPC で開く
  assert.ok(s.players[p].opt.customButtons.some((b) => b.id === "dg_game" && b.keycode === "KeyJ"))
  s.ctx.onPlayerPressedButton(p, "dg_game")
  assert.strictEqual(s.players[p].shopOpen, "core")
  s.players[p].shopOpen = null
  s.step(60)
  s.ctx.onPlayerAltAction(p, undefined, undefined, undefined, "Air", d.npc[1])
  assert.strictEqual(s.players[p].shopOpen, "core")
  d.res[p] = [100, 100, 100]
  s.step(20)
  assert.strictEqual(s.players[p].inv[0], "Wood Sword")
  s.buy(p, "core", "iron_sword")
  assert.ok(!inv().includes("Wood Sword") && bag()["Iron Sword"] === 1, "剣は入れ替わる")
  assert.strictEqual(s.buy(p, "core", "stone_sword"), false, "弱い剣は買えない")
  for (const k of ["bow", "arrows", "diamond_armor", "pickaxe", "blocks", "strong", "heal", "speed", "grenade"]) assert.strictEqual(s.buy(p, "core", k), true, k)
  assert.deepStrictEqual({ ...bag() }, { "Iron Sword": 1, "Iron Bow": 1, Arrow: 8, "Iron Pickaxe": 1, "Blue Wool": 16, "Stone Bricks": 8, "Instant Healing Potion": 1, "Speed Potion": 1, "Frag Grenade": 2 })
  assert.ok(inv().includes("Diamond Chestplate"))
  assert.strictEqual(s.buy(p, "core", "bow"), false, "2 本目の弓は買えない")
  const spent = {}
  for (const it of s.ev("CORE_SHOP")) spent[it.id] = [...it.cost]
  const total = ["iron_sword", "bow", "arrows", "diamond_armor", "pickaxe", "blocks", "strong", "heal", "speed", "grenade"].reduce((t, k) => t.map((v, i) => v + spent[k][i]), [0, 0, 0])
  assert.ok(100 - d.res[p][2] === total[2] && Math.abs(100 - d.res[p][0] - total[0]) <= 2 && 100 - d.res[p][1] <= total[1])
  // 拠点の外では買えない
  const pos = s.players[p].pos.slice()
  const before = [...d.res[p]]
  s.players[p].pos = c.arena.center.slice()
  s.buy(p, "core", "heal")
  assert.deepStrictEqual([...d.res[p]], before)
  s.players[p].pos = pos
  kill(s, q, p)
  s.step(65)
  assert.strictEqual(s.players[p].inv[0], "Iron Sword")
  assert.strictEqual(s.players[p].inv[47], "Diamond Chestplate")
  assert.deepStrictEqual({ ...bag() }, { "Iron Bow": 1, "Iron Pickaxe": 1 })
  clean(s)
})

test("コア防衛戦の建築: 自分のブロックを空いた場所にだけ置ける、部屋は壊せない、爆発と片付け", () => {
  const s = fresh()
  const c = startGame(s, "core_defense_4team", 8)
  const a = c.arena
  const f = a.center.map(Math.floor)
  const [p] = team(c, 0)
  const [q] = team(c, 1)
  const at = [f[0] + 4, f[1], f[2]]
  assert.strictEqual(s.change(p, at, "Red Wool"), true)
  assert.strictEqual(s.change(p, [at[0], at[1] + 1, at[2]], "Stone Bricks"), true)
  assert.strictEqual(s.change(p, [at[0] + 1, at[1], at[2]], "Blue Wool"), false, "他チームの色")
  assert.strictEqual(s.change(p, [at[0] + 1, at[1], at[2]], "Obsidian"), false)
  assert.strictEqual(s.change(p, [at[0], at[1] + 4, at[2]], "Red Wool"), false, "高すぎる")
  assert.strictEqual(s.change(p, a.spawns[1].map(Math.floor), "Red Wool"), false, "復活地点")
  assert.strictEqual(s.change(p, a.shops[1].map(Math.floor), "Red Wool"), false, "ショップ")
  assert.strictEqual(s.change(p, [f[0] + a.half + 1, f[1], f[2]], "Red Wool"), false, "部屋の外")
  assert.strictEqual(s.change(p, [f[0], f[1] - 1, f[2]], "Air"), false, "床")
  assert.strictEqual(s.explode([f[0], f[1] - 1, f[2]]), false)
  assert.strictEqual(s.explode([at[0], at[1] + 1, at[2]]), false, "強化ブロックは爆発に耐える")
  assert.strictEqual(s.explode(at), true)
  assert.strictEqual(s.explode(a.cores[1].map(Math.floor)), false)
  assert.strictEqual(s.change(q, [at[0], at[1] + 1, at[2]], "Air"), true, "敵の置いたブロックも壊せる")
  assert.strictEqual(s.change(p, at, "Red Wool"), true)
  assert.strictEqual(s.change(p, [at[0], at[1], at[2] + 1], "Stone Bricks"), true)
  kill(s, q, p)
  assert.strictEqual(s.change(p, [at[0], at[1], at[2] + 2], "Red Wool"), false, "倒されている間")
  for (const x of [...s.ev("M.alive")].filter((x) => c.teamOf(x) > 1)) s.leave(x)
  s.step(10)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual(aliveNow(s), [...team(c, 0), ...team(c, 1)].sort())
  roomIsClean(s, "coreDefense")
  assert.strictEqual(s.change(aliveNow(s)[0], at, "Red Wool"), false)
  clean(s)
})

test("コア防衛戦: 180 秒の時間切れは コアの HP -> 残り人数 の下位 2 チームが脱落", () => {
  const s = fresh()
  const c = startGame(s, "core_defense_4team", 12)
  const t0 = s.t
  const T = [0, 1, 2, 3].map((i) => team(c, i))
  const set = [4, 9, 4, 2]
  set.forEach((n, i) => { c.data.hp[i] = n })
  s.leave(T[0][0])                                          // 赤と黄はコアが同じ 4。人数は赤 2、黄 3
  s.until(() => s.t - t0 >= 179900, 190)
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  s.step(4)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual(aliveNow(s), [...T[1], ...T[2]].sort())
  clean(s)
})

test("KOTH: 最多の 1 チームだけ加算、同数は加算なし、床の色、ノックバック棒、復活、下位 2 チームが脱落", () => {
  const s = fresh()
  const c = startGame(s, "koth_4team", 8)
  const t0 = s.t
  const a = c.arena
  const T = [0, 1, 2, 3].map((i) => team(c, i))
  const home = {}
  for (const p of T.flat()) home[p] = s.players[p].pos.slice()
  const floor = () => s.block(a.center[0], a.center[1] - 1, a.center[2])
  assert.strictEqual(floor(), "White Neon")
  assert.deepStrictEqual([s.players[T[2][0]].inv[0], s.players[T[2][0]].inv[1], s.players[T[2][0]].inv[46]], ["Iron Sword", "Stick", "Yellow Wood Helmet"])
  const on = (p, dx, dz) => { s.players[p].pos = [a.center[0] + dx, a.center[1], a.center[2] + dz] }
  s.until(() => (s.t - t0) % 1000 === 500, 3)
  on(T[1][0], 2.4, 0)
  s.step(40)
  assert.deepStrictEqual([...c.teamScore], [0, 2, 0, 0])
  assert.strictEqual(floor(), "Blue Neon")
  on(T[3][0], -1, 1)
  s.step(40)
  assert.deepStrictEqual([...c.teamScore], [0, 2, 0, 0], "同数は加算なし")
  assert.strictEqual(floor(), "White Neon")
  assert.ok(status(c).includes("競合中"))
  on(T[3][1], 1, 1)
  s.step(20)
  assert.deepStrictEqual([...c.teamScore], [0, 2, 0, 1])
  assert.ok(status(c).startsWith("赤  0 ポイント / 青  2 ポイント / 黄  0 ポイント / 緑  1 ポイント / 緑チームが占領中"), status(c))
  // エリアの外 (2.5 マスより外) は数えない
  on(T[3][0], 2.8, 0); on(T[3][1], 0, -2.8); on(T[1][0], 5, 0)
  s.step(20)
  assert.strictEqual(c.teamScore.reduce((x, y) => x + y), 3)
  // 棒は突き飛ばすだけ、味方には効かない
  const hp = s.players[T[1][0]].hp
  const x0 = s.players[T[1][0]].pos.slice()
  assert.strictEqual(s.hit(T[3][0], T[1][0], 5, "Stick"), false)
  assert.ok(s.players[T[1][0]].hp === hp && Math.hypot(s.players[T[1][0]].pos[0] - x0[0], s.players[T[1][0]].pos[2] - x0[2]) > 0.3)
  const y0 = s.players[T[3][1]].pos.slice()
  s.hit(T[3][0], T[3][1], 5, "Stick")
  assert.deepStrictEqual(s.players[T[3][1]].pos, y0)
  kill(s, T[3][0], T[1][0])
  s.step(65)
  assert.ok(Math.hypot(s.players[T[1][0]].pos[0] - a.spawns[1][0], s.players[T[1][0]].pos[2] - a.spawns[1][2]) < 3)
  assert.strictEqual(s.players[T[1][0]].inv[1], "Stick")
  s.until(() => s.t - t0 >= 89900, 100)
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  s.step(4)
  assert.strictEqual(s.ev("M.phase"), "INTER")
  assert.deepStrictEqual(aliveNow(s), [...T[1], ...T[3]].sort())
  s.step(5)
  roomIsClean(s, "koth")
  clean(s)
})

test("KOTH: ボーダー同点は該当チームだけでサドンデス。全チーム 0 点でも、誰も乗らなくても決まる", () => {
  // [赤, 青, 黄, 緑] の点 -> 確定するチーム、サドンデスのチーム
  for (const [score, sure, tied] of [[[5, 3, 3, 1], [0], [1, 2]], [[0, 0, 0, 0], [], [0, 1, 2, 3]], [[4, 4, 4, 0], [], [0, 1, 2]], [[7, 2, 2, 2], [0], [1, 2, 3]]]) {
    for (const idle of [false, true]) {
      const s = fresh()
      const c = startGame(s, "koth_4team", 8)
      const t0 = s.t
      const T = [0, 1, 2, 3].map((i) => team(c, i))
      s.until(() => s.t - t0 >= 89000, 100)
      score.forEach((n, i) => { c.teamScore[i] = n })
      s.step(24)
      assert.strictEqual(s.ev("M.phase"), "PLAY")
      const d = c.data
      assert.deepStrictEqual([[...d.sudden.sure].sort(), [...d.sudden.tied].sort()], [sure, tied])
      for (let i = 0; i < 4; i++) assert.strictEqual(s.ev("P")[T[i][0]].zone, tied.includes(i) ? "stage" : "deck")
      s.step(70)
      const want = new Set(sure)
      if (!idle) for (const i of [...tied].reverse()) {
        if (s.ev("M.phase") !== "PLAY") break
        s.players[T[i][0]].pos = c.arena.center.slice()
        s.step(25)
        want.add(i)
      } else s.until(() => s.ev("M.phase") !== "PLAY", 50, "延長の終了")
      assert.strictEqual(s.ev("M.phase"), "INTER")
      const left = new Set(aliveNow(s).map((p) => c.teamOf(p)))
      assert.strictEqual(left.size, 2)
      for (const i of sure) assert.ok(left.has(i))
      for (const i of left) assert.ok(sure.includes(i) || tied.includes(i))
      if (!idle) assert.deepStrictEqual([...left].sort(), [...want].sort())
      assert.strictEqual(s.ev("M.alive.length"), 4)
      s.step(5)
      roomIsClean(s, "koth")
      clean(s)
    }
  }
})

test("チーム戦: 相手チームが全員退出したらその場で決着し、復活待ちや結果待ちの退出でも止まらない", () => {
  for (const [id, n] of [["tug_of_war", 6], ["capture_the_flag", 6], ["team_pvp", 6], ["core_defense_4team", 8], ["koth_4team", 8]]) {
    const s = fresh()
    const c = startGame(s, id, n)
    const k = c.teams.length
    s.step(80)
    if (id !== "tug_of_war") {
      kill(s, team(c, 0)[0], team(c, k - 1)[0])
      s.step(3)
    }
    const stay = k === 2 ? [0] : [0, 1]
    for (const p of [].concat(...c.teams.map((t, i) => (stay.includes(i) ? [] : [...t])))) s.leave(p)
    s.step(3)
    assert.strictEqual(s.ev("M.phase"), "INTER", id)
    assert.deepStrictEqual(aliveNow(s), [].concat(...stay.map((i) => team(c, i))).sort(), id)
    s.step(20)
    roomIsClean(s, c.game.arena)
    clean(s)
  }
})

test("最終戦 1対1 PvP: ダイヤの剣、鉄防具、弓、矢 16、回復 2。倒れたら決着", () => {
  const s = fresh()
  fill(s, 4)
  s.until(() => s.ev("M.phase") === "INTER", 60)
  s.ev("M").forced = "final_pvp"
  s.leave("p3"); s.leave("p4")
  s.until(() => s.ev("M.phase") === "PLAY", 30)
  const inv = s.players.p1.inv
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => inv[i] + " " + s.players.p1.amt[i]), ["Diamond Sword 1", "Iron Bow 1", "Instant Healing Potion 2", "Arrow 16"])
  assert.deepStrictEqual([46, 47, 48, 49, 50].map((i) => inv[i].split(" ")[0]), ["Iron", "Iron", "Iron", "Iron", "Iron"])
  s.step(80)
  kill(s, "p2", "p1")
  s.step(2)
  assert.strictEqual(s.ev("M.winner"), "p2")
  clean(s)
})

test("最終戦 アスレ: 1 人 1 レーン、PvP なし、落下で直前の CP へ即復帰、先に金ブロックを踏んだ方が優勝", () => {
  const s = fresh()
  s.join("p1"); s.join("p2"); s.join("p3"); s.join("p4")
  s.until(() => s.ev("M.phase") === "INTER", 60)
  s.ev("M").forced = "final_parkour"
  s.leave("p3"); s.leave("p4")
  s.until(() => s.ev("M.phase") === "PLAY", 30)
  const c = s.ev("M.ctx")
  const a = c.arena
  const lane = (p, q) => [q[0], q[1], q[2] + c.data.lane[p]]
  assert.deepStrictEqual([c.data.lane.p1, c.data.lane.p2].sort((x, y) => x - y), [-6, 6])
  for (const p of ["p1", "p2"]) assert.ok(Math.abs(s.players[p].pos[2] - lane(p, a.start)[2]) <= 1)
  assert.strictEqual(s.hit("p1", "p2", 10), false)
  goTo(s, "p1", lane("p1", a.checkpoints[0]))
  assert.strictEqual(s.mid("p1")[0], "チェックポイント 1/2")
  goTo(s, "p1", [a.start[0] + 30, a.fallY - 0.2, a.start[2]])
  assert.deepStrictEqual(s.players.p1.pos, lane("p1", a.checkpoints[0]))
  goTo(s, "p1", lane("p1", a.checkpoints[1]))
  goTo(s, "p1", [a.start[0] + 60, a.fallY - 0.2, a.start[2]])
  assert.deepStrictEqual(s.players.p1.pos, lane("p1", a.checkpoints[1]))
  assert.strictEqual(s.ev("M.phase"), "PLAY")
  goTo(s, "p2", lane("p2", a.goal))
  s.step(1)
  assert.strictEqual(s.ev("M.phase"), "WIN")
  assert.strictEqual(s.ev("M.winner"), "p2")
  clean(s)
})

test("!next で次のゲームを指定できる", () => {
  const s = fresh()
  s.join("owner", { dbId: "db_owner" })
  fill(s, 4)
  s.step(30)
  s.say("owner", "!next nothing")
  assert.ok(s.chat.some((c) => c[0] === "owner" && /bomb_tag, parkour_race, knockout, auto_maze, pvp_survival/.test(c[1])))
  s.say("owner", "!next auto_maze")
  s.say("owner", "!start")
  assert.strictEqual(s.ev("M.next.game.id"), "auto_maze")
  assert.strictEqual(s.ev("M.forced"), "")
})

if (require.main === module) {
  let fail = 0
  // 名前の一部を渡すと、そのテストだけ実行する。--part 1/4 なら 4 分割した 1 つ目だけ (同時に動かすと速い)
  const only = process.argv[2] === "--part" ? "" : process.argv[2]
  const [part, parts] = process.argv[2] === "--part" ? process.argv[3].split("/").map(Number) : [1, 1]
  for (const [i, [name, fn]] of TESTS.entries()) {
    if ((only && !name.includes(only)) || i % parts !== part - 1) continue
    try {
      const t0 = Date.now()
      fn()
      console.log("OK    " + name + "  (" + ((Date.now() - t0) / 1000).toFixed(1) + " 秒)")
    } catch (e) {
      fail++
      console.log("FAIL  " + name + "\n      " + (e.stack || e).split("\n").slice(0, 6).join("\n      "))
    }
  }
  console.log(fail ? fail + " 件失敗" : "すべて成功")
  process.exit(fail ? 1 : 0)
}
