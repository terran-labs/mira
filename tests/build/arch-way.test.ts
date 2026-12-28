/**
 * The world arch and what players build (#993, #542): build mode itself, over the real bases a player
 * sees and drives into.
 *
 * The bugs this catches: a wall in the opening of a public room shuts the door for everybody; a piece
 * left out for the arch is still drawn, so a driver goes through a wall they can see, or still solid,
 * so they hit one they cannot; a piece is taken out of somebody's build for good; its builder finds a
 * wall gone and nothing says why, or cannot be rid of it; one that comes back when the arch goes lands
 * on a car parked in the way; and a piece set on one the ground has moved is left floating over it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Room } from '../../server/room'
import { buildEveryone } from '../../shared/buildState'
import { params } from '../../shared/params'
import { saveLand } from '../../src/build/landStore'
import { NO_PATHS, RIVER_BANK_REACH, RIVER_WET_SHARE } from '../../src/world/terrain/playerPaths'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCULPT, parseSculpt, sculptPass, type SculptStamp } from '../../src/world/terrain/sculpt'
import { BuildMode, type BuildHost } from '../../src/build/BuildMode'
import { PIECE_KINDS, PlacementCache, SKIRT_LIP, SKIRT_MIN_DEPTH, SKIRT_SPREAD, parseSave, pieceAsSaved, pieceRadius, STOREY, seabedDome, serializeSave, type BuildPiece } from '../../src/build/playerBase'
import { RoomBuild } from '../../src/build/roomBuild'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { archClearingDiscs } from '../../src/world/arch/archClearing'
import { ARCH_WAY_OPEN, pieceInArchWay, standingByArch } from '../../src/world/arch/archPieces'
import { ARCH_OPENING_HEIGHT, type ArchSite } from '../../src/world/arch/contract'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'
import { joinRoom } from './joinRoom'

const GROUND = 30, SIZE = 4096, KEY = 'alpine:7:3', WORLD = { look: 0, ground: () => GROUND }
/** An arch on flat ground, driven through from north to south. */
const archAt = (x: number, z: number): ArchSite => ({ pose: { p: [x, GROUND + ARCH_OPENING_HEIGHT * 0.5, z], n: [0, 0, 1], up: [0, 1, 0] }, groundY: GROUND, wet: false })
const ARCH = archAt(100, -50), [AX, , AZ] = ARCH.pose.p
/** The first spot beside the opening, on build mode's 2 m grid, where a landing pad and its foundation are clear of the way. */
const BESIDE = Math.ceil((AX + archClearingDiscs(ARCH)[0].radius + 18.5) / 2) * 2

const pad = (id: number, x: number, z: number, y = GROUND): BuildPiece => ({ id, k: 'pad', x, y, z, r: 0, s: 1, g: y === GROUND ? 1 : 0 })
/** In the opening, in the corridor, a hundred metres over it, and just beside it. */
const PIECES = [pad(1, AX, AZ), pad(2, AX, AZ + 45), pad(3, AX, AZ - 45, GROUND + 100), pad(4, BESIDE, AZ)]
const ALL = PIECES.map(p => p.id), CLEAR = [4]

/** As much of a page as the Build card needs: it is made and labelled, never drawn. */
class El {
  children: El[] = []; dataset: Record<string, string> = {}; classes = new Set<string>()
  hidden = false; disabled = false; inert = false; checked = false; open = false; title = ''; type = ''; innerHTML = ''
  style = { setProperty: () => {} }
  private words = ''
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
  setAttribute() {} addEventListener() {} contains() { return false } blur() {} remove() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 1, height: 1 } }
}
interface Inside {
  grid: boolean; brush: { kind: number; name: string }; now: { s: readonly SculptStamp[] }
  put(half: 's', next: readonly SculptStamp[]): boolean
  hint: El; primary: El; tool: string; choose(kind: unknown): void; pickUp(tool: string): void
  pick: () => unknown; pointer: { x: number; y: number }; standing(): readonly BuildPiece[]
}

/** Whose page is running: their storage and their frames. */
let page: { store: Map<string, string>; frames: (() => void)[] }
/** What stands in a world, as it is drawn and driven into. Made before the page, which has no canvas. */
interface Stands { scene: THREE.Scene; system: SpaceBaseSystem }
let worlds: Stands[] = []
let modes: BuildMode[] = []

