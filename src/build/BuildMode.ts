/**
 * Build mode (#542): a player sets down pieces from the library and they become part of the world.
 *
 * The owner, 23 December 2026: "I want players to be able to use a gorgeous pre-curated library
 * of procedural structures, structural components, etc - and create and save their own bases on
 * their own worlds", taking "particular inspiration from Fortnite-style custom ingame modeling".
 *
 * How it plays:
 *  - Desktop: N opens it. The camera becomes the roam camera (W A S D, Q, E), the cursor is free,
 *    and the chosen piece follows the cursor as it will be built. Click places it and keeps the
 *    piece in hand. The wheel turns it, right drag looks around.
 *  - Touch: the Build chip opens it. Driving and looking stay as they are. A tap sets the piece
 *    down as a preview and the Place button builds it.
 *  - A piece pointed at a deck or roof stands on it. A piece pointed at the ground seats itself
 *    on a foundation, on water too.
 *
 * What is built is saved in this browser, per world, and loads with the world. It is not sent to
 * other players: a base is local to the browser that built it until rooms carry them.
 *
 * Nothing here draws. The preview and the finished pieces go through the world's base system
 * (SpaceBaseSystem.setPreview, setPlayerBases) with its own materials.
 */
import * as THREE from 'three/webgpu'
import { isEditableTarget } from '../core/Input'
import { params } from '../../shared/params'
import { ARCH_PALETTES } from '../world/architecture/grammar'
import type { SpaceBasePlacement } from '../world/architecture/spaceBaseLayout'
import type { BaseArrivalCue } from '../world/architecture/SpaceBaseSystem'
import { MAX_BRUSH, MAX_STAMPS, MIN_BRUSH, SCULPT, type SculptKind, type SculptStamp } from '../world/terrain/sculpt'
import { landFor, saveLand } from './landStore'
import { scatterFor, saveScatter } from './scatterStore'
import { scatterBrushesFor, scatterStamp, strokeSeed, type ScatterBrush } from './scatterBrush'
import { MAX_SCATTER, SCATTER, type ScatterKind, type ScatterStamp } from '../world/terrain/scatter'
import { PATH_BRUSHES, PathEditor, courseKey, coursePreview, pathHint, worldPoursNothing, type PathBrushKind } from './pathBrushes'
import type { PlayerPaths } from '../world/terrain/playerPaths'
import { CourseRun, courseTime, gatesOf, type Gate } from './course'
import { nearestImage, wrapCoord, wrapDelta } from '../../shared/wrap'
import { blockedByVehicle, returningBlocked } from './vehicleGuard'
import './build-mode.css'
import { setDryPockets } from '../world/water/dryPocket'
import { waterWaveHeight } from '../world/water/params'
import {
  EMPTY_SAVE, MAX_PIECES, PIECE_GROUPS, PIECE_KINDS, PlacementCache, buildFuse, clampScale, parseSave, pieceCenter, pieceKind, pieceRadius, pieceTops,
  previewPlan, serializeSave, spanAllowed, SEABED, seabedDepthNeeded, seabedDome, seabedPockets,
  type BuildPiece, type BuildSave, type BuildWorld, type FinishId, type PieceGroup, type PieceKind,
} from './playerBase'

export interface BuildHost {
  readonly canvas: HTMLCanvasElement
  readonly camera: THREE.Camera
  /** Ground height, and the liquid surface above it (-Infinity where there is none). */
  heightAt(x: number, z: number): number
  liquidHeightAt(x: number, z: number): number
  /** The liquid at a point, and where it stands without its waves. Absent: no seabed dome is offered. */
  liquidKindAt?(x: number, z: number): 'water' | 'lava' | null
  liquidLevelAt?(x: number, z: number): number
  /** The world's tile size, for air pockets near its seam. */
  worldSize?(): number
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
  /** False while anyone else is in the room: nothing built or shaped is shown or collided then. */
  solo(): boolean
  /** Regenerate the ground after the player shaped it. Absent where the ground cannot be reshaped. */
  reshape?(): void
  /** The scatter brushes this world offers (scatter.ts scatterKindsFor). Absent: none. */
  scatterKinds?(): readonly ScatterKind[]
  /** Where the player's vehicle is, so nothing is built on top of it. */
  vehicle?(): { x: number; y: number; z: number } | null
  /** The side of the wrapping world, m, so what is built and brushed is kept inside the tile. Absent: no wrapping. */
  worldSize?(): number
}

