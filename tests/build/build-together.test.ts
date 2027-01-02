/**
 * Build mode itself, one for each player, over one real room (#542). open-building.test.ts holds
 * the room's rules; this holds what a player's own game does with them. Each case is a fault a
 * player would meet:
 *  - undo taking away, or bringing back, what somebody else did;
 *  - friends' work missing, doubled or nameless when whoever started the world opens it again;
 *  - somebody else's world saved into a guest's browser;
 *  - a refused piece left standing on the screen of whoever tried it;
 *  - the world remade for every stroke of somebody else's brush;
 *  - a column coming down on a vehicle because the floor over it was taken away;
 *  - Remove taking the lowest floor of a tower when the top one was pointed at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Room } from '../../server/room'
import { BUILD_SPAN_MOST, buildEveryone } from '../../shared/buildState'
import { params } from '../../shared/params'
import type { BrushMark } from '../../src/build/brushGlow'
import { BuildMode, type BuildHost } from '../../src/build/BuildMode'
import { MAX_PIECES, PIECE_KINDS, STOREY, pieceTops } from '../../src/build/playerBase'
import { RoomBuild } from '../../src/build/roomBuild'
import { decodeBase, encodeBase } from '../../src/build/shareBase'
import { STENCILS } from '../../src/world/terrain/stencils'
import { MAX_DRY_POCKETS } from '../../src/world/water/dryPocket'
import { joinRoom } from './joinRoom'

/** As much of a page as the Build card needs: it is made and labelled, never drawn. */
class El {
  children: El[] = []; dataset: Record<string, string> = {}; attributes: Record<string, string> = {}
  classes = new Set<string>(); hidden = false; disabled = false; inert = false; checked = false; open = false; title = ''; type = ''; innerHTML = ''
  style = { setProperty: () => {} }
  private words = ''; private heard: [string, (e: unknown) => void][] = []
  classList = {
    add: (c: string) => { this.classes.add(c) }, remove: (c: string) => { this.classes.delete(c) }, contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on = !this.classes.has(c)) => { if (on) this.classes.add(c); else this.classes.delete(c) },
  }
  get className(): string { return [...this.classes].join(' ') }
  set className(v: string) { this.classes = new Set(v.split(' ')) }
  get textContent(): string { return this.words + this.children.map(c => c.textContent).join('') }
  set textContent(v: string) { this.words = v; this.children = [] }
  append(...kids: El[]) { this.children.push(...kids) }
  replaceChildren(...kids: El[]) { this.children = kids }
  querySelector(css: string): El | null { return this.children.find(c => c.classes.has(css.slice(1))) ?? null }
  setAttribute(k: string, v: string) { this.attributes[k] = v }
  addEventListener(type: string, run: (e: unknown) => void) { this.heard.push([type, run]) }
  click() { for (const [type, run] of this.heard) if (type === 'click') run({ stopPropagation() {} }) }
  contains() { return false } blur() {} remove() {} getBoundingClientRect() { return { left: 0, top: 0, width: 1, height: 1 } }
}

const KEY = 'alpine:7:3'
let clock = 0
let room: Room
/** Whose page is running: their storage and their frames. */
let page: { store: Map<string, string>; frames: (() => void)[] }
const [PAD, GATE, TERRACE] = ['pad', 'gate', 'terrace'].map(id => PIECE_KINDS.find(k => k.id === id)!)

/** How high a vehicle's middle is over what its wheels stand on, m. */
const REST = 0.9

interface Fold { grid: El }
interface Dock { resting: El[]; cameraRow: El; cancelHint: El; toolButtons: Record<string, El>; hint: El; summary: string; shelves: Map<string, Fold>; everyone: { element: El; checked: boolean }; tool: string; kind: unknown; brushRadius: number; choose(k: unknown): void; chooseBrush(b: unknown): void; pick: () => unknown; stroke: unknown }

function player(name: string, token: string, store = new Map<string, string>(), online = true, ground = 30, sea = -Infinity) {
  const mine = { store, frames: [] as (() => void)[] }
  const on = <T>(run: () => T): T => { const was = page; page = mine; try { return run() } finally { page = was } }
  const copy = new RoomBuild()
  const me = { key: KEY, vehicle: { x: 900, y: 31, z: 900 }, bots: [] as { x: number; y: number; z: number }[], reshaped: 0,
    /** How high each thing in this player's world stands. */
    standing: [] as number[],
    /** How often strokes were drawn ahead of the ground, and the one growing under a held brush the last time. */
    drawn: 0, held: null as { a: number } | null,
    /** How high every floor of it is. */
    floors: [] as number[],
    /** The Build card in the side panel, whether it is open, and whether its camera flies. */
    card: false, open: false, flying: false, holds: true, preview: null as Parameters<BuildHost['setPreview']>[0],
    /** What the brush lights, and how often its light was asked for. */
    lit: null as BrushMark | null, asked: 0,
    /** Something stands wherever the cursor is, so the ground there keeps its shape. */
    stands: false,
    /** A base of this world waits for a vehicle (#1507). */
    waits: false,
    /** How high the ground is, for this player's version of the game, and whether it has caught up with their brush. */
    ground, made: true,
    /** What this browser was told of the village here each time it kept one: whether anything stands. */
    told: [] as boolean[],
    /** How much it climbs for every metre east. */
    slope: 0,
    /** Where the sea stands at rest, and how far the wave now passing is over that. */
    sea, wave: 0 }
  let net: ReturnType<typeof joinRoom> | null = null, started = false
  const rebuilt: (() => void)[] = []
  const host: BuildHost = {
    canvas: new El() as never, camera: new THREE.PerspectiveCamera(), room: copy,
    heightAt: x => me.ground + x * me.slope, groundMadeWith: () => me.made, liquidHeightAt: () => me.sea + me.wave, liquidLevelAt: () => me.sea, liquidCrestAt: () => me.sea + 1.2, look: () => 0, worldKey: () => me.key, kept: stands => { me.told.push(stands) }, playing: () => true, touch: () => false,
    setPlayerBases: placements => {
      me.standing = placements.map(p => p.y)
      me.floors = placements.flatMap(p => p.plan!.primitives.flatMap(q => q.kind === 'deck' ? Math.round((p.y + q.y) * 100) / 100 : [])).sort((a, b) => a - b)
    }, setPreview: p => { me.preview = p }, movePreview: () => {}, showBrush: at => { me.lit = at; me.asked++ }, groundHeld: () => me.stands,
    onWorldRebuilt: run => { rebuilt.push(run); return () => {} }, basesWait: () => me.waits,
    card: body => { me.card = body !== null; if (!body) me.open = false }, cardOpen: () => me.open,
    buildCamera: reach => { me.flying = reach !== null }, buildCameraHolds: () => me.holds, moveCamera: () => {}, aimCamera: () => {},
    solo: () => !net, reshape: () => { me.reshaped++ }, drawStrokes: held => { me.drawn++; me.held = held }, vehicle: () => me.vehicle, others: () => me.bots, bots: () => me.bots, worldSize: () => 4096,
    // A foundation: the ground it buried is shut in under its floor (built-solid.test.ts asks real ones).
    vehicleRest: () => REST, solidAt: (x, y, z) => Math.hypot(x, z) < 8 && y - REST < (me.standing[0] ?? -Infinity),
    arriveAt: (x, y, z) => { me.vehicle = { x, y: y + REST, z } }, carryTo: y => { me.vehicle = { ...me.vehicle, y } },
  }
  const mode = on(() => new BuildMode(host)), dock = mode as unknown as Dock
  const join = () => { net = joinRoom(room, name, true, token, copy, token.slice(0, 1).repeat(32)) }
  if (online) on(join)
  /** The card is opened by its header and seen open a frame later. */
  const openCard = () => {
    if (!me.open) { me.open = true; for (const run of mine.frames.splice(0)) run() }
    if (!mode.isActive) dock.toolButtons.mode.click()
  }
  const at = (x: number, z: number) => { dock.pick = () => ({ x, y: 30, z }) }
  return {
    mode, dock, copy, me, store, on, rebuilt,
    get net() { return net! },
    /** One frame of this player's game, after what the room has said. */
    frame: () => on(() => { net?.pump(); for (const run of mine.frames.splice(0)) run() }),
    build: (x: number, z = 0, kind = PAD) => on(() => { openCard(); if (dock.tool !== 'place' || dock.kind !== kind) dock.choose(kind); at(x, z); mode.act() }),
    /** Press and let go of a Land brush, by its place in the fold. */
    brush: (x: number, z: number, card = 0) => on(() => {
      openCard()
      if (dock.tool !== 'land' || card !== last) { dock.shelves.get('Land')!.grid.children[card].click(); last = card }
      at(x, z); mode.act()
    }),
    undo: () => on(() => mode.undo()), redo: () => on(() => mode.redo()), clear: (who?: string) => on(() => mode.clear(who)),
    leave: () => { room.disconnect(net!.peer); net = null; on(() => copy.onClose()) },
    drop: () => { started = net!.drop() },
    /** Back from a dropped connection, as net/index.ts says hello. `old`: a game from before it said who started the world. */
    back: (old = false) => on(() => { net = joinRoom(room, name, true, token, copy, token.slice(0, 1).repeat(32), { [buildEveryone.def.id]: buildEveryone.value }, old ? {} : { startedWorld: started }) }),
    xs: () => mode.pieces.map(p => p.x),
  }
}
let last = -1
type Player = ReturnType<typeof player>
/** Everybody plays for a while: frames, sends and answers. */
const play = (ms: number, ...who: Player[]) => { for (let t = 0; t < ms; t += 50) { clock += 50; vi.advanceTimersByTime(50); for (const w of who) w.frame() } }
const kept = (who: Player, half = 'mira.build.v1:') => JSON.parse(who.store.get(half + KEY) ?? 'null')
/** Everybody's own copy of the setting follows the room (net/index.ts). */
const open = (who: Player, on = true) => { who.net.peer && room.receive(who.net.peer, JSON.stringify({ type: 'param', id: buildEveryone.def.id, value: on })); params.set(buildEveryone.def.id, on, 'remote') }