/** Real brush passes on a flat tile, once each way. */
function dug(arch: ArchSite | null, strokes: readonly SculptStamp[]) {
  const data = {
    size: 1024, cell: 4, resolution: 257, heights: new Float32Array(257 * 257).fill(GROUND),
    worldArch: arch, layout: { summitHeight: GROUND }, lava: { lake: null, pools: [], rivers: [] },
    roads: [], vents: [], settings: { dry: 1, kind: 0 },
  } as unknown as TerrainData
  sculptPass(strokes).run(data)
  return new HeightSampler(data)
}

const pit = (at: number): SculptStamp => ({ t: SCULPT.carve, x: AX + at, z: AZ, r: 25, a: 16 })
const terrace = (id: number, x: number): BuildPiece => ({ ...pad(id, AX + x, AZ), k: 'terrace' })
const spire = (id: number, x: number, y: number): BuildPiece => ({ ...pad(id, AX + x, AZ, y), k: 'spire' })

function groundPair(strokes: readonly SculptStamp[]) {
  const saved = dug(null, strokes), drawn = dug(ARCH, strokes)
  return { saved, drawn }
}

interface Reload {
  store: Map<string, string>
  strokes: readonly SculptStamp[]
}

function player(mine: Stands, saved: readonly BuildPiece[] = [], arch: () => ArchSite | null = () => null, reload?: Reload, iceLead = false) {
  const own = { store: new Map(reload?.store ?? new Map<string, string>()), frames: [] as (() => void)[] }
  if (saved.length) own.store.set(`mira.build.v1:${KEY}`, serializeSave({ v: 1, n: 90, pieces: saved }))
  const on = <T>(run: () => T): T => { const was = page; page = own; try { return run() } finally { page = was } }
  let pair = reload && groundPair(reload.strokes)
  if (reload) on(() => saveLand(KEY, reload.strokes))
  const now = {
    arch, open: false, ground: GROUND, vehicle: { x: 900, y: GROUND + 1, z: 900 }, placements: [] as readonly SpaceBasePlacement[],
    /** What build mode draws besides what stands, and where. */
    preview: null as SpaceBasePlacement | null, at: [0, 0],
  }
  const rebuilt: (() => void)[] = [], copy = new RoomBuild()
  let net: ReturnType<typeof joinRoom> | null = null
  const host: BuildHost = {
    canvas: new El() as never, camera: new THREE.PerspectiveCamera(), room: copy,
    archTerrain: () => pair?.drawn.data,
    heightAt: (x, z) => iceLead ? (now.arch() ? 60 : 45) : pair ? (now.arch() ? pair.drawn : pair.saved).heightAt(x, z) : now.ground,
    liquidHeightAt: () => iceLead && !now.arch() ? 60 : -Infinity, look: () => 0, worldKey: () => KEY, playing: () => true, touch: () => false,
    setPlayerBases: placements => { now.placements = placements; mine.system.setPlayerBases(placements) },
    setPreview: p => { now.preview = p }, movePreview: (x, _y, z) => { now.at = [x, z] },
    onWorldRebuilt: run => { rebuilt.push(run); return () => {} }, card: () => {}, cardOpen: () => now.open,
    buildCamera: () => {}, buildCameraHolds: () => true, moveCamera: () => {}, aimCamera: () => {},
    solo: () => !net, vehicle: () => now.vehicle, worldSize: () => SIZE, arch: () => now.arch(),
  }
  const mode = on(() => new BuildMode(host)), inside = mode as unknown as Inside
  modes.push(mode)
  const frame = () => on(() => { net?.pump(); for (const run of own.frames.splice(0)) run() })
  const group = mine.scene.getObjectByName('space-bases')!
  /** The ids of these pieces that a look, or a wheel, from straight above comes down on. */
  const met = (touches: (x: number, z: number) => boolean) => PIECES.filter(p => touches(p.x + 3, p.z + 2)).map(p => p.id)
  return {
    mode, inside, now, frame, store: own.store,
    edit: (strokes: readonly SculptStamp[]) => {
      on(() => inside.put('s', strokes))
      pair = groundPair(strokes)
      on(() => { for (const run of rebuilt) run() })
    },
    pointSpire: (x: number) => {
      now.open = true; frame()
      on(() => inside.choose(PIECE_KINDS.find(k => k.id === 'spire')))
      inside.pick = () => ({ x, y: host.heightAt(x, AZ), z: AZ })
      frame()
    },
    openBuild: (room: Room) => room.receive(net!.peer, JSON.stringify({ type: 'param', id: buildEveryone.def.id, value: true })),
    leave: (room: Room) => { room.receive(net!.peer, JSON.stringify({ type: 'leave' })); net = null; on(() => copy.onClose()) },
    /** Time passes in this player's game. */
    wait: (ms: number) => { for (let t = 0; t < ms; t += 50) { vi.advanceTimersByTime(50); frame() } },
    /** The arch turned on or off, which makes the ground again. */
    turn: (to: ArchSite | null) => { now.arch = () => to; on(() => { for (const run of rebuilt) run() }) },
    /** The card open with a landing pad or another tool in hand, the cursor on the ground at a place. */
    aim: (x: number, z: number, tool = 'place') => {
      now.open = true; frame()
      if (inside.tool !== tool) on(() => tool === 'place' ? inside.choose(PIECE_KINDS.find(k => k.id === 'pad')) : inside.pickUp(tool))
      inside.pick = () => ({ x, y: GROUND, z })
      frame()
    },
    act: () => on(() => mode.act()),
    undo: () => on(() => mode.undo()),
    /** The card open with a kind of piece in hand, the camera and the cursor really on a place in the world. */
    look: (kind: string, x: number, y: number, z: number) => {
      host.camera.position.set(x, y + 60, z + 40); host.camera.lookAt(x, y, z)
      inside.pointer = { x: 0.5, y: 0.5 }
      now.open = true; frame()
      on(() => inside.choose(PIECE_KINDS.find(k => k.id === kind)))
      frame()
    },
    join: (room: Room, name: string) => { on(() => { net = joinRoom(room, name, true, `${name}-token-0123456789abcdef`, copy, name.slice(0, 1).repeat(32)) }) },
    drawn: () => {
      group.updateMatrixWorld(true)
      return met((x, z) => new THREE.Raycaster(new THREE.Vector3(x, 500, z), new THREE.Vector3(0, -1, 0)).intersectObject(group, true).length > 0)
    },
    solid: () => {
      const colliders = mine.system.playerColliders()
      return met((x, z) => colliders.some(c => c.castRay(new RAPIER.Ray({ x, y: 500, z }, { x: 0, y: -1, z: 0 }), 600, false) >= 0))
    },
  }
}
const ids = (pieces: readonly BuildPiece[]) => pieces.map(p => p.id)

