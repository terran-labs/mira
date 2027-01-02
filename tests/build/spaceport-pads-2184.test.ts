/**
 * Rift Spaceport launch pads, blast aprons, and Spoketown shuttle pad exclusion in build mode (#2184).
 *
 * The bugs this catches: a player sets a piece on either Spaceport launch pad, on the concrete blast
 * apron, or on the Spoketown shuttle pad so rockets or shuttles land through or lift off through it;
 * two players in one room disagree on which pieces stand; a bridge or raised foundation reaches onto
 * a pad; or valid nearby Rift terrain outside the pads is wrongly blocked.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Room } from '../../server/room'
import { buildEveryone } from '../../shared/buildState'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { BuildMode, type BuildHost } from '../../src/build/BuildMode'
import { PIECE_KINDS, STOREY, seabedDome, serializeSave, type BuildPiece } from '../../src/build/playerBase'
import { RoomBuild } from '../../src/build/roomBuild'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { ARCH_OPENING_HEIGHT, type ArchSite } from '../../src/world/arch/contract'
import { ARCH_WAY_OPEN } from '../../src/world/arch/archPieces'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'
import {
  SHUTTLE_PAD_CLEAR,
  SHUTTLE_PAD_CLEAR_RADIUS,
  SPACEPORT_PADS_CLEAR,
  pieceInSpaceportClear,
  spaceportClearZones,
  standingBySpaceport,
  type SpaceportPlan,
} from '../../src/world/spaceport/portPieces'
import {
  BLAST_APRON_EDGE,
  HLS_LOCAL_POS,
  PROPELLANT_FARM_OFFSETS,
  canonical,
  portSite,
} from '../../src/world/spaceport/site'
import { joinRoom } from './joinRoom'

const GROUND = 30, SIZE = 4096, KEY = 'mars:11:3', WORLD = { look: 1, ground: () => GROUND }

/** A rotated Rift TrafficPlan (non-zero port yaw) with separated Spaceport and Spoketown shuttle pad. */
const PLAN: SpaceportPlan = {
  port: { x: -420, y: GROUND, z: 310 },
  solar: { x: -310, z: 180 },
  townPad: { x: 460, y: GROUND, z: -380 },
}
const YAW = Math.atan2(wrapDelta(PLAN.solar.x, PLAN.port.x, SIZE), wrapDelta(PLAN.solar.z, PLAN.port.z, SIZE))
const SITE = portSite(PLAN.port, YAW, SIZE, PLAN.townPad, GROUND + 115)

const LAUNCH_PAD_0 = canonical(SITE, SITE.mounts[0])
const LAUNCH_PAD_1 = canonical(SITE, SITE.mounts[1])
const PORT_SHUTTLE_0 = canonical(SITE, SITE.pads[0])
const PORT_SHUTTLE_1 = canonical(SITE, SITE.pads[1])
const HLS_APRON = canonical(SITE, { x: HLS_LOCAL_POS.x, y: 0, z: HLS_LOCAL_POS.z })
const FARM_0 = canonical(SITE, { x: PROPELLANT_FARM_OFFSETS[0].x, y: 0, z: PROPELLANT_FARM_OFFSETS[0].z })
const TOWN_SHUTTLE = canonical(SITE, SITE.town)

/** Valid Rift ground clear of the blast apron (BLAST_APRON_EDGE + pad radius + foundation skirt + trim). */
const NEAR_PORT_CLEAR = {
  x: Math.ceil((PLAN.port.x + BLAST_APRON_EDGE + 26) / 2) * 2,
  z: Math.round(PLAN.port.z / 2) * 2,
}
/** Valid Rift ground clear of the Spoketown shuttle pad. */
const NEAR_TOWN_CLEAR = {
  x: Math.ceil((TOWN_SHUTTLE.x + SHUTTLE_PAD_CLEAR_RADIUS + 26) / 2) * 2,
  z: Math.round(TOWN_SHUTTLE.z / 2) * 2,
}

const pad = (id: number, x: number, z: number, y = GROUND): BuildPiece => ({
  id, k: 'pad', x, y, z, r: 0, s: 1, g: y === GROUND ? 1 : 0,
})
const snap2 = (v: number) => Math.round(v / 2) * 2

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
  lift: number
  hint: El; primary: El; tool: string; choose(kind: unknown): void; pickUp(tool: string): void
  pick: () => unknown; standing(): readonly BuildPiece[]
}

