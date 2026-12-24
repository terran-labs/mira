/**
 * Build mode (#542): a player sets down pieces from the library and they become part of the world.
 *
 * The owner, 23 December 2026: "I want players to be able to use a gorgeous pre-curated library
 * of procedural structures, structural components, etc - and create and save their own bases on
 * their own worlds", taking "particular inspiration from Fortnite-style custom ingame modeling".
 *
 * How it plays:
 *  - Desktop: O opens it. The camera becomes the roam camera (W A S D, Q, E), the cursor is free,
 *    and the chosen piece follows the cursor as it will be built. Click places it and keeps the
 *    piece in hand. The wheel turns it, right drag looks around.
 *  - Touch: the Build chip opens it. Driving and looking stay as they are. A tap sets the piece
 *    down as a preview and the Place button builds it.
 *  - A piece pointed at a deck or roof stands on it. A piece pointed at the ground seats itself
 *    on a foundation, on water too.
 *
 * What is built is kept in this browser, per world, and loads with the world. In a room that carries
 * builds everyone sees one build, the room's (roomBuild.ts): whoever started the world builds in it,
 * and everyone else too while they have opened it ("Everyone can build"). Their browser keeps all of
 * it, friends' work and names included. A friend's keeps nothing of somebody else's world.
 *
 * Nothing here draws. The preview and the finished pieces go through the world's base system
 * (SpaceBaseSystem.setPreview, setPlayerBases) with its own materials.
 */
import * as THREE from 'three/webgpu'
import { isEditableTarget } from '../core/Input'
import { defineParam, params } from '../../shared/params'
import { ARCH_PALETTES } from '../world/architecture/grammar'
import type { SpaceBasePlacement } from '../world/architecture/spaceBaseLayout'
import type { BaseArrivalCue } from '../world/architecture/SpaceBaseSystem'
import { MAX_BRUSH, MAX_STAMPS, MIN_BRUSH, MIN_POND, POND_NEAR, SCULPT, pondSearch, searchPond, sculptKey, type PondRefusal, type SculptKind, type SculptStamp } from '../world/terrain/sculpt'
import { landFor, saveLand } from './landStore'
import { keepMakers, readMakers } from './makerStore'
import { scatterFor, saveScatter } from './scatterStore'
import { scatterBrushesFor, scatterStamp, strokeSeed, type ScatterBrush } from './scatterBrush'
import { MAX_SCATTER, SCATTER, scatterKey, type ScatterKind, type ScatterStamp } from '../world/terrain/scatter'
import { PATH_BRUSHES, PathEditor, courseKey, coursePreview, pathHint, worldPoursNothing, type PathBrushKind } from './pathBrushes'
import { NO_PATHS, pathsKey, type PlayerPaths } from '../world/terrain/playerPaths'
import { CourseRun, courseTime, gatesOf, type Gate } from './course'
import { pathsFor, savePaths } from './pathStore'
import { itemText, pathItems, wireOf, type BuildItem, type Refused, type RoomBuild } from './roomBuild'
import { BUILD_HALVES, buildClearance, buildEveryone, buildGuestBrush, buildTypes, guestRefusal, type BuildHalf, type BuildRefusal, type BuildType } from '../../shared/buildState'
import { nearestImage, wrapCoord, wrapDelta } from '../../shared/wrap'
import { groundUnder, levelUnder, type Spot } from './cursorRay'
import { copyCurveState } from '../world/curve'
import { blockedByVehicle, clearArrival, piecesToHold } from './vehicleGuard'
import { MADE_WITH_NOTHING, reshapeAsk, type MadeWith } from './reshapeAsk'
import './build-mode.css'
import { setDryPockets } from '../world/water/dryPocket'
import { waterWaveHeight } from '../world/water/params'
import {
  MAX_PIECES, PIECE_GROUPS, PIECE_KINDS, PlacementCache, buildFuse, clampScale, parseSave, pieceCenter, pieceFootprint, pieceKind, pieceRadius, pieceTops,
  previewPlan, serializeSave, spanAllowed, SEABED, seabedDepthNeeded, seabedDome, seabedPockets,
  type BuildPiece, type BuildWorld, type FinishId, type PieceGroup, type PieceKind,
} from './playerBase'

export interface BuildHost {
  readonly canvas: HTMLCanvasElement
  readonly camera: THREE.Camera
  /** Ground height, and the liquid surface above it (-Infinity where there is none). */
  heightAt(x: number, z: number): number
  liquidHeightAt(x: number, z: number): number
  /** True where a base, a landmark or an arrival pad stands: that ground keeps its shape (heldGround.ts). */
  groundHeld?(x: number, z: number): boolean
  /** The liquid at a point, and where it stands without its waves. Absent: no seabed dome is offered. */
  liquidKindAt?(x: number, z: number): 'water' | 'lava' | null
  liquidLevelAt?(x: number, z: number): number
  /** The world's architectural look. */
  look(): number
  /** Names the world, so each world keeps its own save. */
  worldKey(): string
  /** True while the player is in a world and no menu is open. */
  playing(): boolean
  touch(): boolean
  /** `arrive` marks the piece the player has just placed, so only it builds itself in. */
  setPlayerBases(placements: readonly SpaceBasePlacement[], arrive?: BaseArrivalCue): void
  setPreview(placement: SpaceBasePlacement | null): void
  movePreview(x: number, y: number, z: number, yaw: number): void
  onWorldRebuilt(listener: () => void): () => void
  /** Free the cursor and fly the camera while building (on touch the drive stick flies it); restore on leaving. */
  enterFreeCamera(): void
  leaveFreeCamera(): void
  /** False while anyone else is in the room. Decides building only where the room carries no builds. */
  solo(): boolean
  /**
   * The room's copy of the build (roomBuild.ts). While it is live, everyone in the room sees the
   * room's build, and only those it says may change it. Absent or not live (an older room server), nothing
   * built or shaped is shown or collided while anyone else is in the room.
   */
  room?: RoomBuild
  /** Regenerate the ground after the player shaped it. Absent where the ground cannot be reshaped. */
  reshape?(): void
  /** The scatter brushes this world offers (scatter.ts scatterKindsFor). Absent: none. */
  scatterKinds?(): readonly ScatterKind[]
  /** Where the player's vehicle is, so nothing is built on top of it. */
  vehicle?(): { x: number; y: number; z: number } | null
  /** The side of the wrapping world, m, so what is built and brushed is kept inside the tile. Absent: no wrapping. */
  worldSize?(): number
  /** Where every other vehicle this client knows of is (other drivers in the room, bots), for the same guard. */
  others?(): { x: number; y: number; z: number }[]
  /** The bots alone: nobody's own game keeps a piece off them, so this one does. */
  bots?(): { x: number; y: number; z: number }[]
  /** The other drivers without the bots: the vehicles the room keeps a guest's work clear of (shared/buildState.ts guestRefusal). */
  players?(): { x: number; z: number }[]
  /** True while someone has just joined the room and this client has not yet heard where they are. */
  arriving?(): boolean
  /** Put the player's vehicle at rest on the floor at (x, y, z): only for arriving in a room (arriveClear). */
  arriveAt?(x: number, y: number, z: number): void
  /**
   * Whether one of the world's trees stands in this ground (a piece's footprint) or within the
   * margin trees keep from a piece (scatter.ts treeInsideKeepOut): true means a regeneration
   * would take a tree away. Absent: build mode never regenerates for the world's trees.
   */
  treeIn?(footprint: { x: number; z: number; x2: number; z2: number; r: number }): boolean
  /** Why the world would pour no pond here with this brush width, or null where it would (sculpt.ts pondRefusal). */
  pondRefusal?(x: number, z: number, r: number): PondRefusal | null
  /** The player's vehicle: how far its body centre rides above what its wheels stand on, m. */
  vehicleRest?(): number
  /**
   * Whether a vehicle with its body centre at (x, y, z) would be in the solid parts of what is
   * built here: asked of the built colliders (builtSolid.ts), so the inside of a hall is not solid.
   */
  solidAt?(x: number, y: number, z: number): boolean
}

/** Opens and closes build mode. No other part of the game may use it (build-key.test.ts). */
export const BUILD_KEY = 'KeyO'
const STORE = 'mira.build.v1:'
/** The least time between two remakings of the world for ground other players shape, painted or paved, s: each costs this device a stretch of slower frames. */
const othersGround = defineParam<number>({
  id: 'build.othersGround', label: 'Seconds between other players\' changes to the ground', group: 'Build', scope: 'client', default: 3, min: 0.5, max: 30, step: 0.5,
})
/** Other players' work is kept in this browser once it has been quiet for this long, ms. */
const KEEP_THEIRS_MS = 2000
const REACH = 700
const TURN = Math.PI / 12
const HISTORY = 60
const FINISHES: readonly { id: FinishId | undefined; name: string; swatch: string }[] = [
  { id: undefined, name: 'This world', swatch: 'conic-gradient(#8fd3ff, #ffd28a, #c9a2ff, #8fd3ff)' },
  ...(Object.keys(ARCH_PALETTES) as FinishId[]).map(id => ({ id, name: ARCH_PALETTES[id].label, swatch: ARCH_PALETTES[id].glass })),
]

interface Brush { readonly kind: SculptKind; readonly name: string; readonly blurb: string; readonly icon: string; readonly path?: PathBrushKind }
const BRUSHES: readonly Brush[] = [
  { kind: SCULPT.raise, name: 'Raise hills', blurb: 'Lift the ground under the brush. Drag to build a ridge.', icon: 'M2 19l6-9 4 5 3-4 7 8z' },
  { kind: SCULPT.carve, name: 'Carve valleys', blurb: 'Dig the ground away. Below sea level the water comes in.', icon: 'M2 6h4l4 10 3-5 3 5 2-10h4M2 20h20' },
  { kind: SCULPT.level, name: 'Level ground', blurb: 'Flatten to the height where the stroke began. Good under a base.', icon: 'M3 14h18M3 14l3-5M21 14l-3-5M6 9h12M7 18h10' },
  { kind: SCULPT.smooth, name: 'Smooth', blurb: 'Soften sharp edges and steps.', icon: 'M2 16c4 0 4-7 8-7s4 7 8 7 4-3 4-3' },
  { kind: SCULPT.pond, name: 'Pour a pond', blurb: 'Dig a basin and fill it. The surface finds its own level and never climbs a bank.', icon: 'M12 3c3 4 5 6.5 5 9a5 5 0 0 1-10 0c0-2.5 2-5 5-9zM3 20c2 0 2-1.5 4.5-1.5S10 20 12 20s2-1.5 4.5-1.5S19 20 21 20' },
  // Roads and rivers (pathBrushes.ts): `kind` is unused for them.
  ...PATH_BRUSHES.map(b => ({ ...b, kind: SCULPT.smooth })),
]
const LAND = 'Land'
/** The keys build mode's tools answer to (onKey), beside T and Escape. */
const BUILD_KEYS: ReadonlySet<string> = new Set(['KeyR', 'BracketRight', 'BracketLeft', 'Period', 'Comma', 'KeyX', 'KeyG', 'Enter'])
type DockGroup = PieceGroup | typeof LAND