beforeAll(initPhysics)
beforeEach(() => {
  const ground = { data: { size: SIZE, spaceBases: [], settings: { look: 0, arrivalCourt: 0 } }, heightAt: () => GROUND }
  worlds = [0, 1].map(() => { const scene = new THREE.Scene(); return { scene, system: new SpaceBaseSystem(scene, createWorld(9.81), ground as never) } })
  vi.useFakeTimers()
  page = { store: new Map(), frames: [] }
  vi.stubGlobal('document', { createElement: () => new El(), documentElement: new El(), body: new El() })
  vi.stubGlobal('window', { addEventListener: () => {}, dispatchEvent: () => {} })
  vi.stubGlobal('HTMLElement', El)
  vi.stubGlobal('localStorage', { getItem: (k: string) => page.store.get(k) ?? null, setItem: (k: string, v: string) => { page.store.set(k, v) }, removeItem: (k: string) => { page.store.delete(k) } })
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => page.frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  // A wait ends on the page that began it.
  const wait = setTimeout
  vi.stubGlobal('setTimeout', (run: () => void, ms: number) => { const own = page; return wait(() => { const was = page; page = own; try { run() } finally { page = was } }, ms) })
})
afterEach(() => {
  saveLand(KEY, [])
  for (const mode of modes.splice(0)) mode.dispose()
  for (const w of worlds) w.system.dispose()
  vi.useRealTimers(); vi.unstubAllGlobals()
  for (const p of [seabedDome, buildEveryone]) params.set(p.def.id, p.def.default)
})