const HOST = 'host-token-0123456789abcdef', SAM = 'sam-token-0123456789abcdefg', ANN = 'ann-token-0123456789abcdefg'

beforeEach(() => {
  vi.useFakeTimers()
  clock = 100_000; last = -1
  room = new Room('build', { now: () => clock })
  page = { store: new Map(), frames: [] }
  const doc = { createElement: () => new El(), documentElement: new El(), body: new El() }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', { addEventListener: () => {}, dispatchEvent: () => {} })
  vi.stubGlobal('HTMLElement', El)
  vi.stubGlobal('localStorage', { getItem: (k: string) => page.store.get(k) ?? null, setItem: (k: string, v: string) => { page.store.set(k, v) }, removeItem: (k: string) => { page.store.delete(k) } })
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => page.frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  // A wait ends on the page that began it.
  const wait = setTimeout
  vi.stubGlobal('setTimeout', (run: () => void, ms: number) => { const mine = page; return wait(() => { const was = page; page = mine; try { run() } finally { page = was } }, ms) })
})
afterEach(() => { params.set(buildEveryone.def.id, false, 'remote'); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('a base that came in a link (#877)', () => {
  const LINK = encodeBase({ v: 1, n: 1, pieces: [0, 40, 80].map((x, i) => ({ id: i + 1, k: 'pad', x, y: 30, z: 0, r: 0, s: 1, g: 1 as const })) })
  const hold = (who: Player) => who.on(() => { Object.assign(who.mode, { linked: decodeBase(LINK) }); (who.dock as unknown as { chooseLinked(): void }).chooseLinked() })
  const set = (who: Player, x: number) => who.on(() => { who.dock.pick = () => ({ x, y: 30, z: 0 }); who.mode.act() })

  it('goes down as one step that one undo takes back, and everybody sees it', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    host.build(500); play(800, host, sam)
    hold(host); set(host, 0); play(1500, host, sam)
    for (const who of [host, sam]) expect(new Set(who.xs())).toEqual(new Set([500, -40, 0, 40]))
    host.undo(); play(1500, host, sam)
    for (const who of [host, sam]) expect(who.xs()).toEqual([500])
  })

  it('is not set down on a vehicle, nor all or part of it where there is no room left', () => {
    const host = player('Host', HOST)
    host.build(500); play(400, host)
    hold(host); host.me.vehicle = { x: 40, y: 31, z: 0 }
    set(host, 0); play(400, host)
    expect(host.xs()).toEqual([500])
    host.me.vehicle = { x: 900, y: 31, z: 900 }
    for (let i = 0; i < MAX_PIECES - 3; i++) host.build(-1500 + (i % 60) * 30, 300 + Math.floor(i / 60) * 30)
    play(6000, host)
    const before = host.xs().length
    expect(before).toBe(MAX_PIECES - 2)
    hold(host); set(host, 0); play(1500, host)
    expect(host.xs().length).toBe(before)
  })
})

describe('seabed domes', () => {
  it('stop at as many as the world can keep dry, one at a time or out of a link', () => {
    const dome = (id: number) => ({ id, k: 'seabed', x: id * 120 - 1100, y: 0, z: 0, r: 0, s: 1, g: 1 as const })
    const most = Array.from({ length: MAX_DRY_POCKETS - 1 }, (_, i) => dome(i + 1))
    const store = new Map([['mira.build.v1:' + KEY, JSON.stringify({ v: 1, n: most.length + 1, pieces: most })]])
    const host = player('Host', HOST, store, false, 0, 70), kind = PIECE_KINDS.find(k => k.id === 'seabed')!
    Object.assign((host.mode as unknown as { host: BuildHost }).host, { liquidKindAt: () => 'water' })
    const link = () => host.on(() => {
      if (host.dock.tool !== 'linked') (host.dock as unknown as { chooseLinked(): void }).chooseLinked()
      host.dock.pick = () => ({ x: 1000, y: 0, z: -300 }); host.mode.act()
    })
    expect(host.mode.pieces).toHaveLength(MAX_DRY_POCKETS - 1)
    host.build(1000, 300, kind); play(400, host)
    expect(host.mode.pieces, 'the last one there is air for').toHaveLength(MAX_DRY_POCKETS)
    host.build(1000, -300, kind); play(400, host)
    expect(host.mode.pieces, 'a dome that would stand full of water').toHaveLength(MAX_DRY_POCKETS)
    Object.assign(host.mode, { linked: decodeBase(encodeBase({ v: 1, n: 1, pieces: [dome(1)] })) })
    link()
    expect(host.mode.pieces, 'the same out of a link').toHaveLength(MAX_DRY_POCKETS)
    // With one gone there is air for it again.
    host.undo(); play(400, host)
    expect(host.mode.pieces).toHaveLength(MAX_DRY_POCKETS - 1)
    link()
    expect(host.mode.pieces, 'after one was taken back').toHaveLength(MAX_DRY_POCKETS)
    expect(host.mode.pieces.some(p => p.z < -200)).toBe(true)
  })
})

describe('undo while others build', () => {
  it('takes back this player\'s own work and nobody else\'s, both ways', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    host.build(0); play(800, host, sam)
    open(host); play(200, host, sam)
    host.build(100); sam.build(200); play(1500, host, sam)
    expect(sam.xs()).toEqual(host.xs())
    expect(new Set(sam.xs())).toEqual(new Set([0, 100, 200]))
    host.undo(); play(1500, host, sam)
    for (const who of [host, sam]) expect(new Set(who.xs())).toEqual(new Set([0, 200]))
    host.redo(); play(1500, host, sam)
    sam.undo(); play(1500, host, sam)
    for (const who of [host, sam]) expect(new Set(who.xs())).toEqual(new Set([0, 100]))
    // Nothing of Sam's left to undo, and an undo does not reach the host's work.
    sam.undo(); play(500, host, sam)
    expect(new Set(host.xs())).toEqual(new Set([0, 100]))
    // The host takes Sam's piece away: Sam's redo and undo do not bring it back.
    sam.redo(); play(1500, host, sam)
    host.on(() => { (host.mode as unknown as { commit(p: unknown): void }).commit(host.mode.pieces.filter(p => p.x !== 200)) })
    play(1500, host, sam)
    sam.undo(); sam.redo(); play(1500, host, sam)
    for (const who of [host, sam]) expect(new Set(who.xs())).toEqual(new Set([0, 100]))
  })

  it('tells the lobby where a village stands while it does, on the device of whoever started the world and no other', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); play(200, host, sam)
    sam.build(200); play(3000, host, sam)
    expect(host.me.told.at(-1), "a friend's piece alone").toBe(true)
    host.on(() => { (host.mode as unknown as { commit(p: unknown): void }).commit([]) }); play(3000, host, sam)
    expect(host.me.told.at(-1), 'emptied again').toBe(false)
    host.brush(400, 0); play(3000, host, sam)
    expect(host.me.told.at(-1), 'a hill and no piece').toBe(true)
    // Taken back as well for the tests after this one: the browsers of one file share the ground they remember (landStore.ts).
    host.undo(); play(3000, host, sam)
    expect(host.me.told.at(-1), 'the hill taken back').toBe(false)
    expect(sam.me.told).toEqual([])
  })

  it('never takes the world a host moves to for the village they leave, with a friend\'s edit still to be kept', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); play(200, host, sam)
    host.build(0); play(3000, host, sam)
    expect(host.me.told.at(-1)).toBe(true)
    const before = host.me.told.length
    sam.build(200); play(300, host, sam)
    for (const who of [host, sam]) who.me.key = 'desert:9:1'
    play(3000, host, sam)
    // It may say that nothing stands in the new world, which is so. That the village does would make the new world the way back.
    expect(host.me.told.slice(before), 'the new world is never called a village').not.toContain(true)
    expect(kept(host).pieces.map((p: { x: number }) => p.x), "the friend's piece is kept in the old one").toEqual([0, 200])
  })

  it('gives back to a friend what the host had taken from them, one piece or the whole world', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    const leave = (who: Player, stays: (x: number) => boolean) => { who.on(() => { (who.mode as unknown as { commit(p: unknown): void }).commit(who.mode.pieces.filter(p => stays(p.x))) }); play(3000, host, sam) }
    const take = (who: Player, x: number) => leave(who, at => at !== x)
    open(host); play(200, host, sam)
    // Enough that all of it would go to the room as one whole build (WHOLE_ABOVE).
    for (let i = 0; i < 70; i++) host.build(-1500 + i * 30, 600)
    play(3000, host, sam)
    sam.build(100); sam.build(200); play(1500, host, sam)
    const all = host.xs().length
    take(host, 100)
    host.undo(); play(1500, host, sam)
    expect(sam.xs().length).toBe(all)
    leave(host, () => false)
    expect(sam.xs()).toEqual([])
    host.undo(); play(6000, host, sam)
    for (const who of [host, sam]) expect(new Set(who.xs()).size).toBe(all)
    // Theirs again, so they can take it away, and still nothing of the host's.
    take(sam, 100); take(sam, 200); take(sam, -1500)
    for (const who of [host, sam]) { expect(who.xs()).not.toContain(100); expect(who.xs()).not.toContain(200); expect(who.xs()).toContain(-1500) }
  })

  it('takes a piece the room refuses off the screen, with no step left to undo', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); host.build(0); play(1000, host, sam)
    // Closed a moment before Sam's game hears of it.
    open(host, false); params.set(buildEveryone.def.id, true, 'remote')
    sam.build(200)
    expect(sam.xs()).toEqual([0, 200])
    play(1500, host, sam)
    expect(sam.xs()).toEqual([0])
    expect(sam.dock.toolButtons.undo.disabled).toBe(true)
    expect(sam.dock.hint.textContent).toContain('Only the player who started this world')
    // Once their own game knows, it offers no building.
    params.set(buildEveryone.def.id, false, 'remote'); play(200, sam)
    sam.build(300); play(1500, host, sam)
    expect(host.xs()).toEqual([0])
  })
})

