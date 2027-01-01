/**
 * Build mode (#542): a player sets down pieces from the library and they become part of the world.
 *
 * The owner, 23 December 2026: "I want players to be able to use a gorgeous pre-curated library
 * of procedural structures, structural components, etc - and create and save their own bases on
 * their own worlds", taking "particular inspiration from Fortnite-style custom ingame modeling".
 *
 * How it plays. The owner, 24 December 2026: "Build should be a vertical panel using the same
 * styling and other paradigms as all our other panels", "positioned between world and settings for
 * any players who have access to build mode in the active world", with "a special camera called
 * build camera, which you can toggle on and off from the top of the build mode panel", and
 * "clicking the panel and interacting with it should be what does this": there is no key for it.
 *  - The Build Mode tile enables the tools. Build Cam remembers its own preference.
 *    Its stick and keys fly the camera while the brakes hold the vehicle.
 *  - Desktop: the piece follows the cursor as it will be built. Click places it and keeps it in
 *    hand. The wheel turns it, right drag looks around, Escape puts it down.
 *  - Touch: a tap sets the piece down as a preview and the Place button builds it.
 *  - Closing the card, or the panels, puts everything down and gives back the player's camera.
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
import { MAX_BRUSH, MAX_STAMPS, MIN_BRUSH, MIN_POND, POND_NEAR, SCULPT, pondSearch, searchPond, sculptKey, shapeOf, type PondRefusal, type SculptKind, type SculptStamp } from '../world/terrain/sculpt'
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
import { buildShareLinks } from '../../shared/previewParams'
import { shapeRow } from './brushShapes'
import { stencilOf } from '../world/terrain/stencils'
import { BUILD_HALVES, BUILD_SPAN_PER_PIECE, buildClearance, buildEveryone, buildGuestBrush, buildTypes, buildWeight, guestRefusal, pieceWeight, type BuildHalf, type BuildRefusal, type BuildType } from '../../shared/buildState'
import { nearestImage, wrapCoord, wrapDelta, wrapDistance } from '../../shared/wrap'
import { groundUnder, levelUnder, type Spot } from './cursorRay'
import { copyCurveState } from '../world/curve'
import { ACCORDION_ARROW } from '../ui/accordionArrow'
import { createSwitch, type Switch } from '../ui/inspector/switch'
import { blockedByVehicle, clearArrival, floorsToKeep, movedFrom, piecesToHold } from './vehicleGuard'
import { MADE_WITH_NOTHING, reshapeAsk, type MadeWith } from './reshapeAsk'
import { bedHeight, brushwork, carriedBy, clearances, keepSeats, readSeats, reseated, reseatedToo, seatHeight, settled, takeSeats, type Seats } from './seating'
import { arrivedBase, placeBlueprint, shareLink } from './shareBase'
import './build-mode.css'
import type { BrushMark } from './brushGlow'
import { ARCH_WAY_OPEN, archPreview, inArchWay, pieceInArchWay, standingByArch } from '../world/arch/archPieces'
import type { ArchSite } from '../world/arch/contract'
import { MAX_DRY_POCKETS, setDryPockets } from '../world/water/dryPocket'
import { waterWaveHeight } from '../world/water/params'
import {
  MAX_PIECES, PIECE_GROUPS, PIECE_KINDS, PlacementCache, buildFuse, clampScale, parseSave, pieceAsSaved, pieceCenter, pieceFootprint, pieceKind, pieceRadius, pieceTops,
  piecesCount, previewPlan, serializeSave, spanRefusal, spanWithinReach, SEABED, seabedDepthNeeded, seabedDome, seabedOpen, seabedPockets,
  type BuildPiece, type BuildWorld, type FinishId, type PieceGroup, type PieceKind,
} from './playerBase'

export interface BuildHost {
  readonly hud?: HTMLElement
  readonly canvas: HTMLCanvasElement
  readonly camera: THREE.Camera
  /** Ground height, and the liquid surface above it (-Infinity where there is none). */
  heightAt(x: number, z: number): number
  liquidHeightAt(x: number, z: number): number
  /** True where a base, a landmark or an arrival pad stands: that ground keeps its shape (heldGround.ts). */
  groundHeld?(x: number, z: number): boolean
  /** Where this world's arch stands, or null: nothing is built in the way through it (arch/archPieces.ts). Absent: there is none. */
  arch?(): ArchSite | null
  /** The liquid at a point, and where it stands without its waves. Absent: no seabed dome is offered. */
  liquidKindAt?(x: number, z: number): 'water' | 'lava' | null
  liquidLevelAt?(x: number, z: number): number
  /** What none of its waves stands over there, in any weather. Absent: it has none. */
  liquidCrestAt?(x: number, z: number): number
  /** The world's architectural look. */
  look(): number
  /** Names the world, so each world keeps its own save. */
  worldKey(): string
  /** This browser has just kept what the player made in the world of `worldKey()`. `stands`: whether there is anything of it. */
  kept?(stands: boolean): void
  /** True while the player is in a world and no menu is open. */
  playing(): boolean
  touch(): boolean
  /** `arrive` marks the piece the player has just placed, so only it builds itself in. */
  setPlayerBases(placements: readonly SpaceBasePlacement[], arrive?: BaseArrivalCue): void
  /** True while a change of those waits, because a column would come down on a vehicle (SpaceBaseSystem). */
  basesWait?(): boolean
  setPreview(placement: SpaceBasePlacement | null): void
  movePreview(x: number, y: number, z: number, yaw: number): void
  onWorldRebuilt(listener: () => void): () => void
  /** The world stands again after a change, and a piece set down or taken away meanwhile was not allowed for (madeGround.ts pieceMissed). */
  onPieceMissed?(listener: () => void): () => void
  /** The Build card in the side panel: there while this player may build here, taken out while not. */
  card(body: HTMLElement | null, summary: () => string): void
  /** Whether that card is open on screen. */
  cardOpen(): boolean
  /**
   * The build camera on, looking down at the vehicle, whose brakes lock; or off, and the player's own
   * camera and controls back. `reach`: how far off the ground in the middle of the view is, m. `middle`:
   * how high on the screen that is, -1 the bottom to 1 the top, where the card covers some of it.
   */
  buildCamera(reach: (() => number) | null, middle: () => number): void
  /** False once the player has switched to a camera of their own, which ends the build camera. */
  buildCameraHolds(): boolean
  /** A held button: turn round what is in view (right 1, left -1), go farther (1) or closer (-1). */
  moveCamera(turn: number, zoom: number): void
  /** Straight down on what is in view and back, or over to the player's vehicle. */
  aimCamera(at: 'above' | 'iso' | 'vehicle'): void
  lookingDown?(): boolean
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
  /** Show the newest strokes on the drawn ground at once, and one still growing under a held brush; `reshape` follows when the hand rests (#1822). */
  drawStrokes?(held: SculptStamp | null): void
  /** The ground as it is drawn, strokes ahead of the ground itself included. */
  drawnHeightAt?(x: number, z: number): number
  /** Light the ground a brush is about to shape, draped over `surface` (brushGlow.ts), or put the light out. */
  showBrush?(at: BrushMark | null, surface: (x: number, z: number) => number): void
  /** Whether the ground now standing is this world's, made with exactly this shaping and these paths. Absent: it always is. */
  groundMadeWith?(stamps: readonly SculptStamp[], paths: PlayerPaths): boolean
  /** The scatter brushes this world offers (scatter.ts scatterKindsFor). Absent: none. */
  scatterKinds?(): readonly ScatterKind[]
  /** Where the player's vehicle is this moment (its body: the drawn one is a frame behind when a reload puts it back), so nothing is built on top of it. */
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
  /** Lift or lower the player's vehicle to this height, otherwise just as it is: only for coming back to a base that has moved (arriveClear). */
  carryTo?(y: number): void
  /**
   * Whether anything the world put here would make room for a piece on this ground (its footprint): a tree
   * (scatter.ts treeInsideKeepOut), or a giant plant, a coral, a rock or a family of animals at home
   * (madeGround.ts makesRoom). True means the world has to be made again for it to go. Absent: never asked.
   * `gone`: a piece stood here and is taken away, and the question is whether any of that comes back.
   */
  standsIn?(footprint: { x: number; z: number; x2: number; z2: number; r: number }, gone: boolean): boolean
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

/** Remembered from the switch at the top of the Build card: whether the build camera comes on with Build Mode. */
const cameraComesOn = defineParam<boolean>({
  id: 'build.camera', label: 'Build camera comes on when you start building', group: 'Build', scope: 'client', default: true,
})
/**
 * The night's least brightness while the build camera is on: seen from 100 m up on a phone, the ground was nearly black. The owner
 * chose 3 times from pictures of 1 to 4 (#542, 28 December 2026). It lifts dark ground such as Alpine's meadow; Glacial's snow and
 * sea ice already show more than that at night, and stay as they are.
 */