describe('what a player built where the way through the arch is', () => {
  it('with no arch, is the very list they built, placed as it always was', () => {
    const me = player(worlds[0], PIECES)
    expect(me.inside.standing()).toBe(me.mode.pieces)
    expect(me.now.placements).toEqual(new PlacementCache().placements({ v: 1, n: 90, pieces: PIECES }, WORLD))
    expect(me.drawn()).toEqual(ALL)
    expect(me.solid()).toEqual(ALL)
  })

  it('is neither drawn nor solid while the arch stands, stays in their build, and stands again when it goes', () => {
    const me = player(worlds[0], PIECES)
    me.turn(ARCH)
    expect(me.drawn()).toEqual(CLEAR)
    expect(me.solid()).toEqual(CLEAR)
    expect(ids(me.mode.pieces)).toEqual(ALL)
    me.turn(null)
    expect(me.drawn()).toEqual(ALL)
    expect(me.solid()).toEqual(ALL)
  })

  it('comes back round nobody: a piece waits for the car parked where it goes', () => {
    const me = player(worlds[0], PIECES)
    me.turn(ARCH)
    me.now.vehicle = { x: AX, y: GROUND + 1, z: AZ + 45 }
    me.turn(null)
    const others = ALL.filter(id => id !== 2)
    me.wait(500)
    expect(me.drawn()).toEqual(others)
    expect(me.solid()).toEqual(others)
    me.now.vehicle = { x: 900, y: GROUND + 1, z: 900 }
    me.wait(500)
    expect(me.drawn()).toEqual(ALL)
    expect(me.solid()).toEqual(ALL)
  })

  it('is told to them every time they open the card, and hides no other line', () => {
    const me = player(worlds[0], PIECES)
    // The hills rose under the build as well, and the card has that to say too.
    me.now.ground = GROUND + 2
    me.turn(ARCH)
    const reads = () => { me.now.open = true; me.frame(); return me.inside.hint.textContent }
    expect(reads()).toContain('The ground here has changed')
    me.wait(5000)
    expect(me.inside.hint.textContent).toBe(ARCH_WAY_OPEN)
    me.wait(6000)
    expect(me.inside.hint.textContent, 'later on').not.toBe(ARCH_WAY_OPEN)
    for (const time of ['a second time', 'a third time']) {
      me.now.open = false; me.frame()
      expect(reads(), time).toBe(ARCH_WAY_OPEN)
      me.wait(6000)
    }
  })

  it('names the hidden piece and the guest who built it when the host can remove it', () => {
    const room = new Room('build', { now: () => Date.now() })
    params.set(buildEveryone.def.id, true)
    const host = player(worlds[0], [], () => ARCH), old = player(worlds[1])
    host.join(room, 'host'); host.wait(300); host.openBuild(room)
    old.join(room, 'jane')
    old.wait(400); host.frame()
    old.aim(AX, AZ); old.act()
    old.wait(800); host.wait(800)
    host.aim(AX, AZ, 'erase')
    expect(host.inside.primary.disabled).toBe(false)
    expect(host.inside.hint.textContent).toContain('landing pad jane built')
    expect(host.inside.hint.textContent).toContain(ARCH_WAY_OPEN)
  })

  it('is told to them on its place whatever is in hand, and can be taken away there', () => {
    const me = player(worlds[0], PIECES, () => ARCH)
    for (const tool of ['place', 'land', 'erase']) {
      me.aim(AX, AZ, tool)
      me.wait(6000)
      expect(me.inside.hint.textContent, tool).toContain(ARCH_WAY_OPEN)
      if (tool === 'erase') expect(me.inside.hint.textContent).toContain('remove the landing pad.')
    }
    me.aim(BESIDE, AZ, 'erase')
    expect(me.inside.hint.textContent, 'on one that stands').not.toBe(ARCH_WAY_OPEN)
    expect(me.now.preview, 'on one that stands').toBeNull()
    me.aim(AX, AZ, 'erase')
    expect(me.inside.primary.disabled).toBe(false)
    // A ring marks its place, and nothing that could be taken for the piece.
    expect(me.now.preview!.plan!.primitives).toMatchObject([{ kind: 'deck', radius: pieceRadius(PIECES[0]), innerRadius: expect.any(Number) }])
    expect(me.now.at).toEqual([AX, AZ])
    me.act()
    expect(ids(me.mode.pieces)).toEqual([2, 3, 4])
    me.frame()
    expect(me.inside.hint.textContent, 'once it is gone').not.toBe(ARCH_WAY_OPEN)
    expect(me.now.preview, 'once it is gone').toBeNull()
    // Undo gives it back to the build. It still does not stand.
    me.undo()
    expect(ids(me.mode.pieces)).toEqual(ALL)
    expect(me.drawn()).toEqual(CLEAR)
    expect(me.solid()).toEqual(CLEAR)
  })

  it('leaves the usual words where its circle reaches past the way and a piece can stand', () => {
    const bridge: BuildPiece = { ...pad(1, AX, AZ), k: 'span', x2: AX + 60, y2: GROUND, z2: AZ, g2: 1 }
    const me = player(worlds[0], [bridge], () => ARCH)
    expect(me.inside.standing()).toEqual([])
    me.aim(BESIDE, AZ, 'erase')
    me.wait(6000)
    expect(me.inside.hint.textContent, 'on its place').toContain(ARCH_WAY_OPEN)
    me.aim(BESIDE, AZ)
    expect(me.inside.primary.disabled).toBe(false)
    expect(me.inside.hint.textContent).toContain('Click to build')
  })

  it('lends its height to no piece set down beside it', () => {
    const stands = (saved: BuildPiece[]) => {
      const me = player(worlds[0], saved, () => ARCH)
      me.aim(BESIDE, AZ); me.act()
      return me.mode.pieces.at(-1)!.y
    }
    const inWay: BuildPiece = { ...pad(1, BESIDE - 20, AZ, GROUND + 2), g: 1 }
    expect(pieceInArchWay(ARCH, inWay, WORLD, SIZE)).toBe(true)
    expect(stands([inWay])).toBe(stands([]))
  })

  it('explains why even empty ground in the opening cannot be dug', () => {
    const me = player(worlds[0], [], () => ARCH)
    me.aim(AX, AZ, 'land')
    expect(me.inside.hint.textContent).toBe(ARCH_WAY_OPEN)
    expect(me.inside.primary.disabled).toBe(true)
    me.turn(null)
    me.frame()
    expect(me.inside.hint.textContent).not.toBe(ARCH_WAY_OPEN)
    expect(me.inside.primary.disabled).toBe(false)
  })

  it('cannot be set down there, and can be just beside it', () => {
    const me = player(worlds[0], [], () => ARCH)
    for (const [x, z] of [[AX, AZ], [AX, AZ + 45], [AX, AZ - 45]]) {
      me.aim(x, z)
      expect(me.inside.hint.textContent, `${x}, ${z}`).toBe(ARCH_WAY_OPEN)
      me.act()
      expect(me.mode.pieces, `${x}, ${z}`).toHaveLength(0)
    }
    me.aim(BESIDE, AZ)
    expect(me.inside.hint.textContent).not.toBe(ARCH_WAY_OPEN)
    me.act()
    expect(me.mode.pieces).toHaveLength(1)
  })

  it('keeps the same way open for a late joiner after the host leaves and the ground rebuilds', () => {
    const room = new Room('build', { now: () => Date.now() })
    const host = player(worlds[0], PIECES, () => ARCH)
    host.join(room, 'host')
    host.wait(800)
    expect(host.drawn()).toEqual(CLEAR)
    const guest = player(worlds[1], [], () => ARCH)
    guest.join(room, 'jane')
    guest.wait(400)
    const same = () => {
      expect(guest.mode.pieces).toHaveLength(PIECES.length)
      expect(guest.drawn()).toEqual(CLEAR)
      expect(guest.solid()).toEqual(CLEAR)
    }
    same()
    host.leave(room)
    guest.wait(400)
    same()
    guest.turn(ARCH)
    same()
    guest.turn(null)
    expect(guest.drawn()).toEqual(ALL)
    expect(guest.solid()).toEqual(ALL)
  })

  it('in a room, from somebody whose game does not know the rule, does not stand for anyone whose does', () => {
    const room = new Room('build', { now: () => Date.now() })
    const old = player(worlds[0]), guest = player(worlds[1], [], () => ARCH)
    old.join(room, 'host'); old.wait(300)
    guest.join(room, 'jane')
    for (const p of [PIECES[0], PIECES[3]]) { old.aim(p.x, p.z); old.act() }
    for (let t = 0; t < 1500; t += 50) { old.wait(50); guest.frame() }
    expect(old.drawn(), 'on the old page').toEqual([1, 4])
    expect(new Set(guest.mode.pieces.map(p => p.x)), 'the room has both').toEqual(new Set([AX, BESIDE]))
    expect(guest.drawn()).toEqual(CLEAR)
    expect(guest.solid()).toEqual(CLEAR)
    // It is the other player's, so it is not this one's to take away, though everybody may build here.
    params.set(buildEveryone.def.id, true)
    guest.aim(AX, AZ, 'erase')
    expect(guest.inside.hint.textContent).toMatch(/built this\. Only they/)
    expect(guest.inside.hint.textContent).toContain(ARCH_WAY_OPEN)
    expect(guest.now.preview).toBeNull()
    guest.act()
    guest.wait(300); old.wait(300)
    expect(guest.mode.pieces).toHaveLength(2)
    expect(old.mode.pieces).toHaveLength(2)
  })
})