describe('a world friends built in', () => {
  it('is kept in the browser of whoever started it, with names, and in nobody else\'s', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); host.build(0); play(1000, host, sam)
    sam.build(200); sam.brush(600, 600); play(4000, host, sam)
    expect(kept(host).pieces.map((p: { x: number }) => p.x)).toEqual([0, 200])
    expect(kept(host, 'mira.land.v1:').length).toBe(1)
    expect(kept(host, 'mira.makers.v1:')).toMatchObject({ names: ['Sam'], p: [0, 1], s: [1] })
    expect([...sam.store.keys()].filter(k => k.startsWith('mira.'))).toEqual([])
  })

  it('comes back whole when they reload into it, and when everybody has gone home in between', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); host.build(0); play(1000, host, sam)
    sam.build(200); play(4000, host, sam)
    // A reload: the page goes with an edit still waiting to be sent.
    host.build(100); host.build(-100)
    room.disconnect(host.net.peer)
    const again = player('Host', HOST, host.store)
    play(4000, again, sam)
    for (const who of [again, sam]) expect(who.xs().slice().sort((a, b) => a - b)).toEqual([-100, 0, 100, 200])
    expect(kept(again, 'mira.makers.v1:').names).toEqual(['Sam'])
    // Everybody leaves, the room forgets, and another day they open it alone.
    sam.leave(); again.leave()
    clock += 3_600_000; room.tick()
    room = new Room('build', { now: () => clock })
    params.set(buildEveryone.def.id, false, 'remote')
    const later = player('Host', HOST, host.store), ann = player('Ann', ANN)
    play(3000, later, ann)
    expect(ann.xs().slice().sort((a, b) => a - b)).toEqual([-100, 0, 100, 200])
    expect(ann.copy.maker(ann.mode.pieces.find(p => p.x === 200)!)?.name).toBe('Sam')
    expect(kept(later).pieces.length).toBe(4)
    expect(kept(later, 'mira.makers.v1:').names).toEqual(['Sam'])
  })

  it('clears one person\'s work at a time, and a guest only their own', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); host.build(0); host.build(100); play(1000, host, sam)
    sam.build(200); sam.brush(600, 600); play(1500, host, sam)
    host.clear(); play(1500, host, sam)
    for (const who of [host, sam]) expect(who.xs()).toEqual([200])
    host.undo(); play(1500, host, sam)
    expect(new Set(sam.xs())).toEqual(new Set([0, 100, 200]))
    host.clear(); host.clear('Sam'); play(2500, host, sam)
    for (const who of [host, sam]) expect(who.xs()).toEqual([])
    expect(sam.copy.land(KEY)).toEqual([])
    // A guest's Clear reaches only their own, whoever's they name.
    host.build(0); play(1000, host, sam); sam.build(200); play(1000, host, sam)
    sam.clear('Host'); sam.clear(); play(1500, host, sam)
    expect(host.xs()).toEqual([0])
    expect(sam.dock.toolButtons.clear.disabled).toBe(true)
  })

  it('goes with its builder to another world and back', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); host.build(0); play(1000, host, sam)
    sam.build(200); play(1000, host, sam)
    for (const who of [host, sam]) who.me.key = 'desert:9:1'
    play(1000, host, sam)
    expect(sam.xs()).toEqual([])
    host.build(50); sam.build(80); play(1500, host, sam)
    expect(new Set(host.xs())).toEqual(new Set([50, 80]))
    for (const who of [host, sam]) who.me.key = KEY
    play(1500, host, sam)
    expect(sam.xs()).toEqual([0, 200])
    expect(kept(host, 'mira.makers.v1:').names).toEqual(['Sam'])
  })
})