/** A world's build in its four parts (shared/buildState.ts). Never changed in place, so the parts tell what changed by being other lists. */
interface Build { readonly p: readonly BuildPiece[]; readonly s: readonly SculptStamp[]; readonly c: readonly ScatterStamp[]; readonly r: PlayerPaths }
const NOTHING: Build = { p: [], s: [], c: [], r: NO_PATHS }
const itemsOf = (half: BuildHalf, build: Build): readonly BuildItem[] => half === 'r' ? pathItems(build.r) : build[half]
const withItems = (build: Build, half: BuildHalf, items: readonly BuildItem[]): Build => ({
  ...build, [half]: half === 'r' ? { v: 1, r: items.filter(l => (l as number[]).length > 2), s: items.filter(l => (l as number[]).length === 2) } : items,
})
const holds = (build: Build): boolean => BUILD_HALVES.some(half => itemsOf(half, build).length > 0)
const sameBuild = (a: Build, b: Build): boolean => BUILD_HALVES.every(half => {
  if (a[half] === b[half]) return true
  const was = new Set(itemsOf(half, a)), is = itemsOf(half, b)
  return was.size === is.length && is.every(item => was.has(item))
})

interface Hit {
  x: number; y: number; z: number
  /** The top the cursor is on, when it is on one. */
  top?: { x: number; y: number; z: number; r: number; inner: number }
}

interface SpanEnd { x: number; y: number; z: number; g: 0 | 1; top?: Hit['top'] }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