const STORE = 'mira.build.v1:'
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
  { kind: SCULPT.pond, name: 'Pour a pond', blurb: 'Fill the hollow under the brush. The surface finds its own level and never climbs a bank.', icon: 'M12 3c3 4 5 6.5 5 9a5 5 0 0 1-10 0c0-2.5 2-5 5-9zM3 20c2 0 2-1.5 4.5-1.5S10 20 12 20s2-1.5 4.5-1.5S19 20 21 20' },
  // Roads and rivers (pathBrushes.ts): `kind` is unused for them.
  ...PATH_BRUSHES.map(b => ({ ...b, kind: SCULPT.smooth })),
]
const LAND = 'Land'
type DockGroup = PieceGroup | typeof LAND

interface State { readonly save: BuildSave; readonly land: readonly SculptStamp[]; readonly paths: PlayerPaths; readonly scatter?: readonly ScatterStamp[] }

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

export class BuildMode {
  private save: BuildSave = EMPTY_SAVE
  private land: readonly SculptStamp[] = []
  private readonly paths = new PathEditor()
  private undone: State[] = []
  private history: State[] = []
  private brush: Brush | ScatterBrush = BRUSHES[0]
  /** Plants painted by hand in this world (#542, scatter.ts). */
  private scatter: readonly ScatterStamp[] = []
  private scatterSeed = 0
  private brushRadius = 30
  private brushStrength = 4
  private stroke: { x: number; z: number; level: number } | null = null
  private reshapeTimer: ReturnType<typeof setTimeout> | undefined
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
  private seed = 1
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
  private solo = true
  /** True when the piece in hand cannot be built because the player's vehicle is under it. */
  private parkedUnder = false
  /** Pieces of the save kept out of the world because a vehicle stands where they go (waitForVehicles). */
  private held = new Set<number>()
  /** A line the dock shows in place of the tool's hint for a moment: why something was refused. */
  private notice: { text: string; until: number } | null = null
  /** The redo steps the last remember() discarded, handed back if that step turns out empty. */
  private redoBefore: State[] = []
  private readonly ray = new THREE.Raycaster()
  private readonly ndc = new THREE.Vector2()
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
    const { signal } = this.abort
    const capture = { capture: true, signal }
    window.addEventListener('keydown', e => this.onKey(e), capture)
    window.addEventListener('pointerdown', e => this.onPointerDown(e), capture)
    window.addEventListener('pointermove', e => this.onPointerMove(e), capture)
    window.addEventListener('pointerup', e => this.onPointerUp(e), capture)
    window.addEventListener('pointercancel', () => { this.looking = false; this.tap = null; if (this.stroke) this.dropEmptyStep(); this.stroke = null }, capture)
    window.addEventListener('wheel', e => this.onWheel(e), { capture: true, passive: false, signal })
    const off = host.onWorldRebuilt(() => { this.shownShape = ''; this.loadWorld(true) })
    signal.addEventListener('abort', off, { once: true })
    // Turning the seabed dome on or off shows or withdraws domes already built, and their air.
    const offSeabed = params.onChange(id => {
      if (id !== seabedDome.def.id) return
      if (!seabedDome.value && this.kind.seabed) this.kind = PIECE_KINDS[0]
      this.apply(false)
      if (this.active) this.renderShelf()
    })
    signal.addEventListener('abort', offSeabed, { once: true })
    // Turning deck fusing on or off rebuilds what stands, so the setting shows at once.
    const offFuse = params.onChange(id => { if (id === buildFuse.def.id) this.apply(false) })
    signal.addEventListener('abort', offFuse, { once: true })
    this.loadWorld(true)
    this.tick()
  }

  get isActive(): boolean { return this.active }
  /** The current save, for checks and for sharing later. */
  get pieces(): readonly BuildPiece[] { return this.save.pieces }

  dispose(): void {
    this.close()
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

  /** Load the save of the world now showing. `force` re-applies it after the world rebuilt. */
  private loadWorld(force = false): void {
    const key = this.host.worldKey()
    if (key === this.key && !force) return
    if (key !== this.key) {
      this.key = key
      this.history = []
      this.undone = []
      this.spanStart = null
      let raw: unknown = null
      try { raw = JSON.parse(localStorage.getItem(STORE + key) ?? 'null') } catch { raw = null }
      this.save = parseSave(raw)
      this.land = landFor(key)
      this.scatter = scatterFor(key)
      this.paths.load(key)
    }
    this.apply(false)
  }

  private apply(store = true, arrive?: BaseArrivalCue): void {
    const shown = this.shownSave()
    this.host.setPlayerBases(this.solo ? this.cache.placements(shown, this.world()) : [], arrive)
    // Air in every seabed dome that is drawn, in the same step as its glass (dryPocket.ts).
    setDryPockets(this.solo && seabedDome.value ? seabedPockets(shown) : [], this.host.worldSize?.() ?? 0)
    this.gates = this.solo ? gatesOf(shown.pieces) : []
    this.course.reset()
    this.course.best = this.bestTime()
    if (store) {
      try {
        if (this.save.pieces.length) localStorage.setItem(STORE + this.key, serializeSave(this.save))
        else localStorage.removeItem(STORE + this.key)
      } catch { /* A full or forbidden store loses the save, never the session. */ }
    }
    this.renderState()
  }

  private commit(next: BuildSave, arrive?: BaseArrivalCue): void {
    this.remember()
    this.save = next
    this.apply(true, arrive)
    // Painted trees keep off built pieces (scatter.ts KeepOut): regenerate so they step aside.
    this.keepPaintedTreesOff()
  }

  /** Painted trees keep off built pieces (scatter.ts KeepOut): once pieces change, regenerate so they step aside. */
  private keepPaintedTreesOff(): void {
    if (this.scatter.some(stamp => stamp.k === SCATTER.trees)) this.setScatter(this.scatter)
  }

  private remember(): void {
    this.history.push({ save: this.save, land: this.land, paths: this.paths.paths, scatter: this.scatter })
    if (this.history.length > HISTORY) this.history.shift()
    this.redoBefore = this.undone
    this.undone = []
  }

  /** The save as it stands in the world: without the pieces waiting for a vehicle to drive clear. */
  private shownSave(): BuildSave {
    return this.held.size ? { ...this.save, pieces: this.save.pieces.filter(p => !this.held.has(p.id)) } : this.save
  }

  private refuse(text: string): void {
    this.notice = { text, until: performance.now() + 4500 }
  }

  /**
   * Undo or redo would bring back a piece where a vehicle now stands. The step is refused and kept,
   * and the dock says why: the piece is not dropped, and the vehicle is not trapped or thrown.
   */
  private refused(state: State, verb: 'undo' | 'redo'): boolean {
    const back = returningBlocked(this.save.pieces, state.save.pieces, this.drivers(), this.size, (x, z) => this.host.heightAt(x, z))
    if (!back) return false
    this.refuse(`Your vehicle is where the ${pieceKind(back.k)?.name.toLowerCase() ?? 'piece'} would come back. Drive it clear, then ${verb} again.`)
    this.lastHint = ''
    return true
  }

  private restore(state: State): void {
    const pieces = state.save !== this.save
    this.save = state.save
    if (state.land !== this.land) this.setLand(state.land, 0)
    this.paths.close()
    if (this.paths.set(state.paths)) this.reshapeSoon(0)
    if (state.scatter && state.scatter !== this.scatter) this.setScatter(state.scatter, 0)
    this.apply()
    if (pieces) this.keepPaintedTreesOff()
  }

  undo(): void {
    const previous = this.history[this.history.length - 1]
    if (!previous || this.refused(previous, 'undo')) return
    this.history.pop()
    this.undone.push({ save: this.save, land: this.land, paths: this.paths.paths, scatter: this.scatter })
    this.restore(previous)
  }

  redo(): void {
    const next = this.undone[this.undone.length - 1]
    if (!next || this.refused(next, 'redo')) return
    this.undone.pop()
    this.history.push({ save: this.save, land: this.land, paths: this.paths.paths, scatter: this.scatter })
    this.restore(next)
  }

  /** Keep the shaped ground and regenerate the world to it, after a short pause in the stroke. */
  private setLand(stamps: readonly SculptStamp[], delay = 350): void {
    this.land = stamps
    saveLand(this.key, stamps)
    this.reshapeSoon(delay)
  }

  private reshapeSoon(delay = 350): void {
    clearTimeout(this.reshapeTimer)
    this.reshapeTimer = setTimeout(() => this.host.reshape?.(), delay)
  }

  /** Keep the painted plants and regenerate the world to them, as setLand does for the ground. */
  private setScatter(stamps: readonly ScatterStamp[], delay = 350): void {
    this.scatter = stamps
    saveScatter(this.key, stamps)
    this.reshapeSoon(delay)
  }

  /** A press that changed nothing (the first point of a road) leaves no step to undo. */
  private dropEmptyStep(): void {
    const top = this.history[this.history.length - 1]
    if (top && top.save === this.save && top.land === this.land && top.paths === this.paths.paths && top.scatter === this.scatter) {
      this.history.pop()
      // Nothing was done, so nothing that could be redone is lost.
      this.undone = this.redoBefore
    }
  }

  clearAll(): void {
    if (!this.save.pieces.length && !this.land.length && !this.paths.any && !this.scatter.length) return
    this.remember()
    this.save = { v: 1, n: this.save.n, pieces: [] }
    if (this.land.length) this.setLand([], 0)
    if (this.scatter.length) this.setScatter([], 0)
    this.paths.close()
    if (this.paths.set({ v: 1, r: [], s: [] })) this.reshapeSoon(0)
    this.apply()
  }

  // -------------------------------------------------------------------------------------------
  // Opening and closing

  open(): void {
    if (this.active || !this.host.playing()) return
    this.loadWorld()
    this.active = true
    this.pointer = null
    // The overview camera on touch too: from the driving view the vehicle fills the middle of the
    // screen and the vehicle guard refuses almost every tap.
    this.host.enterFreeCamera()
    document.documentElement.classList.add('mira-building')
    this.dock.hidden = false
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
    const o = this.ray.ray.origin, d = this.ray.ray.direction
    const size = this.size

    // The ground: march until the ray is under it, then close in.
    let ground = Infinity
    let last = 0
    for (let t = 1; t < REACH; t += Math.max(1, t * 0.03)) {
      if (o.y + d.y * t < this.surface(o.x + d.x * t, o.z + d.z * t)) {
        let lo = last, hi = t
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) * 0.5
          if (o.y + d.y * mid < this.surface(o.x + d.x * mid, o.z + d.z * mid)) hi = mid; else lo = mid
        }
        ground = hi
        break
      }
      last = t
    }

    // The level tops of what is already built.
    let best: Hit | null = null
    let bestT = ground
    if (d.y < -0.01 && !groundOnly) {
      for (const piece of this.save.pieces) {
        for (const top of pieceTops(piece)) {
          const t = (top.y - o.y) / d.y
          if (t <= 0 || t >= bestT) continue
          // The nearest image of the deck: a piece saved across the tile's edge is still under the cursor.
          const dx = wrapDelta(top.x, o.x + d.x * t, size), dz = wrapDelta(top.z, o.z + d.z * t, size)
          const away = Math.hypot(dx, dz)
          if (away > top.r || away < top.inner) continue
          bestT = t
          best = { x: wrapCoord(top.x + dx, size), y: top.y, z: wrapCoord(top.z + dz, size), top }
        }
      }
    }
    if (best) return best
    if (!Number.isFinite(ground)) return null
    // Into the tile here, once: everything built or brushed from a hit is stored inside the world,
    // where the ground, the water and the course clock all look for it.
    const x = wrapCoord(o.x + d.x * ground, size), z = wrapCoord(o.z + d.z * ground, size)
    return { x, y: this.surface(x, z), z }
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
    this.parkedUnder = !!piece && this.blockedByVehicle(piece)
    return this.parkedUnder ? null : piece
  }

  /** Every vehicle a solid must not appear around: the player's own. */
  private drivers(): { x: number; y: number; z: number }[] {
    const v = this.host.vehicle?.()
    return v ? [v] : []
  }

  /** The one guard for every route that makes solids appear (vehicleGuard.ts). */
  private blockedByVehicle(piece: BuildPiece): boolean {
    return blockedByVehicle(piece, this.drivers(), this.size, (x, z) => this.host.heightAt(x, z))
  }

  /**
   * Pieces coming back into the world on their own (the solo gate lifting) wait while a vehicle
   * stands where they go, and arrive once it has driven clear. They stay in the save throughout.
   */
  private waitForVehicles(): void {
    this.held = new Set(this.save.pieces.filter(p => this.blockedByVehicle(p)).map(p => p.id))
  }

  /** Let waiting pieces in as their ground clears. Returns true when any arrived. */
  private releaseHeld(): boolean {
    let arrived = false
    for (const piece of this.save.pieces) {
      if (this.held.has(piece.id) && !this.blockedByVehicle(piece)) { this.held.delete(piece.id); arrived = true }
    }
    // A piece removed from the save meanwhile no longer waits.
    for (const id of [...this.held]) if (!this.save.pieces.some(p => p.id === id)) this.held.delete(id)
    return arrived
  }

  private proposeAt(hit: Hit | null): BuildPiece | null {
    if (!hit) return null
    const kind = this.kind
    const base = { id: this.save.n, k: kind.id, r: this.yaw, s: kind.fixedSize ? 1 : this.scale, ...(this.finish ? { c: this.finish } : {}) }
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
      return { ...base, x, z, y: this.seat(x, z, kind.radius, true) + this.lift, g: 1, seed: this.seed }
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
    for (const other of this.save.pieces) {
      if (!other.g || pieceKind(other.k)?.form) continue
      if (Math.hypot(other.x - x, other.z - z) < pieceRadius(other) + radius + 1 && Math.abs(other.y - y) < 2.5) { y = other.y - this.lift; break }
    }
    return { ...base, x, z, y: y + this.lift, g: 1 }
  }

  private pieceUnder(hit: Hit | null): BuildPiece | null {
    if (!hit) return null
    let best: BuildPiece | null = null
    let bestD = Infinity
    for (const piece of this.save.pieces) {
      const c = pieceCenter(piece)
      const d = Math.hypot(wrapDelta(c.x, hit.x, this.size), wrapDelta(c.z, hit.z, this.size))
      const r = pieceRadius(piece)
      // The smallest piece under the cursor wins, so a spire on a plaza can be picked off it.
      if (d <= r && r < bestD) { best = piece; bestD = r }
    }
    return best
  }

  // -------------------------------------------------------------------------------------------
  // The preview, every frame

  private tick = (): void => {
    this.frame = requestAnimationFrame(this.tick)
    const playing = this.host.playing()
    if (playing !== this.offered) { this.offered = playing; document.documentElement.classList.toggle('mira-can-build', playing) }
    const solo = this.host.solo()
    if (solo !== this.solo) {
      // Someone arrived or the last guest left: withdraw or restore what was built and shaped.
      this.solo = solo
      this.stroke = null
      this.spanStart = null
      // Coming back, a piece waits while a vehicle stands where it goes.
      if (solo) this.waitForVehicles(); else this.held.clear()
      this.apply(false)
      if (this.land.length || this.paths.any || this.scatter.length) this.host.reshape?.()
    }
    if (this.held.size) {
      if (this.releaseHeld()) this.apply(false)
      if (this.held.size && this.active) this.refuse('Some pieces are waiting for your vehicle to drive clear of where they stand.')
    }
    this.runCourse(playing)
    if (!this.active) return
    if (!playing) { this.close(); return }
    if (this.host.worldKey() !== this.key) this.loadWorld()
    if (!this.solo) {
      this.candidate = null
      this.target = null
      this.showPreview(null)
      this.renderHint(null)
      return
    }
    const hit = this.pick(this.tool === 'land')
    if (this.tool === 'land') {
      this.target = null
      this.candidate = null
      this.showBrush(hit)
      if (this.stroke && hit) this.paint(hit)
    } else if (this.tool === 'erase') {
      this.target = this.pieceUnder(hit)
      this.candidate = null
      this.showPreview(null)
    } else {
      this.target = null
      this.candidate = this.save.pieces.length < MAX_PIECES ? this.propose(hit) : null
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
    if (!this.active || !this.solo) return
    if (this.tool === 'land') {
      const ground = this.pick(true)
      if (ground) { this.beginStroke(ground); this.stroke = null; this.dropEmptyStep() }
      return
    }
    const hit = this.pick()
    if (this.tool === 'erase') {
      const target = this.pieceUnder(hit)
      if (target) this.commit({ ...this.save, pieces: this.save.pieces.filter(p => p !== target) })
      return
    }
    if (this.kind.form === 'span' && !this.spanStart) {
      if (hit) this.spanStart = this.spanEnd(hit)
      return
    }
    const piece = this.save.pieces.length < MAX_PIECES ? this.propose(hit) : null
    if (!piece) return
    this.spanStart = null
    this.shownShape = ''
    this.host.setPreview(null)
    // Only this path names an arrival: a load, undo, redo, erase or rebuild shows pieces as built.
    const arrive = { ...pieceCenter(piece), y: Math.min(piece.y, piece.y2 ?? piece.y), radius: pieceRadius(piece) }
    this.commit({ v: 1, n: this.save.n + 1, pieces: [...this.save.pieces, piece] }, arrive)
    // The next whole base is a different one, so a row of them is not a row of copies.
    if (this.kind.form === 'base') this.seed = (this.seed * 1664525 + 1013904223) >>> 0
  }

  private showBrush(hit: Hit | null): void {
    if (!hit) {
      if (this.shownShape) { this.host.setPreview(null); this.shownShape = '' }
      return
    }
    // The brush is drawn as a thin lit ring, built from the same parts as a deck. A river brush
    // also shows the course the water would take from here (pathBrushes.ts coursePreview).
    const r = this.brush.path ? 6 : this.brushRadius
    const course = this.brush.path === 'river' && !worldPoursNothing()
    const shape = course ? courseKey(hit.x, hit.z) : `brush|${r}`
    if (shape !== this.shownShape) {
      this.shownShape = shape
      const plan = previewPlan({ id: 0, k: 'pad', x: 0, y: 0, z: 0, r: 0, s: 1, g: 0 }, this.world())
      if (!plan?.plan) return
      const ring = { kind: 'deck' as const, x: 0, y: 0, z: 0, radius: r, innerRadius: Math.max(r - 1.2, r * 0.9), sides: 32, thickness: 0.25, glowRim: true }
      this.host.setPreview({
        ...plan, footprintRadius: r,
        plan: { ...plan.plan, footprintRadius: r, primitives: [ring, ...(course ? coursePreview(hit.x, hit.z, (x, z) => this.host.heightAt(x, z), (x, z) => this.host.liquidHeightAt(x, z)) : [])] },
      })
      this.courseAt = { x: hit.x, y: hit.y, z: hit.z }
    }
    // A course is drawn where it was traced; a plain ring follows the cursor.
    const at = course && this.courseAt ? this.courseAt : hit
    this.host.movePreview(at.x, at.y + 0.6, at.z, 0)
  }

  private beginStroke(hit: Hit): void {
    // A full world takes no stroke, so it leaves no empty step to undo.
    if (!this.brush.path && ('scatter' in this.brush ? this.scatter.length >= MAX_SCATTER : this.land.length >= MAX_STAMPS)) return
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

  /** Lay a stamp where the brush is, once it has moved far enough from the last one. */
  private paint(hit: Hit): void {
    const stroke = this.stroke
    if (stroke && this.brush.path) {
      if (this.paths.drag(this.brush.path, hit.x, hit.z)) { this.reshapeSoon(); this.renderState() }
      return
    }
    if (!stroke) return
    if (Math.hypot(hit.x - stroke.x, hit.z - stroke.z) < this.brushRadius * 0.45) return
    const brush = this.brush
    if ('scatter' in brush) {
      if (this.scatter.length >= MAX_SCATTER) return
      stroke.x = hit.x; stroke.z = hit.z
      this.setScatter([...this.scatter, scatterStamp(brush.scatter, hit.x, hit.z, this.brushRadius, this.scatterSeed)])
      this.renderState()
      return
    }
    if (this.land.length >= MAX_STAMPS) return
    stroke.x = hit.x
    stroke.z = hit.z
    const t = brush.kind
    const a = t === SCULPT.level ? stroke.level : t === SCULPT.smooth ? 0.8 : t === SCULPT.pond ? 0 : this.brushStrength
    this.setLand([...this.land, { t, x: hit.x, z: hit.z, r: this.brushRadius, a }])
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
    if (this.tool === 'land') this.brushRadius = Math.round(Math.max(MIN_BRUSH, Math.min(MAX_BRUSH, this.brushRadius * (steps > 0 ? 1.25 : 0.8))))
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
      if (e.code === 'KeyN' && !command && !e.repeat && this.host.playing()) { this.open(); e.preventDefault(); e.stopImmediatePropagation() }
      return
    }
    let used = true
    if (command && e.code === 'KeyZ') { if (e.shiftKey) this.redo(); else this.undo() }
    else if (command) used = false
    else if (e.code === 'Escape') { if (this.spanStart) this.spanStart = null; else this.close() }
    else if (e.code === 'KeyN') { if (!e.repeat) this.close() }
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
    if (e.button === 0 && !this.solo) return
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
    this.chip.innerHTML = `${icon('M4 20h16M6 20V10l6-5 6 5v10M10 20v-5h4v5')}<span>Build</span><kbd>N</kbd>`
    this.chip.title = 'Build your own base here'
    this.chip.addEventListener('click', e => { e.stopPropagation(); this.toggle(); this.chip.blur() })

    const head = el('div', 'mb-head')
    const title = el('div', 'mb-title', 'Build')
    const done = this.button('Done', 'Leave build mode (N or Esc)', () => this.close())
    done.classList.add('mb-done')
    head.append(title, this.count, this.hint, done)

    const t = this.toolButtons
    t.erase = this.button('Remove', 'Remove pieces (X)', () => { this.tool = this.tool === 'erase' ? 'place' : 'erase'; this.renderState() }, 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6')
    t.left = this.button('Turn left', 'Turn left (Shift R, or the wheel)', () => this.turnBy(-1), 'M9 5L4 9l5 4M4 9h10a6 6 0 0 1 0 12h-3')
    t.right = this.button('Turn right', 'Turn right (R, or the wheel)', () => this.turnBy(1), 'M15 5l5 4-5 4M20 9H10a6 6 0 0 0 0 12h3')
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
    let armed = 0
    t.clear = this.button('Clear', 'Remove everything you built and shaped in this world', () => {
      if (performance.now() - armed < 4000) { armed = 0; t.clear.textContent = 'Clear'; this.clearAll(); return }
      armed = performance.now()
      t.clear.textContent = 'Clear all?'
      setTimeout(() => { if (armed) { armed = 0; t.clear.textContent = 'Clear' } }, 4000)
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
      tab.addEventListener('click', e => { e.stopPropagation(); this.group = group; this.renderShelf(); tab.blur() })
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

  private renderShelf(): void {
    for (const tab of this.tabs.children) tab.classList.toggle('is-on', (tab as HTMLElement).dataset.group === this.group)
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
    if (!t.erase) return
    const placing = this.tool === 'place'
    const shaping = this.tool === 'land'
    const sized = (shaping && !this.brush.path) || (placing && !this.kind.fixedSize && !this.kind.form)
    const lifted = shaping ? this.sculptKind === SCULPT.raise || this.sculptKind === SCULPT.carve : placing && this.kind.form !== 'span'
    t.erase.classList.toggle('is-on', this.tool === 'erase')
    t.grid.classList.toggle('is-on', this.grid)
    t.size.textContent = shaping ? `${this.brushRadius} m` : `${Math.round(this.scale * 100)}%`
    t.size.title = shaping ? 'Brush width' : 'Size'
    t.lift.textContent = shaping ? `${this.brushStrength} m` : `${this.lift > 0 ? '+' : ''}${this.lift} m`
    t.lift.title = shaping ? 'Brush strength' : 'Height above the ground'
    for (const b of [t.smaller, t.size, t.bigger]) b.disabled = !sized
    for (const b of [t.lower, t.lift, t.raise]) b.disabled = !lifted
    for (const b of [t.left, t.right]) b.disabled = !placing || this.kind.form === 'span'
    t.shuffle.hidden = !placing || this.kind.form !== 'base'
    t.undo.disabled = !this.history.length
    t.redo.disabled = !this.undone.length
    t.clear.disabled = !this.save.pieces.length && !this.land.length && !this.paths.any && !this.scatter.length
    for (const b of this.finishRow.children) b.classList.toggle('is-on', ((b as HTMLElement).dataset.finish || undefined) === this.finish)
    for (const card of this.shelf.children) {
      const name = card.querySelector('.mb-name')?.textContent
      card.classList.toggle('is-on', (placing && name === this.kind.name) || (shaping && name === this.brush.name))
    }
    this.count.textContent = `${this.save.pieces.length} of ${MAX_PIECES}`
    this.chip.classList.toggle('has-pieces', this.save.pieces.length > 0)
  }

  private lastHint = ''
  private renderHint(hit: Hit | null): void {
    const touch = this.host.touch()
    let text: string
    let action = 'Place'
    let can = false
    if (!this.solo) {
      text = 'Building is for solo worlds for now. Your base comes back when you have this world to yourself.'
    } else if (this.tool === 'land' && this.brush.path) {
      action = 'Shape'
      const hint = pathHint(this.brush.path, this.paths.paths, this.paths.drawing, touch)
      text = hint.text
      can = !!hit && hint.can
    } else if (this.tool === 'land') {
      action = 'Shape'
      can = !!hit && this.land.length < MAX_STAMPS
      text = this.land.length >= MAX_STAMPS ? 'This world has all the shaping it can hold. Undo or clear some.'
        : this.sculptKind === SCULPT.pond ? `${touch ? 'Tap a hollow, then press Shape.' : 'Click a hollow.'} Carve one first on high ground. Ponds keep clear of roads.`
        : touch ? 'Tap the ground, then press Shape.' : 'Click or drag on the ground. The wheel changes the brush width.'
    } else if (this.tool === 'erase') {
      action = 'Remove'
      can = !!this.target
      text = this.target ? `${touch ? 'Press Remove' : 'Click'} to remove the ${pieceKind(this.target.k)?.name.toLowerCase()}.` : `${touch ? 'Tap' : 'Point at'} a piece to remove it.`
    } else if (this.save.pieces.length >= MAX_PIECES) {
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
        : this.parkedUnder ? 'Your vehicle is in the way. Build beside it, or drive it clear first.'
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