// A release seats everybody still on the old one in a room of its own, new and empty, in the order they reconnect.
describe('a deploy while friends build', () => {
  const sorted = (who: Player) => who.xs().slice().sort((a, b) => a - b)
  const village = () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); host.build(0); play(1000, host, sam)
    sam.build(200); play(4000, host, sam)
    host.drop(); sam.drop()
    room = new Room('build', { now: () => clock })
    play(300, host, sam)
    return { host, sam }
  }

  it.each([['whoever started the world', true], ['a friend', false]])('leaves the village standing, and theirs to build in, when %s is back first', (_, hostFirst) => {
    const { host, sam } = village()
    const [first, second] = hostFirst ? [host, sam] : [sam, host]
    // The other is a good while behind: longer than a browser waits before it keeps what it is shown.
    first.back(); play(4000, first)
    second.back(); play(6000, host, sam)
    for (const who of [host, sam]) expect(sorted(who)).toEqual([0, 200])
    expect(kept(host).pieces.length).toBe(2)
    expect([...sam.store.keys()].filter(k => k.startsWith('mira.'))).toEqual([])
    // Friends had been let in to build, and still are.
    host.build(100); sam.build(400); play(2000, host, sam)
    for (const who of [host, sam]) expect(sorted(who)).toEqual([0, 100, 200, 400])
    expect(kept(host, 'mira.makers.v1:').names).toEqual(['Sam'])
  })

  it('never writes the room of a friend who was given the world over what its maker\'s browser keeps', () => {
    const { host, sam } = village()
    sam.back(true); play(1000, sam)
    host.back(true); play(6000, host, sam)
    expect(kept(host).pieces.map((p: { x: number }) => p.x)).toEqual([0, 200])
    expect(kept(host, 'mira.makers.v1:').names).toEqual(['Sam'])
  })
})