let page: { store: Map<string, string>; frames: (() => void)[] }
interface Stands { scene: THREE.Scene; system: SpaceBaseSystem }
let worlds: Stands[] = []
let modes: BuildMode[] = []

function player(
  mine: Stands,
  saved: readonly BuildPiece[] = [],
  opts: { spaceport?: () => SpaceportPlan | null; arch?: () => ArchSite | null } = {},
) {
  const own = { store: new Map<string, string>(), frames: [] as (() => void)[] }
  if (saved.length) own.store.set(`mira.build.v1:${KEY}`, serializeSave({ v: 1, n: 90, pieces: saved }))
  const on = <T>(run: () => T): T => { const was = page; page = own; try { return run() } finally { page = was } }
  const now = {
    spaceport: opts.spaceport ?? (() => null),
    arch: opts.arch ?? (() => null),
    open: false,
    ground: GROUND,
    vehicle: { x: 1500, y: GROUND + 1, z: 1500 },
    placements: [] as readonly SpaceBasePlacement[],
    preview: null as SpaceBasePlacement | null,
    at: [0, 0],
  }
  const rebuilt: (() => void)[] = [], copy = new RoomBuild()
  let net: ReturnType<typeof joinRoom> | null = null
  const host: BuildHost = {
    canvas: new El() as never, camera: new THREE.PerspectiveCamera(), room: copy,
    heightAt: () => now.ground, liquidHeightAt: () => -Infinity, look: () => 1, worldKey: () => KEY, playing: () => true, touch: () => false,
    setPlayerBases: placements => { now.placements = placements; mine.system.setPlayerBases(placements) },
    setPreview: p => { now.preview = p }, movePreview: (x, _y, z) => { now.at = [x, z] },
    onWorldRebuilt: run => { rebuilt.push(run); return () => {} }, card: () => {}, cardOpen: () => now.open,
    buildCamera: () => {}, buildCameraHolds: () => true, moveCamera: () => {}, aimCamera: () => {},
    solo: () => !net, vehicle: () => now.vehicle, worldSize: () => SIZE,
    spaceport: () => now.spaceport(),
    arch: () => now.arch(),
  }
  const mode = on(() => new BuildMode(host)), inside = mode as unknown as Inside
  modes.push(mode)
  const frame = () => on(() => { net?.pump(); for (const run of own.frames.splice(0)) run() })
  const group = mine.scene.getObjectByName('space-bases')!
  const met = (pieces: readonly BuildPiece[], touches: (x: number, z: number) => boolean) =>
    pieces.filter(p => touches(p.x + 3, p.z + 2)).map(p => p.id)

  return {
    mode, inside, now, frame,
    openBuild: (room: Room) => room.receive(net!.peer, JSON.stringify({ type: 'param', id: buildEveryone.def.id, value: true })),
    wait: (ms: number) => { for (let t = 0; t < ms; t += 50) { vi.advanceTimersByTime(50); frame() } },
    turnPort: (to: SpaceportPlan | null) => { now.spaceport = () => to; on(() => { for (const run of rebuilt) run() }) },
    aim: (x: number, z: number, tool = 'place') => {
      now.open = true; frame()
      if (inside.tool !== tool) on(() => tool === 'place' ? inside.choose(PIECE_KINDS.find(k => k.id === 'pad')) : inside.pickUp(tool))
      inside.pick = () => ({ x, y: GROUND, z })
      frame()
    },
    act: () => on(() => mode.act()),
    join: (room: Room, name: string) => { on(() => { net = joinRoom(room, name, true, `${name}-token-0123456789abcdef`, copy, name.slice(0, 1).repeat(32)) }) },
    drawn: (pieces: readonly BuildPiece[]) => {
      group.updateMatrixWorld(true)
      return met(pieces, (x, z) => new THREE.Raycaster(new THREE.Vector3(x, 500, z), new THREE.Vector3(0, -1, 0)).intersectObject(group, true).length > 0)
    },
    solid: (pieces: readonly BuildPiece[]) => {
      const colliders = mine.system.playerColliders()
      return met(pieces, (x, z) => colliders.some(c => c.castRay(new RAPIER.Ray({ x, y: 500, z }, { x: 0, y: -1, z: 0 }), 600, false) >= 0))
    },
  }
}

