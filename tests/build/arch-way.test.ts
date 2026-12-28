/**
 * The world arch and what players build (#993, #542): build mode itself, over the real bases a player
 * sees and drives into.
 *
 * The bugs this catches: a wall in the opening of a public room shuts the door for everybody; a piece
 * left out for the arch is still drawn, so a driver goes through a wall they can see, or still solid,
 * so they hit one they cannot; a piece is taken out of somebody's build for good; and one that comes
 * back when the arch goes lands on a car parked in the way.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Room } from '../../server/room'
import { params } from '../../shared/params'
import { BuildMode, type BuildHost } from '../../src/build/BuildMode'
import { PIECE_KINDS, PlacementCache, pieceRadius, seabedDome, serializeSave, type BuildPiece } from '../../src/build/playerBase'
import { RoomBuild } from '../../src/build/roomBuild'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { archClearingDiscs } from '../../src/world/arch/archClearing'
import { ARCH_WAY_OPEN, pieceInArchWay } from '../../src/world/arch/archPieces'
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
interface Inside { hint: El; tool: string; choose(kind: unknown): void; pick: () => unknown; standing(): readonly BuildPiece[] }

/** Whose page is running: their storage and their frames. */
let page: { store: Map<string, string>; frames: (() => void)[] }
/** What stands in a world, as it is drawn and driven into. Made before the page, which has no canvas. */
interface Stands { scene: THREE.Scene; system: SpaceBaseSystem }
let worlds: Stands[] = []
let modes: BuildMode[] = []

function player(mine: Stands, saved: readonly BuildPiece[] = [], arch: () => ArchSite | null = () => null) {
  const own = { store: new Map<string, string>(), frames: [] as (() => void)[] }
  if (saved.length) own.store.set(`mira.build.v1:${KEY}`, serializeSave({ v: 1, n: 90, pieces: saved }))
  const on = <T>(run: () => T): T => { const was = page; page = own; try { return run() } finally { page = was } }
  const now = { arch, open: false, vehicle: { x: 900, y: GROUND + 1, z: 900 }, placements: [] as readonly SpaceBasePlacement[] }
  const rebuilt: (() => void)[] = [], copy = new RoomBuild()
  let net: ReturnType<typeof joinRoom> | null = null
  const host: BuildHost = {
    canvas: new El() as never, camera: new THREE.PerspectiveCamera(), room: copy,
    heightAt: () => GROUND, liquidHeightAt: () => -Infinity, look: () => 0, worldKey: () => KEY, playing: () => true, touch: () => false,
    setPlayerBases: placements => { now.placements = placements; mine.system.setPlayerBases(placements) }, setPreview: () => {}, movePreview: () => {},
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
    mode, inside, now, frame,
    leave: (room: Room) => { room.receive(net!.peer, JSON.stringify({ type: 'leave' })); net = null; on(() => copy.onClose()) },
    /** Time passes in this player's game. */
    wait: (ms: number) => { for (let t = 0; t < ms; t += 50) { vi.advanceTimersByTime(50); frame() } },
    /** The arch turned on or off, which makes the ground again. */
    turn: (to: ArchSite | null) => { now.arch = () => to; on(() => { for (const run of rebuilt) run() }) },
    /** The card open with a landing pad in hand, the cursor on the ground at a place. */
    aim: (x: number, z: number) => {
      now.open = true; frame()
      if (inside.tool !== 'place') on(() => inside.choose(PIECE_KINDS.find(k => k.id === 'pad')))
      inside.pick = () => ({ x, y: GROUND, z })
      frame()
    },
    act: () => on(() => mode.act()),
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
  for (const mode of modes.splice(0)) mode.dispose()
  for (const w of worlds) w.system.dispose()
  vi.useRealTimers(); vi.unstubAllGlobals()
  params.set(seabedDome.def.id, seabedDome.def.default)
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

  it('is told to them once, in a card they have open', () => {
    const me = player(worlds[0], PIECES, () => ARCH)
    const reads = () => { me.now.open = true; me.frame(); return me.inside.hint.textContent }
    expect(reads()).toBe(ARCH_WAY_OPEN)
    me.wait(6000)
    expect(me.inside.hint.textContent).not.toBe(ARCH_WAY_OPEN)
    me.now.open = false; me.frame()
    expect(reads()).not.toBe(ARCH_WAY_OPEN)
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
  })
})

describe('which pieces are in the way', () => {
  const inWay = (piece: BuildPiece, arch = ARCH) => pieceInArchWay(arch, piece, WORLD, SIZE)

  it('every kind there is, standing in the opening', () => {
    // A seabed dome stands nowhere while its switch is off.
    params.set(seabedDome.def.id, true)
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