describe('the Build card', () => {
  const pad = (who: Player) => who.dock.shelves.get('Foundations')!.grid.children[0]
  const open = (who: Player) => { who.me.open = true; play(100, who) }

  it('disables the camera and palette until Build Mode is on, and gives everything back on close', () => {
    const me = player('Me', HOST, undefined, false)
    play(100, me); open(me)
    expect([me.mode.isActive, me.me.flying]).toEqual([false, false])
    const tools = me.dock.toolButtons
    expect(tools.cam.disabled && me.dock.cameraRow.inert && me.dock.resting.every(part => part.inert)).toBe(true)
    me.on(() => { pad(me).click(); me.mode.act() })
    expect(me.dock.tool).toBe('none')
    me.on(() => tools.mode.click())
    expect(me.dock.resting.some(part => part.inert)).toBe(false)
    expect(me.dock.cameraRow.inert).toBe(false)
    me.on(() => pad(me).click())
    expect([me.mode.isActive, me.me.flying, me.dock.tool]).toEqual([true, true, 'place'])
    // Pressed again it is put down. The camera stays until its own switch or the card says otherwise.
    me.on(() => pad(me).click())
    expect([me.dock.tool, me.me.flying]).toEqual(['none', true])
    me.on(() => pad(me).click()); me.me.open = false; play(100, me)
    expect([me.mode.isActive, me.me.flying, me.dock.tool]).toEqual([false, false, 'none'])
    // Opened again it does not go on building by itself.
    open(me)
    expect([me.mode.isActive, me.me.flying]).toEqual([false, false])
  })

  it('shows a rejected ramp in red, never places it and lets Escape start a fresh span', () => {
    const me = player('Me', HOST, undefined, false)
    const ramp = PIECE_KINDS.find(k => k.id === 'span')!
    play(100, me)
    me.build(0, 0, ramp)
    me.dock.pick = () => ({ x: 4, y: 30, z: 0 })
    me.frame()
    expect(me.dock.cancelHint.hidden).toBe(false)
    expect(me.me.preview?.plan?.palette.deck).toMatch(/^#ff[0-4][0-9a-f][0-4][0-9a-f]$/i)
    me.on(() => me.mode.act())
    expect(me.mode.pieces).toHaveLength(0)
    expect(me.mode.cancelPlacement()).toBe(true)
    expect(me.me.preview).toBeNull()
    expect(me.dock.cancelHint.hidden).toBe(true)
    expect(me.mode.isActive).toBe(true)
    me.build(30, 0, ramp)
    expect(me.mode.pieces).toHaveLength(0)
    me.build(60, 0, ramp)
    expect(me.mode.pieces).toMatchObject([{ x: 30, x2: 60 }])
  })

  it('draws a ramp that reaches too far only as long as one may be, and says what is wrong with it', () => {
    const me = player('Me', HOST, undefined, false)
    const ramp = PIECE_KINDS.find(k => k.id === 'span')!
    play(100, me)
    me.build(0, 0, ramp)
    /** The far end is pointed at. What is drawn: its length, and how far its two ends differ in height. */
    const aim = (x: number, y = 30) => {
      me.dock.pick = () => ({ x, y, z: 0 })
      play(150, me)
      const drawn = me.me.preview!.plan!.primitives.find(p => p.kind === 'ramp' || p.kind === 'skybridge')!
      const [a, b] = drawn.kind === 'ramp' ? [drawn.points[0], drawn.points.at(-1)!] : drawn.kind === 'skybridge' ? [drawn.from, drawn.to] : []
      return { long: Math.hypot(b![0] - a![0], b![2] - a![2]), rise: Math.abs(b![1] - a![1]), says: me.dock.hint.textContent }
    }
    for (const x of [600, -600]) {
      const far = aim(x, 60)
      expect(far.long).toBeCloseTo(BUILD_SPAN_MOST, 3)
      // At the slope the player asked for, not with its far end pulled down or up.
      expect(far.rise).toBeCloseTo(30 * BUILD_SPAN_MOST / 600, 0)
      expect(far.says).toMatch(/^Too long/)
    }
    me.on(() => me.mode.act())
    expect(me.mode.pieces).toHaveLength(0)
    expect(aim(4).says).toMatch(/^Too short/)
    expect(aim(60, 90).says).toMatch(/^Too steep/)
    expect(aim(60, 32)).toMatchObject({ says: expect.stringMatching(/second end/) })
    // A vehicle stands where it would go: that is what the line says, not that the ramp is wrong.
    me.me.vehicle = { x: 30, y: 31, z: 0 }
    expect(aim(60, 31).says).toMatch(/vehicle is in the way/)
    me.me.vehicle = { x: 900, y: 31, z: 900 }
    play(150, me); me.on(() => me.mode.act())
    expect(me.mode.pieces).toMatchObject([{ x: 0, x2: 60 }])
  })

  it('lights the ground a brush is about to shape, red where it can do nothing, and nothing else', () => {
    const me = player('Me', HOST, undefined, false)
    play(100, me)
    expect(me.me.asked).toBe(0)
    open(me)
    const land = (card: number) => me.on(() => me.dock.shelves.get('Land')!.grid.children[card].click())
    me.on(() => me.dock.toolButtons.mode.click())
    play(100, me)
    // Made ready with the card, before a brush is in hand.
    expect([me.me.asked > 0, me.me.lit]).toEqual([true, null])
    land(0)
    me.dock.pick = () => ({ x: 40, y: 30, z: 8 }); play(50, me)
    expect(me.me.lit).toMatchObject({ x: 40, z: 8, refused: false, pressed: false })
    expect(me.me.lit!.r).toBeGreaterThan(8)
    expect(me.me.preview, 'no ring stands in the air').toBeNull()
    me.me.stands = true; play(50, me)
    expect(me.me.lit).toMatchObject({ refused: true })
    me.me.stands = false
    // The cursor leaves the ground, the brush is put down, another tool is taken: the light is out.
    me.dock.pick = () => null; play(50, me)
    expect(me.me.lit).toBeNull()
    me.dock.pick = () => ({ x: 40, y: 30, z: 8 }); play(50, me)
    expect(me.me.lit).not.toBeNull()
    land(0); play(50, me)
    expect(me.me.lit).toBeNull()
    land(0); play(50, me)
    expect(me.me.lit).not.toBeNull()
    me.me.open = false; play(100, me)
    expect(me.me.lit).toBeNull()
  })

  it('leaves the camera alone for a player who turned it off, and lets go of it when they change camera', () => {
    const me = player('Me', HOST, undefined, false)
    play(100, me); open(me)
    me.on(() => { me.dock.toolButtons.mode.click(); pad(me).click() })
    // C, or the Camera setting: theirs now, with the piece still in hand.
    me.me.holds = false; play(100, me)
    expect([me.me.flying, me.dock.tool]).toEqual([false, 'place'])
    me.me.holds = true
    params.set('build.camera', false)
    try {
      me.me.open = false; play(100, me); open(me)
      me.on(() => { me.dock.toolButtons.mode.click(); pad(me).click() })
      expect([me.me.flying, me.mode.isActive]).toEqual([false, true])
    } finally { params.set('build.camera', true) }
  })
})

describe('a guest\'s own card', () => {
  it('says how much is still theirs, will not take away another\'s piece, and closes with the world', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    host.build(0); play(1000, host, sam)
    // No card for a player who may not build here.
    expect([host.me.card, sam.me.card]).toEqual([true, false])
    open(host); play(300, host, sam)
    expect(sam.dock.summary).toBe('Add to the base')
    sam.build(200); play(1000, host, sam)
    expect(sam.me.card).toBe(true)
    expect(sam.dock.summary).toBe('1 of 40')
    expect(host.dock.summary).toBe('2 of 240')
    sam.on(() => { sam.dock.tool = 'erase'; sam.dock.pick = () => ({ x: 0, y: 30, z: 0 }) }); sam.frame()
    expect(sam.dock.hint.textContent).toContain('Host built this')
    sam.on(() => sam.mode.act()); play(800, host, sam)
    expect(new Set(host.xs())).toEqual(new Set([0, 200]))
    expect(sam.dock.everyone.element.hidden).toBe(true)
    expect(host.dock.everyone.element.hidden).toBe(false)
    expect(host.dock.everyone.checked).toBe(true)
    // Their brush is no wider than the world lets it be.
    sam.brush(700, 700); sam.on(() => { for (let i = 0; i < 20; i++) (sam.mode as unknown as { sizeBy(n: number): void }).sizeBy(1) })
    expect(sam.dock.toolButtons.size.textContent).toBe('60 m')
    open(host, false); play(300, host, sam)
    expect(sam.dock.toolButtons.clear.disabled).toBe(true)
    expect([sam.me.card, sam.mode.isActive, sam.me.flying]).toEqual([false, false, false])
  })

  it('keeps a friend\'s new piece out of the world while it stands where this player is', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); host.build(0); play(1000, host, sam)
    // Sam drives to where the host builds next, unseen by the host's game.
    sam.me.vehicle = { x: 300, y: 31, z: 0 }
    host.build(300); play(1000, host, sam)
    expect(host.me.standing).toHaveLength(2)
    expect(sam.me.standing).toHaveLength(1)
    sam.me.vehicle = { x: 500, y: 31, z: 0 }; play(200, host, sam)
    expect(sam.me.standing).toHaveLength(2)
  })

  // One bot wandering over the place kept a whole cleared village from coming back.
  for (const online of [true, false]) it(`brings a cleared base back under Undo though a bot stands on part of it, and that part once it has left, ${online ? 'in a room' : 'alone'}`, () => {
    const host = player('Host', HOST, undefined, online)
    play(100, host); host.build(0); host.build(300); play(1000, host)
    host.clear(); play(1000, host)
    expect([host.xs(), host.me.standing]).toEqual([[], []])
    host.me.bots = [{ x: 302, y: 31, z: 0 }]
    host.undo(); play(1000, host)
    expect(host.xs().sort()).toEqual([0, 300])
    expect(host.me.standing).toHaveLength(1)
    host.me.bots = [{ x: 600, y: 31, z: 0 }]; play(200, host)
    expect(host.me.standing).toHaveLength(2)
    // What stands stays, whoever drives over it.
    host.me.bots = [{ x: 0, y: 31, z: 0 }]; host.build(600, 200); play(500, host)
    expect(host.me.standing).toHaveLength(3)
  })

  /** A pad with two terraces over it. `act` with a tool in hand, pointing at one of the floors as they were built. */
  const tower = () => {
    const host = player('Host', HOST, undefined, false)
    const act = (tool: 'erase' | 'place', deck: number) => host.on(() => {
      if (tool === 'erase') host.dock.tool = tool
      else if (host.dock.kind !== TERRACE) host.dock.choose(TERRACE)
      const top = pieceTops(host.mode.pieces[deck])[0]
      host.dock.pick = () => ({ x: top.x, y: top.y, z: top.z, top }); host.mode.act()
    })
    play(100, host); host.build(0)
    for (const under of [0, 1]) { act('place', under); play(300, host) }
    return { host, act }
  }
  const [pad, first, second] = [30.25, 30.25 + STOREY, 30.25 + 2 * STOREY]

  it('removes the floor of a tower that is pointed at, whichever was built first', () => {
    const { host, act } = tower()
    expect(host.me.floors).toEqual([pad, first, second])
    act('erase', 2); play(300, host)
    expect(host.me.floors).toEqual([pad, first])
    act('erase', 0); play(300, host)
    expect(host.me.floors).toEqual([first])
  })

  // The columns of a deck go down to the next floor: without that floor, on through whoever is parked under both.
  it.each(['vehicle', 'bots'] as const)('keeps a floor that is taken out of a tower until nobody is under it (%s)', who => {
    const { host, act } = tower()
    const park = (x: number) => { if (who === 'vehicle') host.me.vehicle = { x, y: 31.15, z: 0 }; else host.me.bots = [{ x, y: 31.15, z: 0 }] }
    park(8)
    act('erase', 1); play(500, host)
    expect(host.mode.pieces).toHaveLength(2)
    expect(host.me.floors).toEqual([pad, first, second])
    expect(host.dock.hint.textContent).toContain(who === 'vehicle' ? 'until your vehicle has driven out' : 'until the bot under it has driven off')
    // It is gone from what they built all the while, and from the world once there is room.
    expect(kept(host).pieces).toHaveLength(2)
    park(200); play(300, host)
    expect(host.me.floors).toEqual([pad, second])
  })

  it('says why something else was refused while a change waits, and then what it waits for again', () => {
    const { host } = tower(), says = (line: string) => expect(host.dock.hint.textContent).toContain(line)
    host.me.waits = true; play(300, host)
    says('A column would come down on a vehicle')
    host.on(() => (host.mode as unknown as { refuse(line: string): void }).refuse('There is no room here.')); play(3000, host)
    says('There is no room here.')
    play(3000, host)
    says('A column would come down on a vehicle')
  })
})