beforeAll(initPhysics)
beforeEach(() => {
  const ground = { data: { size: SIZE, spaceBases: [], settings: { look: 1, arrivalCourt: 0 } }, heightAt: () => GROUND }
  worlds = [0, 1].map(() => { const scene = new THREE.Scene(); return { scene, system: new SpaceBaseSystem(scene, createWorld(9.81), ground as never) } })
  vi.useFakeTimers()
  page = { store: new Map(), frames: [] }
  vi.stubGlobal('document', { createElement: () => new El(), documentElement: new El(), body: new El() })
  vi.stubGlobal('window', { addEventListener: () => {}, dispatchEvent: () => {} })
  vi.stubGlobal('HTMLElement', El)
  vi.stubGlobal('localStorage', { getItem: (k: string) => page.store.get(k) ?? null, setItem: (k: string, v: string) => { page.store.set(k, v) }, removeItem: (k: string) => { page.store.delete(k) } })
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => page.frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const wait = setTimeout
  vi.stubGlobal('setTimeout', (run: () => void, ms: number) => { const own = page; return wait(() => { const was = page; page = own; try { run() } finally { page = was } }, ms) })
})
afterEach(() => {
  for (const mode of modes.splice(0)) mode.dispose()
  for (const w of worlds) w.system.dispose()
  vi.useRealTimers(); vi.unstubAllGlobals()
  for (const p of [seabedDome, buildEveryone]) params.set(p.def.id, p.def.default)
})