export const buildWorkLight = defineParam<number>({
  id: 'build.workLight', label: 'Light to build by at night, times the night\'s own least', group: 'Build', scope: 'client', default: 3, min: 1, max: 6, step: 0.25,
})
const STORE = 'mira.build.v1:'
/** The least time between two remakings of the world for ground other players shape, painted or paved, s: each costs this device a stretch of slower frames. */
const othersGround = defineParam<number>({
  id: 'build.othersGround', label: 'Seconds between other players\' changes to the ground', group: 'Build', scope: 'client', default: 3, min: 0.5, max: 30, step: 0.5,
})
/** Raising and carving go on while the mouse is held still (#1822): how much of the brush's strength each second adds. */
const brushGrowth = defineParam<number>({
  id: 'build.brushGrowth', label: 'Brush strength added for each second a brush is held still', group: 'Build', scope: 'client', default: 2, min: 0, max: 8, step: 0.25,
})
/** A click is over by then, ms. */
const HOLD_AFTER = 250
/** The most one held brush raises or carves, m. */
const HOLD_MOST = 120
/** Other players' work is kept in this browser once it has been quiet for this long, ms. */
const KEEP_THEIRS_MS = 2000
const REACH = 700
const TURN = Math.PI / 12
const HISTORY = 60
/** A finish as it looks built: its walls, its ornament and its lit glass. The glass alone is nearly the same blue in all of them. */
const finishSwatch = (p: { shell: string; accent: string; glass: string }): string => `linear-gradient(135deg, ${p.shell} 0 46%, ${p.accent} 46% 64%, ${p.glass} 64%)`
const FINISHES: readonly { id: FinishId | undefined; name: string; swatch: string }[] = [
  { id: undefined, name: 'This world', swatch: 'conic-gradient(#8fd3ff, #ffd28a, #c9a2ff, #8fd3ff)' },
  ...(Object.keys(ARCH_PALETTES) as FinishId[]).map(id => ({ id, name: ARCH_PALETTES[id].label, swatch: finishSwatch(ARCH_PALETTES[id]) })),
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
/** Floors side by side closer in height than this are meant to join, m. */
const JOIN = 2.5
/** How far a floor may sink and still have the ground under its paving, m. */
const SUNK = 0.2
/** A thin lit ring, built from the same parts as a deck. */
const ringOf = (r: number) => ({ kind: 'deck' as const, x: 0, y: 0, z: 0, radius: r, innerRadius: Math.max(r - 1.2, r * 0.9), sides: 32, thickness: 0.25, glowRim: true })
const LAND = 'Land', PLANTS = 'Plants', LINKED = 'From a link'
/** The keys the tools answer to while something is in hand (onKey), beside Escape. */
const BUILD_KEYS: ReadonlySet<string> = new Set(['KeyR', 'BracketRight', 'BracketLeft', 'Period', 'Comma', 'KeyX', 'KeyG', 'Enter'])
type Shelf = PieceGroup | typeof LAND | typeof PLANTS | typeof LINKED
/** What a button in the card shows of the thing it takes in hand. */
interface Offer { readonly name: string; readonly icon: string; readonly blurb: string }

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

/** One of the card's folds, drawn as every other card's (Inspector.fold). */
interface Fold { readonly element: HTMLDetailsElement; readonly count: HTMLElement; readonly grid: HTMLElement }
const foldOf = (name: string, grid: HTMLElement, open = false): Fold => {
  const element = el('details', 'wi-group'), summary = el('summary'), count = el('small')
  element.dataset.group = name
  element.open = open
  summary.append(el('span', '', name), count)
  element.append(summary, grid)
  return { element, count, grid }
}

/** How long each frame may look for ground that will hold a pond, ms. */
const POND_FRAME_MS = 3
const POND_REFUSED: Record<PondRefusal, string> = {
  pad: 'This would flood the arrival pad. Pour it a little further off.',
  road: 'This would flood a road. Pour it further off, or narrow the brush.',
  standing: 'A pond here would drown something. Pour it further off, or narrow the brush.',
  water: 'There is water here already. Pour it further off, or narrow the brush.',
  steep: 'Too steep to hold water. Carve a hollow first, or find a gentler slope.',
  full: 'This world has all the ponds it can hold. Undo or clear some.',
}

/** Why the room took something back (or build mode never sent it), in the card's words. */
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
  /** The brush's shape (stencils.ts), for every brush that has one (`shaped`). It turns as a piece in hand does. */
  private brushShape = 0
  private readonly shapes = shapeRow(shape => this.chooseShape(shape))
  private stroke: { x: number; z: number; level: number; set?: number; grown?: number; held?: SculptStamp | null } | null = null
  private reshapeTimer: ReturnType<typeof setTimeout> | undefined
  /** When the waiting remake is due, and when the world was last remade for a change to its ground. */
  private reshapeDue = 0
  private reshapedAt = -Infinity
  private keepTimer: ReturnType<typeof setTimeout> | undefined
  private readonly cache = new PlacementCache()
  private key = ''
  /** The card is open on screen, and this player may build here. */
  private opened = false
  private enabled = false
  private rejected: BuildPiece | null = null
  /** Why the ramp in hand cannot end where the cursor is. */
  private spanWhy: string | null = null
  /** What is in hand. Nothing, until the player picks something from the card. */
  private tool: 'none' | 'place' | 'erase' | 'land' | 'linked' = 'none'
  /** The base that came in this page's link, to be set down (#877). */
  private readonly linked = buildShareLinks.value ? arrivedBase() : null
  /** The build camera is on. */
  private flying = false
  private kind: PieceKind = PIECE_KINDS[0]
  private yaw = 0
  private scale = 1
  private lift = 0
  private grid = true
  private finish: FinishId | undefined
  /** What the next piece's own variety is drawn from: the same on every screen, whatever number the piece gets there. */
  private seed = strokeSeed()
  private spanStart: SpanEnd | null = null

  private pointer: { x: number; y: number } | null = null
  /** How far along the cursor's ray the last pick met the ground, m. */
  private away = Infinity
  /** Where the brush is, that place as it was drawn when the cursor was last put on it, and the eye then (`aim`). `laid`: a stroke went down there. */
  private aimed: { x: number; z: number; mark: THREE.Vector3; eye: THREE.Vector3; laid: boolean } | null = null
  private looking = false
  private tap: { id: number; x: number; y: number; t: number } | null = null
  private candidate: BuildPiece | null = null
  private target: BuildPiece | null = null
  private shownShape = ''
  /** The brush lights the ground, and the drawn ground has changed since it last did. */
  private lit = false
  private groundNew = false
  private courseAt: { x: number; y: number; z: number } | null = null
  private shownAt = ''
  private settle = 0
  private frame = 0
  /** The Build card is in the side panel. */
  private offered = false
  /** Whether what is built and shaped is in the world at all, and whether this player may change it. */
  private shown = true
  private canEdit = true
  /** True while the build in hand is the player's own world, so it is kept in this browser. */
  private keeps = true
  private live = false
  private settled = ''
  /** How far above the ground this player's world has its pieces standing (seating.ts). Null until first asked for. */
  private seats: Seats | null = null
  /** Pieces the ground has moved since the card last said so. */
  private reseatedCount = 0
  /**
   * The build without what is left out for the arch (clearOfArch), each piece where it is to stand once
   * nobody is parked on it. A piece in hand goes onto and beside these. Set by apply, and the pieces
   * themselves when nothing is left out.
   */
  private mayStand: readonly BuildPiece[] = []
  private archPreview?: ReturnType<typeof archPreview>
  /** Something this player built is left out for it, and the world they have been told so in since they opened the card. */
  private outForArch = false
  private toldOfArch = ''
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
  /** Floors taken away that stand until a vehicle has driven out from under them (vehicleGuard.floorsToKeep). */
  private kept: readonly BuildPiece[] = []
  /** The waiting pieces the card has spoken of. */
  private toldHeld: ReadonlySet<number> = this.held
  /** When it was last asked whether they can come in, ms. */
  private heldAt = 0
  /** A line the card shows in place of the tool's hint for a moment: why something was refused. */
  private notice: { text: string; until: number } | null = null
  /** The notice above while it says what a change waits for. */
  private waitNotice: BuildMode['notice'] = null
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
  /** The card's contents: the build camera, what there is to build with, and the tools for what is in hand. */
  private readonly body = el('div', 'build-body')
  private readonly shelves = new Map<Shelf, Fold>()
  private readonly picks = new Map<Offer | PieceKind | Brush | ScatterBrush, HTMLButtonElement>()
  private linkedPick: HTMLButtonElement | null = null
  /** What the cursor or the keyboard rests on in the card, described at its foot. */
  private described: { readonly name: string; readonly blurb: string } | null = null
  private readonly inHand = el('strong', 'mb-in-hand')
  private readonly hint = el('span', 'mb-hint')
  private readonly primary = el('button', 'mb-primary')
  private readonly sizeName = el('small', '', 'Size')
  private readonly liftName = el('small', '', 'Height')
  private readonly finishRow = el('div', 'mb-finishes')
  private readonly clearing = foldOf('Clear', el('div', 'mb-clear card-actions'))
  private readonly cameraRow = el('div', 'mb-camera-row')
  private readonly help = el('aside', 'mb-help liquid-glass')
  private readonly shortcuts = el('div', 'mb-shortcuts')
  private readonly cancelHint = el('div', 'mb-cancel')
  private readonly editTools = el('div', 'mb-edit')
  private topDown = false
  private everyone!: Switch
  /** What the card's header says while it is closed. */
  private summary = ''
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
    window.addEventListener('pointercancel', () => { this.looking = false; this.tap = null; this.keepHeld(); if (this.stroke) this.dropEmptyStep(); this.stroke = null }, capture)
    window.addEventListener('wheel', e => this.onWheel(e), { capture: true, passive: false, signal })
    const off = host.onWorldRebuilt(() => { this.shownShape = ''; this.pondGround = ''; this.renderPlants(); this.takeUp(true) })
    signal.addEventListener('abort', off, { once: true })
    const offMissed = host.onPieceMissed?.(() => this.reshapeSoon())
    if (offMissed) signal.addEventListener('abort', offMissed, { once: true })
    // Turning the seabed dome on or off shows or withdraws domes already built, and their air.
    const offSeabed = params.onChange(id => {
      if (id !== seabedDome.def.id) return
      if (!seabedDome.value && this.kind.seabed) { if (this.tool === 'place') this.putDown(); this.kind = PIECE_KINDS[0] }
      this.renderSeabed()
      this.apply()
    })
    signal.addEventListener('abort', offSeabed, { once: true })
    // Turning deck fusing on or off rebuilds what stands, so the setting shows at once.
    const offFuse = params.onChange(id => { if (id === buildFuse.def.id) this.apply() })
    signal.addEventListener('abort', offFuse, { once: true })
    // The camera's mode is remembered between visits: a page left while building must not come back to a build camera with no card open.
    window.addEventListener('pagehide', () => { this.enable(false); this.keepTheirs() }, { signal })
    this.takeUp(true)
    this.tick()
  }

  get isActive(): boolean { return this.opened && this.enabled }
  /** The Build card is there for this player to open. */
  get available(): boolean { return this.offered }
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
    this.leave()
    if (this.offered) this.host.card(null, () => '')
    this.keepTheirs()
    if (this.host.room) this.host.room.onRefused = null
    clearTimeout(this.reshapeTimer)
    this.abort.abort()
    setDryPockets([])
    cancelAnimationFrame(this.frame)
    this.body.remove()
    this.courseChip.remove()
    this.help.remove()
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
    // On the way to another world this is the old one's build (takeUp), and the lobby would write the new one down as the village.
    if (this.key === this.host.worldKey()) this.host.kept?.(p.length + s.length + c.length + pathItems(r).length > 0)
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
    if (half === 'p' && this.now.p !== was) this.noteSeats()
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
      if (half === 'p' && came.length) this.fresh = true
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
    // A piece the ground has moved is the same piece at another height: it keeps its place, and is new to no step.
    const idOf = (item: BuildItem) => half === 'p' ? (item as BuildPiece).id : -1
    const had = new Set([...gone].map(idOf)), now = new Map(came.filter(item => had.has(idOf(item))).map(item => [idOf(item), item]))
    const added = half === 'p' ? came.filter(item => !had.has(idOf(item))) : came
    const step = (build: Build): Build => {
      let made = done.get(build[half])
      if (!made) {
        const items = itemsOf(half, build)
        const left = items.flatMap(item => { const it = gone.has(item) ? half === 'p' && now.get(idOf(item)) : item; return it ? [it] : [] })
        made = withItems(build, half, [...left, ...added.filter(item => !left.includes(item))])
        done.set(build[half], made)
      }
      return { ...build, [half]: made[half] }
    }
    this.eachStep(step)
    // What this player took away stood with some of these: it comes back at the height they are at now.
    if (half === 'p' && now.size) {
      const moved = new Map([...gone].filter(item => now.has(idOf(item))).map(item => [item as BuildPiece, now.get(idOf(item)) as BuildPiece]))
      this.liftSteps(reseatedToo(this.clearOfArch(this.taken()), this.clearOfArch([...moved.keys()]), moved, null, this.underneath))
    }
  }

  /** Change every step undo and redo can go to. */
  private eachStep(change: (build: Build) => Build): void {
    this.history = this.history.map(change)
    this.undone = this.undone.map(change)
    this.redoBefore = this.redoBefore.map(change)
  }

  /** The pieces that stand nowhere now, and that undo or redo can bring back. */
  private taken(): BuildPiece[] {
    const now = new Set(this.now.p)
    return [...new Set([...this.history, ...this.undone, ...this.redoBefore].flatMap(build => build.p))].filter(p => !now.has(p))
  }

  /** In every step, these pieces become those. They are whose they were. */
  private liftSteps(moved: ReadonlyMap<BuildPiece, BuildPiece>): void {
    for (const [was, is] of moved) { const maker = this.makers.get(was); if (maker) this.makers.set(is, maker) }
    if (moved.size) this.eachStep(build => build.p.some(p => moved.has(p)) ? { ...build, p: build.p.map(p => moved.get(p) ?? p) } : build)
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
   * alone) goes to it too. Nothing is ever taken away by this. A piece the room has at another
   * height is there: the ground has moved under one of the two (followGround).
   */
  private bringMissing(): void {
    const room = this.host.room!, own = this.saved()
    for (const half of BUILD_HALVES) {
      const there = itemsOf(half, { ...NOTHING, [half]: this.inRoom(half) }), texts = new Set(there.map(item => itemText(half, item)))
      let missing = itemsOf(half, own).filter(item => !this.makers.has(item) && !texts.has(itemText(half, item)))
      if (half === 'p' && missing.length) {
        const flat = (item: BuildItem) => { const p = item as BuildPiece; return itemText('p', { ...p, y: 0, ...(p.x2 === undefined ? {} : { y2: 0 }) }) }
        const mine = new Set(itemsOf(half, own).map(item => itemText(half, item))), other = new Map<string, number>()
        for (const item of there) if (!mine.has(itemText(half, item))) other.set(flat(item), (other.get(flat(item)) ?? 0) + 1)
        missing = missing.filter(item => { const at = flat(item), left = other.get(at) ?? 0; other.set(at, left - 1); return left <= 0 })
      }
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
    if (key !== this.key) { this.lifted = new Map(); this.cameBackTo = null }
    if (switched) {
      // What friends built in the world being left, before its lists are gone.
      this.keepTheirs()
      this.key = key
      this.live = live
      this.history = []
      this.undone = []
      this.spanStart = null
      this.dropStroke()
      this.placed = null
      this.theirs.clear()
      this.keeps = !live
      this.seats = null
      this.fresh = false
      this.paths.close()
      this.now = !live || room!.isBuilder ? this.saved() : NOTHING
      this.paths.follow(this.now.r)
    }
    let first = false, arrived = false
    if (live) {
      const builder = room!.isBuilder
      // Welcomed into a room where this world is not theirs: a deploy brings everybody back to a new one, and a friend
      // may be first. What this browser keeps of the world stays as it is, and is never written over with that room's.
      if (this.keeps && !builder && (room!.heldWorld !== key || room!.othersWorld)) { this.keepTheirs(); this.keeps = false }
      const bringing = builder && room!.heldWorld !== key
      if (bringing) { this.bring(); this.keeps = true; this.arrivedFor = room!.epoch }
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
    const lifted = (!live || room!.ready(key)) && this.followGround(force || switched || first || wasShown !== this.shown)
    // Brought up as the player comes back to the world: they are found a clear place in it, as on joining a room.
    if (lifted && !this.placed) arrived = true
    this.settled = stamp()
    if (!this.canEdit) { this.dropStroke(); this.spanStart = null }
    if (force || switched || first || wasShown !== this.shown || lifted || this.theirs.has('p')) this.apply()
    else this.renderState()
    // After the pieces are in the world: where the player may stand is asked of their colliders.
    if (arrived) this.arriveClear()
    if (!live || room!.heldWorld !== key || room!.ready(key)) this.askReshape(!live || switched || first)
    this.theirs.clear()
  }

  /** Friends have set pieces down since the clearances were last taken. */
  private fresh = false

  /** True when what stands is this player's own world, on the ground that was made for it: only then do clearances mean anything. */
  private get grounded(): boolean {
    return this.keeps && this.shown && this.canEdit && (this.host.groundMadeWith?.(this.now.s, this.now.r) ?? true)
  }

  /**
   * Pieces set down by hand stand where the player put them, so their clearance is measured now, or
   * once the ground has caught up with their brush if it has not. What undo can bring back keeps its own.
   */
  private noteSeats(): void {
    if (!this.keeps) return
    this.seats ??= readSeats(this.key)
    if (!this.grounded) return
    const ground = brushwork(this.now.s, this.now.r)
    const visible = this.clearOfArch([...this.now.p, ...this.taken()])
    this.seats = takeSeats(visible, this.seats?.ground === ground ? this.seats : null, ground, this.underneath)
    keepSeats(this.key, this.seats)
  }

  /**
   * Bring what is built up or down to ground that has moved since it was built on (seating.ts): a new
   * version of the game made this world's hills better, or somebody moved its sliders. Ground the
   * player's own brush moved is left as they shaped it, and so is what stands on it. In a room the
   * game of whoever started the world does this for everybody. True when anything moved.
   */
  private followGround(ground: boolean): boolean {
    if ((!ground && !this.fresh && this.seats) || !this.grounded) return false
    this.fresh = false
    const seats = this.seats ??= readSeats(this.key)
    const standing = this.clearOfArch(this.now.p)
    const moved = ground && seats?.ground === brushwork(this.now.s, this.now.r) ? reseated(standing, seats, this.underneath) : null
    if (moved) this.liftSteps(new Map([...moved, ...reseatedToo(this.clearOfArch(this.taken()), standing, moved, seats, this.underneath)]))
    if (moved?.size) {
      this.lifted = moved
      if (this.live) this.host.room!.lift(this.key, moved)
      this.now = { ...this.now, p: this.live ? this.inRoom('p') : this.now.p.map(p => moved.get(p) ?? p) }
      this.reseatedCount = moved.size
      this.keep(['p'])
    }
    this.noteSeats()
    return !!moved?.size
  }

  /** What the world was last asked to be made with (reshapeAsk.ts). */
  private madeWith: MadeWith = MADE_WITH_NOTHING

  /**
   * Ask the world to regenerate, when the build now in play calls for it: see reshapeAsk.ts for
   * the rule. In a room that carries builds a piece set down in an open meadow asks for nothing.
   */
  private askReshape(force: boolean): void {
    const ground = `${this.shown}|${sculptKey(this.now.s)}|${pathsKey(this.now.r)}|${scatterKey(this.now.c)}`
    const standsIn = this.host.standsIn
    // The player's own strokes have already asked, after the brush's pause (reshapeSoon).
    const { ask, made } = reshapeAsk(this.madeWith, ground, this.shown ? this.standing() : [], standsIn && ((f, gone) => standsIn(f, gone)), force, !this.theirs.size)
    this.madeWith = made
    if (force) this.host.reshape?.()
    else if (ask === 'soon') this.reshapeSoon()
    // Somebody else's: soon after a quiet spell, and no more often than `othersGround` while they go on.
    else if (ask === 'now') {
      this.drawStrokes()
      const now = performance.now(), due = Math.max(now + 350, this.reshapedAt + othersGround.value * 1000)
      if (this.reshapeTimer === undefined || this.reshapeDue > due) this.reshapeSoon(due - now)
    }
  }

  /** Set the pieces in hand in the world. */
  private apply(arrive?: BaseArrivalCue): void {
    this.changes++
    this.mayStand = this.clearOfArch(this.now.p)
    this.held = this.waiting()
    this.kept = this.keeping()
    const standing = this.standing()
    const arch = this.host.arch?.()
    this.archPreview = undefined
    this.outForArch = false
    if (arch) {
      const may = this.mayStand.length < this.now.p.length ? new Set(this.mayStand) : null
      const hidden = may ? this.now.p.filter(p => !may.has(p)) : []
      this.outForArch = hidden.some(p => !this.makers.has(p))
      this.archPreview = archPreview(arch, hidden, this.size)
    }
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
    this.clearSite(before)
  }

  /**
   * What grows keeps off built pieces when the world generates (scatter.ts KeepOut, madeGround.ts), so
   * once pieces change the world regenerates for them to step aside:
   *  - painted trees: always, as before;
   *  - what the world itself put there: only when some of it stands where a piece that was not there before
   *    (placed, moved or scaled: `before` is the pieces as they were) now is, or comes back where one was
   *    taken away. In an open meadow neither regenerates anything.
   * In company outside a room that carries builds, nothing is asked for: there no build is in
   * play. In a room that carries builds this is decided in one place, by one rule, whoever built it
   * (askReshape).
   */
  private clearSite(before: readonly BuildPiece[]): void {
    if (this.live) { this.askReshape(false); return }
    if (this.now.c.some(stamp => stamp.k === SCATTER.trees)) { this.reshapeSoon(); return }
    const standsIn = this.host.standsIn
    if (!standsIn || !this.host.solo()) return
    const now = this.now.p
    for (const [these, those] of [[now, before], [before, now]]) for (const piece of these) {
      if (those.includes(piece)) continue
      const footprint = pieceFootprint(piece)
      if (footprint && standsIn(footprint, these === before)) { this.reshapeSoon(); return }
    }
  }

  private remember(): void {
    this.history.push(this.now)
    if (this.history.length > HISTORY) this.history.shift()
    this.redoBefore = this.undone
    this.undone = []
  }

  /**
   * The pieces as they stand in the world: without those waiting for a vehicle to drive clear, with
   * one the ground has moved still where it was, under whoever is on it, and with the floors that stay for now.
   */
  private standing(): readonly BuildPiece[] {
    if (!this.held.size) return this.kept.length ? [...this.mayStand, ...this.kept] : this.mayStand
    const from = movedFrom(this.placed ?? [], this.now.p)
    return [...this.mayStand.flatMap(p => {
      if (!this.held.has(p.id)) return p
      const was = from.get(p)
      return was ? this.pastArch([was]) : []
    }), ...this.kept]
  }

  /**
   * Of the pieces that would stay for a vehicle, those the arch lets stand, asked among the whole build: one may
   * be out only for the hidden deck it rests on. The way through is open for everybody in the room, whoever is
   * parked beside it: a car on a floor that goes falls, as it does off any other.
   */
  private pastArch(staying: readonly BuildPiece[]): readonly BuildPiece[] {
    if (!staying.length) return staying
    const may = new Set(this.clearOfArch([...this.now.p, ...staying]))
    return staying.filter(p => may.has(p))
  }

  /**
   * These pieces without any that would stand in the way through the arch: the same list where there is
   * none. propose refuses the spot, so this is for a piece from before the arch was turned on or from
   * an altered client. Asked afresh by every apply: when the arch goes such a piece is new to the
   * world, and waits like any other for a vehicle where it goes (waiting).
   */
  private clearOfArch(pieces: readonly BuildPiece[]): readonly BuildPiece[] {
    const arch = this.host.arch?.()
    return arch && pieces.length ? standingByArch(arch, pieces, this.world(), this.size) : pieces
  }

  private refuse(text: string): void {
    this.notice = { text, until: performance.now() + 4500 }
  }

  /** What a change waits for, for as long as it does. Any other line has its time first: said over it, nobody learnt why a piece was refused. */
  private waitsFor(text: string): void {
    if (this.notice && this.notice !== this.waitNotice) return
    this.refuse(text)
    this.waitNotice = this.notice
  }

  private restore(state: Build): void {
    const before = this.now.p
    this.paths.close()
    const ground = [this.put('s', state.s), this.put('r', state.r), this.put('c', state.c)].includes(true)
    if (ground) this.reshapeSoon(0)
    if (!this.put('p', state.p)) { this.renderState(); return }
    this.apply()
    this.clearSite(before)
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

  private drawStrokes(): void {
    this.host.drawStrokes?.(this.stroke?.held ?? null)
    this.groundNew = true
  }

  private reshapeSoon(delay = 350): void {
    this.drawStrokes()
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
  // Starting and stopping

  /** The card has closed, or the world is left: everything is put down and the player has their own camera back. */
  private leave(): void {
    if (!this.opened) return
    this.opened = false
    this.enable(false)
  }

  private enable(on: boolean): void {
    this.enabled = on && this.opened
    if (!this.enabled) {
      this.described = null
      this.armed = null
      this.tap = null
      this.putDown()
      this.foldList(false)
    }
    this.fly(this.enabled && cameraComesOn.value)
    this.renderState()
  }

  /** The shell handles Escape before the card's own key listener. */
  cancelPlacement(): boolean {
    if (!this.isActive || this.tool === 'none') return false
    if (this.spanStart) {
      this.spanStart = null
      this.candidate = this.rejected = null
      this.showPreview(null)
      this.rule = null
      this.renderHint(null)
    } else this.putDown()
    return true
  }

  /** Nothing in hand. The card and the camera stay as they are. */
  private putDown(): void {
    // A brush still pressed is let go: the pointer's release is not seen once nothing is in hand.
    this.keepHeld()
    if (this.stroke) this.dropEmptyStep()
    this.stroke = null
    this.rejected = null
    this.spanStart = null
    this.looking = false
    this.candidate = null
    this.target = null
    this.shownShape = ''
    this.paths.close()
    this.host.setPreview(null)
    // Here and not at the next frame: once the card is closed there is none.
    this.light(null)
    this.tool = 'none'
    this.renderState()
  }

  /** Take something in hand from the card. */
  private pickUp(tool: 'place' | 'erase' | 'land' | 'linked'): void {
    if (!this.isActive || !this.canEdit) return
    this.tool = tool
    this.keepHeld()
    this.stroke = null
    this.spanStart = null
    this.shownShape = ''
    this.host.setPreview(null)
    this.renderState()
  }

  /** The build camera on or off. */
  private fly(on: boolean): void {
    if (on === this.flying || (on && !this.isActive)) return
    this.flying = on
    this.looking = false
    this.host.buildCamera(on ? () => this.reach() : null, () => this.middle())
    this.renderState()
  }

  /**
   * How high on the screen, -1 the bottom to 1 the top, the middle of what the card leaves clear is. Beside
   * the world that is the middle of the screen. An upright phone's card covers the top half.
   */
  private middle(): number {
    const card = this.body.closest('.wi-card')?.getBoundingClientRect(), all = this.host.canvas.getBoundingClientRect()
    if (!card || !all.height || card.width < all.width * 0.7) return 0
    return -Math.max(0, Math.min(0.7, (card.bottom - all.top) / all.height))
  }

  /** How far off the ground in the middle of the view is, m. */
  private reach(): number {
    this.host.camera.updateMatrixWorld()
    this.ray.setFromCamera(this.ndc.set(0, this.middle()), this.host.camera)
    return groundUnder(this.ray.ray, copyCurveState(this.bend), (x, z) => this.surface(x, z), REACH, this.spot)
  }

  // -------------------------------------------------------------------------------------------
  // Where the cursor points

  /** The top of the ground, or of the water over it at rest: a wave passing under a base moves nothing. */
  private surface(x: number, z: number, heightAt = this.host.heightAt): number {
    const { liquidKindAt: kindAt, liquidLevelAt: levelAt } = this.host
    // Sea ice is ground, and has a level still.
    const liquid = !levelAt ? this.host.liquidHeightAt(x, z) : kindAt?.(x, z) === null ? -Infinity : levelAt(x, z)
    return Math.max(heightAt(x, z), Number.isFinite(liquid) ? liquid + 0.3 : -Infinity)
  }

  /** What a piece stands on: the ground or the water over it, and for a seabed dome the sea's floor. */
  private readonly underneath = (x: number, z: number, bed?: boolean): number => bed ? this.host.heightAt(x, z) : this.surface(x, z)

  /** Point `ray` through the cursor. How high the view is, px, or 0 with no cursor in it. */
  private sight(): number {
    const p = this.pointer
    if (!p) return 0
    const rect = this.host.canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return 0
    this.ndc.set(((p.x - rect.left) / rect.width) * 2 - 1, -((p.y - rect.top) / rect.height) * 2 + 1)
    this.host.camera.updateMatrixWorld()
    this.ray.setFromCamera(this.ndc, this.host.camera)
    return rect.height
  }

  /**
   * Where the brush in hand is. It moves with the hand and with the camera, and not because the ground did: on a
   * hill that rises under a still cursor the same place on the screen is the near side of it, so one click laid
   * two hills, and a few in one place a row of them coming toward the camera. Only a brush that shapes the ground
   * stays so: a road, a river and plants go where the cursor is seen to be, and not behind the hill just raised.
   */
  private aim(): Hit | null {
    const there = ({ x, z }: { x: number; z: number }): Hit => ({ x, y: this.surface(x, z, this.host.drawnHeightAt ?? this.host.heightAt), z })
    if (this.stroke && this.rests) return there(this.stroke)
    const was = this.aimed, high = was && this.sculpts ? this.sight() : 0, ray = this.ray.ray
    if (was && high) {
      // How far the place now is from the cursor on the screen, px. A hand that has just pressed shakes a little.
      const far = ray.origin.distanceTo(was.mark), off = ray.distanceToPoint(was.mark) / far * this.host.camera.projectionMatrix.elements[5] * high / 2
      if (off < (was.laid ? 6 : 1) && far <= REACH && ray.origin.distanceTo(was.eye) < far * 0.01) return there(was)
    }
    const hit = this.pick(true)
    this.aimed = hit && { x: hit.x, z: hit.z, mark: ray.at(this.away, new THREE.Vector3()), eye: ray.origin.clone(), laid: false }
    return hit
  }

  private pick(groundOnly = false): Hit | null {
    if (!this.sight()) return null
    const ray = this.ray.ray, bend = copyCurveState(this.bend), spot = this.spot
    const size = this.size
    const drawn = this.host.drawnHeightAt ?? this.host.heightAt
    const ground = this.away = groundUnder(ray, bend, (x, z) => this.surface(x, z, drawn), REACH, spot)
    // Into the tile here, once: everything built or brushed from a hit is stored inside the world,
    // where the ground, the water and the course clock all look for it.
    const gx = wrapCoord(spot.x, size), gz = wrapCoord(spot.z, size)

    // The level tops of what is already built, at the heights they are to have: one the ground has moved
    // is still drawn where it was while somebody is parked on it.
    let best: Hit | null = null
    let bestT = ground
    if (!groundOnly) {
      for (const piece of this.mayStand) {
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
    return Number.isFinite(ground) ? { x: gx, y: this.surface(gx, gz, drawn), z: gz } : null
  }

  /** The side of the wrapping world, or 0 where it does not wrap (shared/wrap.ts treats 0 as no wrap). */
  private get size(): number { return this.host.worldSize?.() ?? 0 }

  /** What a floor is set down on: as `underneath`, and over water clear of its waves. */
  private readonly dry = (x: number, z: number, bed?: boolean): number =>
    bed ? this.underneath(x, z, bed) : Math.max(this.surface(x, z), (this.host.liquidCrestAt?.(x, z) ?? -Infinity) + 0.3)

  /** Height that seats a footprint on the ground (seating.ts). */
  private seat(x: number, z: number, radius: number, whole: boolean): number { return seatHeight(x, z, radius, whole, this.dry) }

  /**
   * Where a seabed dome stands at (x, z): on the highest sea floor under its footprint, so no leg
   * or ramp toe is buried, or null when the water there is not deep enough to cover its glass or rock stands in the way.
   */
  private seabedSeat(x: number, z: number): number | null {
    const kindAt = this.host.liquidKindAt, levelAt = this.host.liquidLevelAt
    if (!kindAt || !levelAt || kindAt(x, z) !== 'water') return null
    const floor = bedHeight(x, z, SEABED.deckR, (px, pz) => this.host.heightAt(px, pz)), level = levelAt(x, z)
    if (!Number.isFinite(level) || level - floor < seabedDepthNeeded(waterWaveHeight.value)) return null
    return seabedOpen(x, z, (px, pz) => this.host.groundHeld?.(px, pz) ?? false) ? floor : null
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
    const arch = this.host.arch?.(), proposed = this.proposeAt(hit)
    // Keep the drawing separate from the candidate. Only a valid candidate can be committed.
    this.rejected = proposed && spanWithinReach(proposed)
    if (!proposed && hit && this.kind.seabed) {
      this.rejected = { id: this.nextId, k: this.kind.id, x: hit.x, y: hit.y, z: hit.z, r: this.yaw, s: 1, g: 1 }
    }
    let piece = arch && proposed ? pieceAsSaved(proposed) : proposed
    this.spanWhy = piece && piece.x2 !== undefined ? spanRefusal(piece.x, piece.y, piece.z, piece.x2, piece.y2!, piece.z2!) : null
    if (this.spanWhy) piece = null
    // Someone just joined and has not said where they are: no solid appears until they have, or
    // it could be set down around them (the guard below can only count vehicles it knows of).
    this.awaitingGuest = !!piece && this.host.arriving?.() === true
    this.parkedUnder = !!piece && !this.awaitingGuest && this.blockedByVehicle(piece)
    if (this.parkedUnder || this.awaitingGuest) return null
    this.rule = piece && (this.roomRule(piece) ?? (arch && pieceInArchWay(arch, piece, this.world(), this.size, this.archPreview)
      ? ARCH_WAY_OPEN : this.guestRule('p', piece)))
    if (piece && !this.rule) this.rejected = null
    return this.rule ? null : piece
  }

  /** Why this world has no room for a piece, in the card's words, or null. Without one, for the piece in hand wherever it goes. */
  private roomRule(piece: Parameters<typeof pieceWeight>[0] = { k: this.kind.id }): string | null {
    if (pieceKind(piece.k)?.seabed && this.domesWith() > MAX_DRY_POCKETS) return `This world has all ${MAX_DRY_POCKETS} seabed domes it can keep dry. Remove one to build another.`
    const counts = pieceWeight(piece), left = MAX_PIECES - piecesCount(this.now.p)
    return counts <= left ? null : left > 0 ? `This counts as ${counts} pieces, and this world has room for ${left} more.` : 'This world is full. Remove a piece to build another.'
  }

  /** How many seabed domes would stand here with these as well: by default, with one more. */
  private domesWith(more: readonly { k: string }[] = [{ k: 'seabed' }]): number {
    return [...this.now.p, ...more].filter(p => pieceKind(p.k)?.seabed).length
  }

  /** True for a player building in a world somebody else started. */
  private get guest(): boolean { return this.live && !this.host.room!.isBuilder }

  /**
   * Why a guest may not add this here, in the card's words, or null. The room asks the same of
   * everything it is sent (shared/buildState.ts guestRefusal, and its limits), so this only says it sooner.
   * `more`: false when it carries on something already counted, as the next stretch of a road does.
   */
  private guestRule(half: BuildHalf, item: BuildItem, more = true): string | null {
    if (!this.guest) return null
    const room = this.host.room!, wire = wireOf(half, item)
    if (wire === undefined) return null
    for (const type of more ? buildTypes(half, wire) : []) {
      const { used, most } = room.allowance(type), weight = buildWeight(half, wire)
      if (used < most && used + weight > most) return `This counts as ${weight} pieces, and you may build ${most - used} more here.`
      if (used >= most) return used ? `Guests may have no more ${TYPE_NAMES[type]} here. Undo or remove some.` : `This world has all the ${TYPE_NAMES[type]} guests may build.`
    }
    const why = guestRefusal(half, wire, {
      vehicles: this.host.players?.() ?? [], clearance: buildClearance.value, brush: buildGuestBrush.value, size: this.size,
      others: half === 'p' || half === 'c' ? [] : this.now.p.filter(p => this.makers.has(p)),
    })
    return why && REFUSED[why]!
  }

  /** The same for the brush in hand at a point. */
  private brushRule(x: number, z: number): string | null {
    const arch = this.host.arch?.()
    if (arch && inArchWay(arch, x, z, this.size)) return ARCH_WAY_OPEN
    if (!this.guest) return null
    if (this.brush.path === 'road') return this.guestRule('r', [x, z, x, z], !this.paths.drawing)
    if (this.brush.path) return this.guestRule('r', [x, z])
    if ('scatter' in this.brush) return this.guestRule('c', scatterStamp(this.brush.scatter, x, z, this.brushWidth, 0, this.drivers(), this.size))
    return this.guestRule('s', { t: this.brush.kind, x, z, r: this.brushWidth, a: 0 })
  }

  /** The brush's width: a guest's may be held to less than the one last chosen. */
  private get brushWidth(): number { return Math.min(this.brushRadius, this.widest) }
  private get widest(): number { return this.guest ? Math.max(MIN_BRUSH, buildGuestBrush.value) : MAX_BRUSH }

  /** The pieces the ground had moved when this world was opened, each as it was with what it is now, and where a reload has just set the player's vehicle down. */
  private lifted: ReadonlyMap<BuildPiece, BuildPiece> = new Map()
  private cameBackTo: { x: number; y: number; z: number } | null = null

  /** A reload has put the player's vehicle back where it was saved, or on the ground that has risen over that spot (core/resume.ts). */
  cameBack(saved: { x: number; y: number; z: number }): void {
    this.cameBackTo = saved
    if (this.lifted.size) this.arriveClear()
  }

  /**
   * Arriving in a room where somebody has built where this player's saved pose is, or coming back to
   * a base that has gone up or down with its ground (followGround). The world they come into is not
   * the one they left: a wall may stand where they parked. That is an arrival into a different world,
   * as entering another planet is, and not the game moving a player for where they drove (AGENTS.md,
   * "nothing but physics moves a player for where they drove": "Only entering a different world
   * starts at a spawn pad"). So at the moment of arriving, and only then:
   *  - whoever parked on or in a piece the ground has moved goes up or down with it, whichever
   *    of the two is put back first;
   *  - a vehicle found in the solid parts of what is built arrives on the deck above it or on the
   *    nearest clear ground. One inside a hangar or a dome, under a terrace or on a deck is somewhere
   *    a vehicle can be, and stays.
   * Never on a reconnect, and never for anything built after they arrived: that waits for them to be
   * clear of it (apply).
   */
  private arriveClear(): void {
    const at = this.host.vehicle?.(), solidAt = this.host.solidAt, rest = this.host.vehicleRest?.() ?? 0, saved = this.cameBackTo
    if (!this.shown || !at || !solidAt || !this.host.arriveAt) return
    // Once: this is the arrival the reload was, and any later one finds them where they have driven since.
    this.cameBackTo = null
    let y = at.y
    // Only while they are still where the reload set them down.
    const pieces = this.mayStand
    const lifted = pieces === this.now.p ? this.lifted : new Map([...this.lifted].filter(([, piece]) => pieces.some(p => p.id === piece.id)))
    const by = saved && Math.hypot(wrapDelta(saved.x, at.x, this.size), wrapDelta(saved.z, at.z, this.size)) < 1 ? carriedBy(saved, lifted, pieces, this.size) : 0
    if (saved && by) {
      y = Math.max(saved.y + by, this.host.heightAt(at.x, at.z) + rest)
      this.host.carryTo?.(y)
    }
    const to = clearArrival({ x: at.x, y, z: at.z }, rest, pieces, this.size,
      (x, z) => this.host.heightAt(x, z), (x, h, z) => solidAt(x, h, z))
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
  private blockedByVehicle(piece: BuildPiece, among = this.mayStand): boolean {
    return blockedByVehicle(piece, this.drivers(), this.size, (x, z) => this.host.heightAt(x, z), among)
  }

  /**
   * The pieces that wait: new to this player's world, with their own vehicle or a bot standing where
   * they go. One arriving from the room, one undo brings back, and the whole build when the last guest
   * of a room without builds leaves all wait like this, and come in once the vehicle has driven
   * clear. In a room everybody's own game keeps pieces off them, so nobody waits for another player.
   */
  private waiting(bots = this.host.bots?.() ?? []): ReadonlySet<number> {
    if (!this.shown || !this.placed) return new Set()
    const own = this.host.vehicle?.()
    return piecesToHold(this.placed, this.mayStand, [...(own ? [own] : []), ...bots], this.size, (x, z) => this.host.heightAt(x, z))
  }

  /** The floors taken away that stay for the same vehicles. */
  private keeping(bots = this.host.bots?.() ?? []): readonly BuildPiece[] {
    if (!this.shown || !this.placed) return []
    const own = this.host.vehicle?.()
    return this.pastArch(floorsToKeep(this.placed, this.mayStand, [...(own ? [own] : []), ...bots], this.size))
  }

  /** Lets waiting pieces in as their ground clears, and says in the card what they wait for. */
  private watchHeld(): void {
    // Ten times a second is soon enough: somebody who parks on a deck may stay there all evening.
    if (!this.held.size && !this.kept.length) {
      if (this.opened && this.host.basesWait?.()) this.waitsFor('A column would come down on a vehicle. The change goes through once it has driven off.')
      return
    }
    if (performance.now() - this.heldAt < 100) return
    this.heldAt = performance.now()
    const now = this.waiting(), keep = this.keeping()
    if ([...this.held].some(id => !now.has(id)) || this.kept.some(p => !keep.includes(p))) this.apply()
    if (!this.held.size && !this.kept.length || !this.opened) return
    if (this.keeping([]).length) this.waitsFor('That floor stays until your vehicle has driven out from under it.')
    else if (this.waiting([]).size) {
      this.waitsFor('Some pieces are waiting for your vehicle to drive clear of where they stand.')
    } else if (this.held !== this.toldHeld) {
      this.refuse(this.kept.length ? 'That floor stays until the bot under it has driven off.' : 'A bot is where some pieces go. They appear once it has driven off.')
    }
    this.toldHeld = this.held
  }

  /** Why the piece in hand would stand a step above the floor beside it. */
  private above: 'ground' | 'waves' | null = null
  private proposeAt(hit: Hit | null): BuildPiece | null {
    this.above = null
    if (!hit) return null
    const kind = this.kind
    const base = { id: this.nextId, k: kind.id, r: this.yaw, s: kind.fixedSize ? 1 : this.scale, seed: this.seed, ...(this.finish ? { c: this.finish } : {}) }
    if (kind.form === 'span') {
      if (!this.spanStart) return null
      // The far end's image nearest the start, so a ramp near the tile's edge is not a world long.
      const end = this.spanEnd(hit)
      const far = { ...end, x: nearestImage(end.x, this.spanStart.x, this.size), z: nearestImage(end.z, this.spanStart.z, this.size) }
      const a = this.edge(this.spanStart, far), b = this.edge(far, this.spanStart)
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
    const set = this.seat(x, z, radius, false) + this.lift
    // Level with the floor beside it when that is a little higher, so floors meet flush: never down
    // to it, or the hill would come up through this one. A height the player chose gives way by less than a step.
    const near = this.lift ? 0.6 : JOIN
    let y = set
    for (const other of this.mayStand) {
      if (!other.g || pieceKind(other.k)?.form || Math.abs(other.y - set) >= JOIN) continue
      if (Math.hypot(wrapDelta(x, other.x, this.size), wrapDelta(z, other.z, this.size)) >= pieceRadius(other) + radius + 1) continue
      if (other.y < set - SUNK) { if (!this.lift) this.above = this.host.liquidKindAt?.(x, z) ? 'waves' : 'ground'; continue }
      if (other.y - set < near) { y = other.y; this.above = null; break }
    }
    return { ...base, x, z, y, g: 1 }
  }

  private pieceUnder(hit: Hit | null): BuildPiece | null {
    if (!hit) return null
    let best: BuildPiece | null = null
    let bestD = Infinity
    const floor = hit.top?.y
    for (const piece of this.now.p) {
      const c = pieceCenter(piece)
      const d = Math.hypot(wrapDelta(c.x, hit.x, this.size), wrapDelta(c.z, hit.z, this.size))
      const own = floor !== undefined && pieceTops(piece).some(t => Math.abs(t.y - floor) < 0.1)
      // On a floor, only the floor itself and what stands on it: never what is a storey further up or down in the same
      // tower, nor a deck on columns, which has a floor of its own to point at.
      if (floor !== undefined && !own && (pieceKind(piece.k)?.columns || floor < Math.min(piece.y, piece.y2 ?? piece.y) - 0.8 || floor > Math.max(piece.y, piece.y2 ?? piece.y) + 0.8)) continue
      // The smallest piece under the cursor wins, so a spire on a plaza can be picked off it. Of two as large, the floor pointed at.
      const r = pieceRadius(piece), size = own ? r - 0.01 : r
      if (d <= r && size < bestD) { best = piece; bestD = size }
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
    this.takeUp()
    // The card is there for whoever may build in this world, and for nobody else.
    const offer = playing ? (this.live ? this.host.room!.mayEdit : this.shown) : this.offered
    if (offer !== this.offered) { this.offered = offer; this.host.card(offer ? this.body : null, () => this.summary) }
    this.watchHeld()
    const opened = playing && offer && this.host.cardOpen()
    if (!opened) this.leave()
    else if (!this.opened) {
      this.opened = true
      this.foldList(false)
      this.renderPlants()
      if (this.reseatedCount) this.refuse(`The ground here has changed. ${this.reseatedCount === 1 ? 'One piece' : `${this.reseatedCount} pieces`} moved up or down to stand on it.`)
      this.reseatedCount = 0
      this.toldOfArch = ''
      this.renderState()
      // The brush's light is made ready now, long before a brush is taken up.
      this.host.showBrush?.(null, this.drawnSurface)
    }
    if (this.notice && performance.now() >= this.notice.until) this.notice = null
    // Every time the card is opened, once any other line has had its time: neither is lost.
    if (this.opened && this.outForArch && this.toldOfArch !== this.key && !this.notice) { this.toldOfArch = this.key; this.refuse(ARCH_WAY_OPEN) }
    // The player went to another camera by its own key: that is the build camera off.
    if (this.flying && !this.host.buildCameraHolds()) this.fly(false)
    this.runCourse(playing)
    this.setViewOnly(!this.canEdit || !this.isActive)
    if (this.flying && this.topDown !== !!this.host.lookingDown?.()) this.renderView()
    if (!this.opened) return
    if (!this.canEdit || this.tool === 'none') {
      this.candidate = null
      this.target = null
      this.showPreview(null)
      this.renderHint(null)
      return
    }
    const hit = this.tool === 'land' ? this.aim() : this.pick(this.tool === 'linked')
    this.rule = null
    if (this.tool === 'land') {
      this.target = null
      this.candidate = null
      if (hit) this.rule = this.brushRule(hit.x, hit.z)
      this.showBrush(hit)
      if (this.stroke && hit) this.paint(hit)
    } else if (this.tool === 'linked') {
      this.target = null
      this.candidate = null
      this.showCircle(hit, this.linked!.radius)
    } else if (this.tool === 'erase') {
      this.target = this.mayRemove(this.pieceUnder(hit))
      this.candidate = null
      this.showPlace(this.target)
    } else {
      this.target = null
      this.candidate = this.propose(hit)
      const ghost = this.candidate ?? this.rejected
      if (ghost && ghost.x2 !== undefined && Math.hypot(ghost.x2 - ghost.x, ghost.z2! - ghost.z) < 0.1) {
        // A coincident pair has no drawable ramp yet.
        this.showCircle(hit, this.kind.radius, true)
      } else this.showPreview(ghost, !!this.rejected)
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
    const v = playing && !this.isActive && this.gates.length >= 2 ? this.host.vehicle?.() : null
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

  private showPreview(piece: BuildPiece | null, invalid = false): void {
    this.light(null)
    if (!piece) {
      if (this.shownShape) { this.host.setPreview(null); this.shownShape = '' }
      return
    }
    const span = piece.x2 !== undefined
    const shape = `${invalid ? 'red' : 'valid'}|${piece.k}|${piece.s}|${piece.c ?? ''}|${piece.seed ?? ''}|${piece.g}` +
      (span ? `|${piece.x.toFixed(1)},${piece.y.toFixed(1)},${piece.z.toFixed(1)},${piece.x2!.toFixed(1)},${piece.y2!.toFixed(1)},${piece.z2!.toFixed(1)}` : '')
    const at = `${piece.x.toFixed(2)},${piece.y.toFixed(2)},${piece.z.toFixed(2)}`
    const now = performance.now()
    if (shape !== this.shownShape) {
      // A span is rebuilt as its far end moves; hold that to ten a second.
      if (span && this.shownShape.startsWith(invalid ? 'red|' : 'valid|') && now - this.settle < 100) return
      this.shownShape = shape
      this.shownAt = at
      this.settle = now
      this.drawPreview(invalid ? previewPlan(piece, this.world()) : this.archPreview?.plan ?? previewPlan(piece, this.world()), invalid)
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
      this.drawPreview(invalid ? previewPlan(piece, this.world()) : this.archPreview?.plan ?? previewPlan(piece, this.world()), invalid)
    } else {
      this.host.movePreview(piece.x, piece.y, piece.z, piece.r)
    }
  }

  // -------------------------------------------------------------------------------------------
  // Colour only the cursor's copy. Placed bases can share the original palette.
  private drawPreview(placement: SpaceBasePlacement | null, invalid: boolean): void {
    if (!invalid || !placement?.plan) { this.host.setPreview(placement); return }
    const plan = placement.plan
    const palette = { ...plan.palette, shell: '#ff3029', deck: '#ff231d', trim: '#bd100f', glow: '#ff493e',
      accent: '#ff6960', glass: '#ff3934', foliage: '#f02520', soil: '#a31010', blossom: '#ff7169' }
    this.host.setPreview({ ...placement, plan: { ...plan, palette } })
  }

  // Acting

  /** Build, remove or set a span's first end, whichever the tool and cursor call for. */
  act(): void {
    if (!this.isActive || !this.canEdit || this.tool === 'none') return
    if (this.tool === 'land') {
      const ground = this.aim()
      if (ground) { this.beginStroke(ground); this.stroke = null; this.dropEmptyStep() }
      return
    }
    if (this.tool === 'linked') { this.placeLinked(this.pick(true)); return }
    const hit = this.pick()
    if (this.tool === 'erase') {
      const target = this.mayRemove(this.pieceUnder(hit))
      if (target) this.commit(this.now.p.filter(p => p !== target))
      return
    }
    if (this.kind.form === 'span' && !this.spanStart) {
      if (hit && !this.roomRule()) this.spanStart = this.spanEnd(hit)
      return
    }
    const piece = this.roomRule() ? null : this.propose(hit)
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

  /** A thin lit ring `r` metres round, built from the same parts as a deck, and what is drawn with it. */
  private litPlan(r: number, primitives: ReturnType<typeof coursePreview>) {
    const plan = previewPlan({ id: 0, k: 'pad', x: 0, y: 0, z: 0, r: 0, s: 1, g: 0 }, this.world())
    return plan?.plan ? { ...plan, footprintRadius: r, plan: { ...plan.plan, footprintRadius: r, primitives } } : null
  }

  /**
   * A ring round the piece the remove tool is on, when that is one left out for the arch: nobody
   * is to take away what they cannot see, and nobody can take a ring for the wall that is not there.
   */
  private showPlace(piece: BuildPiece | null): void {
    this.light(null)
    if (!piece || this.mayStand.includes(piece)) { this.showPreview(null); return }
    const { x, z } = pieceCenter(piece), r = pieceRadius(piece), shape = `place|${r}`
    if (shape !== this.shownShape) { this.shownShape = shape; this.host.setPreview(this.litPlan(r, [ringOf(r)])) }
    this.host.movePreview(x, (piece.y + (piece.y2 ?? piece.y)) / 2 + 0.6, z, 0)
  }

  /** Set down the whole base that came in the link, as one step, on the ground it finds. */
  private placeLinked(hit: Hit | null): void {
    if (!hit) return
    const { x, z } = { x: this.snap(hit.x), z: this.snap(hit.z) }
    const all = settled(placeBlueprint(this.linked!, { x, y: hit.y, z }, this.yaw, this.nextId), this.linked!.clear, this.dry).map(p => {
      // Both ends of a ramp go round the world together.
      const dx = wrapCoord(p.x, this.size) - p.x, dz = wrapCoord(p.z, this.size) - p.z
      return { ...p, x: p.x + dx, z: p.z + dz, ...(p.x2 === undefined ? {} : { x2: p.x2 + dx, z2: p.z2! + dz }) }
    })
    // A seabed dome is left out where there is no sea deep enough for it.
    const pieces = all.filter(p => !pieceKind(p.k)?.seabed || this.seabedSeat(p.x, p.z) !== null)
    if (!pieces.length) { this.refuse('This base stands under the sea. Set it down in deep water.'); return }
    const arch = this.host.arch?.()
    if (arch && pieces.some(p => pieceInArchWay(arch, p, this.world(), this.size, this.archPreview))) { this.refuse(ARCH_WAY_OPEN); return }
    const count = piecesCount(pieces), { used, most } = this.guest ? this.host.room!.allowance('piece') : { used: piecesCount(this.now.p), most: MAX_PIECES }
    if (used + count > most) { this.refuse(`This base counts as ${count} pieces, and there is room for ${Math.max(0, most - used)} more here.`); return }
    if (pieces.some(p => pieceKind(p.k)?.seabed) && this.domesWith(pieces) > MAX_DRY_POCKETS) { this.refuse(`This world can keep ${MAX_DRY_POCKETS} seabed domes dry, and with this base it would have more.`); return }
    if (this.host.arriving?.()) { this.refuse('Someone is just arriving. One moment.'); return }
    if (pieces.some(p => this.blockedByVehicle(p, [...this.mayStand, ...pieces]))) { this.refuse('A vehicle is in the way. Set it down somewhere else, or wait until it is clear.'); return }
    for (const p of pieces) { const why = this.guestRule('p', p); if (why) { this.refuse(why); return } }
    this.nextId += all.length
    this.commit([...this.now.p, ...pieces], { x, y: Math.min(...pieces.map(p => Math.min(p.y, p.y2 ?? p.y))), z, radius: this.linked!.radius })
    this.putDown()
  }

  /** Put a link to everything built here on the clipboard. */
  private async copyLink(): Promise<void> {
    const { link, left } = shareLink({ v: 1, n: 1, pieces: this.now.p }, clearances(this.now.p, this.dry), location.origin, location.pathname)
    if (!link) { this.refuse('What is built here stands too far apart for one link.'); return }
    try {
      await navigator.clipboard.writeText(link)
      this.refuse(left ? `Link copied, without ${left === 1 ? 'one piece that stands' : `${left} pieces that stand`} too far from the rest.`
        : 'Link copied. It puts everything built here in the Build card of whoever opens it.')
    } catch { this.refuse('This browser did not let the link be copied.') }
  }

  private readonly drawnSurface = (x: number, z: number): number => this.surface(x, z, this.host.drawnHeightAt ?? this.host.heightAt)

  /** Light a circle of the ground (brushGlow.ts), or none. */
  private light(at: Omit<BrushMark, 'fresh'> | null): void {
    if (at || this.lit) this.host.showBrush?.(at && { ...at, fresh: this.groundNew }, this.drawnSurface)
    this.lit = !!at
    if (at) this.groundNew = false
  }

  /** The ground lit as far as something reaches, with nothing drawn on it. */
  private showCircle(hit: Hit | null, r: number, refused = false): void {
    this.showPreview(null)
    if (hit) this.light({ x: hit.x, z: hit.z, r, refused })
  }

  private showBrush(cursor: Hit | null): void {
    const aim = this.rule === ARCH_WAY_OPEN ? { at: cursor, no: null } : this.pondAim(cursor), hit = aim.at
    // A river brush also shows the course the water would take from here (pathBrushes.ts coursePreview).
    if (!hit || this.brush.path !== 'river' || worldPoursNothing()) this.showPreview(null)
    else {
      const shape = courseKey(hit.x, hit.z)
      if (shape !== this.shownShape) {
        this.shownShape = shape
        const course = coursePreview(hit.x, hit.z, (x, z) => this.host.heightAt(x, z), (x, z) => this.host.liquidHeightAt(x, z), (x, z) => this.host.groundHeld?.(x, z) ?? false)
        this.host.setPreview(course.length ? this.litPlan(6, course) : null)
        this.courseAt = { x: hit.x, y: hit.y, z: hit.z }
      }
      // It is drawn where it was traced; the light follows the cursor.
      const at = this.courseAt ?? hit
      this.host.movePreview(at.x, at.y + 0.6, at.z, 0)
    }
    if (!hit) return
    this.light({
      x: hit.x, z: hit.z, r: this.brush.path ? 6 : this.brushWidth, pressed: !!this.stroke,
      ...(this.shaped ? { shape: this.brushShape, turn: this.yaw } : {}),
      refused: !!this.rule || !!aim.no || (this.sculpts && !!this.host.groundHeld?.(hit.x, hit.z)),
    })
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
    // A pond search must not move a refused stroke to a different patch of ground.
    if (this.host.arch?.() && !this.mayBrush(at)) return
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
    this.stroke = { x: Infinity, z: Infinity, level: (this.host.drawnHeightAt ?? this.host.heightAt)(hit.x, hit.z) }
    this.scatterSeed = strokeSeed()
    this.paint(hit)
  }

  /** Whether the brush in hand may start or continue here. The card says why. */
  private mayBrush(at: Hit): boolean {
    this.rule = this.brushRule(at.x, at.z)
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
    if ((stroke.x !== Infinity && wrapDistance(hit.x, hit.z, stroke.x, stroke.z, this.size) < this.brushWidth * 0.45) || this.rests) { this.grow(); return }
    this.keepHeld()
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
    if (this.put('s', [...this.now.s, { t, x: hit.x, z: hit.z, r: this.brushWidth, a, ...this.shapeNow() }])) this.reshapeSoon()
    stroke.set = stroke.grown = performance.now()
    if (this.aimed) this.aimed.laid = true
    // A pond is poured once per press, not smeared along a drag.
    if (t === SCULPT.pond) this.stroke = null
    this.renderState()
  }

  /** A brush held still goes on raising or carving, a little every frame. Only this screen shows it until it is let go. */
  private grow(): void {
    const stroke = this.stroke!, t = this.sculptKind, now = performance.now()
    if ((t !== SCULPT.raise && t !== SCULPT.carve) || stroke.set === undefined || this.now.s.length >= MAX_STAMPS) return
    const since = Math.min(100, now - stroke.grown!) / 1000
    stroke.grown = now
    if (now - stroke.set < HOLD_AFTER || !(brushGrowth.value > 0)) return
    const a = Math.min(HOLD_MOST, (stroke.held?.a ?? 0) + this.brushStrength * brushGrowth.value * since)
    stroke.held = { t, x: stroke.x, z: stroke.z, r: this.brushWidth, a, ...this.shapeNow() }
    this.reshapeSoon()
  }

  /** The brush is out of this world: what was still growing under it is not laid in the next. */
  private dropStroke(): void {
    if (this.stroke?.held) this.host.drawStrokes?.(null)
    this.stroke = null
    this.aimed = null
  }

  /** What grew under a held brush becomes a stroke like any other. */
  private keepHeld(): void {
    const held = this.stroke?.held
    if (!held) return
    this.stroke!.held = null
    if (held.a >= 0.05 && this.canEdit) this.put('s', [...this.now.s, { ...held, a: Math.round(held.a * 100) / 100 }])
    this.reshapeSoon()
  }

  /** The brush in hand shapes the ground itself. */
  private get sculpts(): boolean { return !this.brush.path && !('scatter' in this.brush) }
  /** The sculpt kind of the brush in hand, or -1 for a scatter brush. */
  private get sculptKind(): SculptKind | -1 { return 'kind' in this.brush ? this.brush.kind : -1 }

  /** The brush in hand has a shape: it raises, carves, levels or smooths. */
  private get shaped(): boolean { return this.tool === 'land' && this.sculpts && this.sculptKind !== SCULPT.pond }
  /** What is being laid is laid once for each press: it grows where it is, wherever the hand goes. */
  private get rests(): boolean { return this.stroke?.set !== undefined && this.shaped && !!stencilOf(this.brushShape).once }
  /** That shape shows which way it is turned. */
  private get turns(): boolean { return this.shaped && !stencilOf(this.brushShape).round }
  private shapeNow(): Pick<SculptStamp, 'f' | 'd'> { return this.shaped ? shapeOf(this.brushShape, this.yaw * 180 / Math.PI) : {} }

  /** Give the brush a shape. With no brush in hand that has one, hills are raised with it. */
  private chooseShape(shape: number): void {
    this.brushShape = shape
    if (!this.shaped) { this.brush = BRUSHES[0]; this.paths.close(); this.pickUp('land') }
    this.renderState()
  }

  /** Take a brush in hand, or put it down when it is already there. */
  private chooseBrush(brush: Brush | ScatterBrush): void {
    if (this.tool === 'land' && this.brush === brush) { this.putDown(); return }
    this.brush = brush
    this.paths.close()
    this.pickUp('land')
  }

  /** Take a piece in hand, or put it down when it is already there. */
  private choose(kind: PieceKind): void {
    if (this.tool === 'place' && this.kind === kind) { this.putDown(); return }
    this.kind = kind
    this.pickUp('place')
  }

  private chooseLinked(): void {
    if (this.tool === 'linked') this.putDown()
    else this.pickUp('linked')
  }

  private toggleErase(): void {
    if (this.tool === 'erase') this.putDown()
    else this.pickUp('erase')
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

  /** A press or a wheel on the world that building takes: something is in hand, or the build camera is on. */
  private onCanvas(e: Event): boolean { return this.isActive && e.target === this.host.canvas }

  private onKey(e: KeyboardEvent): void {
    if (!this.isActive || isEditableTarget(e.target) || e.altKey) return
    const command = e.ctrlKey || e.metaKey
    let used = true
    if (command && e.code === 'KeyZ') { if (e.shiftKey) this.redo(); else this.undo() }
    // With nothing in hand every other key is the game's.
    else if (command || this.tool === 'none') used = false
    else if (e.code === 'Escape') this.cancelPlacement()
    // While the build is not theirs to change the tools rest: their keys do nothing, and stay out of the game's.
    else if (!this.canEdit) used = BUILD_KEYS.has(e.code) && !(e.code === 'Enter' && e.target instanceof HTMLElement && this.body.contains(e.target))
    else if (e.code === 'KeyR' && !this.flying) this.turnBy(e.shiftKey ? -1 : 1)
    else if (e.code === 'BracketRight') this.sizeBy(1)
    else if (e.code === 'BracketLeft') this.sizeBy(-1)
    else if (e.code === 'Period') this.liftBy(1)
    else if (e.code === 'Comma') this.liftBy(-1)
    else if (e.code === 'KeyX') this.toggleErase()
    else if (e.code === 'KeyG') { this.grid = !this.grid; this.renderState() }
    else if (e.code === 'Enter') {
      // A button of the card focused by keyboard is pressed by Enter, as any button is.
      if (e.target instanceof HTMLElement && this.body.contains(e.target) && e.target.closest('button, summary')) return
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
    // With nothing in hand the build camera is looked round with either button.
    if (e.button === 0 && this.tool === 'none') { this.looking = true; return }
    if (e.button === 0 && !this.canEdit) return
    if (e.button === 0 && this.tool === 'land') { const ground = this.aim(); if (ground) this.beginStroke(ground) }
    else if (e.button === 0) this.act()
    else if (e.button === 2 || e.button === 1) this.looking = true
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.isActive || e.pointerType === 'touch') return
    if (this.looking) {
      window.dispatchEvent(new CustomEvent('mira:look', { detail: { dx: e.movementX, dy: e.movementY } }))
      e.stopImmediatePropagation()
      return
    }
    if (e.target === this.host.canvas) this.pointer = { x: e.clientX, y: e.clientY }
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.isActive) return
    if (e.pointerType === 'touch') {
      const tap = this.tap
      this.tap = null
      if (tap && tap.id === e.pointerId && performance.now() - tap.t < 320 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 12) {
        this.pointer = { x: e.clientX, y: e.clientY }
      }
      return
    }
    this.keepHeld()
    if (this.stroke && this.brush.path) this.dropEmptyStep()
    this.stroke = null
    if (this.looking) { this.looking = false; e.stopImmediatePropagation() }
  }

  private onWheel(e: WheelEvent): void {
    // A pinch, and any wheel with nothing to turn or size, is the camera's (ChaseCamera.zoom).
    if (!this.onCanvas(e) || this.tool === 'erase' || this.tool === 'none' || e.ctrlKey) return
    e.preventDefault()
    e.stopImmediatePropagation()
    // With Shift held some systems turn the wheel sideways.
    const step = (e.deltaY || e.deltaX) > 0 ? 1 : -1
    if (this.tool === 'land') { if (e.shiftKey && this.turns) this.turnBy(step); else this.sizeBy(-step) }
    else if (e.shiftKey) this.sizeBy(-step); else this.turnBy(step)
  }

  // -------------------------------------------------------------------------------------------
  // The card

  /** `tip` names the button and, where it has one, its key. */
  private button(label: string, tip: string, run: () => void, path?: string): HTMLButtonElement {
    const b = el('button', 'mb-tool')
    b.type = 'button'
    if (path) { b.innerHTML = icon(path); b.setAttribute('aria-label', label) } else b.textContent = label
    b.dataset.tip = tip
    // Clicked with a mouse or a finger it lets the focus go, or the next Space or Enter would press it again.
    b.addEventListener('click', e => { run(); if (e.detail) b.blur() })
    return b
  }

  /** A camera button that goes on for as long as it is held. */
  private holding(label: string, path: string, turn: number, zoom: number): HTMLButtonElement {
    const b = this.button(label, label, () => {}, path)
    const { signal } = this.abort
    b.addEventListener('pointerdown', e => { b.setPointerCapture(e.pointerId); this.host.moveCamera(turn, zoom) }, { signal })
    b.addEventListener('keydown', e => { if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); this.host.moveCamera(turn, zoom) } }, { signal })
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture', 'keyup', 'blur'] as const) b.addEventListener(end, () => this.host.moveCamera(0, 0), { signal })
    return b
  }

  /** Something to build with. Pressing it takes it in hand, and pressing it again puts it down. */
  private pickOf(item: Offer | PieceKind | Brush | ScatterBrush, run: () => void): HTMLButtonElement {
    const b = el('button', 'mb-pick')
    b.type = 'button'
    b.innerHTML = icon(item.icon)
    b.append(el('span', '', item.name))
    // Read when shown: the seabed dome's line names the vehicles that can visit it, known only later.
    const counts = !('group' in item) ? '' : item.form === 'span' ? ` Counts as one piece for every ${BUILD_SPAN_PER_PIECE} m.` : pieceWeight({ k: item.id }) > 1 ? ` Counts as ${pieceWeight({ k: item.id })} pieces.` : ''
    const about = { name: item.name, get blurb() { return item.blurb + counts } }
    b.setAttribute('aria-description', about.blurb)
    b.setAttribute('aria-pressed', 'false')
    b.dataset.search = `${item.name} ${item.blurb} build`
    b.addEventListener('click', e => { run(); if (e.detail) b.blur() })
    const describe = (on: boolean) => { if (on) this.described = about; else if (this.described === about) this.described = null }
    b.addEventListener('pointerenter', e => describe(e.pointerType === 'mouse'))
    b.addEventListener('focus', () => describe(true))
    for (const end of ['pointerleave', 'click', 'blur'] as const) b.addEventListener(end, () => describe(false))
    this.picks.set(item, b)
    return b
  }

  private shelf(name: Shelf, items: readonly HTMLButtonElement[], open = false): void {
    const fold = foldOf(name, el('div', 'mb-grid'), open)
    fold.count.textContent = String(items.length)
    fold.grid.dataset.search = `${name} build`
    fold.grid.append(...items)
    this.shelves.set(name, fold)
  }

  private buildDom(): void {
    const { signal } = this.abort
    const t = this.toolButtons
    const tile = (name: string, path: string, run: () => void) => {
      const b = this.button(name, name, run, path)
      b.classList.add('mb-tile')
      b.append(el('strong', '', name), el('span', 'mb-status'))
      return b
    }
    t.mode = tile('Build Mode', 'M14 9L4 19l2 2L16 11M9 5l3-2 5 1 5 6-4 4-6-7z', () => this.enable(!this.enabled))
    t.cam = tile('Build Cam', 'M2 7h5l2-3h6l2 3h5v13H2zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0', () => {
      if (!this.isActive) return
      params.set(cameraComesOn.def.id, !this.flying)
      this.fly(!this.flying)
    })
    const tiles = el('div', 'mb-tiles')
    tiles.append(t.mode, t.cam)
    const view = el('div', 'mb-view')
    t.iso = this.button('ISO', 'Look at the site from an angle', () => this.host.aimCamera('iso'), 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10')
    t.iso.append(el('span', '', 'ISO'))
    t.top = this.button('Top-Down', 'Look straight down on the site', () => this.host.aimCamera('above'), 'M3 3h18v18H3zM3 13h8V3M15 21v-7h6M7 3v5')
    t.top.append(el('span', '', 'Top'), el('span', 'mb-long', '-Down'))
    view.append(t.iso, t.top)
    const controls = el('div', 'mb-controls')
    this.cameraRow.setAttribute('role', 'group')
    this.cameraRow.setAttribute('aria-label', 'Build camera')
    controls.append(
      this.holding('Turn the view left (Q)', 'M5 12a7 7 0 1 0 2.2-5.1M7.2 2.8v4.1h4.1', -1, 0),
      this.holding('Turn the view right (E)', 'M19 12a7 7 0 1 1-2.2-5.1M16.8 2.8v4.1h-4.1', 1, 0),
      this.holding('Closer', 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.3 15.3L20 20M10.5 7.8v5.4M7.8 10.5h5.4', 0, -1),
      this.holding('Farther', 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.3 15.3L20 20M7.8 10.5h5.4', 0, 1),
      this.button('Recenter on vehicle', 'Recenter on vehicle', () => this.host.aimCamera('vehicle'), 'M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5'),
    )
    controls.children[0].append(el('kbd', '', 'Q'))
    controls.children[1].append(el('kbd', '', 'E'))
    this.cameraRow.append(controls, view)
    const camera = el('div', 'mb-camera')
    camera.dataset.scrollHeaderRule = ''
    camera.append(tiles, this.cameraRow, this.editTools)

    this.finishRow.setAttribute('role', 'group')
    this.finishRow.setAttribute('aria-label', 'Finish')
    this.finishRow.append(el('span', '', 'Finish'))
    for (const finish of FINISHES) {
      const b = el('button', 'mb-finish')
      b.type = 'button'
      b.dataset.tip = finish.name
      b.setAttribute('aria-label', `Finish: ${finish.name}`)
      b.style.setProperty('--swatch', finish.swatch)
      b.dataset.finish = finish.id ?? ''
      b.addEventListener('click', e => { this.finish = finish.id; this.shownShape = ''; this.renderState(); if (e.detail) b.blur() })
      this.finishRow.append(b)
    }

    if (this.linked) {
      const count = piecesCount(this.linked.pieces)
      this.linkedPick = this.pickOf({ name: 'Shared base', icon: 'M9.5 14.5l5-5M8 11l-2.5 2.5a3.9 3.9 0 0 0 5.5 5.5L13.5 16.5M16 13l2.5-2.5a3.9 3.9 0 0 0-5.5-5.5L10.5 7.5',
        blurb: `Somebody's whole base, to set down where you like. Counts as ${count} ${count === 1 ? 'piece' : 'pieces'}.` }, () => this.chooseLinked())
      this.shelf(LINKED, [this.linkedPick], true)
    }
    for (const group of PIECE_GROUPS) this.shelf(group, PIECE_KINDS.filter(k => k.group === group).map(k => this.pickOf(k, () => this.choose(k))), group === PIECE_GROUPS[0])
    if (this.host.reshape) {
      this.shelf(LAND, BRUSHES.map(b => this.pickOf(b, () => this.chooseBrush(b))))
      this.shelves.get(LAND)!.element.append(this.shapes.element)
      this.shelf(PLANTS, [])
    }

    // Only for whoever started the world, and only where others can come (renderState). Off until they say so.
    this.everyone = createSwitch('Everyone can build', { className: 'mb-everyone', signal, onChange: on => { params.set(buildEveryone.def.id, on); this.renderState() } })
    this.everyone.element.title = 'Let everyone in this world build in it. What they build stays when you turn this off, and you can remove any of it.'
    t.clear = el('button', 'panel-action')
    t.clear.type = 'button'
    t.clear.addEventListener('click', () => this.clearTwice(null))

    const scroll = el('div', 'mb-scroll')
    scroll.dataset.cardScroll = ''
    t.share = el('button', 'panel-action mb-share', 'Copy a link to this base')
    t.share.type = 'button'
    t.share.dataset.search = 'share base link copy build'
    t.share.addEventListener('click', e => { void this.copyLink(); if (e.detail) t.share.blur() })
    scroll.append(this.finishRow, ...[...this.shelves.values()].map(fold => fold.element), t.share, this.clearing.element, this.everyone.element)

    t.undo = this.button('Undo', 'Undo (Ctrl Z)', () => this.undo(), 'M8 6L3 10l5 4M3 10h11a6 6 0 0 1 0 12h-2')
    t.redo = this.button('Redo', 'Redo (Ctrl Shift Z)', () => this.redo(), 'M16 6l5 4-5 4M21 10H10a6 6 0 0 0 0 12h2')
    t.erase = this.button('Remove', 'Remove pieces (X)', () => this.toggleErase(), 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6')
    // The piece is in the drawing: Undo and Redo stand close by with curved arrows of their own.
    t.left = this.button('Turn left', 'Turn left (Shift R)', () => this.turnBy(-1), 'M8 12h8v8H8zM19.5 10.5A8 8 0 0 0 5 8M4.5 3.5V8H9')
    t.right = this.button('Turn right', 'Turn right (R)', () => this.turnBy(1), 'M8 12h8v8H8zM4.5 10.5A8 8 0 0 1 19 8M19.5 3.5V8H15')
    t.grid = this.button('Snap', 'Snap to a grid (G)', () => { this.grid = !this.grid; this.renderState() }, 'M4 9h16M4 15h16M9 4v16M15 4v16')
    t.shuffle = this.button('Shuffle', 'Another version of this base', () => { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; this.shownShape = '' }, 'M4 7h3l10 10h3M4 17h3l3-3M14 10l3-3h3M18 4l3 3-3 3M18 14l3 3-3 3')
    t.smaller = this.button('Smaller', 'Smaller ( [ )', () => this.sizeBy(-1), 'M5 12h14')
    t.size = this.button('100%', 'Back to its own size', () => { if (this.tool !== 'land') this.scale = 1; this.renderState() })
    t.bigger = this.button('Bigger', 'Bigger ( ] )', () => this.sizeBy(1), 'M5 12h14M12 5v14')
    t.lower = this.button('Lower', 'Lower ( , )', () => this.liftBy(-1), 'M12 4v14M6 13l6 6 6-6')
    t.lift = this.button('0 m', 'Back to the ground', () => { if (this.tool !== 'land') this.lift = 0; this.renderState() })
    t.raise = this.button('Raise', 'Raise ( . )', () => this.liftBy(1), 'M12 20V6M6 11l6-6 6 6')
    const tools = el('div', 'mb-tools')
    for (const [b, label] of [[t.undo, 'Undo'], [t.redo, 'Redo'], [t.erase, 'Delete'], [t.grid, 'Snap']] as const) b.append(el('span', '', label))
    const rotate = el('div', 'mb-rotate')
    rotate.append(t.left, t.right, el('span', '', 'Rotate'))
    tools.append(t.undo, t.redo, t.erase, rotate, t.grid)
    this.finishRow.append(t.shuffle)
    const stepper = (less: HTMLElement, name: HTMLElement, value: HTMLElement, more: HTMLElement) => {
      const box = el('div', 'mb-stepper'), middle = el('div')
      middle.append(name, value)
      box.append(less, middle, more)
      return box
    }
    this.primary.type = 'button'
    this.primary.addEventListener('click', e => { this.act(); if (e.detail) this.primary.blur() })
    const measures = el('div', 'mb-measures')
    measures.append(stepper(t.smaller, this.sizeName, t.size, t.bigger), stepper(t.lower, this.liftName, t.lift, t.raise), this.primary)
    const say = el('p', 'mb-say')
    say.append(this.inHand, this.hint)
    this.fold.type = 'button'
    this.fold.innerHTML = ACCORDION_ARROW
    this.fold.addEventListener('click', e => { this.foldList(!this.body.classList.contains('is-folded')); if (e.detail) this.fold.blur() })
    this.foldList(false)
    measures.append(this.fold)
    this.editTools.append(tools, measures)
    this.body.append(camera, scroll)

    this.help.setAttribute('aria-label', 'Build Mode help')
    this.cancelHint.append(el('kbd', '', 'Esc'), el('span', '', 'Cancel placement'))
    this.help.append(el('strong', 'mb-heading', 'Build Mode'), this.shortcuts, say, this.cancelHint)
    const hud = this.host.hud ?? document.body
    hud.append(this.help)
    // A switch clicked with a mouse lets the focus go too, or the keys that drive would be typed at it (Input.ts isEditableTarget).
    this.body.addEventListener('change', e => { const box = e.target as HTMLElement; if (!box.matches(':focus-visible')) box.blur() }, { signal })
    this.resting = [scroll, this.editTools]

    this.courseChip.hidden = true
    this.courseChip.setAttribute('role', 'status')
    document.body.append(this.courseChip)
    this.renderSeabed()
    this.renderPlants()
    this.renderState()
  }

  /** An upright phone only (build-mode.css): the list put away, so more of the ground shows while one piece or brush is in hand. */
  private readonly fold = el('button', 'mb-tool mb-fold')
  private foldList(away: boolean): void {
    this.body.classList.toggle('is-folded', away)
    this.fold.setAttribute('aria-expanded', String(!away))
    this.fold.setAttribute('aria-label', away ? 'Show the list' : 'Hide the list')
    this.fold.dataset.tip = away ? 'Show the list' : 'Hide the list'
  }

  /** The seabed dome is there to pick while its setting is on, where the sea's depth is known. */
  private renderSeabed(): void {
    const offered = seabedDome.value && !!this.host.liquidLevelAt
    for (const [item, pick] of this.picks) {
      if (!('seabed' in item) || !item.seabed || pick.hidden === !offered) continue
      pick.hidden = !offered
      const fold = this.shelves.get(item.group)!
      fold.count.textContent = String([...fold.grid.children].filter(e => !(e as HTMLElement).hidden).length)
    }
  }

  /** The planting brushes this world has plants for. */
  private renderPlants(): void {
    const fold = this.shelves.get(PLANTS)
    if (!fold) return
    const kinds = this.host.scatterKinds?.() ?? []
    if (fold.element.dataset.kinds === kinds.join()) return
    fold.element.dataset.kinds = kinds.join()
    const brushes = scatterBrushesFor(kinds)
    if (this.tool === 'land' && 'scatter' in this.brush) this.putDown()
    for (const item of this.picks.keys()) if ('scatter' in item) this.picks.delete(item)
    fold.grid.replaceChildren(...brushes.map(b => this.pickOf(b, () => this.chooseBrush(b))))
    fold.count.textContent = String(brushes.length)
    fold.element.hidden = !brushes.length
  }

  /** What rests while the build is not theirs to change for a moment (the room's copy has yet to come, or its builder is away). */
  private resting: HTMLElement[] = []
  private viewOnly = false
  private setViewOnly(on: boolean): void {
    if (on === this.viewOnly) return
    this.viewOnly = on
    this.body.classList.toggle('is-view-only', on)
    for (const part of this.resting) part.inert = on
  }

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

  private shownClearing = ''
  /** One button for each person whose work this player may clear, their own first. */
  private renderClearing(): void {
    const clearable = this.clearable(), own = this.toolButtons.clear
    const label = (who: string | null, count: number) => this.armed?.who === who ? 'Press again to clear' : `${who ?? 'What I built'} (${count})`
    this.clearing.count.textContent = String([...clearable.values()].reduce((sum, n) => sum + n, 0))
    own.disabled = !clearable.has(null)
    own.textContent = label(null, clearable.get(null) ?? 0)
    own.classList.toggle('is-warning', !!this.armed && this.armed.who === null)
    const others = [...clearable].filter((entry): entry is [string, number] => entry[0] !== null)
    const now = others.map(([who, count]) => label(who, count)).join('|')
    if (now === this.shownClearing && this.clearing.grid.children.length) return
    this.shownClearing = now
    this.clearing.grid.replaceChildren(own, ...others.map(([who, count]) => {
      const b = el('button', 'panel-action', label(who, count))
      b.type = 'button'
      b.classList.toggle('is-warning', this.armed?.who === who)
      b.addEventListener('click', () => this.clearTwice(who))
      return b
    }))
  }

  private renderView(): void {
    this.topDown = this.flying && !!this.host.lookingDown?.()
    for (const b of [this.toolButtons.iso, this.toolButtons.top]) {
      const selected = (b === this.toolButtons.top) === this.topDown
      b.classList.toggle('is-on', selected)
      b.setAttribute('aria-pressed', String(selected))
    }
  }

  private renderHelp(): void {
    this.help.hidden = !this.isActive
    if (!this.isActive) return
    const touch = this.host.touch()
    const row = (keys: string, action: string) => {
      const line = el('div'), caps = el('span')
      for (const key of keys.split(' ')) caps.append(el('kbd', '', key))
      line.append(caps, el('span', '', action))
      return line
    }
    const lines = touch ? [row('Drag', 'Look around')] : [
      ...(this.flying ? [row('W A S D', 'Pan'), row('Q E', 'Rotate view'), row('R F', 'Tilt view')] : [row('Right-drag', 'Look around')]),
      row('Ctrl Scroll', 'Zoom'),
      ...(this.tool === 'linked' || (this.tool === 'place' && this.kind.form !== 'span') ? [row('Scroll', 'Rotate piece')] : []),
      ...(this.turns ? [row('Shift Scroll', 'Turn brush')] : []),
      row('Ctrl Z', 'Undo'), row('Ctrl Shift Z', 'Redo'),
    ]
    this.shortcuts.replaceChildren(...lines)
  }

  private renderState(): void {
    const t = this.toolButtons
    if (!t.raise) return
    const page = document.documentElement.classList
    page.toggle('mira-building', this.isActive)
    page.toggle('mira-build-in-hand', this.opened && this.tool !== 'none')
    this.setViewOnly(!this.canEdit || !this.isActive)
    this.renderHelp()
    this.renderView()
    t.cam.disabled = !this.isActive
    const held = this.tool === 'land' ? 'brush' : 'piece'
    t.left.dataset.tip = this.flying ? `Turn ${held} left` : `Turn ${held} left (Shift R)`
    t.right.dataset.tip = this.flying ? `Turn ${held} right` : `Turn ${held} right (R)`
    this.cameraRow.inert = !this.flying
    this.cameraRow.classList.toggle('is-off', !this.flying)
    this.everyone.element.hidden = !this.live || !this.host.room!.isBuilder
    this.everyone.set(buildEveryone.value)
    const placing = this.tool === 'place'
    const shaping = this.tool === 'land'
    const sized = (shaping && !this.brush.path) || (placing && !this.kind.fixedSize && !this.kind.form)
    const lifted = shaping ? this.sculptKind === SCULPT.raise || this.sculptKind === SCULPT.carve : placing && this.kind.form !== 'span'
    const on = (b: HTMLElement, is: boolean) => { b.classList.toggle('is-on', is); b.setAttribute('aria-pressed', String(is)) }
    on(t.mode, this.isActive)
    on(t.cam, this.flying)
    on(t.erase, this.tool === 'erase')
    on(t.grid, this.grid)
    this.sizeName.textContent = shaping ? 'Width' : 'Size'
    t.size.textContent = shaping ? `${this.brushWidth} m` : `${Math.round(this.scale * 100)}%`
    this.liftName.textContent = shaping ? 'Strength' : 'Height'
    t.lift.textContent = shaping ? `${this.brushStrength} m` : `${this.lift > 0 ? '+' : ''}${this.lift} m`
    for (const b of [t.smaller, t.size, t.bigger]) b.disabled = !sized
    for (const b of [t.lower, t.lift, t.raise]) b.disabled = !lifted
    for (const b of [t.left, t.right]) b.disabled = this.tool !== 'linked' && !this.turns && (!placing || this.kind.form === 'span')
    this.shapes.show(this.shaped ? this.brushShape : null)
    t.share.hidden = !buildShareLinks.value
    t.share.disabled = !this.now.p.length
    t.shuffle.disabled = !placing || this.kind.form !== 'base'
    t.undo.disabled = !this.history.length || !this.canEdit
    t.redo.disabled = !this.undone.length || !this.canEdit
    for (const b of this.finishRow.children) if ((b as HTMLElement).dataset.finish !== undefined) on(b as HTMLElement, ((b as HTMLElement).dataset.finish || undefined) === this.finish)
    for (const [item, b] of this.picks) on(b, item === (placing ? this.kind : shaping ? this.brush : null))
    if (this.linkedPick) on(this.linkedPick, this.tool === 'linked')
    this.renderClearing()
    // A guest's count is their own: how much of the world is still theirs to fill.
    const { used, most } = this.guest && this.canEdit ? this.host.room!.allowance('piece') : { used: piecesCount(this.now.p), most: MAX_PIECES }
    // The closed row is how a player finds build mode (there is no key for it), so an empty one says what it is for.
    this.summary = used || !this.canEdit ? `${used} of ${most}` : this.now.p.length ? 'Add to the base' : 'Start a base'
  }

  /** What a piece in hand that fits here still waits for, or null. */
  private get waits(): string | null {
    return this.awaitingGuest ? 'Someone is just arriving. One moment.'
      : this.parkedUnder ? 'A vehicle is in the way. Build beside it, or wait until it is clear.' : null
  }

  private lastHint = ''
  private renderHint(hit: Hit | null): void {
    const touch = this.host.touch()
    let text: string
    let action = 'Place'
    let can = false
    let name = this.tool === 'none' ? 'Nothing in hand' : this.tool === 'erase' ? 'Remove' : this.tool === 'linked' ? 'Shared base' : this.tool === 'land' ? this.brush.name : this.kind.name
    if (!this.canEdit) {
      text = this.host.room!.heldWorld !== this.key ? 'Nothing can be built here until the player who started this world is back.' : 'Fetching what is built in this world.'
    } else if (this.tool === 'none') {
      text = 'Choose a piece to build with, or a brush to shape the land.'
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
        : moved ? `No room for a pond there. ${touch ? 'Press Shape' : 'Click'} to pour it at the ring instead.`
        : this.sculptKind === SCULPT.pond ? `${touch ? 'Tap open ground, then press Shape.' : 'Click open ground.'} The pond digs its own basin.`
        : hit && this.host.groundHeld?.(hit.x, hit.z) ? 'Something stands here, so this ground keeps its shape. Move the brush clear of it.'
        : touch ? 'Tap the ground, then press Shape.' : 'Click, drag or hold on the ground. The wheel changes the brush width.'
    } else if (this.tool === 'linked') {
      can = !!hit
      text = touch ? 'Tap where its middle goes, then press Place.' : 'Click where its middle goes. The wheel turns it.'
    } else if (this.tool === 'erase') {
      action = 'Remove'
      can = !!this.target
      const maker = this.target && this.makers.get(this.target)
      text = this.target ? `${touch ? 'Press Remove' : 'Click'} to remove the ${pieceKind(this.target.k)?.name.toLowerCase()}${maker ? ` ${maker} built` : ''}.` : `${touch ? 'Tap' : 'Point at'} a piece to remove it.`
    } else if (this.roomRule()) {
      text = this.roomRule()!
    } else if (this.kind.form === 'span' && !this.spanStart) {
      action = 'Set start'
      can = !!hit
      text = `${touch ? 'Tap' : 'Click'} where the ramp starts: the ground, a deck or a roof.`
    } else if (this.kind.form === 'span') {
      action = 'Set end'
      can = !!this.candidate
      text = this.candidate ? `${touch ? 'Press Set end' : 'Click'} to place the second end.`
        : this.spanWhy ?? this.waits ?? 'Point at where it ends.'
    } else {
      can = !!this.candidate
      text = this.candidate
        ? this.above ? this.above === 'waves' ? 'Waves reach higher here. Lower it, or it stands above the floor beside it.'
          : 'The ground is higher here. Level it, or this stands above the floor beside it.'
          : touch ? 'Press Place to build it here.' : 'Click to build. Wheel turns it. Right drag looks around.'
        : this.waits ? this.waits
          : this.kind.seabed ? `${touch ? 'Tap' : 'Point at'} open sea at least ${Math.ceil(seabedDepthNeeded(waterWaveHeight.value))} m deep, clear of caves and arches.`
          : touch ? 'Tap the ground, a deck or a roof.' : 'Point at the ground, a deck or a roof.'
    }
    // Nothing is drawn where a piece is left out for the arch, so this says why. The remove tool still takes
    // it away, and says whose it is when it is not this player's. A piece in hand has its own answer for the
    // spot (propose): much of a whole base's circle is outside the way, and can be built on.
    const tells = this.tool === 'erase' || (this.tool === 'land' && !this.rule)
    const under = tells && this.mayStand.length < this.now.p.length ? this.pieceUnder(hit) : null
    const hidden = under && !this.mayStand.includes(under)
    if (hidden && this.tool === 'land') text = ARCH_WAY_OPEN
    if (this.canEdit && this.described) { name = this.described.name; text = this.described.blurb }
    if (hidden && this.tool === 'erase' && !this.described) {
      if (!this.target) name = pieceKind(under.k)?.name ?? name
      text += ' ' + ARCH_WAY_OPEN
    } else if (this.notice) text = this.notice.text
    const halfway = this.tool === 'place' && !!this.spanStart
    if (halfway && !this.described) name += ' · 2 of 2'
    const state = `${name}|${text}|${action}|${can}|${halfway}|${touch}`
    if (state === this.lastHint) return
    this.lastHint = state
    this.cancelHint.hidden = touch || !halfway
    this.inHand.textContent = name
    this.hint.textContent = text
    this.primary.textContent = action
    this.primary.disabled = !can
  }
}