describe('somebody else\'s ground', () => {
  it('remakes the world soon, and then no more often than the player allows', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); play(1000, host, sam)
    const was = host.me.reshaped
    sam.brush(600, 600); play(900, host, sam)
    expect(host.me.reshaped).toBe(was + 1)
    // Six more strokes in six seconds: every one arrives, and the world is remade twice.
    for (let i = 1; i <= 6; i++) { sam.brush(600 + i * 60, 600); play(1000, host, sam) }
    play(3200, host, sam)
    expect(host.copy.land(KEY)!.length).toBe(7)
    expect(host.me.reshaped - was).toBeLessThanOrEqual(5)
    expect(host.me.reshaped - was).toBeGreaterThanOrEqual(3)
    // One's own brush answers at once, whoever else is busy.
    const before = host.me.reshaped
    host.brush(-600, 600); play(500, host, sam)
    expect(host.me.reshaped).toBe(before + 1)
  })

  // The bugs this catches (#1822): nothing moves until the hand has rested, and a friend's hill pops up seconds later.
  it('shows a stroke in the moment it is made, a friend\'s when it arrives, and the ground follows', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); play(1000, host, sam)
    const made = host.me.reshaped, drawn = host.me.drawn
    host.brush(-600, 600)
    expect(host.me.drawn).toBeGreaterThan(drawn)
    expect(host.me.reshaped, 'the ground waits for the hand to rest').toBe(made)
    play(500, host, sam)
    expect(host.me.reshaped).toBe(made + 1)
    const again = host.me.drawn
    sam.brush(600, 600); play(150, host, sam)
    expect(host.me.drawn).toBeGreaterThan(again)
    expect(host.me.reshaped).toBe(made + 1)
  })

  it('goes on raising under a mouse held still, and lays one more stroke when it is let go', () => {
    const host = player('Host', HOST)
    play(500, host); host.brush(-600, 600); play(500, host)
    const hand = host.dock as unknown as { beginStroke(hit: object): void; onPointerUp(e: object): void }, made = host.me.reshaped
    const laid = () => host.copy.land(KEY)!, before = laid().length
    host.on(() => hand.beginStroke({ x: -600, y: 30, z: 600 })); play(1250, host)
    expect(host.me.held!.a, 'four metres, twice a second, for a second').toBeGreaterThan(6)
    expect([laid().length, host.me.reshaped], 'the room and the ground hear of it at the end').toEqual([before + 1, made])
    const grown = host.me.held!.a
    host.on(() => hand.onPointerUp({ pointerType: 'mouse' })); play(500, host)
    expect(host.me.held).toBeNull()
    expect(laid().length).toBe(before + 2)
    expect(laid().at(-1)!.a).toBeCloseTo(grown, 1)
    expect(host.me.reshaped).toBe(made + 1)
    host.undo()
    expect(laid().length, 'one press, one undo').toBe(before)
  })

  // The bugs these catch (#1822): a shape chosen and a round hill made, a friend who sees another hill, and a ramp smeared along a drag.
  it('raises a hill of the shape in hand, turned as it was, on every screen', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    play(500, host, sam); host.brush(-600, 600); play(500, host, sam)
    const mode = host.dock as unknown as { chooseShape(i: number): void; turnBy(steps: number): void; beginStroke(hit: object): void; paint(hit: object): void; onPointerUp(e: object): void }
    const land = (who: Player) => who.copy.land(KEY)!, ramp = STENCILS.findIndex(s => s.once), ridge = STENCILS.findIndex(s => s.name === 'Ridge')
    const press = (...xs: number[]) => {
      host.on(() => { mode.beginStroke({ x: xs[0], y: 30, z: 0 }); for (const x of xs.slice(1)) mode.paint({ x, y: 30, z: 0 }); mode.onPointerUp({ pointerType: 'mouse' }) })
      play(600, host, sam)
    }
    expect(host.dock.toolButtons.right.disabled, 'a round brush has no way round').toBe(true)
    host.on(() => mode.chooseShape(ridge)); play(50, host)
    expect(host.dock.toolButtons.right.disabled).toBe(false)
    host.on(() => mode.turnBy(2)); play(50, host)
    expect(host.me.lit).toMatchObject({ shape: ridge, turn: Math.PI / 6 })
    // The land other tests shaped here is still there.
    const before = land(host).length
    press(0, 40)
    expect(land(host).slice(before).map(s => [s.x, s.f, s.d])).toEqual([[0, ridge, 30], [40, ridge, 30]])
    host.on(() => mode.chooseShape(ramp))
    press(200, 240, 280)
    expect(land(host).slice(before + 2).map(s => [s.x, s.f, s.d]), 'one ramp for one press').toEqual([[200, ramp, 30]])
    // Held while the hand moves on, it grows where it was laid, and its light stays on it until it is let go.
    host.on(() => mode.beginStroke({ x: -900, y: 30, z: 0 }))
    host.dock.pick = () => ({ x: -820, y: 30, z: 0 }); play(900, host, sam)
    expect(host.me.lit).toMatchObject({ x: -900, shape: ramp, pressed: true })
    expect(host.me.held).toMatchObject({ x: -900, f: ramp, d: 30 })
    host.on(() => mode.onPointerUp({ pointerType: 'mouse' })); play(600, host, sam)
    expect(host.me.lit).toMatchObject({ x: -820, pressed: false })
    expect(land(sam)).toEqual(land(host))
    // A pond has no shape, and a shape chosen with one in hand takes up the brush that raises hills.
    host.brush(500, 500, 4); play(500, host, sam)
    expect(land(host).at(-1)).not.toHaveProperty('f')
    host.on(() => mode.chooseShape(ridge)); press(-300)
    expect(land(host).at(-1)).toMatchObject({ t: 0, x: -300, f: ridge })
  })

  /** A brush 50 m wide over real ground that rises with every stroke, and the real way to it from a mouse in the middle of the view. */
  const overHill = () => {
    const me = player('Me', HOST)
    play(500, me); me.brush(-600, 600); play(500, me)
    const mode = me.dock as unknown as { host: BuildHost & { drawnHeightAt?: unknown }; brushStrength: number; pick?: unknown; onPointerDown(e: object): void; onPointerMove(e: object): void; onPointerUp(e: object): void }
    const laid = () => me.copy.land(KEY)!, before = laid().length, { canvas, camera } = mode.host
    delete mode.pick
    me.dock.brushRadius = 50; mode.brushStrength = 16
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 }) as DOMRect
    mode.host.drawnHeightAt = (x: number, z: number) => 30 + [...laid().slice(before), ...(me.me.held ? [me.me.held as never] : [])]
      .reduce((up, s: { x: number; z: number; r: number; a: number }) => up + s.a * Math.max(0, 1 - ((x - s.x) ** 2 + (z - s.z) ** 2) / s.r ** 2) ** 2, 0)
    camera.position.set(300, 54, 380); camera.lookAt(300, 30, 300)
    const mouse = (x: number) => ({ target: canvas, pointerType: 'mouse', button: 0, clientX: x, clientY: 400, preventDefault() {}, stopImmediatePropagation() {} })
    return {
      me, camera,
      move: (x: number) => me.on(() => mode.onPointerMove(mouse(x))),
      click: (x = 500, hold = 100) => { me.on(() => { mode.onPointerMove(mouse(x)); mode.onPointerDown(mouse(x)) }); play(hold, me); me.on(() => mode.onPointerUp(mouse(x))); play(500, me) },
      card: (i: number) => me.on(() => me.dock.shelves.get('Land')!.grid.children[i].click()),
      places: () => laid().slice(before).map(s => [Math.round(s.x), Math.round(s.z)]),
      light: () => { play(50, me); return me.me.lit! },
    }
  }

  // The bug this catches (#1822): a hill rises under a still cursor, which is then on its near side, so one click laid two
  // hills and a few in one place laid a row of them coming toward the camera.
  it('keeps the brush in its place while the ground under it rises', () => {
    const { me, click, places, light } = overHill()
    click()
    expect(places(), 'one click, one hill').toEqual([[300, 300]])
    click(); click(503)
    expect(places(), 'and the next ones on top of it, by a hand that shakes a little').toEqual([[300, 300], [300, 300], [300, 300]])
    click(500, 2000)
    expect(places().slice(3), 'held, it grows where it is').toEqual([[300, 300], [300, 300]])
    me.on(() => me.mode.act()); play(500, me)
    expect(places().slice(5), 'a phone\'s button for the place once tapped').toEqual([[300, 300]])
    expect(light()).toMatchObject({ x: expect.closeTo(300, 0), z: expect.closeTo(300, 0) })
  })

  // And the bugs of a brush that stays too long: a stroke where the cursor no longer is, and a road begun behind the hill just raised.
  it.each<[string, (at: ReturnType<typeof overHill>) => void]>([
    ['the hand moves', at => at.move(700)],
    ['the camera moves aside', at => { at.camera.position.x += 40 }],
    ['the camera backs straight away from it', at => { at.camera.translateZ(40) }],
    ['a road is taken in hand', at => at.card(5)],
  ])('lets the brush go to what the cursor shows when %s', (_, change) => {
    const at = overHill()
    at.click()
    expect(at.light()).toMatchObject({ x: expect.closeTo(300, 0), z: expect.closeTo(300, 0) })
    change(at)
    const { x, z } = at.light()
    expect(Math.hypot(x - 300, z - 300)).toBeGreaterThan(10)
    const hills = at.places().length, press = () => { at.me.on(() => at.me.mode.act()); play(500, at.me) }
    press()
    expect(at.light(), 'the light stays where the phone\'s button was pressed').toMatchObject({ x: expect.closeTo(x, 0), z: expect.closeTo(z, 0) })
    // A road is kept once it has an end as well.
    if (at.places().length === hills) { at.move(700); at.light(); press() }
    const [X, Z] = at.places()[hills] ?? at.me.copy.paths(KEY)!.r.at(-1)!
    expect(Math.hypot(X - x, Z - z), 'and that is where the next hill, or the road, begins').toBeLessThan(2)
    // Taken back for the tests after this one: the browsers of one file share the roads they remember.
    at.me.undo(); play(500, at.me)
    expect(at.me.copy.paths(KEY)?.r ?? []).toEqual([])
  })

  it('takes two places on either side of the world\'s edge for neighbours', () => {
    const me = player('Me', HOST)
    play(500, me); me.brush(-600, 600); play(500, me)
    const hand = me.dock as unknown as { beginStroke(hit: object): void; paint(hit: object): void; onPointerUp(e: object): void }, before = me.copy.land(KEY)!.length
    me.on(() => { hand.beginStroke({ x: 2047, y: 30, z: -2047 }); hand.paint({ x: -2047, y: 30, z: 2047 }); hand.onPointerUp({ pointerType: 'mouse' }) }); play(500, me)
    expect(me.copy.land(KEY)!.length).toBe(before + 1)
  })

  it('carries a road on while somebody else lays theirs', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); play(500, host, sam)
    const road = 5
    host.brush(0, 0, road); host.brush(50, 0, road); play(600, host, sam)
    sam.brush(500, 500, road); sam.brush(560, 500, road); play(600, host, sam)
    host.brush(100, 0, road); play(600, host, sam)
    sam.brush(620, 500, road); play(1500, host, sam)
    const lines = [[0, 0, 50, 0, 100, 0], [500, 500, 560, 500, 620, 500]]
    for (const who of [host, sam]) expect(who.copy.paths(KEY)!.r.slice().sort((a, b) => a[0] - b[0])).toEqual(lines)
  })
})