describe('Rift Spaceport launch pads, blast aprons, and Spoketown shuttle pad (#2184)', () => {
  it('refuses placement on both launch pads, blast aprons, and the Spoketown shuttle pad, and allows valid nearby Rift terrain', () => {
    const me = player(worlds[0], [], { spaceport: () => PLAN })

    const refusedPortSpots: [string, number, number][] = [
      ['launch pad 0', LAUNCH_PAD_0.x, LAUNCH_PAD_0.z],
      ['launch pad 1', LAUNCH_PAD_1.x, LAUNCH_PAD_1.z],
      ['blast apron centre', PLAN.port.x, PLAN.port.z],
      ['blast apron outer rim', PLAN.port.x + BLAST_APRON_EDGE - 4, PLAN.port.z],
      ['port shuttle pad 0', PORT_SHUTTLE_0.x, PORT_SHUTTLE_0.z],
      ['port shuttle pad 1', PORT_SHUTTLE_1.x, PORT_SHUTTLE_1.z],
      ['HLS cargo blast apron', HLS_APRON.x, HLS_APRON.z],
      ['propellant farm', FARM_0.x, FARM_0.z],
    ]
    for (const [label, x, z] of refusedPortSpots) {
      me.aim(x, z)
      expect(me.inside.hint.textContent, label).toBe(SPACEPORT_PADS_CLEAR)
      expect(me.inside.primary.disabled, label).toBe(true)
      me.act()
      expect(me.mode.pieces, label).toHaveLength(0)
    }

    me.aim(TOWN_SHUTTLE.x, TOWN_SHUTTLE.z)
    expect(me.inside.hint.textContent, 'Spoketown shuttle pad').toBe(SHUTTLE_PAD_CLEAR)
    expect(me.inside.primary.disabled, 'Spoketown shuttle pad').toBe(true)
    me.act()
    expect(me.mode.pieces, 'Spoketown shuttle pad').toHaveLength(0)

    // Valid nearby Rift terrain outside both the blast apron and the Spoketown shuttle pad stays buildable.
    me.aim(NEAR_PORT_CLEAR.x, NEAR_PORT_CLEAR.z)
    expect(me.inside.hint.textContent).not.toBe(SPACEPORT_PADS_CLEAR)
    expect(me.inside.primary.disabled).toBe(false)
    me.act()

    me.aim(NEAR_TOWN_CLEAR.x, NEAR_TOWN_CLEAR.z)
    expect(me.inside.hint.textContent).not.toBe(SHUTTLE_PAD_CLEAR)
    expect(me.inside.primary.disabled).toBe(false)
    me.act()

    expect(me.mode.pieces).toHaveLength(2)
    expect(me.drawn(me.mode.pieces)).toEqual(me.mode.pieces.map(p => p.id))
    expect(me.solid(me.mode.pieces)).toEqual(me.mode.pieces.map(p => p.id))
  })

  it('refuses land brushes on the blast apron and Spoketown shuttle pad, and allows them on valid nearby terrain', () => {
    const me = player(worlds[0], [], { spaceport: () => PLAN })

    me.aim(LAUNCH_PAD_0.x, LAUNCH_PAD_0.z, 'land')
    expect(me.inside.hint.textContent).toBe(SPACEPORT_PADS_CLEAR)
    expect(me.inside.primary.disabled).toBe(true)

    me.aim(TOWN_SHUTTLE.x, TOWN_SHUTTLE.z, 'land')
    expect(me.inside.hint.textContent).toBe(SHUTTLE_PAD_CLEAR)
    expect(me.inside.primary.disabled).toBe(true)

    me.aim(NEAR_PORT_CLEAR.x, NEAR_PORT_CLEAR.z, 'land')
    expect(me.inside.hint.textContent).not.toBe(SPACEPORT_PADS_CLEAR)
    expect(me.inside.primary.disabled).toBe(false)
  })

  it('refuses high bridges crossing a launch pad or shuttle pad, raised foundations reaching the apron, and seam-wrapped overlaps', () => {
    const overLaunch: BuildPiece = {
      ...pad(1, LAUNCH_PAD_0.x - 50, LAUNCH_PAD_0.z, GROUND + 80),
      k: 'span', x2: LAUNCH_PAD_0.x + 50, y2: GROUND + 80, z2: LAUNCH_PAD_0.z, g2: 0,
    }
    expect(pieceInSpaceportClear(PLAN, overLaunch, WORLD, SIZE)).toBe(SPACEPORT_PADS_CLEAR)

    const overShuttle: BuildPiece = {
      ...pad(2, TOWN_SHUTTLE.x - 30, TOWN_SHUTTLE.z, GROUND + 80),
      k: 'span', x2: TOWN_SHUTTLE.x + 30, y2: GROUND + 80, z2: TOWN_SHUTTLE.z, g2: 0,
    }
    expect(pieceInSpaceportClear(PLAN, overShuttle, WORLD, SIZE)).toBe(SHUTTLE_PAD_CLEAR)

    // Raised pad just outside the apron whose foundation skirt flares onto the blast apron.
    const raisedBeside = { ...pad(3, PLAN.port.x + BLAST_APRON_EDGE + 30, PLAN.port.z, GROUND + 40), g: 1 as const }
    expect(pieceInSpaceportClear(PLAN, raisedBeside, WORLD, SIZE)).toBe(SPACEPORT_PADS_CLEAR)

    // World wrap seam: a port seated near +SIZE / 2 refuses pieces placed across -SIZE / 2.
    const seamPlan: SpaceportPlan = {
      port: { x: SIZE / 2 - 20, y: GROUND, z: 0 },
      solar: { x: SIZE / 2 - 20, z: -120 },
      townPad: { x: -SIZE / 2 + 4, y: GROUND, z: 500 },
    }
    expect(pieceInSpaceportClear(seamPlan, pad(4, -SIZE / 2 + 10, 0), WORLD, SIZE)).toBe(SPACEPORT_PADS_CLEAR)
    expect(pieceInSpaceportClear(seamPlan, pad(5, SIZE / 2 - 4, 500), WORLD, SIZE)).toBe(SHUTTLE_PAD_CLEAR)
    expect(pieceInSpaceportClear(seamPlan, pad(6, SIZE / 2 - 200, 500), WORLD, SIZE)).toBeNull()
  })

  it('keeps pads clear and identical for every player in a room, even when an older client sends pad pieces', () => {
    const room = new Room('build', { now: () => Date.now() })
    const oldClient = player(worlds[0])
    const current = player(worlds[1], [], { spaceport: () => PLAN })

    const onLaunch0 = pad(1, snap2(LAUNCH_PAD_0.x), snap2(LAUNCH_PAD_0.z))
    const onLaunch1 = pad(2, snap2(LAUNCH_PAD_1.x), snap2(LAUNCH_PAD_1.z))
    const onShuttle = pad(3, snap2(TOWN_SHUTTLE.x), snap2(TOWN_SHUTTLE.z))
    const clearNearby = pad(4, NEAR_PORT_CLEAR.x, NEAR_PORT_CLEAR.z)

    oldClient.join(room, 'host'); oldClient.wait(300)
    current.join(room, 'jane')
    for (const p of [onLaunch0, onLaunch1, onShuttle, clearNearby]) {
      oldClient.aim(p.x, p.z)
      oldClient.act()
    }
    for (let t = 0; t < 1500; t += 50) { oldClient.wait(50); current.frame() }

    // The up-to-date client hides all three pad pieces and draws/collides only the valid nearby piece.
    expect(current.mode.pieces).toHaveLength(4)
    expect(current.inside.standing().map(p => p.x)).toEqual([NEAR_PORT_CLEAR.x])
    expect(current.drawn(current.mode.pieces)).toEqual(current.inside.standing().map(p => p.id))
    expect(current.solid(current.mode.pieces)).toEqual(current.inside.standing().map(p => p.id))

    // Once the host also runs the spaceport exclusion, both players see the exact same placements.
    oldClient.turnPort(PLAN)
    oldClient.wait(300)
    expect(oldClient.now.placements).toEqual(current.now.placements)

    // Remove tool on a hidden pad piece explains why it is hidden and lets the builder remove it.
    oldClient.aim(onLaunch0.x, onLaunch0.z, 'erase')
    oldClient.wait(5000)
    expect(oldClient.inside.hint.textContent).toContain(SPACEPORT_PADS_CLEAR)
    oldClient.aim(onShuttle.x, onShuttle.z, 'erase')
    expect(oldClient.inside.hint.textContent).toContain(SHUTTLE_PAD_CLEAR)
  })

  it('hides pieces stacked on top of a hidden pad piece and coexists cleanly with a World Arch', () => {
    const deckOnPad: BuildPiece = { ...pad(1, LAUNCH_PAD_0.x, LAUNCH_PAD_0.z), k: 'terrace' }
    const spireOnDeck: BuildPiece = { ...pad(2, LAUNCH_PAD_0.x, LAUNCH_PAD_0.z, GROUND + STOREY), k: 'spire' }
    const clearPiece = pad(3, NEAR_PORT_CLEAR.x, NEAR_PORT_CLEAR.z)
    expect(standingBySpaceport(PLAN, [deckOnPad, spireOnDeck, clearPiece], WORLD, SIZE).map(p => p.id)).toEqual([3])

    // Coexistence: World Arch and Rift Spaceport each report their own reason.
    const arch: ArchSite = {
      pose: { p: [0, GROUND + ARCH_OPENING_HEIGHT * 0.5, 0], n: [0, 0, 1], up: [0, 1, 0] },
      groundY: GROUND,
      wet: false,
    }
    const me = player(worlds[0], [], { spaceport: () => PLAN, arch: () => arch })

    me.aim(0, 0)
    expect(me.inside.hint.textContent).toBe(ARCH_WAY_OPEN)
    me.aim(LAUNCH_PAD_1.x, LAUNCH_PAD_1.z)
    expect(me.inside.hint.textContent).toBe(SPACEPORT_PADS_CLEAR)
    me.aim(TOWN_SHUTTLE.x, TOWN_SHUTTLE.z)
    expect(me.inside.hint.textContent).toBe(SHUTTLE_PAD_CLEAR)
    me.aim(NEAR_PORT_CLEAR.x, NEAR_PORT_CLEAR.z)
    expect(me.inside.primary.disabled).toBe(false)

    // Zones derive dynamically from the supplied plan (no hardcoded coordinates).
    const shifted: SpaceportPlan = {
      port: { x: 900, y: GROUND, z: 900 },
      solar: { x: 900, z: 750 },
      townPad: { x: -900, y: GROUND, z: -900 },
    }
    expect(spaceportClearZones(shifted, SIZE)).not.toEqual(spaceportClearZones(PLAN, SIZE))
    expect(pieceInSpaceportClear(shifted, pad(10, LAUNCH_PAD_0.x, LAUNCH_PAD_0.z), WORLD, SIZE)).toBeNull()
    expect(pieceInSpaceportClear(shifted, pad(11, 900, 900), WORLD, SIZE)).toBe(SPACEPORT_PADS_CLEAR)
    expect(pieceInSpaceportClear(shifted, pad(12, -900, -900), WORLD, SIZE)).toBe(SHUTTLE_PAD_CLEAR)
  })
})