describe('a piece the ground has moved, with a car parked on it', () => {
  it('is built on at the height it will have, and both meet once the car has gone', () => {
    const me = player(worlds[0], [PIECES[3]]), heights = () => me.inside.standing().map(p => p.y)
    me.now.vehicle = { x: BESIDE - 9, y: GROUND + 1, z: AZ }
    me.now.ground = GROUND - 2
    me.turn(null)
    expect(heights(), 'still under the car').toEqual([GROUND])
    const floor = GROUND - 2 + PIECE_KINDS.find(k => k.id === 'pad')!.tops![0].y
    me.look('spire', BESIDE + 8, floor, AZ)
    me.act()
    me.now.vehicle = { x: 900, y: GROUND + 1, z: 900 }
    me.wait(500)
    expect(heights()).toEqual([GROUND - 2, floor])
  })
})

describe('the ground and supports the arch takes', () => {
  it('keeps the saved terraces at their heights through a stroke, save, reload and return', () => {
    params.set(seabedDome.def.id, true)
    const strokes = [pit(10)], edited = [...strokes, pit(250)]
    const pieces = [terrace(1, 10), terrace(2, 36), { ...pad(3, AX, AZ + 45), k: 'seabed' }, terrace(4, 62)]
    const run = (world: Stands, ring: boolean) => {
      const me = player(world, pieces, () => null, { store: new Map(), strokes })
      if (ring) me.turn(ARCH)
      const standing = ids(me.inside.standing())
      me.edit(edited)
      const heights = me.mode.pieces.map(p => p.y)
      const store = new Map(me.store)
      const restored = parseSculpt(JSON.parse(store.get(`mira.land.v1:${KEY}`)!))
      const loaded = player(world, [], () => ring ? ARCH : null, { store, strokes: restored })
      loaded.turn(null)
      return { heights, standing, saved: loaded.store, pieces: loaded.mode.pieces, scene: loaded.now.placements }
    }
    const was = run(worlds[0], false), back = run(worlds[1], true)
    expect(back.heights).toEqual(pieces.map(p => p.y))
    expect(back.standing).toEqual([4])
    expect(back.saved).toEqual(was.saved)
    expect(back.pieces).toEqual(was.pieces)
    expect(back.scene).toEqual(was.scene)
    expect(back.scene.length).toBeGreaterThan(0)
  })

  it('refuses a spire over the changed bank just as it hides one there, but leaves natural ground open', () => {
    const at = AX + 30, strokes = [pit(30)], { drawn, saved } = groundPair(strokes)
    const piece = { ...spire(1, 30, saved.heightAt(at, AZ)), g: 1 as const }
    const me = player(worlds[0], [piece], () => ARCH, { store: new Map(), strokes })
    me.wait(6000); me.pointSpire(at)
    const empty = player(worlds[1], [], () => ARCH, { store: new Map(), strokes: [] })
    empty.pointSpire(at)
    expect(drawn.heightAt(at, AZ) - saved.heightAt(at, AZ)).toBeGreaterThan(0)
    expect(pieceInArchWay(ARCH, piece, WORLD, SIZE)).toBe(false)
    expect(pieceInArchWay(ARCH, piece, WORLD, SIZE, { sculpt: [pit(250)], paths: NO_PATHS })).toBe(false)
    expect(pieceInArchWay(ARCH, piece, WORLD, SIZE, { sculpt: strokes, paths: NO_PATHS })).toBe(true)
    expect(me.inside.standing()).toEqual([])
    expect(me.inside.hint.textContent).toBe(ARCH_WAY_OPEN)
    expect(me.inside.primary.disabled).toBe(true)
    me.act()
    expect(me.mode.pieces).toHaveLength(1)
    expect(empty.inside.primary.disabled).toBe(false)
    empty.act()
    expect(empty.inside.standing()).toHaveLength(1)
  })

  it('seats a spire over a closing ice lead and returns it to the saved water height when it opens', () => {
    const piece = { ...spire(1, 33, 60.3), g: 1 as const }
    const me = player(worlds[0], [piece], () => null, undefined, true)
    const saved = me.store.get(`mira.build.v1:${KEY}`)
    me.turn(ARCH)
    expect(me.inside.standing().map(p => p.y)).toEqual([60])
    me.turn(null)
    expect(me.inside.standing().map(p => p.y)).toEqual([60.3])
    expect(me.store.get(`mira.build.v1:${KEY}`)).toBe(saved)
  })

  it('keeps a piece over a hidden Halo deck out even if a visible deck supports it', () => {
    const halo = { ...terrace(1, 30), k: 'ring' }, support = terrace(2, 46)
    const beacon = spire(3, 34, GROUND + STOREY)
    expect(ids(standingByArch(ARCH, [beacon, support, halo], WORLD, SIZE))).toEqual([2])
  })

  it('catches a brush between samples and rounds the pad before preview, placement and reload', () => {
    const strokes = [{ ...pit(21.6), z: AZ + 5, r: 10 }]
    const me = player(worlds[0], [], () => ARCH, { store: new Map(), strokes })
    me.inside.grid = false
    for (const [x, z] of [[53.5, 1.2], [53.504, 1]]) {
      me.aim(AX + x, AZ + z)
      expect(me.inside.hint.textContent).toBe(ARCH_WAY_OPEN)
      expect(me.inside.primary.disabled).toBe(true)
      me.act()
      expect(me.mode.pieces).toHaveLength(0)
    }
    me.aim(AX + 53.51, AZ + 1)
    me.act()
    expect(me.inside.standing()).toHaveLength(1)
    const saved = [pad(1, AX + 53.504, AZ + 1), pad(2, AX + 53.51, AZ + 1)]
    const loaded = player(worlds[1], saved, () => ARCH, { store: new Map(), strokes })
    expect(ids(loaded.inside.standing())).toEqual([2])
  })

  it('includes a grid cell beyond the road shoulder and riverbank without reading any heights', () => {
    const world = { look: 0, ground: (): number => { throw new Error('sampled ground') } }
    const piece = pad(1, BESIDE, AZ), cell = 4, half = 6
    const road = (x: number) => pieceInArchWay(ARCH, piece, world, SIZE, {
      sculpt: [], paths: { v: 1, r: [[x, AZ - 100, x, AZ + 100]], s: [] },
    })
    const river = (x: number) => {
      const course = { player: true, width: half * 2 * RIVER_WET_SHARE, points: [{ x, z: AZ - 100 }, { x, z: AZ + 100 }] }
      const terrain = { cell, lava: { rivers: [course], pools: [] } } as unknown as TerrainData
      return pieceInArchWay(ARCH, piece, world, SIZE, { sculpt: [], paths: { v: 1, r: [], s: [[x, AZ - 100]] }, terrain })
    }
    const edge = BESIDE + pieceRadius(piece) + SKIRT_LIP + SKIRT_MIN_DEPTH * SKIRT_SPREAD
    const shoulder = edge + ROAD_FLAT_HALF + ROAD_SHOULDER
    const bank = edge + half + RIVER_BANK_REACH
    expect(road(shoulder + cell / 2)).toBe(true)
    expect(road(shoulder + cell * 2)).toBe(false)
    expect(river(bank + cell / 2)).toBe(true)
    expect(river(bank + cell * 2)).toBe(false)
  })

  it('does not let Level ground copy a bank height into a stroke', () => {
    const strokes = [pit(30)]
    const me = player(worlds[0], [], () => ARCH, { store: new Map(), strokes })
    me.inside.brush = { kind: SCULPT.level, name: 'Level ground' }
    me.aim(AX + 30, AZ, 'land')
    expect(me.inside.hint.textContent).toBe(ARCH_WAY_OPEN)
    expect(me.inside.primary.disabled).toBe(true)
    me.act()
    expect(me.inside.now.s).toEqual(strokes)
    me.aim(AX + 50, AZ, 'land')
    expect(me.inside.primary.disabled).toBe(false)
  })

  it('answers alike before and after a save for several hundred pieces around the arch', () => {
    let seed = 731
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const edits = { sculpt: [pit(30)], paths: NO_PATHS }
    const kinds = PIECE_KINDS
    const question = (p: BuildPiece) => pieceInArchWay(ARCH, p, WORLD, SIZE, edits)
    const answers = new Set<boolean>()
    for (let i = 0; i < 400; i++) {
      const x = AX + random() * 180 - 90, z = AZ + random() * 180 - 90
      const kind = kinds[Math.floor(random() * kinds.length)]
      const span = kind.form === 'span' ? { x2: x + 30, y2: GROUND, z2: z, g2: 1 as const } : {}
      const p = { ...pad(1, x, z), ...span, k: kind.id, r: random() * 32 - 16, s: 0.6 + random() * 1.2, seed }
      const saved = parseSave(JSON.parse(serializeSave({ v: 1, n: 2, pieces: [p] })), SIZE).pieces[0]
      const answer = question(p)
      answers.add(answer)
      expect(pieceAsSaved(saved).r).toBe(pieceAsSaved(p).r)
      expect(question(saved), p.k).toBe(answer)
    }
    expect(answers.size).toBe(2)
  })

  it('takes a spire and the stack above a hidden deck, even with another deck below', () => {
    const base = terrace(1, 20)
    const top = spire(2, 30, GROUND + STOREY)
    const middle = { ...terrace(3, 33), s: 0.6, y: GROUND + STOREY, g: 0 as const }
    const last = spire(4, 39, GROUND + 2 * STOREY)
    const other = terrace(5, 42)
    const standing = (...pieces: BuildPiece[]) => ids(standingByArch(ARCH, pieces, WORLD, SIZE))
    expect(standing(base, top)).toEqual([])
    expect(standing(last, middle, base)).toEqual([])
    expect(standing(base, middle, last, other)).toEqual([5])
    expect(standing(base, top, other)).toEqual([5])
  })
})