it('sets a floor level with the one beside it only where the hill stays under it, and at the height asked for', () => {
  const host = player('Host', HOST, undefined, false)
  host.me.slope = 0.05
  play(100, host)
  const built = (x: number) => { host.build(x); play(100, host); return host.mode.pieces.at(-1)!.y - host.mode.pieces[0].y }
  built(0)
  expect(built(-28), 'downhill, it joins').toBe(0)
  // Level with the first, this one would have the hill coming up through half its paving.
  expect(built(28), 'uphill, it stands clear').toBeCloseTo(1.4, 1)
  Object.assign(host.mode, { lift: -1 })
  expect(built(56), 'the height the player chose').toBeCloseTo(1.8, 1)
})

describe('ground that has moved since it was built on', () => {
  const ys = (who: Player) => who.mode.pieces.map(p => p.y)
  const gates = (who: Player) => (who.mode as unknown as { gates: { x: number; y: number }[] }).gates.map(g => [g.x, g.y])
  /** Everybody's world is remade with its ground at this height, and their games are told. */
  const remake = (ground: number, ...who: Player[]) => { for (const w of who) { w.me.ground = ground; w.on(() => { for (const run of w.rebuilt) run() }) } }

  it('takes everybody\'s work with it, in its order and under its makers\' names', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); play(500, host, sam)
    host.build(0, 0, GATE); play(800, host, sam); sam.build(100, 0, GATE); play(800, host, sam); host.build(200, 0, GATE); play(1500, host, sam)
    remake(42, host, sam); play(1500, host, sam)
    for (const who of [host, sam]) expect(gates(who)).toEqual([[0, 42], [100, 42], [200, 42]])
    expect(host.copy.maker(host.mode.pieces[1])?.name).toBe('Sam')
    // Sam's is still Sam's to take back, and it comes back at the height it has now.
    sam.undo(); play(1000, host, sam)
    expect(host.xs()).toEqual([0, 200])
    sam.redo(); play(1000, host, sam)
    expect(ys(host)).toEqual([42, 42, 42])
    play(3000, host, sam)
    expect(kept(host).pieces.map((p: { y: number }) => p.y)).toEqual([42, 42, 42])
    // Somebody who joins now is given it as it stands.
    const ann = player('Ann', ANN); play(500, ann)
    expect(ys(ann)).toEqual([42, 42, 42])
  })

  it('is met once when its builder comes back in a new version, alone or to a room still holding it as it was', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    host.build(0); host.build(100); play(4000, host, sam)
    host.leave(); play(500, sam)
    const alone = player('Host', HOST, host.store, false, 36)
    play(200, alone)
    expect(ys(alone)).toEqual([36, 36])
    // Their page starts by itself, on the new ground, and then finds the room with everything where it was.
    remake(36, sam)
    const back = player('Host', HOST, host.store, true, 36)
    play(3000, back, sam)
    for (const who of [back, sam]) { expect(who.xs()).toEqual([0, 100]); expect(ys(who)).toEqual([36, 36]) }
  })

  it('is left alone when it was the player\'s own brush, or the ground is still being made', () => {
    const me = player('Me', HOST, undefined, false)
    play(100, me); me.build(0); play(500, me)
    me.brush(30, 0); me.me.made = false
    remake(50, me); play(100, me)
    expect(ys(me)).toEqual([30])
    me.me.made = true
    remake(50, me); play(100, me)
    expect(ys(me)).toEqual([30])
    // That is where it stands now, so from here on it goes with the ground again.
    remake(55, me); play(100, me)
    expect(ys(me)).toEqual([35])
  })

  it('does not bring a floor up through whoever is on it', () => {
    const me = player('Me', HOST, undefined, false)
    play(100, me); me.build(0); me.build(300); play(500, me)
    me.me.vehicle = { x: 300, y: 31, z: 0 }
    remake(40, me); play(100, me)
    expect(ys(me)).toEqual([40, 40])
    // The one they are on is still under them.
    expect(me.me.standing).toEqual([40, 30])
    me.me.vehicle = { x: 600, y: 41, z: 0 }; play(200, me)
    expect(me.me.standing).toEqual([40, 40])
  })

  it('brings whoever had parked on it with it when they reload, and leaves nobody under its floor', () => {
    const me = player('Me', HOST), sam = player('Sam', SAM)
    me.build(0); me.build(60, 0, TERRACE); play(4000, me, sam)
    const deck = (i: number) => pieceTops(me.mode.pieces[i])[0].y + REST
    const spots = [{ x: 2, y: deck(0), z: 2 }, { x: 60, y: deck(1), z: 1 }, { x: 30, y: 30 + REST, z: 0 }]
    me.leave(); play(500, sam)
    // The ground is six metres higher now. A reload sets the vehicle down where it was, or on the ground
    // that has risen over it (core/resume.ts), before the room has said what it holds or after.
    for (const [i, saved] of spots.entries()) for (const online of [false, true]) {
      const back = player('Me', HOST, new Map(me.store), online, 36)
      if (!online) play(200, back)
      back.me.vehicle = { ...saved, y: Math.max(saved.y, 36 + REST) }
      back.on(() => back.mode.cameBack(saved))
      play(1500, back, sam)
      expect(ys(back)).toEqual([36, 36])
      expect(back.me.vehicle, `${i} ${online}`).toEqual(i < 2 ? { ...saved, y: saved.y + 6 } : { ...saved, y: 36 + REST })
      // Once driven off, nothing takes them back.
      back.me.vehicle = { x: 500, y: 40, z: 0 }; back.on(() => { for (const run of back.rebuilt) run() }); play(200, back, sam)
      expect(back.me.vehicle).toEqual({ x: 500, y: 40, z: 0 })
      if (online) { back.leave(); play(500, sam) }
    }
  })

  it.each(['the room is told first', 'the vehicle is put back first'])('brings up a player who builds alone, whose room forgets when they go: %s', order => {
    for (const forgets of [true, false]) for (const [i, z] of [[0, 2], [1, 1]] as const) {
      room = new Room('build', { now: () => clock })
      const me = player('Me', HOST); me.build(0); me.build(60, 0, TERRACE); play(4000, me)
      const saved = { x: me.mode.pieces[i].x + 2, y: pieceTops(me.mode.pieces[i])[0].y + REST, z }
      me.leave(); clock += 5000; room.tick()
      if (forgets) room = new Room('build', { now: () => clock })
      const back = player('Me', HOST, new Map(me.store), true, 36)
      if (order === 'the room is told first') play(400, back)
      back.me.vehicle = { ...saved, y: Math.max(saved.y, 36 + REST) }
      back.on(() => back.mode.cameBack(saved)); play(1500, back)
      expect(ys(back)).toEqual([36, 36])
      expect(back.me.vehicle, `${i} ${forgets}`).toEqual({ ...saved, y: saved.y + 6 })
    }
  })

  it('does not take a high deck away from a friend who is on it', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    host.build(0, 0, TERRACE); play(800, host, sam)
    // On the deck, a storey over where the terrace is set down.
    const deck = pieceTops(host.mode.pieces[0])[0].y
    sam.me.vehicle = { x: 0, y: deck + 1, z: 0 }
    for (const to of [33, 21]) {
      remake(to, host); play(800, host, sam)
      expect([ys(sam), sam.me.standing, host.me.standing]).toEqual([[to], [30], [to]])
    }
    sam.me.vehicle = { x: 90, y: 31, z: 0 }; play(200, host, sam)
    expect(sam.me.standing).toEqual([21])
  })

  it('brings back what was undone at the height it would have now', () => {
    const host = player('Host', HOST), sam = player('Sam', SAM)
    open(host); play(500, host, sam)
    sam.build(0); play(800, host, sam); sam.build(28); play(800, host, sam); host.build(400); play(800, host, sam)
    sam.undo(); host.undo(); play(800, host, sam)
    remake(42, host, sam); play(800, host, sam)
    sam.redo(); host.redo(); play(1500, host, sam)
    expect(host.xs().sort((a, b) => a - b)).toEqual([0, 28, 400])
    for (const who of [host, sam]) expect(ys(who)).toEqual([42, 42, 42])
    // It has its own place over the ground still.
    remake(30, host, sam); play(800, host, sam)
    expect(ys(host)).toEqual([30, 30, 30])
  })

  it('has nothing to do with the waves', () => {
    const me = player('Me', HOST, undefined, false, -40, 0)
    me.me.wave = 0.9
    play(100, me); me.build(0); me.me.wave = -1.1; me.build(300); play(500, me)
    // Both stand clear of the highest wave, whichever was passing.
    expect(ys(me)).toEqual([1.5, 1.5])
    for (const wave of [1.2, -1.2, 0.4]) { me.me.wave = wave; remake(-40, me); play(200, me); expect(ys(me)).toEqual([1.5, 1.5]) }
    // Their next visit begins on another wave too, and a sea that has risen takes them up.
    const back = player('Me', HOST, me.store, false, -40, 0)
    back.me.wave = -1; play(200, back)
    expect(ys(back)).toEqual([1.5, 1.5])
    back.me.sea = 6; remake(-40, back); play(200, back)
    expect(ys(back)).toEqual([7.5, 7.5])
  })
})

it('a course another player adds a gate to does not lose its order', () => {
  const host = player('Host', HOST), sam = player('Sam', SAM)
  open(host); play(500, host, sam)
  host.build(0, 0, GATE); play(800, host, sam); sam.build(100, 0, GATE); play(800, host, sam); host.build(200, 0, GATE); play(1500, host, sam)
  const gates = (who: Player) => (who.mode as unknown as { gates: { x: number }[] }).gates.map(g => g.x)
  expect(gates(host)).toEqual([0, 100, 200])
  expect(gates(sam)).toEqual([0, 100, 200])
})