const icon = (path: string): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`

/** How long each frame may look for ground that will hold a pond, ms. */
const POND_FRAME_MS = 3
const POND_REFUSED: Record<PondRefusal, string> = {
  pad: 'This would flood the arrival pad. Pour it a little further off.',
  road: 'This would flood a road. Pour it further off, or narrow the brush.',
  standing: 'Something stands here, and a pond would drown it. Pour it further off, or narrow the brush.',
  water: 'There is water here already. Pour it further off, or narrow the brush.',
  steep: 'This ground is too steep to hold water. Carve a hollow first, or find a gentler slope.',
  full: 'This world has all the ponds it can hold. Undo or clear some.',
}

/** Why the room took something back (or build mode never sent it), in the dock's words. */
const REFUSED: Partial<Record<BuildRefusal, string>> = {
  closed: 'Only the player who started this world builds here now.',
  size: 'That is larger than this world lets a guest build.',
  owner: 'Another player\'s work stands there. Build beside it.',
  near: 'Another player is right there. Leave them some room.',
  budget: 'This world holds no more of that. Undo or clear some.',
}
const TYPE_NAMES: Record<BuildType, string> = { piece: 'pieces', stroke: 'strokes of shaped ground', pond: 'ponds', plant: 'strokes of plants', road: 'roads', river: 'rivers' }

export class BuildMode {
  /** The build in hand: the room's while one is live, else the player's own. Changed by `put` alone. */
  private now: Build = NOTHING
  /** The number the next piece built outside a room gets. In a room RoomBuild numbers them. */
  private nextId = 1
  /** Whose an item is, by name, when it is not this player's own. */
  private makers = new WeakMap<object, string>()
  private readonly paths = new PathEditor(paths => { this.put('r', paths) })
  private undone: Build[] = []
  private history: Build[] = []
  private brush: Brush | ScatterBrush = BRUSHES[0]
  private scatterSeed = 0
  /** The smallest a pond is poured (MIN_POND). At 30 m hardly any ground in view of an arrival base was
   * clear enough for one, so a player's first strokes there were refused. The wheel and + widen it. */
  private brushRadius = MIN_POND
  private brushStrength = 4
  private stroke: { x: number; z: number; level: number } | null = null
  private reshapeTimer: ReturnType<typeof setTimeout> | undefined
  /** When the waiting remake is due, and when the world was last remade for a change to its ground. */
  private reshapeDue = 0
  private reshapedAt = -Infinity
  private keepTimer: ReturnType<typeof setTimeout> | undefined
  private readonly cache = new PlacementCache()
  private key = ''
  private active = false
  private tool: 'place' | 'erase' | 'land' = 'place'
  private kind: PieceKind = PIECE_KINDS[0]
  private group: DockGroup = PIECE_GROUPS[0]
  private yaw = 0
  private scale = 1
  private lift = 0
  private grid = true
  private finish: FinishId | undefined
  /** What the next piece's own variety is drawn from: the same on every screen, whatever number the piece gets there. */
  private seed = strokeSeed()
  private spanStart: SpanEnd | null = null

  private pointer: { x: number; y: number } | null = null
  private looking = false
  private tap: { id: number; x: number; y: number; t: number } | null = null
  private candidate: BuildPiece | null = null
  private target: BuildPiece | null = null
  private shownShape = ''
  private courseAt: { x: number; y: number; z: number } | null = null
  private shownAt = ''
  private settle = 0
  private frame = 0
  private offered = false
  /** Whether what is built and shaped is in the world at all, and whether this player may change it. */
  private shown = true
  private canEdit = true
  /** True while the build in hand is the player's own world, so it is kept in this browser. */
  private keeps = true
  private live = false
  private settled = ''
  /** What others in the room have changed since `takeUp` last ran. */
  private readonly theirs = new Set<BuildHalf>()
  /** The pieces last given to the world, so one coming in where a vehicle stands can wait. Null: nothing waits. */
  private placed: readonly BuildPiece[] | null = null
  /** True when the piece in hand cannot be built because the player's vehicle is under it. */
  private parkedUnder = false
  /** True when the piece in hand waits for a player who has just joined to say where they are. */
  private awaitingGuest = false
  /** Why the brush or piece in hand cannot go where the cursor is, for a guest (guestRule). */
  private rule: string | null = null
  /** The welcome (RoomBuild.epoch) whose whole build has been taken up. */
  private arrivedFor = 0
  /** Pieces of the build kept out of the world because a vehicle stands where they go (waiting). */
  private held: ReadonlySet<number> = new Set()
  /** The waiting pieces the dock has spoken of. */
  private toldHeld: ReadonlySet<number> = this.held
  /** A line the dock shows in place of the tool's hint for a moment: why something was refused. */
  private notice: { text: string; until: number } | null = null
  /** The redo steps the last remember() discarded, handed back if that step turns out empty. */
  private redoBefore: Build[] = []
  private readonly ray = new THREE.Raycaster()
  private readonly ndc = new THREE.Vector2()
  private readonly bend = new THREE.Vector3()
  private readonly spot: Spot = { x: 0, y: 0, z: 0 }
  private readonly abort = new AbortController()

  private readonly course = new CourseRun()
  private gates: Gate[] = []
  private courseShown = 0
  private readonly courseChip = el('div', 'mira-course')
  private readonly chip = el('button', 'mira-build-chip')
  private readonly dock = el('div', 'mira-build-dock')
  private readonly tabs = el('div', 'mb-tabs')
  private readonly shelf = el('div', 'mb-shelf')
  private readonly hint = el('div', 'mb-hint')
  private readonly count = el('span', 'mb-count')
  private readonly primary = el('button', 'mb-primary')
  private readonly tools = el('div', 'mb-tools')
  private readonly finishRow = el('div', 'mb-finishes')
  private toolButtons: Record<string, HTMLButtonElement> = {}

  constructor(private readonly host: BuildHost) {
    this.buildDom()
    if (host.room) host.room.onRefused = refused => this.takenBack(refused)
    const { signal } = this.abort
    const capture = { capture: true, signal }
    window.addEventListener('keydown', e => this.onKey(e), capture)
    window.addEventListener('pointerdown', e => this.onPointerDown(e), capture)
    window.addEventListener('pointermove', e => this.onPointerMove(e), capture)
    window.addEventListener('pointerup', e => this.onPointerUp(e), capture)
    window.addEventListener('pointercancel', () => { this.looking = false; this.tap = null; if (this.stroke) this.dropEmptyStep(); this.stroke = null }, capture)
    window.addEventListener('wheel', e => this.onWheel(e), { capture: true, passive: false, signal })
    const off = host.onWorldRebuilt(() => { this.shownShape = ''; this.pondGround = ''; this.takeUp(true) })
    signal.addEventListener('abort', off, { once: true })
    // Turning the seabed dome on or off shows or withdraws domes already built, and their air.
    const offSeabed = params.onChange(id => {
      if (id !== seabedDome.def.id) return
      if (!seabedDome.value && this.kind.seabed) this.kind = PIECE_KINDS[0]
      this.apply()
      if (this.active) this.renderShelf()
    })
    signal.addEventListener('abort', offSeabed, { once: true })
    // Turning deck fusing on or off rebuilds what stands, so the setting shows at once.
    const offFuse = params.onChange(id => { if (id === buildFuse.def.id) this.apply() })
    signal.addEventListener('abort', offFuse, { once: true })
    window.addEventListener('pagehide', () => this.keepTheirs(), { signal })
    this.takeUp(true)
    this.tick()
  }

  get isActive(): boolean { return this.active }
  /** The pieces in hand, for checks and for sharing later. */
  get pieces(): readonly BuildPiece[] { return this.now.p }
  /** Counts every change to what stands or is shaped here (wayOut.ts). */
  changes = 0
  /** Whether anything built or shaped in the world now showing comes within `reach` metres of a point. */
  touches(x: number, z: number, reach: number): boolean {
    if (!this.shown) return false
    const near = (px: number, pz: number, r: number) => Math.hypot(wrapDelta(x, px, this.size), wrapDelta(z, pz, this.size)) < reach + r
    return this.now.s.some(s => near(s.x, s.z, s.r)) || this.now.p.some(p => { const c = pieceCenter(p); return near(c.x, c.z, pieceRadius(p)) })
  }
  /** Whether a player shaped the ground at a point of the world now showing. */
  shapedAt(x: number, z: number): boolean {
    return this.shown && this.now.s.some(s => Math.hypot(wrapDelta(x, s.x, this.size), wrapDelta(z, s.z, this.size)) < s.r)
  }

  dispose(): void {
    this.close()
    this.keepTheirs()
    if (this.host.room) this.host.room.onRefused = null
    clearTimeout(this.reshapeTimer)
    this.abort.abort()
    setDryPockets([])
    cancelAnimationFrame(this.frame)
    this.chip.remove()
    this.dock.remove()
    this.courseChip.remove()
  }

  // -------------------------------------------------------------------------------------------
  // The save

  private world(): BuildWorld {
    return { look: this.host.look(), ground: (x, z) => this.host.heightAt(x, z) }
  }

  /** This player's own build of a world, as this browser keeps it, friends' work in it and their names. */
  private saved(): Build {
    let raw: unknown = null
    try { raw = JSON.parse(localStorage.getItem(STORE + this.key) ?? 'null') } catch { raw = null }
    const save = parseSave(raw)
    this.nextId = save.n
    const build: Build = { p: save.pieces, s: landFor(this.key), c: scatterFor(this.key), r: pathsFor(this.key) }
    readMakers(this.key, this.parts(build), this.makers)
    return build
  }

  private parts(build: Build) { return { p: build.p, s: build.s, c: build.c, r: pathItems(build.r) } }

  /** Keep the build in hand in this browser, if it is the player's own world: one part of it, or all. */
  private keep(halves: readonly BuildHalf[] = BUILD_HALVES): void {
    if (!this.keeps) return
    const { p, s, c, r } = this.now
    if (halves.includes('s')) saveLand(this.key, s)
    if (halves.includes('c')) saveScatter(this.key, c)
    if (halves.includes('r')) savePaths(this.key, r)
    if (halves.includes('p')) {
      try {
        if (p.length) localStorage.setItem(STORE + this.key, serializeSave({ v: 1, n: this.nextId, pieces: p }))
        else localStorage.removeItem(STORE + this.key)
      } catch { /* A full or forbidden store loses the save, never the session. */ }
    }
    keepMakers(this.key, this.parts(this.now), this.makers)
  }

  /** What others built is kept a moment after they stop, not at every stroke. This keeps it now, when it is still waiting. */
  private keepTheirs(): void {
    if (this.keepTimer === undefined) return
    clearTimeout(this.keepTimer)
    this.keepTimer = undefined
    this.keep()
  }

  /**
   * Change one part of the build. Every change comes through here. In a room the change goes to the
   * room and what comes back is the room's list, with everybody else's work in it. Outside one, it is
   * the player's own. False when nothing came of it: it was the same already, or is not theirs to change.
   */
  private put<H extends BuildHalf>(half: H, next: Build[H]): boolean {
    const was = this.now[half]
    if (this.canEdit && next !== was) {
      if (this.live) {
        const room = this.host.room!
        // Others' changes first, into what can be undone as well, so none of them is taken for this one.
        this.catchUp()
        room.push(half, this.key, next as never, was as never)
        this.now = { ...this.now, [half]: this.inRoom(half) }
        this.keep([half])
      } else {
        this.now = { ...this.now, [half]: next }
        this.keep([half])
        // The paths as a reload reads them back, so the world is made with exactly those.
        if (half === 'r') this.now = { ...this.now, r: pathsFor(this.key) }
      }
    }
    if (half === 'r') this.paths.follow(this.now.r)
    return this.now[half] !== was
  }

  /** The room's list for one part of this world: the same object for as long as nothing in it changes. */
  private inRoom<H extends BuildHalf>(half: H): Build[H] {
    const room = this.host.room!, key = this.key
    const list = half === 'p' ? room.pieces(key) : half === 's' ? room.land(key) : half === 'c' ? room.scatter(key) : room.paths(key)
    return (list ?? NOTHING[half]) as Build[H]
  }

  /** Take in what others changed in the room since its lists were last read here. */
  private catchUp(): void {
    for (const half of BUILD_HALVES) {
      const now = this.inRoom(half)
      if (now === this.now[half]) continue
      const was = new Set(itemsOf(half, this.now)), is = new Set(itemsOf(half, { ...this.now, [half]: now }))
      const came = [...is].filter(item => !was.has(item)), gone = new Set([...was].filter(item => !is.has(item)))
      for (const item of came) { const maker = this.host.room!.maker(item); if (maker) this.makers.set(item, maker.name) }
      this.now = { ...this.now, [half]: now }
      this.theirs.add(half)
      if (came.length || gone.size) this.rewrite(half, came, gone)
    }
    if (!this.theirs.size) return
    this.paths.follow(this.now.r)
    if (this.keeps && this.keepTimer === undefined) this.keepTimer = setTimeout(() => this.keepTheirs(), KEEP_THEIRS_MS)
  }

  /** What others did stays done through this player's undo and redo: it goes into every step of both. */
  private rewrite(half: BuildHalf, came: readonly BuildItem[], gone: ReadonlySet<BuildItem>): void {
    // Most steps share their lists, so each list is done once.
    const done = new Map<unknown, Build>()
    const step = (build: Build): Build => {
      let made = done.get(build[half])
      if (!made) {
        const items = itemsOf(half, build)
        made = withItems(build, half, [...items.filter(item => !gone.has(item)), ...came.filter(item => !items.includes(item))])
        done.set(build[half], made)
      }
      return { ...build, [half]: made[half] }
    }
    this.history = this.history.map(step)
    this.undone = this.undone.map(step)
    this.redoBefore = this.redoBefore.map(step)
  }

  /** The room would not take something made here. It is gone again from the build, and from what can be undone. */
  private takenBack({ half, why }: Refused): void {
    this.refuse(REFUSED[why] ?? 'That could not be built. Try again.')
    this.catchUp()
    while (this.history.length && sameBuild(this.history[this.history.length - 1], this.now)) this.history.pop()
    if (half !== 'p') this.reshapeSoon()
    this.renderState()
  }

  /**
   * Whoever started the world comes to a room that holds nothing for it yet: what this browser keeps
   * of it becomes the room's, with friends' work under their names. An empty one is begun as well
   * once everybody may build, or they would have nothing to build in.
   */
  private bring(): void {
    const room = this.host.room!, own = this.saved()
    if (holds(own)) for (const half of BUILD_HALVES) room.offer(half, this.key, itemsOf(half, own), item => this.makers.get(item))
    else if (buildEveryone.value) room.push('p', this.key, [], [])
  }

  /**
   * They come back to a room that holds the world's build. The room's is the one, but anything of
   * their own that only this browser has (the last edits before a reload, or work done meanwhile
   * alone) goes to it too. Nothing is ever taken away by this.
   */
  private bringMissing(): void {
    const room = this.host.room!, own = this.saved()
    for (const half of BUILD_HALVES) {
      const there = itemsOf(half, { ...NOTHING, [half]: this.inRoom(half) }), texts = new Set(there.map(item => itemText(half, item)))
      const missing = itemsOf(half, own).filter(item => !this.makers.has(item) && !texts.has(itemText(half, item)))
      if (missing.length) room.push(half, this.key, [...there, ...missing] as never, there as never)
    }
  }

  /**
   * Work out where this world's build comes from and take it up, whenever that could have changed:
   * another world, joining or leaving a room, the room's build changing, its builder coming or going,
   * building opened or closed, company. `force`: the world was remade, so everything is set in it again.
   *  - A room that carries builds: the room's, for everyone. While it holds nothing for this world,
   *    whoever started the world brings theirs, and anybody else sees the world as its seed makes it.
   *  - No such room: the player's own, alone only.
   */
  private takeUp(force = false): void {
    const room = this.host.room
    const live = room?.live === true
    const key = this.host.worldKey()
    const solo = this.host.solo()
    const stamp = () => `${key}|${live ? `${room!.epoch}.${room!.version}.${room!.isBuilder}.${room!.mayEdit}.${buildEveryone.value}` : solo}`
    if (!force && stamp() === this.settled) return
    const switched = key !== this.key || live !== this.live
    const wasShown = this.shown
    if (switched) {
      // What friends built in the world being left, before its lists are gone.
      this.keepTheirs()
      this.key = key
      this.live = live
      this.history = []
      this.undone = []
      this.spanStart = null
      this.stroke = null
      this.placed = null
      this.theirs.clear()
      this.keeps = !live
      this.paths.close()
      this.now = !live || room!.isBuilder ? this.saved() : NOTHING
      this.paths.follow(this.now.r)
    }
    let first = false, arrived = false
    if (live) {
      const builder = room!.isBuilder
      if (builder && room!.heldWorld !== key) { this.bring(); this.keeps = true; this.arrivedFor = room!.epoch }
      // Until every part has come, a build already on show stays as it is: no deck goes from under a vehicle.
      const ready = room!.ready(key)
      if (ready && builder && !this.keeps) { this.bringMissing(); this.keeps = true }
      if (ready || room!.heldWorld !== key) this.catchUp()
      if (ready && this.arrivedFor !== room!.epoch) {
        this.arrivedFor = room!.epoch
        first = true
        // Joining, and not coming back after a dropped connection: nothing waits, the player is brought clear instead (arriveClear).
        if (room!.joined === room!.epoch) { this.placed = null; arrived = this.now.p.some(p => this.makers.has(p)) }
      }
      this.shown = true
      this.canEdit = room!.mayEdit && (ready || (builder && room!.heldWorld !== key))
    } else {
      this.shown = this.canEdit = solo
    }
    this.settled = stamp()
    if (!this.canEdit) { this.stroke = null; this.spanStart = null }
    if (force || switched || first || wasShown !== this.shown || this.theirs.has('p')) this.apply()
    else this.renderState()
    // After the pieces are in the world: where the player may stand is asked of their colliders.
    if (arrived) this.arriveClear()
    if (!live || room!.heldWorld !== key || room!.ready(key)) this.askReshape(!live || switched || first)
    this.theirs.clear()
  }

  /** What the world was last asked to be made with (reshapeAsk.ts). */
  private madeWith: MadeWith = MADE_WITH_NOTHING

  /**
   * Ask the world to regenerate, when the build now in play calls for it: see reshapeAsk.ts for
   * the rule. In a room that carries builds a piece set down in an open meadow asks for nothing.
   */
  private askReshape(force: boolean): void {
    const ground = `${this.shown}|${sculptKey(this.now.s)}|${pathsKey(this.now.r)}|${scatterKey(this.now.c)}`
    const treeIn = this.host.treeIn
    // The player's own strokes have already asked, after the brush's pause (reshapeSoon).
    const { ask, made } = reshapeAsk(this.madeWith, ground, this.shown ? this.standing() : [], treeIn && (f => treeIn(f)), force, !this.theirs.size)
    this.madeWith = made
    if (force) this.host.reshape?.()
    else if (ask === 'soon') this.reshapeSoon()
    // Somebody else's: soon after a quiet spell, and no more often than `othersGround` while they go on.
    else if (ask === 'now') {
      const now = performance.now(), due = Math.max(now + 350, this.reshapedAt + othersGround.value * 1000)
      if (this.reshapeTimer === undefined || this.reshapeDue > due) this.reshapeSoon(due - now)
    }
  }

  /** Set the pieces in hand in the world. */
  private apply(arrive?: BaseArrivalCue): void {
    this.changes++
    this.held = this.waiting()
    const standing = this.standing()
    this.host.setPlayerBases(this.shown ? this.cache.placements({ v: 1, n: 0, pieces: standing }, this.world()) : [], arrive)
    // Air in every seabed dome that is drawn, in the same step as its glass (dryPocket.ts).
    setDryPockets(this.shown && seabedDome.value ? seabedPockets(standing) : [], this.size)
    this.placed = this.shown ? standing : []
    this.gates = this.shown ? gatesOf(standing) : []
    this.course.reset()
    this.course.best = this.bestTime()
    this.renderState()
  }

  private commit(next: readonly BuildPiece[], arrive?: BaseArrivalCue): void {
    this.remember()
    const before = this.now.p
    if (!this.put('p', next)) { this.dropEmptyStep(); return }
    this.apply(arrive)
    this.keepTreesOff(before)
  }

  /**
   * Trees keep off built pieces when the world generates (scatter.ts KeepOut, keepOffPieces), so
   * once pieces change the world regenerates for them to step aside:
   *  - painted trees: always, as before;
   *  - the world's own trees: only when one stands where a piece that was not there before
   *    (placed, moved or scaled: `before` is the pieces as they were) now is. A piece set down
   *    in an open meadow regenerates nothing. A piece taken away asks for nothing either: the
   *    trees it kept off come back at the next generation.
   * In company outside a room that carries builds, nothing is asked for: there no build is in
   * play. In a room that carries builds this is decided in one place, by one rule, whoever built it
   * (askReshape).
   */
  private keepTreesOff(before: readonly BuildPiece[]): void {
    if (this.live) { this.askReshape(false); return }
    if (this.now.c.some(stamp => stamp.k === SCATTER.trees)) { this.reshapeSoon(); return }
    const treeIn = this.host.treeIn
    if (!treeIn || !this.host.solo()) return
    for (const piece of this.now.p) {
      if (before.includes(piece)) continue
      const footprint = pieceFootprint(piece)
      if (footprint && treeIn(footprint)) { this.reshapeSoon(); return }
    }
  }

  private remember(): void {
    this.history.push(this.now)
    if (this.history.length > HISTORY) this.history.shift()
    this.redoBefore = this.undone
    this.undone = []
  }

  /** The pieces as they stand in the world: without those waiting for a vehicle to drive clear. */
  private standing(): readonly BuildPiece[] {
    return this.held.size ? this.now.p.filter(p => !this.held.has(p.id)) : this.now.p
  }

  private refuse(text: string): void {
    this.notice = { text, until: performance.now() + 4500 }
  }

  private restore(state: Build): void {
    const before = this.now.p
    this.paths.close()
    const ground = [this.put('s', state.s), this.put('r', state.r), this.put('c', state.c)].includes(true)
    if (ground) this.reshapeSoon(0)
    if (!this.put('p', state.p)) { this.renderState(); return }
    this.apply()
    this.keepTreesOff(before)
  }

  undo(): void { this.step('undo') }
  redo(): void { this.step('redo') }

  private step(verb: 'undo' | 'redo'): void {
    if (!this.canEdit) return
    // What others did goes into the steps before one is taken.
    if (this.live) this.catchUp()
    const [from, to] = verb === 'undo' ? [this.history, this.undone] : [this.undone, this.history]
    const next = from[from.length - 1]
    if (!next) return
    if (this.host.arriving?.() && next.p.some(p => !this.now.p.includes(p))) {
      this.refuse(`Someone is just arriving. Try ${verb} again in a moment.`)
      return
    }
    from.pop()
    to.push(this.now)
    this.restore(next)
  }

  private reshapeSoon(delay = 350): void {
    clearTimeout(this.reshapeTimer)
    this.reshapeDue = performance.now() + delay
    this.reshapeTimer = setTimeout(() => {
      this.reshapeTimer = undefined
      this.reshapedAt = performance.now()
      this.host.reshape?.()
    }, delay)
  }

  /** A press that changed nothing (the first point of a road, a piece the room would not have) leaves no step to undo. */
  private dropEmptyStep(): void {
    const top = this.history[this.history.length - 1]
    if (top && sameBuild(top, this.now)) {
      this.history.pop()
      // Nothing was done, so nothing that could be redone is lost.
      this.undone = this.redoBefore
    }
  }

  /** Whose work stands here that this player may clear, and how much of it: null is their own, and comes first. */
  private clearable(): Map<string | null, number> {
    const count = new Map<string | null, number>()
    if (!this.canEdit) return count
    for (const half of BUILD_HALVES) for (const item of itemsOf(half, this.now)) {
      const who = this.makers.get(item) ?? null
      if (who === null || !this.guest) count.set(who, (count.get(who) ?? 0) + 1)
    }
    return new Map([...count].sort(([a], [b]) => a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
  }

  /** Take away everything one person built and shaped here: `who` by name, null for this player. */
  clear(who: string | null = null): void {
    if (!this.clearable().has(who)) return
    this.remember()
    const left = (half: BuildHalf) => withItems(NOTHING, half, itemsOf(half, this.now).filter(item => (this.makers.get(item) ?? null) !== who))
    this.restore({ p: left('p').p, s: left('s').s, c: left('c').c, r: left('r').r })
    this.dropEmptyStep()
    this.renderState()
  }

  // -------------------------------------------------------------------------------------------
  // Opening and closing

  open(): void {
    if (this.active || !this.host.playing()) return
    this.takeUp()
    this.active = true
    this.pointer = null
    // The overview camera on touch too: from the driving view the vehicle fills the middle of the
    // screen and the vehicle guard refuses almost every tap.
    this.host.enterFreeCamera()
    document.documentElement.classList.add('mira-building')
    this.dock.hidden = false
    this.clearing = false
    this.armed = null
    this.chip.classList.add('is-on')
    this.renderShelf()
    this.renderState()
  }

  close(): void {
    if (!this.active) return
    this.active = false
    // A brush still pressed is let go: the pointer's release is not seen once build mode is closed.
    if (this.stroke) this.dropEmptyStep()
    this.stroke = null
    this.spanStart = null
    this.looking = false
    this.candidate = null
    this.shownShape = ''
    this.host.setPreview(null)
    this.host.leaveFreeCamera()
    document.documentElement.classList.remove('mira-building')
    this.dock.hidden = true
    this.chip.classList.remove('is-on')
  }

  toggle(): void { if (this.active) this.close(); else this.open() }

  // -------------------------------------------------------------------------------------------
  // Where the cursor points

  private surface(x: number, z: number): number {
    const liquid = this.host.liquidHeightAt(x, z)
    return Math.max(this.host.heightAt(x, z), Number.isFinite(liquid) ? liquid + 0.3 : -Infinity)
  }

  private pick(groundOnly = false): Hit | null {
    const p = this.pointer
    if (!p) return null
    const rect = this.host.canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    this.ndc.set(((p.x - rect.left) / rect.width) * 2 - 1, -((p.y - rect.top) / rect.height) * 2 + 1)
    this.host.camera.updateMatrixWorld()
    this.ray.setFromCamera(this.ndc, this.host.camera)
    const ray = this.ray.ray, bend = copyCurveState(this.bend), spot = this.spot
    const size = this.size
    const ground = groundUnder(ray, bend, (x, z) => this.surface(x, z), REACH, spot)
    // Into the tile here, once: everything built or brushed from a hit is stored inside the world,
    // where the ground, the water and the course clock all look for it.
    const gx = wrapCoord(spot.x, size), gz = wrapCoord(spot.z, size)

    // The level tops of what is already built.
    let best: Hit | null = null
    let bestT = ground
    if (!groundOnly) {
      for (const piece of this.now.p) {
        for (const top of pieceTops(piece)) {
          const t = levelUnder(ray, bend, top.y, spot)
          if (t >= bestT) continue
          // The nearest image of the deck: a piece saved across the tile's edge is still under the cursor.
          const dx = wrapDelta(top.x, spot.x, size), dz = wrapDelta(top.z, spot.z, size)
          const away = Math.hypot(dx, dz)
          if (away > top.r || away < top.inner) continue
          bestT = t
          best = { x: wrapCoord(top.x + dx, size), y: top.y, z: wrapCoord(top.z + dz, size), top }
        }
      }
    }
    if (best) return best
    return Number.isFinite(ground) ? { x: gx, y: this.surface(gx, gz), z: gz } : null
  }

  /** The side of the wrapping world, or 0 where it does not wrap (shared/wrap.ts treats 0 as no wrap). */
  private get size(): number { return this.host.worldSize?.() ?? 0 }

  /** Height that seats a footprint on the ground without burying its uphill edge. */
  private seat(x: number, z: number, radius: number, whole: boolean): number {
    const heights = [this.surface(x, z)]
    const rings = whole ? [0.4, 0.8] : [0.7]
    for (const f of rings) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2
        heights.push(this.surface(x + Math.cos(a) * radius * f, z + Math.sin(a) * radius * f))
      }
    }
    heights.sort((a, b) => a - b)
    // A whole base sits at its site's upper ground, as the world's own do, not on its highest rock.
    return whole ? heights[Math.floor(heights.length * 0.7)] : heights[heights.length - 1]
  }

  /**
   * Where a seabed dome stands at (x, z): on the highest sea floor under its footprint, so no leg
   * or ramp toe is buried, or null when the water there is not deep enough to cover its glass.
   */
  private seabedSeat(x: number, z: number): number | null {
    const kindAt = this.host.liquidKindAt, levelAt = this.host.liquidLevelAt
    if (!kindAt || !levelAt || kindAt(x, z) !== 'water') return null
    let floor = this.host.heightAt(x, z)
    for (const f of [0.5, 1]) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2
        floor = Math.max(floor, this.host.heightAt(x + Math.cos(a) * SEABED.deckR * f, z + Math.sin(a) * SEABED.deckR * f))
      }
    }
    const level = levelAt(x, z)
    if (!Number.isFinite(level) || level - floor < seabedDepthNeeded(waterWaveHeight.value)) return null
    return floor
  }

  private snap(v: number): number { return this.grid ? Math.round(v / 2) * 2 : v }

  private spanEnd(hit: Hit): SpanEnd {
    return hit.top ? { x: hit.x, y: hit.top.y, z: hit.z, g: 0, top: hit.top } : { x: hit.x, y: hit.y, z: hit.z, g: 1 }
  }

  /** An end on a deck moves to the deck's edge on the side facing the other end. */
  private edge(end: SpanEnd, other: SpanEnd): SpanEnd {
    if (!end.top) return end
    const dx = other.x - end.top.x, dz = other.z - end.top.z
    const len = Math.hypot(dx, dz)
    if (len < 0.01) return end
    const r = Math.max(end.top.inner + 0.5, end.top.r - 0.5)
    return { ...end, x: end.top.x + (dx / len) * r, z: end.top.z + (dz / len) * r }
  }

  /** The piece that would be built where the cursor is, or null when nothing can be. */
  private propose(hit: Hit | null): BuildPiece | null {
    const piece = this.proposeAt(hit)
    // Someone just joined and has not said where they are: no solid appears until they have, or
    // it could be set down around them (the guard below can only count vehicles it knows of).
    this.awaitingGuest = !!piece && this.host.arriving?.() === true
    this.parkedUnder = !!piece && !this.awaitingGuest && this.blockedByVehicle(piece)
    if (this.parkedUnder || this.awaitingGuest) return null
    this.rule = piece && this.guestRule('p', piece)
    return this.rule ? null : piece
  }

  /** True for a player building in a world somebody else started. */
  private get guest(): boolean { return this.live && !this.host.room!.isBuilder }

  /**
   * Why a guest may not add this here, in the dock's words, or null. The room asks the same of
   * everything it is sent (shared/buildState.ts guestRefusal, and its limits), so this only says it sooner.
   * `more`: false when it carries on something already counted, as the next stretch of a road does.
   */
  private guestRule(half: BuildHalf, item: BuildItem, more = true): string | null {
    if (!this.guest) return null
    const room = this.host.room!, wire = wireOf(half, item)
    if (wire === undefined) return null
    for (const type of more ? buildTypes(half, wire) : []) {
      const { used, most } = room.allowance(type)
      if (used >= most) return used ? `You have built all the ${TYPE_NAMES[type]} a guest may have here. Undo or remove some.` : `This world has all the ${TYPE_NAMES[type]} guests may build.`
    }
    const why = guestRefusal(half, wire, {
      vehicles: this.host.players?.() ?? [], clearance: buildClearance.value, brush: buildGuestBrush.value, size: this.size,
      others: half === 'p' || half === 'c' ? [] : this.now.p.filter(p => this.makers.has(p)),
    })
    return why && REFUSED[why]!
  }

  /** The same for the brush in hand at a point. */
  private brushRule(x: number, z: number): string | null {
    if (this.brush.path === 'road') return this.guestRule('r', [x, z, x, z], !this.paths.drawing)
    if (this.brush.path) return this.guestRule('r', [x, z])
    if ('scatter' in this.brush) return this.guestRule('c', scatterStamp(this.brush.scatter, x, z, this.brushWidth, 0, [], this.size))
    return this.guestRule('s', { t: this.brush.kind, x, z, r: this.brushWidth, a: 0 })
  }

  /** The brush's width: a guest's may be held to less than the one last chosen. */
  private get brushWidth(): number { return Math.min(this.brushRadius, this.widest) }
  private get widest(): number { return this.guest ? Math.max(MIN_BRUSH, buildGuestBrush.value) : MAX_BRUSH }

  /**
   * Arriving in a room where somebody has built where this player's saved pose is. The world they
   * come into is not the one they left: a wall may stand where they parked. That is an arrival
   * into a different world, as entering another planet is, and not the game moving a player for
   * where they drove (AGENTS.md, "nothing but physics moves a player for where they drove": "Only
   * entering a different world starts at a spawn pad"). So at the moment of joining, and only
   * then, a vehicle found in the solid parts of what is built arrives on the deck above it or on
   * the nearest clear ground. A vehicle inside a hangar or a dome, under a terrace or on a deck is
   * somewhere a vehicle can be, and stays. Never on a reconnect, and never for anything built
   * after they arrived: that waits for them to be clear of it (apply).
   */
  private arriveClear(): void {
    const v = this.host.vehicle?.()
    const solidAt = this.host.solidAt
    if (!v || !solidAt || !this.host.arriveAt) return
    const to = clearArrival(v, this.host.vehicleRest?.() ?? 0, this.now.p, this.size,
      (x, z) => this.host.heightAt(x, z), (x, y, z) => solidAt(x, y, z))
    if (to) this.host.arriveAt(to.x, to.y, to.z)
  }

  /**
   * Every vehicle a solid must not appear around: the player's own and every other this client
   * knows of (the room's other drivers and the bots). Others are where they were a moment ago, so
   * each player's own game has the last word for their own vehicle (apply, piecesToHold).
   */
  private drivers(): { x: number; y: number; z: number }[] {
    const v = this.host.vehicle?.()
    return [...(v ? [v] : []), ...(this.host.others?.() ?? [])]
  }

  /** The one guard for every route that makes solids appear (vehicleGuard.ts). */
  private blockedByVehicle(piece: BuildPiece): boolean {
    return blockedByVehicle(piece, this.drivers(), this.size, (x, z) => this.host.heightAt(x, z))
  }

  /**
   * The pieces that wait: new to this player's world, with their own vehicle or a bot standing where
   * they go. One arriving from the room, one undo brings back, and the whole build when the last guest
   * of a room without builds leaves all wait like this, and come in once the vehicle has driven
   * clear. In a room everybody's own game keeps pieces off them, so nobody waits for another player.
   */
  private waiting(): ReadonlySet<number> {
    if (!this.shown || !this.placed) return new Set()
    const own = this.host.vehicle?.()
    return piecesToHold(this.placed, this.now.p, [...(own ? [own] : []), ...(this.host.bots?.() ?? [])], this.size, (x, z) => this.host.heightAt(x, z))
  }

  /** Lets waiting pieces in as their ground clears, and says in the dock what they wait for. */
  private watchHeld(): void {
    if (!this.held.size) return
    const now = this.waiting()
    if ([...this.held].some(id => !now.has(id))) this.apply()
    if (!this.held.size || !this.active) return
    const own = this.host.vehicle?.()
    if (own && this.now.p.some(p => this.held.has(p.id) && blockedByVehicle(p, [own], this.size, (x, z) => this.host.heightAt(x, z)))) {
      this.refuse('Some pieces are waiting for your vehicle to drive clear of where they stand.')
    } else if (this.held !== this.toldHeld) this.refuse('A bot is where some pieces go. They appear once it has driven off.')
    this.toldHeld = this.held
  }

  private proposeAt(hit: Hit | null): BuildPiece | null {
    if (!hit) return null
    const kind = this.kind
    const base = { id: this.nextId, k: kind.id, r: this.yaw, s: kind.fixedSize ? 1 : this.scale, seed: this.seed, ...(this.finish ? { c: this.finish } : {}) }
    if (kind.form === 'span') {
      if (!this.spanStart) return null
      // The far end's image nearest the start, so a ramp near the tile's edge is not a world long.
      const end = this.spanEnd(hit)
      const far = { ...end, x: nearestImage(end.x, this.spanStart.x, this.size), z: nearestImage(end.z, this.spanStart.z, this.size) }
      const a = this.edge(this.spanStart, far), b = this.edge(far, this.spanStart)
      if (!spanAllowed(a.x, a.y, a.z, b.x, b.y, b.z)) return null
      return { ...base, r: 0, x: a.x, y: a.y, z: a.z, g: a.g, x2: b.x, y2: b.y, z2: b.z, g2: b.g }
    }
    if (kind.form === 'base') {
      const x = this.snap(hit.x), z = this.snap(hit.z)
      return { ...base, x, z, y: this.seat(x, z, kind.radius, true) + this.lift, g: 1 }
    }
    if (kind.seabed) {
      const x = this.snap(hit.x), z = this.snap(hit.z)
      const y = this.seabedSeat(x, z)
      return y === null ? null : { ...base, x, z, y, g: 1 }
    }
    if (hit.top) {
      // Near the middle of a deck a piece centres itself on it.
      const central = this.grid && hit.top.inner === 0 && Math.hypot(hit.x - hit.top.x, hit.z - hit.top.z) < hit.top.r * 0.4
      return { ...base, x: central ? hit.top.x : hit.x, z: central ? hit.top.z : hit.z, y: hit.top.y, g: 0 }
    }
    const x = this.snap(hit.x), z = this.snap(hit.z)
    const radius = kind.radius * base.s
    let y = this.seat(x, z, radius, false)
    // Level with a neighbouring ground piece when close to its height, so floors meet flush.
    for (const other of this.now.p) {
      if (!other.g || pieceKind(other.k)?.form) continue
      if (Math.hypot(other.x - x, other.z - z) < pieceRadius(other) + radius + 1 && Math.abs(other.y - y) < 2.5) { y = other.y - this.lift; break }
    }
    return { ...base, x, z, y: y + this.lift, g: 1 }
  }

  private pieceUnder(hit: Hit | null): BuildPiece | null {
    if (!hit) return null
    let best: BuildPiece | null = null
    let bestD = Infinity
    for (const piece of this.now.p) {
      const c = pieceCenter(piece)
      const d = Math.hypot(wrapDelta(c.x, hit.x, this.size), wrapDelta(c.z, hit.z, this.size))
      const r = pieceRadius(piece)
      // The smallest piece under the cursor wins, so a spire on a plaza can be picked off it.
      if (d <= r && r < bestD) { best = piece; bestD = r }
    }
    return best
  }

  /** The piece, if it is this player's to take away. For a guest that is only their own: `rule` then says whose it is. */
  private mayRemove(piece: BuildPiece | null): BuildPiece | null {
    const maker = piece && this.guest ? this.makers.get(piece) : undefined
    this.rule = maker ? `${maker} built this. Only they, or whoever started this world, can take it away.` : null
    return maker ? null : piece
  }

  // -------------------------------------------------------------------------------------------
  // The preview, every frame

  private tick = (): void => {
    this.frame = requestAnimationFrame(this.tick)
    const playing = this.host.playing()
    // No Build button for a guest who may not build here. Its key still says who may.
    const offer = playing && (!this.live || this.host.room!.mayEdit)
    if (offer !== this.offered) { this.offered = offer; document.documentElement.classList.toggle('mira-can-build', offer) }
    this.takeUp()
    this.watchHeld()
    this.runCourse(playing)
    this.setViewOnly(!this.canEdit)
    if (!this.active) return
    if (!playing) { this.close(); return }
    if (!this.canEdit) {
      this.candidate = null
      this.target = null
      this.showPreview(null)
      this.renderHint(null)
      return
    }
    const hit = this.pick(this.tool === 'land')
    this.rule = null
    if (this.tool === 'land') {
      this.target = null
      this.candidate = null
      if (hit && this.guest) this.rule = this.brushRule(hit.x, hit.z)
      this.showBrush(hit)
      if (this.stroke && hit) this.paint(hit)
    } else if (this.tool === 'erase') {
      this.target = this.mayRemove(this.pieceUnder(hit))
      this.candidate = null
      this.showPreview(null)
    } else {
      this.target = null
      this.candidate = this.now.p.length < MAX_PIECES ? this.propose(hit) : null
      this.showPreview(this.candidate)
    }
    this.renderHint(hit)
  }

  // -------------------------------------------------------------------------------------------
  // The course: gates timed in the order they were placed

  private bestKey(): string { return `mira.course.v1:${this.key}:${this.gates.map(g => `${Math.round(g.x)},${Math.round(g.z)}`).join(';')}` }

  private bestTime(): number {
    if (this.gates.length < 2) return Infinity
    try { const v = Number(localStorage.getItem(this.bestKey())); return v > 0 ? v : Infinity } catch { return Infinity }
  }

  private say(text: string, hold = 0): void {
    this.courseChip.textContent = text
    this.courseChip.hidden = !text
    this.courseShown = hold ? performance.now() + hold : 0
  }

  private runCourse(playing: boolean): void {
    const v = playing && !this.active && this.gates.length >= 2 ? this.host.vehicle?.() : null
    if (!v) {
      if (this.course.running || !this.courseChip.hidden) { this.course.reset(); this.say('') }
      return
    }
    const now = performance.now()
    const event = this.course.step(this.gates, v.x, v.y, v.z, now)
    if (event?.kind === 'finish') {
      if (event.record) { try { localStorage.setItem(this.bestKey(), String(event.seconds)) } catch { /* The time is still shown. */ } }
      this.say(event.record ? `Course ${courseTime(event.seconds)}. A new best.` : `Course ${courseTime(event.seconds)}. Best ${courseTime(event.best)}.`, 7000)
    } else if (this.course.running) {
      this.say(`Gate ${this.course.taken} of ${this.gates.length}  ${courseTime(this.course.seconds(now))}`)
    } else if (this.courseShown && now > this.courseShown) this.say('')
  }

  private showPreview(piece: BuildPiece | null): void {
    if (!piece) {
      if (this.shownShape) { this.host.setPreview(null); this.shownShape = '' }
      return
    }
    const span = piece.x2 !== undefined
    const shape = `${piece.k}|${piece.s}|${piece.c ?? ''}|${piece.seed ?? ''}|${piece.g}` +
      (span ? `|${piece.x.toFixed(1)},${piece.y.toFixed(1)},${piece.z.toFixed(1)},${piece.x2!.toFixed(1)},${piece.y2!.toFixed(1)},${piece.z2!.toFixed(1)}` : '')
    const at = `${piece.x.toFixed(2)},${piece.y.toFixed(2)},${piece.z.toFixed(2)}`
    const now = performance.now()
    if (shape !== this.shownShape) {
      // A span is rebuilt as its far end moves; hold that to ten a second.
      if (span && this.shownShape && now - this.settle < 100) return
      this.shownShape = shape
      this.shownAt = at
      this.settle = now
      this.host.setPreview(previewPlan(piece, this.world()))
      return
    }
    if (span) return
    if (at !== this.shownAt) {
      this.shownAt = at
      this.settle = now
      this.host.movePreview(piece.x, piece.y, piece.z, piece.r)
    } else if (this.settle && piece.g && now - this.settle > 160) {
      // The cursor has come to rest: rebuild so the foundation and ramp feet fit this ground.
      this.settle = 0
      this.host.setPreview(previewPlan(piece, this.world()))
    } else {
      this.host.movePreview(piece.x, piece.y, piece.z, piece.r)
    }
  }

  // -------------------------------------------------------------------------------------------
  // Acting

  /** Build, remove or set a span's first end, whichever the tool and cursor call for. */
  act(): void {
    if (!this.active || !this.canEdit) return
    if (this.tool === 'land') {
      const ground = this.pick(true)
      if (ground) { this.beginStroke(ground); this.stroke = null; this.dropEmptyStep() }
      return
    }
    const hit = this.pick()
    if (this.tool === 'erase') {
      const target = this.mayRemove(this.pieceUnder(hit))
      if (target) this.commit(this.now.p.filter(p => p !== target))
      return
    }
    if (this.kind.form === 'span' && !this.spanStart) {
      if (hit) this.spanStart = this.spanEnd(hit)
      return
    }
    const piece = this.now.p.length < MAX_PIECES ? this.propose(hit) : null
    if (!piece) return
    this.spanStart = null
    this.shownShape = ''
    this.host.setPreview(null)
    // Only this path names an arrival: a load, undo, redo, erase or rebuild shows pieces as built.
    const arrive = { ...pieceCenter(piece), y: Math.min(piece.y, piece.y2 ?? piece.y), radius: pieceRadius(piece) }
    this.nextId++
    this.commit([...this.now.p, piece], arrive)
    // The next one is a different one, so a row of them is not a row of copies.
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0
  }

  private showBrush(cursor: Hit | null): void {
    const hit = this.pondAim(cursor).at
    if (!hit) {
      if (this.shownShape) { this.host.setPreview(null); this.shownShape = '' }
      return
    }
    // The brush is drawn as a thin lit ring, built from the same parts as a deck. A river brush
    // also shows the course the water would take from here (pathBrushes.ts coursePreview).
    const r = this.brush.path ? 6 : this.brushWidth
    const course = this.brush.path === 'river' && !worldPoursNothing()
    const shape = course ? courseKey(hit.x, hit.z) : `brush|${r}`
    if (shape !== this.shownShape) {
      this.shownShape = shape
      const plan = previewPlan({ id: 0, k: 'pad', x: 0, y: 0, z: 0, r: 0, s: 1, g: 0 }, this.world())
      if (!plan?.plan) return
      const ring = { kind: 'deck' as const, x: 0, y: 0, z: 0, radius: r, innerRadius: Math.max(r - 1.2, r * 0.9), sides: 32, thickness: 0.25, glowRim: true }
      this.host.setPreview({
        ...plan, footprintRadius: r,
        plan: { ...plan.plan, footprintRadius: r, primitives: [ring, ...(course ? coursePreview(hit.x, hit.z, (x, z) => this.host.heightAt(x, z), (x, z) => this.host.liquidHeightAt(x, z), (x, z) => this.host.groundHeld?.(x, z) ?? false) : [])] },
      })
      this.courseAt = { x: hit.x, y: hit.y, z: hit.z }
    }
    // A course is drawn where it was traced; a plain ring follows the cursor.
    const at = course && this.courseAt ? this.courseAt : hit
    this.host.movePreview(at.x, at.y + 0.6, at.z, 0)
  }

  /**
   * Where the pond in hand would be poured for a cursor at `hit`: there, or the nearest ground beside
   * it that holds one. `no` says why nowhere near will do; then no stamp is kept. The search takes a
   * few milliseconds of each frame, and until it ends the last ground that would do keeps the ring.
   * `now` finishes it at once, for a press.
   */
  private pondAim(hit: Hit | null, now = false): { at: Hit | null; no: PondRefusal | null; moved: boolean } {
    const refusal = this.host.pondRefusal
    if (!hit || !refusal || this.brush.path || this.sculptKind !== SCULPT.pond) return { at: hit, no: null, moved: false }
    const ground = `${this.brushWidth},${this.now.s.length}`
    if (now || ground !== this.pondGround) { this.pondGround = ground; this.pondKey = ''; this.pondLast = null }
    // One search for each two metres of ground the pointer crosses.
    const key = `${Math.round(hit.x / 2)},${Math.round(hit.z / 2)}`
    if (key !== this.pondKey) { this.pondKey = key; this.pond = pondSearch(hit.x, hit.z) }
    const s = this.pond
    if (!s.done) {
      const until = performance.now() + POND_FRAME_MS
      searchPond(s, (x, z) => refusal(x, z, this.brushWidth), () => now || performance.now() < until)
      if (s.done && !s.no) this.pondLast = { x: s.x, z: s.z }
    }
    if (s.done && !s.no && s.x === s.from.x && s.z === s.from.z) return { at: hit, no: null, moved: false }
    const last = this.pondLast
    if (!last || s.no === 'full' || Math.hypot(last.x - hit.x, last.z - hit.z) > POND_NEAR + 2) return { at: hit, no: s.no, moved: false }
    return { at: { ...hit, x: last.x, z: last.z, y: this.host.heightAt(last.x, last.z) }, no: null, moved: true }
  }
  private pond = pondSearch(0, 0)
  private pondKey = ''
  /** The brush and the shaping `pondLast` was found for. */
  private pondGround = ''
  private pondLast: { x: number; z: number } | null = null

  private beginStroke(at: Hit): void {
    const pond = this.pondAim(at, true)
    if (pond.no) { this.renderState(); return }
    const hit = pond.at ?? at
    // A full world takes no stroke, so it leaves no empty step to undo.
    if (!this.brush.path && ('scatter' in this.brush ? this.now.c.length >= MAX_SCATTER : this.now.s.length >= MAX_STAMPS)) return
    if (!this.mayBrush(hit)) return
    this.remember()
    if (this.brush.path) {
      if (this.paths.press(this.brush.path, hit.x, hit.z)) this.reshapeSoon()
      this.stroke = { x: hit.x, z: hit.z, level: 0 }
      this.renderState()
      return
    }
    this.stroke = { x: Infinity, z: Infinity, level: this.host.heightAt(hit.x, hit.z) }
    this.scatterSeed = strokeSeed()
    this.paint(hit)
  }

  /** Whether the room would take the brush in hand here, for a guest; the dock says why not. */
  private mayBrush(at: Hit): boolean {
    this.rule = this.guest ? this.brushRule(at.x, at.z) : null
    return !this.rule
  }

  /** Lay a stamp where the brush is, once it has moved far enough from the last one. */
  private paint(hit: Hit): void {
    const stroke = this.stroke
    if (stroke && !this.mayBrush(hit)) return
    if (stroke && this.brush.path) {
      if (this.paths.drag(this.brush.path, hit.x, hit.z)) { this.reshapeSoon(); this.renderState() }
      return
    }
    if (!stroke) return
    if (Math.hypot(hit.x - stroke.x, hit.z - stroke.z) < this.brushWidth * 0.45) return
    const brush = this.brush
    if ('scatter' in brush) {
      if (this.now.c.length >= MAX_SCATTER) return
      stroke.x = hit.x; stroke.z = hit.z
      if (this.put('c', [...this.now.c, scatterStamp(brush.scatter, hit.x, hit.z, this.brushWidth, this.scatterSeed, this.drivers(), this.size)])) this.reshapeSoon()
      this.renderState()
      return
    }
    if (this.now.s.length >= MAX_STAMPS) return
    stroke.x = hit.x
    stroke.z = hit.z
    const t = brush.kind
    const a = t === SCULPT.level ? stroke.level : t === SCULPT.smooth ? 0.8 : t === SCULPT.pond ? 0 : this.brushStrength
    if (this.put('s', [...this.now.s, { t, x: hit.x, z: hit.z, r: this.brushWidth, a }])) this.reshapeSoon()
    // A pond is poured once per press, not smeared along a drag.
    if (t === SCULPT.pond) this.stroke = null
    this.renderState()
  }

  /** The sculpt kind of the brush in hand, or -1 for a scatter brush. */
  private get sculptKind(): SculptKind | -1 { return 'kind' in this.brush ? this.brush.kind : -1 }

  private chooseBrush(brush: Brush | ScatterBrush): void {
    this.brush = brush
    this.paths.close()
    this.tool = 'land'
    this.spanStart = null
    this.shownShape = ''
    this.host.setPreview(null)
    this.renderShelf()
    this.renderState()
  }

  private choose(kind: PieceKind): void {
    this.kind = kind
    this.tool = 'place'
    this.spanStart = null
    this.shownShape = ''
    this.host.setPreview(null)
    this.renderShelf()
    this.renderState()
  }

  private turnBy(steps: number): void { this.yaw = Math.round((this.yaw + steps * TURN) / TURN) * TURN }
  private sizeBy(steps: number): void {
    if (this.tool === 'land') this.brushRadius = Math.round(Math.max(MIN_BRUSH, Math.min(this.widest, this.brushWidth * (steps > 0 ? 1.25 : 0.8))))
    else this.scale = clampScale(Math.round((this.scale + steps * 0.1) * 10) / 10)
    this.renderState()
  }
  private liftBy(steps: number): void {
    if (this.tool === 'land') this.brushStrength = Math.max(1, Math.min(30, this.brushStrength + steps))
    else this.lift = Math.max(-6, Math.min(40, this.lift + steps))
    this.renderState()
  }

  // -------------------------------------------------------------------------------------------
  // Input

  private onCanvas(e: Event): boolean { return this.active && e.target === this.host.canvas }

  private onKey(e: KeyboardEvent): void {
    if (isEditableTarget(e.target) || e.altKey) return
    const command = e.ctrlKey || e.metaKey
    if (!this.active) {
      if (e.code === BUILD_KEY && !command && !e.repeat && this.host.playing()) { this.open(); e.preventDefault(); e.stopImmediatePropagation() }
      return
    }
    let used = true
    if (command && e.code === 'KeyZ') { if (e.shiftKey) this.redo(); else this.undo() }
    else if (command) used = false
    else if (e.code === 'Escape') { if (this.spanStart) this.spanStart = null; else this.close() }
    else if (e.code === BUILD_KEY) { if (!e.repeat) this.close() }
    // A player who may only look has no tools: their keys do nothing, and stay out of the game's.
    // Enter still presses Done when Done has the focus.
    else if (!this.canEdit) used = BUILD_KEYS.has(e.code) && !(e.code === 'Enter' && e.target instanceof HTMLElement && this.dock.contains(e.target))
    else if (e.code === 'KeyR') this.turnBy(e.shiftKey ? -1 : 1)
    else if (e.code === 'BracketRight') this.sizeBy(1)
    else if (e.code === 'BracketLeft') this.sizeBy(-1)
    else if (e.code === 'Period') this.liftBy(1)
    else if (e.code === 'Comma') this.liftBy(-1)
    else if (e.code === 'KeyX') { this.tool = this.tool === 'erase' ? 'place' : 'erase'; this.renderState() }
    else if (e.code === 'KeyG') { this.grid = !this.grid; this.renderState() }
    else if (e.code === 'Enter') {
      // A dock button focused by keyboard is pressed by Enter, as any button is.
      if (e.target instanceof HTMLElement && this.dock.contains(e.target) && e.target.closest('button')) return
      this.act()
    }
    else used = false
    if (used) { e.preventDefault(); e.stopImmediatePropagation() }
  }

  private onPointerDown(e: PointerEvent): void {
    if (!this.onCanvas(e)) return
    if (e.pointerType === 'touch') {
      // Touch keeps its driving and looking. A short still press is a tap that moves the preview.
      this.tap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() }
      return
    }
    e.stopImmediatePropagation()
    e.preventDefault()
    this.pointer = { x: e.clientX, y: e.clientY }
    if (e.button === 0 && !this.canEdit) return
    if (e.button === 0 && this.tool === 'land') { const ground = this.pick(true); if (ground) this.beginStroke(ground) }
    else if (e.button === 0) this.act()
    else if (e.button === 2 || e.button === 1) this.looking = true
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.active || e.pointerType === 'touch') return
    if (this.looking) {
      window.dispatchEvent(new CustomEvent('mira:look', { detail: { dx: e.movementX, dy: e.movementY } }))
      e.stopImmediatePropagation()
      return
    }
    if (e.target === this.host.canvas) this.pointer = { x: e.clientX, y: e.clientY }
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.active) return
    if (e.pointerType === 'touch') {
      const tap = this.tap
      this.tap = null
      if (tap && tap.id === e.pointerId && performance.now() - tap.t < 320 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 12) {
        this.pointer = { x: e.clientX, y: e.clientY }
      }
      return
    }
    if (this.stroke && this.brush.path) this.dropEmptyStep()
    this.stroke = null
    if (this.looking) { this.looking = false; e.stopImmediatePropagation() }
  }

  private onWheel(e: WheelEvent): void {
    if (!this.onCanvas(e) || this.tool === 'erase') return
    e.preventDefault()
    e.stopImmediatePropagation()
    const step = e.deltaY > 0 ? 1 : -1
    if (this.tool === 'land') this.sizeBy(-step)
    else if (e.shiftKey) this.sizeBy(-step); else this.turnBy(step)
  }

  // -------------------------------------------------------------------------------------------
  // The dock

  private button(label: string, tip: string, run: () => void, path?: string): HTMLButtonElement {
    const b = el('button', 'mb-tool')
    b.type = 'button'
    if (path) { b.innerHTML = icon(path); b.setAttribute('aria-label', label) } else b.textContent = label
    b.title = tip
    b.addEventListener('click', e => { e.stopPropagation(); run(); b.blur() })
    return b
  }

  private buildDom(): void {
    this.chip.type = 'button'
    this.chip.innerHTML = `${icon('M4 20h16M6 20V10l6-5 6 5v10M10 20v-5h4v5')}<span>Build</span><kbd>${BUILD_KEY.slice(3)}</kbd>`
    this.chip.title = 'Build your own base here'
    this.chip.addEventListener('click', e => { e.stopPropagation(); this.toggle(); this.chip.blur() })

    const head = el('div', 'mb-head')
    const title = el('div', 'mb-title', 'Build')
    const done = this.button('Done', `Leave build mode (${BUILD_KEY.slice(3)} or Esc)`, () => this.close())
    done.classList.add('mb-done')
    const t = this.toolButtons
    // Only for whoever started the world, and only where others can come (renderState). Off until they say so.
    t.everyone = this.button('Everyone can build', 'Let everyone in this world build in it. What they build stays when you turn this off, and you can remove any of it.',
      () => { params.set(buildEveryone.def.id, !buildEveryone.value); this.renderState() })
    t.everyone.classList.add('mb-everyone')
    t.everyone.setAttribute('role', 'switch')
    head.append(title, this.count, this.hint, t.everyone, done)

    t.erase = this.button('Remove', 'Remove pieces (X)', () => { this.tool = this.tool === 'erase' ? 'place' : 'erase'; this.renderState() }, 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6')
    // The piece is in the drawing: Undo and Redo stand close by with curved arrows of their own.
    t.left = this.button('Turn left', 'Turn left (Shift R, or the wheel)', () => this.turnBy(-1), 'M8 12h8v8H8zM19.5 10.5A8 8 0 0 0 5 8M4.5 3.5V8H9')
    t.right = this.button('Turn right', 'Turn right (R, or the wheel)', () => this.turnBy(1), 'M8 12h8v8H8zM4.5 10.5A8 8 0 0 1 19 8M19.5 3.5V8H15')
    t.smaller = this.button('Smaller', 'Smaller ( [ )', () => this.sizeBy(-1), 'M5 12h14')
    t.size = this.button('100%', 'Size', () => { if (this.tool !== 'land') this.scale = 1; this.renderState() })
    t.size.classList.add('mb-read')
    t.bigger = this.button('Bigger', 'Bigger ( ] )', () => this.sizeBy(1), 'M5 12h14M12 5v14')
    t.lower = this.button('Lower', 'Lower ( , )', () => this.liftBy(-1), 'M12 4v14M6 13l6 6 6-6')
    t.lift = this.button('0 m', 'Height above the ground', () => { if (this.tool !== 'land') this.lift = 0; this.renderState() })
    t.lift.classList.add('mb-read')
    t.raise = this.button('Raise', 'Raise ( . )', () => this.liftBy(1), 'M12 20V6M6 11l6-6 6 6')
    t.grid = this.button('Snap', 'Snap to a 2 m grid and to deck centres (G)', () => { this.grid = !this.grid; this.renderState() }, 'M4 9h16M4 15h16M9 4v16M15 4v16')
    t.shuffle = this.button('Shuffle', 'A different version of this base', () => { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; this.shownShape = '' }, 'M4 7h3l10 10h3M4 17h3l3-3M14 10l3-3h3M18 4l3 3-3 3M18 14l3 3-3 3')
    t.undo = this.button('Undo', 'Undo (Ctrl Z)', () => this.undo(), 'M8 6L3 10l5 4M3 10h11a6 6 0 0 1 0 12h-2')
    t.redo = this.button('Redo', 'Redo (Ctrl Shift Z)', () => this.redo(), 'M16 6l5 4-5 4M21 10H10a6 6 0 0 0 0 12h2')
    t.clear = this.button('Clear', 'Remove everything you built and shaped in this world', () => {
      // Where friends have built, whose work is chosen on the shelf.
      if ([...this.clearable().keys()].some(who => who !== null)) { this.clearing = !this.clearing; this.armed = null; this.renderShelf(); this.renderState() }
      else this.clearTwice(null)
    })
    this.tools.append(t.erase, el('i'), t.left, t.right, el('i'), t.smaller, t.size, t.bigger, el('i'), t.lower, t.lift, t.raise, el('i'), t.grid, t.shuffle, el('i'), t.undo, t.redo, t.clear)

    for (const finish of FINISHES) {
      const b = el('button', 'mb-finish')
      b.type = 'button'
      b.title = `Finish: ${finish.name}`
      b.setAttribute('aria-label', b.title)
      b.style.setProperty('--swatch', finish.swatch)
      b.dataset.finish = finish.id ?? ''
      b.addEventListener('click', e => { e.stopPropagation(); this.finish = finish.id; this.shownShape = ''; this.renderState(); b.blur() })
      this.finishRow.append(b)
    }

    this.primary.type = 'button'
    this.primary.addEventListener('click', e => { e.stopPropagation(); this.act(); this.primary.blur() })

    for (const group of [...PIECE_GROUPS, ...(this.host.reshape ? [LAND] as const : [])]) {
      const tab = el('button', 'mb-tab', group)
      tab.type = 'button'
      tab.dataset.group = group
      tab.addEventListener('click', e => { e.stopPropagation(); this.group = group; this.clearing = false; this.renderShelf(); this.renderState(); tab.blur() })
      this.tabs.append(tab)
    }

    const lower = el('div', 'mb-lower')
    lower.append(this.tools, this.finishRow, this.primary)
    this.dock.append(head, this.tabs, this.shelf, lower)
    this.dock.hidden = true
    // Presses on the dock are not presses on the world behind it.
    for (const name of ['pointerdown', 'pointerup', 'wheel', 'click'] as const) {
      this.dock.addEventListener(name, e => e.stopPropagation())
      this.chip.addEventListener(name, e => e.stopPropagation())
    }
    this.courseChip.hidden = true
    this.courseChip.setAttribute('role', 'status')
    document.body.append(this.chip, this.dock, this.courseChip)
    this.renderShelf()
    this.renderState()
  }

  /**
   * The dock for a player who may only look (a guest in a host's world, or anyone while the build
   * is not theirs to change): its tabs, cards, tools and finishes are dimmed (build-mode.css
   * .is-view-only) and inert, so nothing there takes a click or the keyboard's focus and nothing
   * looks live. The line that says why (renderHint) and Done are what is left.
   */
  private viewOnly = false
  private setViewOnly(on: boolean): void {
    if (on === this.viewOnly) return
    this.viewOnly = on
    this.dock.classList.toggle('is-view-only', on)
    for (const part of [this.tabs, this.shelf, this.tools, this.finishRow, this.primary]) part.inert = on
  }

  /** True while the shelf shows whose work can be cleared, in place of what can be built. */
  private clearing = false
  /** What a second press would clear, for a few seconds after the first. */
  private armed: { who: string | null; until: number } | null = null

  /** Clearing takes two presses: the first only asks. */
  private clearTwice(who: string | null): void {
    const sure = this.armed?.who === who && performance.now() < this.armed.until
    this.armed = sure ? null : { who, until: performance.now() + 4000 }
    if (sure) this.clear(who)
    else setTimeout(() => { if (this.armed && performance.now() >= this.armed.until) { this.armed = null; this.renderState() } }, 4050)
    this.renderState()
  }

  private renderClearing(): void {
    this.shelf.replaceChildren(...[...this.clearable()].map(([who, count]) => {
      const card = el('button', 'mb-card'), sure = this.armed?.who === who
      card.type = 'button'
      card.classList.toggle('is-on', sure)
      card.innerHTML = icon('M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13')
      card.append(el('span', 'mb-name', `${who ?? 'Yours'} (${count})${sure ? '?' : ''}`),
        el('span', 'mb-blurb', sure ? 'Press again to remove all of it. Undo brings it back.' : `Everything ${who ?? 'you'} built and shaped here.`))
      card.addEventListener('click', e => { e.stopPropagation(); this.clearTwice(who) })
      return card
    }))
  }

  private renderShelf(): void {
    for (const tab of this.tabs.children) tab.classList.toggle('is-on', !this.clearing && (tab as HTMLElement).dataset.group === this.group)
    if (this.clearing) { this.renderClearing(); return }
    if (this.group === LAND) {
      this.shelf.replaceChildren(...[...BRUSHES, ...scatterBrushesFor(this.host.scatterKinds?.())].map(brush => {
        const card = el('button', 'mb-card')
        card.type = 'button'
        card.classList.toggle('is-on', brush === this.brush && this.tool === 'land')
        card.innerHTML = icon(brush.icon)
        card.append(el('span', 'mb-name', brush.name), el('span', 'mb-blurb', brush.blurb))
        card.addEventListener('click', e => { e.stopPropagation(); this.chooseBrush(brush); card.blur() })
        return card
      }))
      return
    }
    this.shelf.replaceChildren(...PIECE_KINDS.filter(k => k.group === this.group && (!k.seabed || (seabedDome.value && this.host.liquidLevelAt))).map(kind => {
      const card = el('button', 'mb-card')
      card.type = 'button'
      card.classList.toggle('is-on', kind === this.kind && this.tool === 'place')
      card.innerHTML = icon(kind.icon)
      card.append(el('span', 'mb-name', kind.name), el('span', 'mb-blurb', kind.blurb))
      card.addEventListener('click', e => { e.stopPropagation(); this.choose(kind); card.blur() })
      return card
    }))
  }

  private renderState(): void {
    const t = this.toolButtons
    if (!t.clear) return
    t.everyone.hidden = !this.live || !this.host.room!.isBuilder
    t.everyone.setAttribute('aria-checked', String(buildEveryone.value))
    const placing = this.tool === 'place'
    const shaping = this.tool === 'land'
    const sized = (shaping && !this.brush.path) || (placing && !this.kind.fixedSize && !this.kind.form)
    const lifted = shaping ? this.sculptKind === SCULPT.raise || this.sculptKind === SCULPT.carve : placing && this.kind.form !== 'span'
    t.erase.classList.toggle('is-on', this.tool === 'erase')
    t.grid.classList.toggle('is-on', this.grid)
    t.size.textContent = shaping ? `${this.brushWidth} m` : `${Math.round(this.scale * 100)}%`
    t.size.title = shaping ? 'Brush width' : 'Size'
    t.lift.textContent = shaping ? `${this.brushStrength} m` : `${this.lift > 0 ? '+' : ''}${this.lift} m`
    t.lift.title = shaping ? 'Brush strength' : 'Height above the ground'
    for (const b of [t.smaller, t.size, t.bigger]) b.disabled = !sized
    for (const b of [t.lower, t.lift, t.raise]) b.disabled = !lifted
    for (const b of [t.left, t.right]) b.disabled = !placing || this.kind.form === 'span'
    t.shuffle.hidden = !placing || this.kind.form !== 'base'
    t.undo.disabled = !this.history.length
    t.redo.disabled = !this.undone.length
    const clearable = this.clearable()
    if (this.clearing && ![...clearable.keys()].some(who => who !== null)) { this.clearing = false; this.renderShelf() }
    t.clear.disabled = !clearable.size
    t.clear.classList.toggle('is-on', this.clearing)
    t.clear.textContent = !this.clearing && this.armed ? 'Clear all?' : 'Clear'
    for (const b of this.finishRow.children) b.classList.toggle('is-on', ((b as HTMLElement).dataset.finish || undefined) === this.finish)
    if (this.clearing) this.renderClearing()
    else for (const card of this.shelf.children) {
      const name = card.querySelector('.mb-name')?.textContent
      card.classList.toggle('is-on', (placing && name === this.kind.name) || (shaping && name === this.brush.name))
    }
    // A guest's count is their own: how much of the world is still theirs to fill.
    const { used, most } = this.guest && this.canEdit ? this.host.room!.allowance('piece') : { used: this.now.p.length, most: MAX_PIECES }
    this.count.textContent = `${used} of ${most}`
    this.chip.classList.toggle('has-pieces', this.now.p.length > 0)
  }

  private lastHint = ''
  private renderHint(hit: Hit | null): void {
    const touch = this.host.touch()
    let text: string
    let action = 'Place'
    let can = false
    if (!this.canEdit) {
      const room = this.host.room
      text = !this.live ? 'Building is for solo worlds for now. Your base comes back when you have this world to yourself.'
        : room!.mayEdit && room!.heldWorld !== this.key ? 'Nothing can be built here until the player who started this world is back.'
        : room!.mayEdit ? 'Fetching what is built in this world.'
          : room!.builderHere ? 'Only the player who started this world builds here. What they build and shape, you see and drive on.'
            : 'The player who started this world is away, and only they build here. What they built stays. To build your own, start a new world.'
    } else if (this.rule) {
      text = this.rule
      action = this.tool === 'land' ? 'Shape' : this.tool === 'erase' ? 'Remove' : 'Place'
    } else if (this.tool === 'land' && this.brush.path) {
      action = 'Shape'
      const hint = pathHint(this.brush.path, this.now.r, this.paths.drawing, touch)
      text = hint.text
      can = !!hit && hint.can
    } else if (this.tool === 'land') {
      action = 'Shape'
      const { no: dry, moved } = this.pondAim(hit)
      can = !!hit && this.now.s.length < MAX_STAMPS && !dry
      text = this.now.s.length >= MAX_STAMPS ? 'This world has all the shaping it can hold. Undo or clear some.'
        : dry ? POND_REFUSED[dry]
        : moved ? `No room for a pond right there. The ring marks the nearest ground that will hold one: ${touch ? 'press Shape' : 'click'} to pour it.`
        : this.sculptKind === SCULPT.pond ? `${touch ? 'Tap open ground, then press Shape.' : 'Click open ground.'} The pond digs its own basin.`
        : hit && this.host.groundHeld?.(hit.x, hit.z) ? 'Something stands here, so this ground keeps its shape. Move the brush clear of it.'
        : touch ? 'Tap the ground, then press Shape.' : 'Click or drag on the ground. The wheel changes the brush width.'
    } else if (this.tool === 'erase') {
      action = 'Remove'
      can = !!this.target
      const maker = this.target && this.makers.get(this.target)
      text = this.target ? `${touch ? 'Press Remove' : 'Click'} to remove the ${pieceKind(this.target.k)?.name.toLowerCase()}${maker ? ` ${maker} built` : ''}.` : `${touch ? 'Tap' : 'Point at'} a piece to remove it.`
    } else if (this.now.p.length >= MAX_PIECES) {
      text = 'This world is full. Remove a piece to build another.'
    } else if (this.kind.form === 'span' && !this.spanStart) {
      action = 'Set start'
      can = !!hit
      text = `${touch ? 'Tap' : 'Click'} where the ramp starts: the ground, a deck or a roof.`
    } else if (this.kind.form === 'span') {
      action = 'Set end'
      can = !!this.candidate
      text = this.candidate ? `${touch ? 'Press Set end' : 'Click'} to build it.` : hit ? 'Too steep or too short from here. Move the far end further away.' : 'Point at where it ends.'
    } else {
      can = !!this.candidate
      text = this.candidate
        ? touch ? 'Press Place to build it here.' : 'Click to build. Wheel turns it. Right drag looks around.'
        : this.awaitingGuest ? 'Someone is just arriving. One moment.'
        : this.parkedUnder ? 'A vehicle is in the way. Build beside it, or wait until it is clear.'
          : this.kind.seabed ? `${touch ? 'Tap' : 'Point at'} open sea at least ${Math.ceil(seabedDepthNeeded(waterWaveHeight.value))} m deep.`
          : touch ? 'Tap the ground, a deck or a roof.' : 'Point at the ground, a deck or a roof.'
    }
    if (this.notice) {
      if (performance.now() < this.notice.until) text = this.notice.text
      else this.notice = null
    }
    const state = `${text}|${action}|${can}`
    if (state === this.lastHint) return
    this.lastHint = state
    this.hint.textContent = text
    this.primary.textContent = action
    this.primary.disabled = !can
  }
}