describe('which pieces are in the way', () => {
  const inWay = (piece: BuildPiece, arch = ARCH) => pieceInArchWay(arch, piece, WORLD, SIZE)

  it('keeps the same dome out on both clients regardless of who draws domes', () => {
    const dome = { ...pad(1, AX, AZ), k: 'seabed' }
    for (const enabled of [true, false]) {
      params.set(seabedDome.def.id, enabled)
      expect(inWay(dome)).toBe(true)
      expect(inWay({ ...dome, x: AX + 200 })).toBe(false)
    }
  })

  it('every kind there is, standing in the opening', () => {
    for (const kind of PIECE_KINDS) {
      const span = kind.form === 'span' ? { x2: AX, y2: GROUND, z2: AZ + 30, g2: 1 as const } : {}
      expect(inWay({ ...pad(1, AX, AZ), k: kind.id, seed: 7, ...span }), kind.id).toBe(true)
    }
  })

  it('a bridge over it, however high, and none that runs beside it', () => {
    for (const y of [GROUND + 8, GROUND + 300]) {
      const over: BuildPiece = { ...pad(1, AX - 60, AZ + 40, y), k: 'span', x2: AX + 60, y2: y, z2: AZ + 40, g2: 0 }
      expect(inWay(over), `${y} m up`).toBe(true)
      expect(inWay({ ...over, x: AX + 60, x2: AX + 120 }), `beside it, ${y} m up`).toBe(false)
    }
  })

  it('a ramp by its own body, not the circle round it', () => {
    const ramp = (x: number): BuildPiece => ({ ...pad(1, x, AZ + 40), k: 'ramp' })
    let x = AX
    while (inWay(ramp(x)) && x < AX + 200) x++
    expect(x, 'in the middle of the way').toBeGreaterThan(AX)
    const circle = pieceRadius(ramp(x))
    expect(archClearingDiscs(ARCH).some(d => Math.hypot(d.x - x, d.z - (AZ + 40)) < d.radius + circle), 'the circle still reaches in').toBe(true)
  })

  it('one on the far side of the world\'s edge', () => {
    const edge = archAt(SIZE / 2 - 5, -50)
    expect(inWay(pad(1, -SIZE / 2 + 10, -50), edge)).toBe(true)
    expect(inWay(pad(1, -SIZE / 2 + 200, -50), edge)).toBe(false)
  })
})
