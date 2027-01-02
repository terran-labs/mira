/**
 * World arch (#993): the far view. Through the opening you see the other world as it is.
 *
 * The opening is a door in a wall onto another place, and it reads as one: no film, no swirl. A small
 * separate scene holds a coarse true copy of the destination (`farWorld.ts`): its ground, what
 * stands on it (`farStanding.ts`), its sea, its sky with its own sun, and its own haze. It is seen from the far arch, looking out
 * along its normal, and the picture is shown in a mesh that fills the near arch's opening.
 *
 * Three ways to make the picture, by the `arch.farView` setting:
 *  - painted: the far scene is drawn once from a driver's place before the far arch, as three layers
 *    by distance that keep how far off each pixel is (farLayers.ts). Along each sight line through
 *    the opening the shader finds the land that line meets, so hills stand where and as large as
 *    they would through a real door. Painted in twelve pieces, one a frame. For another destination
 *    or side the sky shows alone until the last is laid, and the land then clears out of its haze.
 *    When only the light has changed the new one is painted out of sight and the two are faded.
 *  - low rate: a small picture drawn about ten times a second by a camera at the driver's own
 *    place carried through the arch, with the opening as its window, so near ground slides against
 *    far ground as it would through a real door.
 *  - live: the same up to twice as wide, every frame.
 *    Of both, no more pixels are drawn than the opening covers on screen (`farPictureFit`).
 *
 * The pictures hold the land only. The sky is in none of them: the opening's shader reads it by
 * direction wherever no land covers it, as sharp as the screen in every form, its sun, its stars and
 * its planets (farPlanets.ts) at their hour.
 *
 * The light follows the far world's own hour. Each time its sun has moved two degrees, or ten for a
 * painted picture in full night (WorldArch `followSun`), its sky, light and haze are worked out anew
 * and slide over from the last ones together (`farHour.ts`). None of it begins while a crossing is
 * close or under way (`crossingIn`).
 *
 * The far world is entered by the back of its arch (`archExitPose`), so that is the way the view
 * looks. Both worlds are drawn round, and the near arch stands lower on screen than its flat
 * place: the sight line is always the screen's own, and the far eye's height is set so the far
 * sill falls on the near one (farSight.ts).
 *
 * Over the picture lies the opening's own surface, a still pool stood on edge (farPool.ts): slow swells bend
 * the next world, most near the ring, and carry broad bands of this world's sky, with the sun on a crest that faces it. It is gone before a crossing.
 *
 * Before the far ground is ready the opening shows the destination's own sky over its own
 * horizon haze, still and dim (available at once: the sky needs no terrain), and the ground
 * clears out of that haze when it arrives. A change of destination dims to the frame's light,
 * swaps and returns. The opening is never blank.
 *
 * Cost out of range or out of view: no generation, no render pass, no draw. A new destination's sky,
 * light and haze are worked out there, a step a frame for about fifteen frames, and the shade its
 * hills cast in five more once its ground is there (farShade.ts), to be whole before
 * the opening is looked at; the first of them all under the cover (`warm`).
 * Invariants: no binary assets, no material or pipeline built in view (`warm` and
 * `precompileMeshes` are for the covered preparation), one draw for the opening (two while it is
 * held over the whole screen), five in the
 * far scene (sea, ground, near ground, threshold, and all that stands on the ground).
 */
import * as THREE from 'three/webgpu'
import {
  Discard, Fn, If, abs, acos, asin, atan, attribute, cameraPosition, cameraProjectionMatrix, cameraProjectionMatrixInverse, cameraWorldMatrix, clamp, color, cos, cross, dFdx, dFdy, dot, exp, exp2,
  float, floor, fract, fwidth, getViewPosition, interleavedGradientNoise, ivec2, length, max, min, mix, modelViewProjection, modelWorldMatrix, mrt, mx_noise_float, normalize, output, positionGeometry, pow, property, reflect, screenCoordinate, screenUV, select, sign, sin,
  smoothstep, sqrt, step, texture, texture3D, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { qualityBudget, qualityLevel, qualityProfile, resolvedQualityProfile } from '../../core/quality'
import { fastFractalNoise3, fastNoise3 } from '../../core/shaderF16'
import { glowShare, opens, showsSky } from '../../fx/post/glowMark'
import { shadowToeNow } from '../../fx/post/looks'
import { rigidCurve } from '../../../shared/previewParams'
import { orthonormalPortalFrame } from '../../gear/portal/portalMath'
import { applyCurve, copyCurveState, curveOffsetAt, rigidCurveMatrix } from '../curve'
import { LOOK_GLACIAL } from '../terrain/glacialFields'
import { GLACIAL_SNOW_ROUGHNESS } from '../terrain/glacialMaterial'
import { GRANITE_FACE, ROCK_NOISE } from '../terrain/rockCover'
import { MATTE_SPECULAR_FROM, MATTE_SPECULAR_TO } from '../terrain/vegBlend'
import { BED_CAST, BED_HARD, BED_UNEVEN, BED_WAVE, GEOLOGY_FADE, GEOLOGY_REACH, NOSE_HEIGHT, geologyStyle, geologyTier } from '../terrain/cliffGeology'
import {
  BUTTRESS_HEIGHT, CRAG_FREQUENCY, CRAG_HEIGHT, MACRO_FADE, MACRO_FROM, MACRO_FULL, MACRO_GAIN, MACRO_TO, SPECULAR_AA_CAP, SPECULAR_AA_GAIN,
  STRATA_BIG, STRATA_FREQUENCY, STRATA_HEIGHT, STRATA_MID, STRATA_RATE,
} from '../terrain/macroRelief'
import { FIRE_ASH, fireFlowRelief, fireGround } from '../terrain/fireGround'
import { FIRE_SUN, fireEdgeSpark, fireSkyFloor } from '../terrain/fireReflection'
import { fireShells, phoneFireShells } from '../terrain/fireShell'
import { FIRE_COSMIC_VAULT } from '../weather/volcanicSky'
import { FIRE_REFLECTION } from '../terrain/fireSkyReturn'
import { PACK_ROLE_COVER, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_WALL, fireGroundLook } from '../terrain/pbrTerrainPackRegistry'
import { LOOK_KALRAITH } from '../terrain/regionalGeology'
import { galacticSkyNode } from '../sky/galacticSky'
import { SUN_DISC_COS, SUN_DISC_EDGE, marsSunsetDisc } from '../sky/marsSky'
import { milkyWayLook } from '../sky/milkyWayParams'
import { monumentColours } from '../terrain/monumentShapes'
import { paletteFor } from '../terrain/palettes'
import { LOOK_ALPINE } from '../terrain/settings'
import { calmLakeOptics } from '../water/calmOptics'
import { LAND_SHADE_SEA } from '../weather/terrainShade'
import { ARCH_WEATHER } from './archMaterial'
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, ARCH_RING_CENTRE, ARCH_RING_CENTRE_Y, ARCH_RING_DEPTH, ARCH_RING_OUTER_RADIUS, ARCH_RING_RADIUS, ARCH_SILL_HALF_WIDTH, archExitPose, archRingGap,
  FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED,
  type ArchDestination, type ArchSite, type FarViewTier, type PortalPose,
} from './contract'
import { FAR_AIR_DIST, FAR_AIR_HEIGHT, FAR_AIR_REACH, FAR_AIR_TOP, FAR_AIR_TURN, emptyFarAir, emptyFarDay, farDaySteps, type FarDay } from './farAir'
import { FarDim } from './farDim'
import { FarLava, LAVA_EDGE } from './farLava'
import { FAR_FADE_SECONDS, FAR_LAND_SECONDS, FAR_QUIET_SECONDS, copyFarHour, emptyFarHour, emptyFarNumbers, readFarHour, slideAir, slideNumbers, slideSky } from './farHour'
import { FarPlanets, type FarSight } from './farPlanets'
import { FarPool, POOL_OVER_DARK, POOL_STEEPEST, poolSurface, throughPool } from './farPool'
import { FAR_GRADE_SIDE, copyGrade, frameGrade, frameTone, gradeCube, noGrade, sameGrade, shownTone, unposted, worldGrade } from './farGrade'
import { FAR_FINE_CUT, FAR_FINE_REACH, FAR_MESH_SIDE, FAR_OPENING_MARGIN, buildFarDeck, buildFarFineMesh, buildFarMesh, buildFarOpening, emptyFarMesh, farDeckStone, farGroundRings, farMeshIndices, farRingIndices, type FarDeck, type FarMesh } from './farMesh'
import {
  fullPainting, FAR_LAYERS_ARC, FAR_LAYERS_SLICES, FAR_PAINT_PIECES, FAR_DRIVER_EYE, FAR_PICTURE_BACK, FAR_PICTURE_EYE, FAR_ROWS_LEVEL, farWorldRows, type FarLayer, type FarRows,
} from './farLayers'
import { drawnAt, farEyeOverSill, farLines, farPictureFit, horizonFall, type FarLines } from './farSight'
import { own } from './farLight'
import { FarShade, farHill } from './farShade'
import { emptyFarStanding, FAR_SURFACE, type FarStanding } from './farStanding'
import { FAR_DEPTH_SPAN, FAR_FINE_SIDE, FAR_SKY_AZ, FAR_SKY_EL, FAR_WORLD_CELLS, farPlanetRadius, farRecipe, farStarFrame, farWorldSteps, type FarWorld } from './farWorld'
import type { FarWorldRequest, FarWorldResponse } from './farWorldJob'
import {
  FAR_LOW_RATE_INTERVAL, FAR_PAINT_GROW, FAR_PICTURE_SAMPLES, FAR_PLANE_SAMPLES, archFarAir, archFarPaint, archFarDetail, archFarExposure, archFarPixels, archFarRange, archShimmer, farPlaneWidth, farViewTargetBytes, farViewTier,
} from './farViewParams'

type N = any // TSL node

/** How many times its own size the window grows as the far view fills the screen, where the screen's own reach cannot be found. */
const FILL_WINDOW = 6
/** How fast the far eye's lift eases away once the picture follows the camera, a second: a tenth of it is left after a second. */
const LIFT_EASE = 2.3
/** The window drawn past the screen's edge as the far view fills it, as a share of the screen. */
const FILL_PAD = 0.03
/** The least the eye may be from the far arch's plane, metres: closer, the window's frustum opens flat. */
const MIN_EYE = 0.25
const FAR_PLANE = 60000
/** How far short of the far sill the live picture begins, metres: it shows the deck running back under the near sill, so a picture a moment old leaves no gap there. */
const SILL_OVERLAP = 5
/** The window past the sheet's edge, as a share of it; and past the screen's edge when the screen shows less than the sheet. */
const WINDOW_PAD = 0.01, SCREEN_PAD = 0.1
/** The far sea, a disc of rings round the eye: this far out, by this many rings and spokes. On a round planet it is hidden long before its edge. */
const SEA_REACH = 3200, SEA_RINGS = 56, SEA_SPOKES = 72
/** The near plane of the redrawn pictures while the view is held over the whole screen, metres: the ground at the driver's feet shows. */
const OPEN_NEAR = 0.5
/**
 * Draw order of the held view's sheet, among opaque things: after all of the world's, whose last is
 * the sky at 1000. An opaque thing to be seen in front of the held view needs a higher one.
 */
export const ARCH_SHEET_ORDER = 2000
/**
 * Draw order of the held view's second pass, among transparent things: it clears the world's own off
 * the sheet. A transparent thing to be seen in front of the held view needs a higher one, with 32 to
 * spare for the water's sorting (acrossSurface.ts `BELOW_WATER_SHIFT`). Lamp cones and glare (5 and
 * 6, headlampOptics.ts) have one as they are.
 */
export const ARCH_SHEET_WIPE_ORDER = 4.5
/** Where the sheet lies in depth when nobody says: this far past the opening, metres, which is past the longest vehicle standing in it. */
const HOLD_BEHIND = 24
/** Closer to the opening than this its sheet covers the screen already: the held view starts whole. */
const HOLD_AT_ONCE = 1.5
/** The last of its range (`arch.farRange`) over which the opening grows from nothing to its whole size, as a share of it: 370 to 420 m. */
const FAR_GROWS = 0.12
/** An eye that goes this far in one frame, metres, was not driven there: it is another view, and nothing in it has moved. */
const FAR_LEAP = 20
/** How long the light of a vehicle's passing runs over the opening, seconds, and how near the ring it may begin, as a share of its radius. */
const SHIMMER_SECONDS = 1.8, SHIMMER_WITHIN = 0.9
/**
 * This world's horizon as the opening's surface mirrors it: how much brighter it stands than the sky lamp's even
 * light, and the least and the most it is, exposed; how bright the sky overhead is beside it; and how much deeper in colour each is.
 */
const HORIZON_GAIN = 8, HORIZON_LEAST = 0.16, HORIZON_MOST = 1, ZENITH_SHARE = 0.4, HORIZON_DEEP = 2.4, ZENITH_DEEP = 1.7
const brightness = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
/** `to`: the colour `from` as bright as it is and its hue `much` times as deep. */
function deeper(to: THREE.Color, from: THREE.Color, much: number): THREE.Color {
  const was = brightness(from)
  to.setRGB(Math.max(from.r, 0) ** much, Math.max(from.g, 0) ** much, Math.max(from.b, 0) ** much)
  return to.multiplyScalar(was / Math.max(brightness(to), 1e-9))
}
/** The far cloud's puffs, pixels round the bearing and up from the horizon, stepped as the sky table is. */
const PUFFS_WIDTH = 1024, PUFFS_HEIGHT = 128

/** The far sea's disc: fine rings near the eye, where the surface curves away fastest on screen. */
function seaGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array((SEA_RINGS * SEA_SPOKES + 1) * 3)
  for (let i = 0; i < SEA_RINGS; i++) {
    const radius = 3 * Math.pow(SEA_REACH / 3, i / (SEA_RINGS - 1))
    for (let j = 0; j < SEA_SPOKES; j++) {
      const a = (j / SEA_SPOKES) * Math.PI * 2, o = (1 + i * SEA_SPOKES + j) * 3
      positions[o] = Math.cos(a) * radius; positions[o + 2] = Math.sin(a) * radius
    }
  }
  const indices: number[] = []
  for (let j = 0; j < SEA_SPOKES; j++) indices.push(0, 1 + (j + 1) % SEA_SPOKES, 1 + j)
  for (let i = 0; i + 1 < SEA_RINGS; i++) for (let j = 0; j < SEA_SPOKES; j++) {
    const a = 1 + i * SEA_SPOKES + j, b = 1 + i * SEA_SPOKES + (j + 1) % SEA_SPOKES, c = a + SEA_SPOKES, d = b + SEA_SPOKES
    indices.push(a, b, c, b, d, c)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setIndex(indices)
  return geo
}
/** Milliseconds of generation a frame may spend where there is no worker. */
const SLICE_MS = 3
const W = ARCH_OPENING_WIDTH, H = ARCH_OPENING_HEIGHT
/** The picture's window: the opening and the margin the sheet overshoots it by, so no sight line through the sheet falls outside the picture. */
const WW = W + FAR_OPENING_MARGIN * 2, HH = H + FAR_OPENING_MARGIN * 2

/**
 * The far scene's colours are stored as sqrt(c / (1 + c)), c the light after the far world's own
 * exposure: light well over 1 (the sun) in eight bits.
 */
const encodeFar = (c: N): N => sqrt(c.div(c.add(1)))
const decodeFar = (s: N): N => { const q = s.mul(s); return q.div(max(float(1).sub(q), 1 / 64)) }

/**
 * Where the painter of the layers sees the point `s` metres along a sight line: which way round, and at what
 * rise. `eye`: the driver's, on the ground from the painter's; `way`: the line's, across and out; `line`: its rise
 * for a metre along, how far over the painter it begins, and one over the planet's radius (`FarView.landAt`).
 * One function in the shader: the search asks for it fifteen times, and a phone pays for every line of text at its first entry.
 */
const painterSees: N = (Fn as N)(([s, eye, way, line]: [N, N, N, N]) => {
  const at: N = eye.add(way.mul(s)).toVar(), d: N = max(length(at), 0.5), t: N = s.mul(line.z).toVar(), p: N = d.mul(line.z)
  const angle: N = vec4(t, p, t.add(p).mul(0.5), t.sub(p).mul(0.5)).toVar(), square: N = angle.mul(angle)
  const sines: N = angle.mul(float(1).sub(square.div(6).mul(float(1).sub(square.div(20))))).toVar(), climb: N = line.x.mul(sines.x)
  return vec2(atan(at.x, at.y), sines.z.mul(sines.w).mul(2).add(climb).add(line.y.mul(float(1).sub(t.mul(t).mul(0.5)).sub(climb))).div(sines.y))
}).setLayout({ name: 'farPainterSees', type: 'vec2', inputs: [{ name: 'pAlong', type: 'float' }, { name: 'pEye', type: 'vec2' }, { name: 'pWay', type: 'vec2' }, { name: 'pLine', type: 'vec3' }] })

/** Two pictures drawn as one: packed light with coverage in alpha, and one over the distance. */
function layered(width: number, height: number, samples: number, depth: boolean): THREE.RenderTarget {
  const t = new THREE.RenderTarget(width, height, { count: 2, type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: depth, samples })
  t.textures[0].name = 'output'
  t.textures[1].name = 'farPlace'; t.textures[1].format = THREE.RedFormat; t.textures[1].type = THREE.HalfFloatType
  for (const tex of t.textures) tex.minFilter = tex.magFilter = THREE.LinearFilter
  return t
}

/** Whether the pass a shader is being built for keeps each pixel's motion, for its temporal antialiasing and motion blur. */
function keepsMotion(builder: unknown): boolean {
  const { renderer } = builder as { renderer: { getMRT?: () => { has(name: string): boolean } | null } }
  return renderer.getMRT?.()?.has('velocity') === true
}

/** A camera whose frustum is a window: the opening, seen from wherever the eye is. */
class WindowCamera extends THREE.PerspectiveCamera {
  win: [number, number, number, number, number, number] | undefined
  setWindow(left: number, right: number, top: number, bottom: number, near: number, far = FAR_PLANE): void {
    this.win = [left, right, top, bottom, near, far]
    this.updateProjectionMatrix()
  }
  override updateProjectionMatrix(): void {
    const w = this.win
    if (!w) { super.updateProjectionMatrix(); return }
    const reversed = (this as unknown as { reversedDepth?: boolean }).reversedDepth === true
    this.projectionMatrix.makePerspective(w[0], w[1], w[2], w[3], w[4], w[5], this.coordinateSystem, reversed)
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert()
  }
}

const phonePainting = {
  width: 704, height: 888, light: true,
  layers: fullPainting.layers.map((layer, i) => ({ ...layer, rows: [304, 352, 232][i], top: [0, 304, 656][i] })),
}

interface FarJob {
  message: FarWorldRequest
  receive: (data?: FarWorldResponse) => void
}

/** The visible face asks first. Keep the next job here so abandoning a planet never costs
 * the other face its place or leaves an unwanted generation running in front of it. */
export class FarWorldQueue {
  private worker?: Worker
  private serial = 0
  private running?: object
  private readonly waiting = new Map<object, FarJob>()

  constructor(private readonly make = () => new Worker(new URL('../terrain/terrainWorker.ts', import.meta.url), { type: 'module' })) {}

  send(owner: object, message: FarWorldRequest, receive: FarJob['receive']): void {
    this.waiting.set(owner, { message, receive })
  }

  /** Dispatch after the visible face has asked, never in the middle of changing its seat. */
  next(first: object): void {
    if (this.running) return
    const owner = this.waiting.has(first) ? first : this.waiting.keys().next().value
    if (!owner) return
    const { message, receive } = this.waiting.get(owner)!
    this.waiting.delete(owner)
    this.running = owner
    const id = ++this.serial
    const finish = (data?: FarWorldResponse) => {
      if (this.running !== owner || id !== this.serial) return
      this.running = undefined
      if (!data) this.stop()
      receive(data)
    }
    try {
      const worker = this.worker ??= this.make()
      worker.onmessage = ({ data }: MessageEvent<FarWorldResponse>) => { if (data.id === id) finish(data) }
      worker.onerror = () => finish()
      worker.postMessage({ ...message, id })
    } catch { finish() }
  }

  giveUp(owner: object): void {
    this.waiting.delete(owner)
    if (this.running !== owner) return
    this.stop()
  }

  private stop(): void {
    this.worker?.terminate()
    this.worker = this.running = undefined
  }

  dispose(): void {
    this.waiting.clear()
    this.stop()
  }
}

export interface FarViewOptions {
  renderer: THREE.WebGPURenderer
  /** The tier to draw at; read every update, so a change of quality level is picked up behind its veil. Default: the `arch.farView` setting. */
  tier?: () => FarViewTier
  /** The frame the opening is drawn in goes through the game's post chain, and so through this world's colour grade. Off for a bare test scene. */
  graded?: () => boolean
  post?: { readonly shadowToe: number }
  /** Bend the opening with the planet curve as the world's other objects are. Off for a flat test scene. */
  curve?: boolean
  /** Generate in a worker (default) or in slices on the main thread. */
  worker?: boolean
  queue?: FarWorldQueue
  mobile?: () => boolean
  /** The frame's own light, which the far view dims to between destinations. */
  glow?: THREE.ColorRepresentation
  /** Bench only: never generate the ground, to look at the sky-and-haze view shown before it arrives. */
  holdGround?: boolean
  /**
   * Bench only: a magenta post in the far world, 30 m out from the far arch, 8 m to the left as
   * the driver sees it and centred on the opening's foot, so a capture can tell a mirrored or upturned picture from a true one.
   */
  benchMarker?: boolean
}

type Phase = 'idle' | 'swap' | 'wait' | 'dip' | 'show'
/** All that a far world's sky, light and haze follow from. */
interface DayFor { dest: ArchDestination; site: ArchSite; sun: [number, number, number] | null; hour: number | undefined; /** The frame has no colour grade; its tone map (farGrade.ts `unposted`, `shownTone`). */ plain: boolean; tone: number; strength: number; /** When it was asked for, by the page's clock. */ asked: number }
/** A picture being painted, a piece a frame: into the spare light, out of sight, or in place while no land shows; the side it looks out of; what it is painted through; the next piece, and the time they have taken. */
interface Painting { hidden: boolean; front: boolean; through: THREE.RenderTarget; width: number; height: number; grow: number; next: number; longest: number; whole: number }
/** How the last light painted a piece a frame came in: milliseconds of script in its longest piece and in all of them, and the seconds from the sun's move, or a setting's, to the end of the fade. */
export interface FarSpread { pieces: number; longest: number; whole: number; seconds: number }

export class FarView {
  /** Fills the opening and shows the far view. Add it to the scene; FarView places it from the pose given to `update`. */
  readonly apertureMesh: THREE.Mesh
  /** The held view's two passes, on the opening's own sheet and moving with it. */
  private readonly heldMesh: THREE.Mesh
  private readonly wipeMesh: THREE.Mesh
  private held = false
  /** The held picture is following the camera (`driveOn`), through its dissolve too. */
  private following = false
  private endPrePassSkip: (() => void) | null = null
  /** 0 the opening as it stands, 1 the far view over the whole screen. The crossing drives it. */
  fill = 0
  /**
   * 0 the far view solid, 1 gone: how far the picture has dissolved into what is drawn behind it.
   * For the hand-back after a crossing: with `fill` at 1, ease this to 1 (or call `release`) and the
   * full-screen picture gives way to the real far world. Nothing else is drawn: no flash, no effect.
   */
  dissolve = 0
  /**
   * How deep the held view's sheet lies, metres from the camera along the way it looks: just past the
   * far side of the vehicle. What is nearer and drawn after the sheet (`ARCH_SHEET_ORDER`) stands in
   * front of it. Set before `update`; 0 leaves it well past the opening.
   */
  sheetDistance = 0
  /**
   * The car drives on while the far view covers the screen: the picture follows the camera wherever it
   * goes, past the opening's plane and whichever way it turns, drawn every frame. Set before `update`,
   * with `fill` at 1 and a pose that stays still in the world. Where that pose is the far arch's own, as
   * after a change of worlds, the picture's eye is the camera itself. Put back to false on `release`,
   * the picture still follows until the dissolve is done. Only where `canDriveOn` says so.
   */
  driveOn = false
  /**
   * How soon the driver is in a crossing, seconds: 0 all through one, null while none is coming
   * (WorldArch `crossingIn`). Set before `update`. Close to one no light is painted and none begins
   * to fade: those frames are the crossing's.
   */
  crossingIn: number | null = null
  /** The frame's light colour. */
  readonly glow = new THREE.Color(0xbfd8ff)
  /**
   * The driver's eye carried through the arch, in the far world's own coordinates, and the way it
   * looks from there. Set by `update` while the opening is in view: the place from which the far
   * world itself would show the same picture. For the bench's comparison and the crossing's arrival.
   */
  readonly farEye = new THREE.Vector3()
  readonly farLook = new THREE.Vector3(0, 0, -1)
  /** The far world's own exposure at its hour: what the game's renderer would use standing there. */
  farExposure = 0.3
  /**
   * What the driver sees through the opening, as metres down for a metre along from the eye: where
   * this world draws its own sill, and the far sill, the far edge of the far deck and level far
   * ground's horizon as the picture is made. For the capture tools and their report.
   */
  readonly lines: FarLines & { nearSill: number; eyeOverSill: number } = { nearSill: 0, eyeOverSill: 0, sill: 0, deck: 0, horizon: 0 }
  /** Counters for tests and tools. */
  readonly stats = { generations: 0, renders: 0, drawnWide: 0, drawnHigh: 0, paints: 0, pieces: 0, generationMs: 0, sliced: false, standingTriangles: 0, baseTriangles: 0, groundTriangles: 0, spread: null as FarSpread | null }

  private readonly renderer: THREE.WebGPURenderer
  private readonly tierOf: () => FarViewTier
  private readonly curve: boolean
  private readonly graded: () => boolean
  private readonly post: FarViewOptions['post']
  private readonly useWorker: boolean
  private readonly queue: FarWorldQueue
  private readonly ownQueue: boolean
  private readonly mobile: () => boolean
  private size: typeof fullPainting
  private readonly holdGround: boolean
  private tier: FarViewTier
  private readonly scene = new THREE.Scene()
  private readonly ground: THREE.Mesh
  private readonly fine: THREE.Mesh
  private marker: THREE.Mesh | null = null
  private readonly sheet: THREE.Mesh
  /** The sky by direction, as the far scene is lit by it, and as the opening shows it: a new light is painted before it is shown. */
  private readonly skyTex: THREE.DataTexture
  private readonly openSky: THREE.DataTexture
  private readonly depthTex: THREE.DataTexture
  /** Packed light to the packed light that shows it, through this world's grade, as the far world's shows it (`farGrade.ts`). */
  private readonly gradeTex: THREE.Data3DTexture
  /** The grades the cube was made for, the tone map, and the far world's kind and look; and this frame's, to compare. */
  private readonly gradeHere = noGrade()
  private readonly gradeThere = noGrade()
  private readonly gradeNow = [noGrade(), noGrade()] as const
  private openSunY = 0
  private gradeTone = -1
  private plainAt = NaN
  private plainNow = false
  private gradeKind = 0
  private gradeLook = -1
  /** The painted tier's three layers in one picture: light and coverage, and distance. */
  private layers: THREE.RenderTarget | null = null
  /** The same land's light once more, for the next hour's to be painted into while this one is on show. How far off it lies is the same under any sun. */
  private spare: THREE.RenderTarget | null = null
  /** The spare light is the one on show. */
  private spareOn = false
  private painting: Painting | null = null
  /** How much of the painted land shows: none until all of it is painted. */
  private land = 0
  /** The land's light has to be painted anew, for a new day or a changed setting. */
  private relight = false
  private readonly paintCam = new WindowCamera(60, 1, OPEN_NEAR, FAR_PLANE)
  /** What the far scene writes for a layer, and what lays a painted slice into its place in them. */
  private readonly layersMrt: N
  private readonly copyMrt: N
  private readonly copyLight: N
  private readonly copyPlace: N
  private readonly copy: THREE.QuadMesh
  /** The rows each layer spans, seen from the far arch's front and its back. */
  private rows: [FarRows, FarRows] = [FAR_ROWS_LEVEL, FAR_ROWS_LEVEL]
  private readonly clearWas = new THREE.Color()
  /** Where cloud may stand in a sky: one pattern for every world, drawn once with the first picture. */
  private readonly puffs = new THREE.RenderTarget(PUFFS_WIDTH, PUFFS_HEIGHT, { type: THREE.UnsignedByteType, format: THREE.RedFormat, generateMipmaps: false, depthBuffer: false, samples: 0 })
  private readonly puffsDraw: THREE.QuadMesh
  private puffsDrawn = false
  private readonly deck: THREE.Mesh
  private readonly standing: THREE.Mesh
  /** The radius the far world's planet is drawn with, metres (Infinity: flat). */
  farRadius = Infinity
  private plane: THREE.RenderTarget | null = null
  /** The setting the redrawn picture was made to, how much of it is drawn into, and nine points of the opening for finding that (`farPictureFit`). */
  private widest = 0
  private readonly drawnSize: [number, number] = [0, 0]
  private readonly nine = new Float64Array(36)
  private readonly windowCam = new WindowCamera(60, WW / HH, 1, FAR_PLANE)
  private built = false
  /** What of the far world says how far off its ground can be seen. */
  private extent: Pick<FarWorld, 'cell' | 'lowest' | 'highest' | 'liquid'> | null = null

  private dest: ArchDestination | null = null

  /** The far arch's pose as handed in, if it was; else the one found on the coarse copy is used. */
  private given: ArchSite | null = null
  /** The pose in use: the one handed in, the coarse copy's own once it arrives, or a stand-in until then. */
  private site: ArchSite | null = null
  private releasing = 0
  private releaseSeconds = 0.6
  private hour: number | undefined
  private sun: [number, number, number] | null = null
  /** The far arch's place on its world (x, z) once it is known: the sun is found for an observer there. */
  private sunPlace: [number, number] | null = null
  /** What is on show: the destination key whose sky and ground are loaded. */
  private skyKey = ''
  private worldKey = ''
  private plants: Float32Array | null = null
  private pendingWorld: { key: string; world: FarWorld; mesh: FarMesh; fine: FarMesh; deck: FarDeck; rows: [FarRows, FarRows] } | null = null
  private phase: Phase = 'idle'
  private dim = 0
  private haze = 1
  private wanted = false
  private requested = ''
  private requestId = 0
  private steps: { key: string; gen: Generator<string, FarWorld, void> } | null = null
  /** The next sky, light and haze: what they are for, their steps, where those are written, and the whole of it once it waits to be shown (`stepDay`). */
  private dayFor: DayFor | null = null
  private daySteps: Generator<void, FarDay, void> | null = null
  private readonly dayTables = emptyFarDay()
  private day: FarDay | null = null
  private dayShown: DayFor | null = null
  /** The hills' shade on the far land, and the heights and size of the land on show that it is swept over. */
  private readonly shade = new FarShade()
  private shadeLand: { heights: Float32Array; size: number } | null = null
  /** The newest day shown and the one before it, how far the light has gone over from the one to the other (1: it rests), and where it is now. */
  private dayNow = emptyFarHour()
  private dayWas = emptyFarHour()
  private fade = 1
  private readonly lit = emptyFarNumbers()
  /** When the sun was last handed in, and when what is now on its way was asked for. */
  private sunAsked = 0
  private asked = 0
  /** The spare light's painting, once it is done, until its fade is. */
  private painted: Omit<FarSpread, 'seconds'> | null = null
  /** A crossing is close or under way (`crossingIn`): nothing that can wait is begun. */
  private still = false
  /** The newest sun handed in, for the stars: later than the one in a day still on its way. */
  private starSun: readonly [number, number, number] | null = null
  /** The far arch's site as that sun was found: null while it was not known. */
  private starSite: ArchSite | null = null
  /** Where in this world a vehicle last left through the opening, and how long ago. */
  private readonly shimmerAt = new THREE.Vector3()
  private shimmerAge = SHIMMER_SECONDS
  private paintDirty = true
  private sinceRender = Infinity
  /** Which face of the near arch the driver is on, and which one the picture on show was made for. */
  private front = true
  private shownFront = true
  private sincePaint = Infinity
  /** How much higher the far eye stands over its sill than the near eye over its own, metres. */
  private lift = 0
  /** The near eye at the last update, in the opening's frame, for how old a low rate picture may be. */
  private readonly lastEye = new THREE.Vector3(NaN, 0, 0)
  /** The camera carried through the arch and its lens, as of the newest update and as of the last frame drawn (`roll`). */
  private readonly looks = new THREE.Matrix4()
  private readonly looked = new THREE.Matrix4()
  private readonly lens = new THREE.Matrix4()
  private readonly lensWas = new THREE.Matrix4()
  /** Whether the picture has been out of view since the last frame that showed it, and which that was. */
  private lost = true
  private rolledFrame = -1
  private disposed = false

  // Shared uniforms. Far scene.
  private readonly uSun: N = uniform(new THREE.Vector3(0.3, 0.6, 0.2))
  /** Toward the direct light on the ground, that light, and whether it is the sun (1) or the night's starlight (0): farLight.ts. */
  private readonly uKey: N = uniform(new THREE.Vector3(0.3, 0.6, 0.2))
  private readonly uSunlight: N = uniform(new THREE.Vector3(1, 1, 1))
  private readonly uSunUp: N = uniform(1)
  /** How that land shows dim light: its paint evened out as the light goes, and the least it shows at night. */
  private readonly dusk = new FarDim(this.uKey)
  /** The far planet's radius and 1 / radius (0: flat). */
  private readonly uRadius: N = uniform(1e9)
  private readonly uInvR: N = uniform(0)
  private readonly uFogToward: N = uniform(new THREE.Vector3(1, 1, 1))
  private readonly uFogAway: N = uniform(new THREE.Vector3(1, 1, 1))
  private readonly uFogSide: N = uniform(new THREE.Vector3(1, 1, 1))
  /** The sun's bearing on the ground, unit length. */
  private readonly uSunFlat: N = uniform(new THREE.Vector3(1, 0, 0))
  private readonly uFillSky: N = uniform(new THREE.Vector3(0.2, 0.3, 0.6))
  private readonly uFillGround: N = uniform(new THREE.Vector3(0.1, 0.1, 0.1))
  /** The far world's own exposure: what the game's tone mapping exposure would be standing there. */
  private readonly uExpose: N = uniform(0.3)
  /** What that world's hills take of its light where they stand before the sun (farShade.ts `farHill`). */
  private readonly uHill: N = uniform(new THREE.Vector4(0, 0, 5, 1))
  private readonly uCloudLight: N = uniform(new THREE.Vector3())
  private readonly uCloudSky: N = uniform(new THREE.Vector3())
  private readonly uClouds: N = uniform(0)
  /** How bright a base's own lights are: the game's gain, up as its daylight goes. */
  private readonly uLamps: N = uniform(1)
  /** The far world's air by turn from the sun, distance and height (farAir.ts): what it lets through, its light before a face in shade, and what a sunlit face has besides. */
  private readonly air = emptyFarAir()
  private readonly airTex: { through: THREE.Data3DTexture; shade: THREE.Data3DTexture; glow: THREE.Data3DTexture }
  /** That world's sea level, and how far its sun is up, as the haze's glow counts it. */
  private readonly uAirAt: N = uniform(new THREE.Vector2(0, 1))
  private readonly uHaze: N = uniform(1)
  private readonly uDetail: N = uniform(1)
  private readonly uEdge: N = uniform(2000)
  private readonly uSeaCut: N = uniform(-1e9)
  private readonly uTime: N = uniform(0)
  private readonly uRockDark: N = uniform(new THREE.Color())
  private readonly uRockLight: N = uniform(new THREE.Color())
  /** Basalt's two colours, and the mineral in the cliffs (w: 0 none, 1 in seams along the beds as on Fire, 2 in streaks down them, 3 with Sierra granite). */
  private readonly uBasaltDark: N = uniform(new THREE.Color())
  private readonly uBasaltLight: N = uniform(new THREE.Color())
  private readonly uMineral: N = uniform(new THREE.Vector4(0, 0, 0, 0))
  /** The rock's beds (cliffGeology.ts): thickness, tone, parting, cast; and the dust on their ledges. */
  private readonly uBeds: N = uniform(new THREE.Vector4(2, 0, 0, 0))
  private readonly uSilt: N = uniform(0)
  private readonly uInlandLava: N = uniform(0)
  private readonly lava = new FarLava()
  private readonly uDeep: N = uniform(new THREE.Color())
  private readonly uShallow: N = uniform(new THREE.Color())
  private readonly uFloor: N = uniform(new THREE.Color())
  /** Weights of the sea's kind: water, lava, ice, none. */
  private readonly uKind: N = uniform(new THREE.Vector4(0, 0, 0, 1))
  /** World (x, z) of the far scene's origin and 1 / tile size, for the depth map. */
  private readonly uTile: N = uniform(new THREE.Vector3(0, 0, 1 / 2048))
  // The far arch's footing and its shadow.
  private readonly uSiteR: N = uniform(new THREE.Vector3(1, 0, 0))
  private readonly uSiteN: N = uniform(new THREE.Vector3(0, 0, 1))
  private readonly uSill: N = uniform(0)
  private readonly uStone: N = uniform(new THREE.Color())
  /** How much of its sky a polished face returns, over all (`light.skyReflection`). */
  private readonly uSkyShare: N = uniform(0.15)
  /** The sky and the lit ground round a matt face (`farRound`), and that ground's light by itself. */
  private readonly uRound: readonly N[] = Array.from({ length: 9 }, () => uniform(new THREE.Vector3()))
  private readonly uBelow: N = uniform(new THREE.Vector3())
  /** The player's own strengths for the relief in the ground's light: rock, all of it, and the rock beds' ledges. w: how much of those beds the graphics level draws, 0 none, 1 their tones, 2 all. */
  private readonly uRelief: N = uniform(new THREE.Vector4(0.35, 0.2, 1, 2))
  /** 1 where the ground is Fire's black glass; what it gives back of its sky at least, and the sun's share on its edges (`FarLight.glass`). */
  private readonly uGlassy: N = uniform(0)
  /** How rough that world's open ground is, and the share of its sky its still water keeps. */
  private readonly uSheen: N = uniform(1)
  private readonly uStill: N = uniform(1)
  private readonly uGlass: N = uniform(new THREE.Vector2())
  private readonly uSettle: N = uniform(new THREE.Color())
  private readonly uSoil: N = uniform(new THREE.Color())
  /** settleUp, settleFoot, creep, settleRough (archMaterial.ts `ARCH_WEATHER`). */
  private readonly uWeather: N = uniform(new THREE.Vector4())
  /** 1 where the arch stands in water, and its stone is dark and glossy with it. */
  private readonly uWetSite: N = uniform(0)
  // The opening.
  private readonly uR: N = uniform(new THREE.Vector3(1, 0, 0))
  private readonly uU: N = uniform(new THREE.Vector3(0, 1, 0))
  private readonly uN: N = uniform(new THREE.Vector3(0, 0, 1))
  /** The turn that carries a direction through the arch. */
  private readonly turn = new THREE.Matrix3()
  private readonly uTurn: N = uniform(this.turn)
  /** From a sight line in this world to the far world's stars, and the turn's second half: from the far world's axes. */
  private readonly uStarTurn: N = uniform(new THREE.Matrix3())
  private readonly starFrame = new THREE.Matrix3()
  /** Gain, size in its cell, twinkle, clearness of the air; and size in pixels, Milky Way, boost. */
  private readonly uStars: N = uniform(new THREE.Vector4(0, 0.12, 0, 0))
  private readonly uStarLook: N = uniform(new THREE.Vector3(1.8, 0.4, 2.2))
  /** Fire's stars by day (FarStars.byDay), and how far under level the edge of that world lies, as a sine. */
  private readonly uStarDay: N = uniform(new THREE.Vector3())
  private readonly uFill: N = uniform(0)
  /** The light of a vehicle's passing: where in the opening it began, how far on it is (0 to 1), and its strength (0: none). */
  private readonly uShimmer: N = uniform(new THREE.Vector4(0, 0, 1, 0))
  /** That world's planets and moon, and what of its sky can be seen: all the screen takes in, and of that what the ring does. */
  private readonly planets = new FarPlanets()
  private readonly sights: readonly [FarSight, FarSight] = [{ axis: new THREE.Vector3(), angle: 0 }, { axis: new THREE.Vector3(), angle: 0 }]
  /** The opening's own surface: how far it leans a sight line and how strongly it mirrors, its waves' beats, and what it mirrors, this world's light from above and from below. */
  private readonly pool = new FarPool()
  private readonly uPool: N = uniform(new THREE.Vector2(0, 0))
  private readonly uPoolBeat: N = uniform(new THREE.Vector3())
  /** Metres a pixel at the opening. */
  private readonly uPoolGrain: N = uniform(0.05)
  /** This world's sky overhead and at its horizon, and its sun, all as this frame's exposure has them; and the way to that sun in the opening's plane. */
  private readonly uPoolSky: N = uniform(new THREE.Color(0, 0, 0))
  private readonly uPoolHorizon: N = uniform(new THREE.Color(0, 0, 0))
  private readonly uPoolShine: N = uniform(new THREE.Color(0, 0, 0))
  private readonly uPoolSun: N = uniform(new THREE.Vector2(0, 0))
  private readonly lessMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  /** This world's sky light, and frames until it is looked for again where there is none. */
  private skyLamp: THREE.HemisphereLight | null = null
  private sunLamp: THREE.DirectionalLight | null = null
  private lampLook = 0
  private readonly uDim: N = uniform(0)
  // The light as the opening shows it: its sky, that sky's sun and exposure, and the horizon to the sun's side.
  private readonly uOpenSun: N = uniform(new THREE.Vector3(0.3, 0.6, 0.2))
  private readonly uOpenDisc: N = uniform(new THREE.Vector3(1, 1, 1))
  private readonly uDiscShape: N = uniform(new THREE.Vector3(SUN_DISC_COS, SUN_DISC_EDGE, 40))
  private sunsetDepth = 0
  private readonly uOpenSide: N = uniform(new THREE.Vector3(1, 1, 1))
  private readonly uOpenExpose: N = uniform(0.3)
  /** For the painted land: the share of its light read from the spare, and how much of it shows. */
  private readonly uSpare: N = uniform(0)
  private readonly uLand: N = uniform(0)
  private readonly uGlow: N = uniform(new THREE.Color())
  private readonly uGain: N = uniform(1)
  /** How much of the held view is gone, the grain it goes by (moved every frame), and its distance in depth, metres. */
  private readonly uDissolve: N = uniform(0)
  private readonly uGrain: N = uniform(0)
  private readonly uHoldDepth: N = uniform(40)
  /** The picture's window: 1 / width, 1 / height, its left edge and its top edge, as tangents from straight through the opening. */
  private readonly uWin: N = uniform(new THREE.Vector4(1 / WW, 1 / HH, -WW / 2, HH / 2))
  /** One over how far into a redrawn picture its stored depth is: that depth times x, plus y. */
  private readonly uPlaneDeep: N = uniform(new THREE.Vector2(0, 0))
  /** From a far place as this camera sees it to where on the screen it is, and to where it was in the last frame drawn (`motionOf`). */
  private readonly uNow: N = uniform(new THREE.Matrix4())
  private readonly uWas: N = (uniform(new THREE.Matrix4()) as N).onRenderUpdate((frame: { frameId: number }) => { this.roll(frame.frameId) })
  /** This pixel's motion on the screen, once `picture` has found it, and what hands it to a pass that keeps motion. */
  private readonly motion: N = property('vec2', 'farMotion')
  private readonly motionOut: N = mrt({ velocity: this.motion })
  /** How much of the redrawn picture is drawn into, across and down as shares of it, and half a pixel of that in the window's own measure. */
  private readonly uPart: N = uniform(new THREE.Vector4(1, 1, 0.002, 0.002))
  /** For the layers: the driver's eye across, over the far sill (in the planet's own measure) and back from it, and how steeply down its level horizon lies; the painter's height in that measure; and each layer's rows. */
  private readonly uView: N = uniform(new THREE.Vector4(0, 2, 10, 0))
  private readonly uPainter: N = uniform(FAR_PICTURE_EYE)
  private readonly uRows: readonly N[] = FAR_ROWS_LEVEL.map(rows => uniform(new THREE.Vector3(...rows)))
  /** The slice being laid in: its middle as a share of the picture's width, its first row, its rows, and its half width as a tangent; its rows' span and that of the picture it comes from; and how much of that picture's height it took. */
  private readonly uCopyWidth: N = uniform(1)
  private readonly uCopy: N = uniform(new THREE.Vector4(0.5, 0, 1, 1))
  private readonly uCopyRows: N = uniform(new THREE.Vector4(0, 1, 0, 1))
  private readonly uCopyFrom: N = uniform(new THREE.Vector2(1, 0))

  private readonly frustum = new THREE.Frustum()
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(WW, HH) / 2)
  private readonly m4 = new THREE.Matrix4()
  private readonly toScreen = new THREE.Matrix3()
  private readonly v2d = new THREE.Vector2()
  private readonly tint = new THREE.Color()
  private readonly v = new THREE.Vector3()
  private readonly v2 = new THREE.Vector3()
  private readonly v3 = new THREE.Vector3()
  private readonly eye = new THREE.Vector3()
  private readonly pivot = new THREE.Vector3()
  private readonly bendNear = new THREE.Vector3()
  private readonly rigid = new THREE.Matrix4()
  private readonly pictureEye = new THREE.Vector3()
  private readonly box: [number, number, number, number] = [0, 0, 0, 0]
  private readonly farP = new THREE.Vector3()
  private readonly farR = new THREE.Vector3()
  private readonly farU = new THREE.Vector3()
  private readonly farN = new THREE.Vector3()

  constructor(options: FarViewOptions) {
    this.renderer = options.renderer
    this.tierOf = options.tier ?? (() => farViewTier())
    this.curve = options.curve !== false
    this.post = options.post
    this.graded = options.graded ?? (() => true)
    this.mobile = options.mobile ?? (() => false)
    this.size = this.mobile() ? phonePainting : fullPainting
    this.queue = options.queue ?? new FarWorldQueue()
    this.ownQueue = !options.queue
    this.useWorker = options.worker !== false && typeof Worker !== 'undefined'
    this.holdGround = options.holdGround === true
    opens(this, true)
    if (options.glow !== undefined) this.glow.set(options.glow)
    this.tier = this.tierOf()

    // The sky as a small table of the scattering model's own radiance, read by direction.
    const table = (): THREE.DataTexture => {
      const tex = new THREE.DataTexture(new Uint16Array(FAR_SKY_AZ * FAR_SKY_EL * 4), FAR_SKY_AZ, FAR_SKY_EL, THREE.RGBAFormat, THREE.HalfFloatType)
      tex.wrapS = THREE.RepeatWrapping
      tex.wrapT = THREE.ClampToEdgeWrapping
      tex.minFilter = tex.magFilter = THREE.LinearFilter
      tex.generateMipmaps = false
      tex.needsUpdate = true
      return tex
    }
    this.skyTex = table()
    this.openSky = table()
    // Depth of the sea over each sample of the tile. One texel fewer than the copy's samples a side: the last repeats the first.
    const dn = FAR_WORLD_CELLS - 1
    this.depthTex = new THREE.DataTexture(new Uint8Array(dn * dn).fill(255), dn, dn, THREE.RedFormat, THREE.UnsignedByteType)
    this.depthTex.wrapS = this.depthTex.wrapT = THREE.RepeatWrapping
    this.depthTex.minFilter = this.depthTex.magFilter = THREE.LinearFilter
    this.depthTex.generateMipmaps = false
    this.depthTex.needsUpdate = true

    this.gradeTex = new THREE.Data3DTexture(new Uint16Array(FAR_GRADE_SIDE ** 3 * 4), FAR_GRADE_SIDE, FAR_GRADE_SIDE, FAR_GRADE_SIDE)
    this.gradeTex.format = THREE.RGBAFormat
    this.gradeTex.type = THREE.HalfFloatType
    this.gradeTex.minFilter = this.gradeTex.magFilter = THREE.LinearFilter
    this.gradeTex.generateMipmaps = false
    this.fillGrades(gradeCube(frameTone(), this.gradeHere, this.gradeThere))
    // One worked out here for nothing, under the cover the arch is raised in: the first in play is then a few milliseconds.
    gradeCube(frameTone(), this.gradeHere, worldGrade(1, 1))

    const volume = (data: Uint16Array): THREE.Data3DTexture => {
      const tex = new THREE.Data3DTexture(data, FAR_AIR_TURN, FAR_AIR_DIST, FAR_AIR_HEIGHT)
      tex.format = THREE.RGBAFormat
      tex.type = THREE.HalfFloatType
      tex.minFilter = tex.magFilter = THREE.LinearFilter
      tex.generateMipmaps = false
      tex.needsUpdate = true
      return tex
    }
    this.airTex = { through: volume(this.air.through), shade: volume(this.air.shade), glow: volume(this.air.glow) }

    const empty = emptyFarMesh()
    const groundGeo = new THREE.BufferGeometry()
    groundGeo.setAttribute('position', new THREE.BufferAttribute(empty.positions, 3))
    groundGeo.setAttribute('normal', new THREE.BufferAttribute(empty.normals, 3))
    groundGeo.setAttribute('farColor', new THREE.BufferAttribute(empty.colors, 4, true))
    groundGeo.setAttribute('farRock', new THREE.BufferAttribute(empty.rocks, 4, true))
    groundGeo.setIndex(new THREE.BufferAttribute(farMeshIndices(), 1))
    this.ground = new THREE.Mesh(groundGeo, this.groundMaterial(true))
    this.ground.frustumCulled = false
    this.ground.visible = false
    this.ground.renderOrder = 2
    this.sheet = new THREE.Mesh(seaGeometry(), this.sheetMaterial())
    this.sheet.frustumCulled = false
    this.sheet.renderOrder = 1
    // The finer ring round the far arch: the same shader, its own shape. The coarse ground is not drawn inside it.
    const emptyFine = emptyFarMesh(FAR_FINE_SIDE)
    const fineGeo = new THREE.BufferGeometry()
    fineGeo.setAttribute('position', new THREE.BufferAttribute(emptyFine.positions, 3))
    fineGeo.setAttribute('normal', new THREE.BufferAttribute(emptyFine.normals, 3))
    fineGeo.setAttribute('farColor', new THREE.BufferAttribute(emptyFine.colors, 4, true))
    fineGeo.setAttribute('farRock', new THREE.BufferAttribute(emptyFine.rocks, 4, true))
    fineGeo.setIndex(new THREE.BufferAttribute(farMeshIndices(FAR_FINE_SIDE), 1))
    this.fine = new THREE.Mesh(fineGeo, this.groundMaterial(false))
    this.fine.frustumCulled = false
    this.fine.visible = false
    this.fine.renderOrder = 3
    // The far arch's own footing, so the near sill runs on into that world's threshold and off it onto its ground.
    const emptyDeck = buildFarDeck(null, STAND_IN)
    const deckGeo = new THREE.BufferGeometry()
    deckGeo.setAttribute('position', new THREE.BufferAttribute(emptyDeck.positions, 3))
    deckGeo.setAttribute('normal', new THREE.BufferAttribute(emptyDeck.normals, 3))
    deckGeo.setAttribute('farLocal', new THREE.BufferAttribute(emptyDeck.local, 3))
    deckGeo.setAttribute('farBed', new THREE.BufferAttribute(emptyDeck.bed, 1))
    deckGeo.setIndex(new THREE.BufferAttribute(emptyDeck.indices, 1))
    this.deck = new THREE.Mesh(deckGeo, this.deckMaterial())
    this.deck.frustumCulled = false
    this.deck.visible = false
    this.deck.renderOrder = 4
    // What stands on the far world, all in one mesh. Each world brings its own count of triangles,
    // so its shape is swapped whole: the same attributes, so the same pipeline.
    this.standing = new THREE.Mesh(standingGeometry(emptyFarStanding()), this.standingMaterial())
    this.standing.frustumCulled = false
    this.standing.visible = false
    this.standing.renderOrder = 5
    this.scene.add(this.sheet, this.ground, this.fine, this.deck, this.standing)
    {
      const copy = this.bare()
      copy.depthTest = false
      copy.depthWrite = false
      this.copyLight = texture(this.skyTex, screenUV)
      this.copyPlace = texture(this.skyTex, screenUV)
      // Each slice is a flat picture; the layers step by equal angle across and equal rise down.
      const at: N = screenCoordinate.xy, turn: N = at.x.div(this.uCopyWidth).sub(this.uCopy.x).mul(FAR_LAYERS_ARC), rows = this.uCopyRows
      const rise: N = mix(rows.y, rows.x, at.y.sub(this.uCopy.y).div(this.uCopy.z)), ahead = cos(turn)
      const from: N = vec2(sin(turn).div(ahead).div(this.uCopy.w).mul(0.5).add(0.5), min(rows.w.sub(rise.div(ahead)).div(rows.w.sub(rows.z)).mul(this.uCopyFrom.x), this.uCopyFrom.x.sub(this.uCopyFrom.y.mul(0.5))))
      copy.colorNode = this.copyLight.sample(from)
      // One over how far off, by the share of the pixel that is land, as the light beside it is.
      const place = vec4(this.copyPlace.sample(from).r, 0, 0, 1)
      this.copy = new THREE.QuadMesh(copy)
      this.copyMrt = mrt({ output, farPlace: place })
      const off: N = this.flatWorld().xz.sub(cameraPosition.xz)
      this.layersMrt = mrt({ output, farPlace: vec4(float(1).div(max(length(off), 0.5)), 0, 0, 1) })
    }
    {
      this.puffs.texture.wrapS = THREE.RepeatWrapping
      this.puffs.texture.minFilter = this.puffs.texture.magFilter = THREE.LinearFilter
      const puffs = this.bare()
      puffs.depthTest = false
      puffs.depthWrite = false
      const turn = screenUV.x.mul(Math.PI * 2), up = screenUV.y.mul(screenUV.y).mul(Math.PI / 2), high = sin(up), flat = cos(up)
      puffs.colorNode = vec4(fastFractalNoise3(vec3(cos(turn).mul(flat), sin(turn).mul(flat), 0.37).div(high.add(0.14)).mul(0.9), 3).mul(0.5).add(0.5), 0, 0, 1)
      this.puffsDraw = new THREE.QuadMesh(puffs)
    }
    if (options.benchMarker) {
      const post = this.bare()
      post.depthTest = false
      this.bend(post)
      post.colorNode = vec4(encodeFar(vec3(1.2, 0, 1.2)), 1) // already exposed: the same magenta in every world
      this.marker = new THREE.Mesh(new THREE.BoxGeometry(2.5, 7, 2.5), post)
      this.marker.frustumCulled = false
      this.marker.renderOrder = 9
      this.scene.add(this.marker)
    }

    const opening = buildFarOpening()
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(opening.positions, 3))
    geo.setAttribute('farSquare', new THREE.BufferAttribute(opening.square, 2))
    geo.setIndex(new THREE.BufferAttribute(opening.indices, 1))
    geo.computeBoundingSphere()
    this.apertureMesh = new THREE.Mesh(geo)
    this.apertureMesh.name = 'world-arch-far-view'
    this.apertureMesh.visible = false
    const pass = (name: string, order: number): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo)
      mesh.name = name
      mesh.renderOrder = order
      mesh.visible = false
      mesh.frustumCulled = false
      this.apertureMesh.add(mesh)
      return mesh
    }
    this.heldMesh = pass('world-arch-held-view', ARCH_SHEET_ORDER)
    this.wipeMesh = pass('world-arch-held-view-wipe', ARCH_SHEET_WIPE_ORDER)
    this.wipeMesh.userData.waterSortExempt = 'the whole screen while a crossing is held, drawn over the water by design'
    // Contact shade is for the world's own surfaces: the picture brings its own, and must not cast any while it
    // dissolves. That pass draws all that is solid, and would work out the whole picture to throw it away. The held sheet goes with the opening.
    this.apertureMesh.addEventListener('added', () => {
      this.endPrePassSkip?.()
      const scene = this.apertureMesh.parent as THREE.Scene | null
      this.endPrePassSkip = scene?.isScene ? registerPrePassSkip(scene, this.apertureMesh) : null
    })
    this.buildTier()
  }

  /** The planet being prepared, whose clock and sun the next picture needs. */
  get target(): ArchDestination | null { return this.dest }

  /** The picture can lag a seat change until the next draw. */
  get pictured(): ArchDestination | null { return this.dayShown?.dest ?? this.dest }
  get picturedSite(): ArchSite | null { return this.dayShown ? this.site : this.farSite }

  /** True once the destination's real ground is on show (or about to clear out of the haze). */
  get ready(): boolean { return this.dest !== null && this.worldKey === keyOf(this.dest, this.given) }

  /**
   * The far arch's site: the one handed in, or the one found on that world's own ground as soon as
   * that has arrived (null before that), so that its sun can be handed in before it is shown. Its
   * pose is the site's own; the view looks out of the face `archExitPose` gives for the side last set.
   */
  get farSite(): ArchSite | null { return this.given ?? (this.ready ? this.site : this.pendingWorld?.world.site ?? null) }

  /**
   * Where each plant in the picture stands in its world, x and z in turn, exactly as that world's own
   * generator has it; null while no ground is in the picture. Always of the world the picture is of,
   * so all through a crossing, until `isReleasing` is false, of the one being entered.
   */
  get farPlants(): Float32Array | null { return this.plants }

  /** True for the meshes that show the picture: the opening and the held view's two. Their pipelines must never be waited for in play. */
  owns(object: object): boolean { return object === this.apertureMesh || object === this.heldMesh || object === this.wipeMesh }

  /** True where the held picture can follow a car that drives on: this level redraws it, and the far world's ground is on show and clear. */
  get canDriveOn(): boolean { return this.tier !== FAR_VIEW_PAINTED && this.ready && this.phase !== 'swap' && this.haze <= 0 }

  /**
   * True while nothing in the picture is on its way: no land being painted or clearing, no light
   * sliding, no day being worked out or waiting for its turn. For the capture tools.
   */
  get settled(): boolean {
    return this.phase === 'idle' && this.dayFor?.sun === this.sun && this.fade >= 1 && !this.painting && !this.relight && !this.day && !this.daySteps && !this.shadeDue() && (this.tier !== FAR_VIEW_PAINTED || (this.land >= 1 && !this.paintDirty))
  }

  /** True while `release` is dissolving the picture. */
  get isReleasing(): boolean { return this.releasing > 0 }

  /** Optional clear rim bend added on approach by the POOL crossing look (0 when unused). */
  poolApproachLean = 0

  /** Read-only sky mask and arriving-world sun direction for crossing looks (#993). */
  crossingSkyState(outSun: THREE.Vector3): {
    readonly planeTexture: THREE.Texture | null
    readonly uR: THREE.Vector3
    readonly uU: THREE.Vector3
    readonly uN: THREE.Vector3
    readonly uWin: THREE.Vector4
    readonly uPart: THREE.Vector4
    readonly sunWorld: THREE.Vector3
  } {
    const e = this.turn.elements
    const sx = this.uOpenSun.value.x, sy = this.uOpenSun.value.y, sz = this.uOpenSun.value.z
    outSun.set(
      e[0] * sx + e[1] * sy + e[2] * sz,
      e[3] * sx + e[4] * sy + e[5] * sz,
      e[6] * sx + e[7] * sy + e[8] * sz,
    ).normalize()
    return {
      planeTexture: this.plane?.texture ?? null,
      uR: this.uR.value,
      uU: this.uU.value,
      uN: this.uN.value,
      uWin: this.uWin.value,
      uPart: this.uPart.value,
      sunWorld: outSun,
    }
  }

  /**
   * Read-only coarse skyline heights (`ndcY` per screen column, -1 = all sky) sampled from the far
   * ground mesh before frame 1 so ORBIT places planets in free sky (#993). Zero GPU readback.
   */
  farSkyProfile(camera: THREE.PerspectiveCamera, outCols: Float32Array): boolean {
    outCols.fill(-1)
    if (!this.ground.visible) return false
    const nCols = outCols.length
    if (nCols <= 0) return false
    camera.updateMatrixWorld()
    const inv = this.m4.copy(camera.matrixWorld).invert().elements
    const t = this.turn.elements
    const eye = this.tier === FAR_VIEW_PAINTED ? this.farEye : this.windowCam.position
    const camX = eye.x, camY = eye.y, camZ = eye.z
    const inv2R = Number.isFinite(this.farRadius) && this.farRadius > 1 && this.farRadius < 1e7 ? 0.5 / this.farRadius : 0
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360)
    const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0.1 ? camera.aspect : 16 / 9
    const invTan = 1 / Math.max(tanHalf, 1e-4)
    const invTanX = invTan / aspect
    let hit = false
    for (const mesh of [this.ground, this.fine]) {
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined
      if (!mesh.visible || !pos || pos.count === 0) continue
      const arr = pos.array as ArrayLike<number>
      const stride = pos.count > 1600 ? 3 : 1
      for (let i = 0; i < pos.count; i += stride) {
        const i3 = i * 3
        const dx = arr[i3] - camX
        const dz = arr[i3 + 2] - camZ
        const dy = arr[i3 + 1] - camY - (dx * dx + dz * dz) * inv2R
        // turn^T carries far-world direction -> near-world direction.
        const nx = t[0] * dx + t[1] * dy + t[2] * dz
        const ny = t[3] * dx + t[4] * dy + t[5] * dz
        const nz = t[6] * dx + t[7] * dy + t[8] * dz
        // Camera view-space direction (rotation part of matrixWorldInverse).
        const vx = inv[0] * nx + inv[4] * ny + inv[8] * nz
        const vy = inv[1] * nx + inv[5] * ny + inv[9] * nz
        const vz = inv[2] * nx + inv[6] * ny + inv[10] * nz
        if (vz >= -0.05) continue
        const invZ = -1 / vz
        const ndcX = vx * invZ * invTanX
        if (ndcX < -1 || ndcX > 1) continue
        const ndcY = vy * invZ * invTan
        const col = Math.max(0, Math.min(nCols - 1, Math.floor((ndcX + 1) * 0.5 * nCols)))
        if (ndcY > outCols[col]) outCols[col] = Math.min(1, ndcY)
        hit = true
      }
    }
    return hit
  }

  /**
   * The hand-back: dissolve the full-screen picture into the real world over `seconds`, then put
   * `fill` and `dissolve` back to 0. Keep calling `update` with the same pose until `isReleasing` is false.
   */
  release(seconds = 0.6): void {
    this.releaseSeconds = Math.max(0.05, seconds)
    this.releasing = 1e-6
  }

  /** Crossing again can interrupt a dissolve on either face. */
  endRelease(): void {
    this.fill = this.dissolve = this.releasing = 0
    this.driveOn = this.following = false
    if (this.held) this.hold(false)
  }

  /**
   * The face of the near arch the driver is on (front until told otherwise), which decides the face
   * of the far arch the view looks out of: in at the front, out at the back. The picture for the
   * other side is made in the next `update` that shows the opening, so turning back and forth
   * where it is not seen costs nothing.
   */
  setSide(front: boolean): void { this.front = front }

  /** Give the true far pose once it is known (or null to go back to the coarse copy's own). */
  setFarSite(site: ArchSite | null): void {
    if (this.dest) this.setDestination(this.dest, site, this.hour)
  }

  /**
   * Toward the destination's sun, as its own clock and the far arch's place on its globe give it
   * (null: the hour handed to `setDestination`, or the hour the recipe opens at). The game's sun
   * moves with both, so the caller that knows the destination room's clock should hand this in.
   * Call when the sun has moved enough to see. The sky, light and haze for it are worked out a step
   * a frame and then slide over together, the picture with them. Called more often than that
   * takes, it passes over the suns between (`stepDay`).
   *
   * The arch calls it as the far day moves on while the opening is in view (WorldArch `followSun`).
   */
  setSun(sun: readonly [number, number, number] | null): void {
    this.sun = sun ? [sun[0], sun[1], sun[2]] : null
    this.sunAsked = performance.now()
    // The stars need not wait for the light.
    if (sun && this.dayShown?.dest === this.dest) this.turnStars(sun)
    else { this.starSun = this.sun; this.starSite = this.farSite }
  }

  /**
   * Turn the far stars, planets and the sun's disc to that world's sun and leave the picture alone: they are not in
   * it, the opening's shader sets them. So they go on between two calls of `setSun`, in every tier.
   */
  turnStars(sun: readonly [number, number, number]): void {
    if (!this.dest || this.skyKey === '') return
    this.starSun = sun
    this.starSite = this.farSite
  }

  /**
   * Stand that world's sun, stars and planets in its sky for the eye as it is now, carried through the arch: where that
   * world shows them once the driver is through. Its light on the land is the arch's own and is left alone. `toRing`: from the eye to the middle of the opening.
   */
  private setSky(camera: THREE.PerspectiveCamera, toRing: THREE.Vector3, filling: boolean): void {
    const shown = this.dayShown
    if (!shown) { this.planets.none(); return }
    // The sun handed in last is the wanted world's, and the one on show may still be the world before it.
    const localSun = shown.dest === this.dest ? this.starSun : null
    const sun: ArrayLike<number> = localSun ?? this.dayNow.at.sun, place = this.sunPlace
    const turned = (sky: { sun: ArrayLike<number>; stars: readonly number[] }): void => {
      const f = sky.stars
      this.uOpenSun.value.fromArray(sky.sun)
      // The disc moves between sky updates, so dim it for its height this frame.
      this.uDiscShape.value.z = 40 * marsSunsetDisc(this.sunsetDepth > 0, sky.sun[1], this.sunsetDepth)
      this.uStarTurn.value.multiplyMatrices(this.starFrame.set(f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8]), this.turn)
    }
    if (!place) {
      this.planets.none()
      // The supplied sun can already be local to the far arch while the stand-in sky is still showing.
      const p = localSun ? this.starSite?.pose.p : undefined
      turned({ sun, stars: farStarFrame(farRecipe(shown.dest), [sun[0], sun[1], sun[2]], p ? [p[0], p[2]] : undefined) })
      return
    }
    const [screen, ring] = this.sights, lens = camera.projectionMatrix.elements, off = toRing.length(), reach = this.sphere.radius
    // A sight line that leans on the opening's surface sees a little past either.
    const lean = this.pool.lean * POOL_STEEPEST
    screen.axis.copy(this.farLook); screen.angle = Math.atan(Math.hypot(1 / lens[0], 1 / lens[5])) + lean
    ring.angle = filling || off <= reach ? Math.PI : Math.asin(reach / off) + lean
    ring.axis.copy(toRing).divideScalar(Math.max(off, 1e-6)).applyMatrix3(this.turn)
    this.planets.set(shown.dest, sun, place, this.farEye, this.farRadius, this.sights, filling)
    turned(this.planets)
  }

  /** True while the opening shows a painted picture, whose light is painted anew for a moved sun. */
  get isPainted(): boolean { return this.tier === FAR_VIEW_PAINTED }

  /**
   * A vehicle has left through the opening at `at` (this world's metres, any point of it): once, a
   * little light runs out over the picture from there and is gone in under two seconds. Call it once
   * for each; it needs no ending. Nothing comes of it, then or later, while the opening is not drawn
   * or its picture is held over the screen.
   */
  shimmer(at: { x: number; y: number; z: number }): void {
    if (!this.apertureMesh.visible || this.fill > 0 || this.releasing > 0) return
    this.shimmerAt.set(at.x, at.y, at.z)
    this.shimmerAge = 0
  }

  /** The tier in use and the bytes of GPU memory its picture takes. */
  get targetBytes(): number { return farViewTargetBytes(this.tier, WW / HH, this.size) }

  /**
   * The world to show. `farSite` is where its arch stands, if the caller knows; left out, the far
   * world's generation finds the site on its coarse copy and the view looks out from there. Cheap: nothing is generated until a player
   * is near and looking (`prepare`, or `update` in range). `hour` is the destination's hour of
   * day if it is known; absent, the hour its recipe opens at.
   */
  setDestination(dest: ArchDestination, farSite?: ArchSite | null, hour?: number): void {
    const given = farSite ?? null
    const same = this.dest !== null && keyOf(dest, given) === keyOf(this.dest, this.given) && hour === this.hour
    if (same) {
      // The name and seat can change without moving one grain of ground.
      Object.assign(this.dest!, { preferredRoom: undefined, nameSeed: undefined }, dest)
      return
    }
    this.queue.giveUp(this)
    this.dest = { ...dest }
    this.given = given
    this.hour = hour
    this.pendingWorld = null
    this.steps = null
    if (this.dayShown?.dest.recipe !== dest.recipe) this.sun = null
    this.starSun = null
    // Back to the world still on show before the other one was swapped in: it only has to brighten again.
    const key = keyOf(dest, given), back = this.skyKey !== '' && this.worldKey === key && this.skyKey === key + '@' + (hour ?? '')
    if (back) {
      this.requested = this.skyKey; this.requestId++ // an answer still on its way is for the other one
      if (this.dayShown) { this.dayFor = this.dayShown = { ...this.dayShown, dest: this.dest }; this.daySteps = this.day = null }
      this.sun = this.dayShown?.sun ?? null // the other one's may have been handed in meanwhile
    }
    this.phase = back ? 'show' : 'swap'
    // In a pair the visible side always requests first, including after a world change.
    if (this.wanted && this.ownQueue) this.prepare()
    else if (!back) { this.requestId++; this.requested = '' }
  }

  waitingForCover = false

  get tierDue(): boolean {
    return this.tierOf() !== this.tier || (this.mobile() ? phonePainting : fullPainting) !== this.size
  }

  syncTier(): void {
    if (this.fill || this.isReleasing || this.waitingForCover) return
    const want = this.tierOf(), size = this.mobile() ? phonePainting : fullPainting
    if (want !== this.tier || size !== this.size) {
      this.tier = want
      this.size = size
      this.buildTier()
    }
    else if (this.plane && this.widest !== archFarPixels.value) this.sizePlane(this.plane)
  }

  /** Free the unseen side's worker for the crossing. A finished picture can stay. */
  giveUp(): void {
    this.queue.giveUp(this)
    this.steps = null
    this.requestId++
    if (!this.ready && !this.pendingWorld) this.requested = ''
  }

  /** Start generating the destination now. Call when a player is near and looking; `update` calls it too. */
  prepare(): void {
    this.wanted = true
    if (this.dest) this.request()
    this.queue.next(this)
  }

  /**
   * Once a frame, before the world is drawn. `nearArchPose` is the face of this world's arch the
   * viewer is on, its `n` toward them (`archFacePose`). Out of range or out of view this returns at
   * once and the opening is not drawn.
   */
  update(camera: THREE.PerspectiveCamera, nearArchPose: PortalPose, dt: number, hidden = false): void {
    if (this.disposed) return
    const mesh = this.apertureMesh, lost = this.lost
    this.lost = true // until this update comes to where it is seen from
    showsSky(this, false)
    this.syncTier()
    if (!this.dest) { mesh.visible = false; return }
    this.site ??= this.given ?? STAND_IN
    this.still = this.crossingIn !== null && this.crossingIn < FAR_QUIET_SECONDS
    this.stepDay()
    // On entering a different world the old picture can be the ground we now stand on.
    // Only a face already in sight needs its horizon at once. The other takes ordinary steps.
    if (!this.ownQueue && this.phase === 'swap' && !hidden && !this.replacingPlanet) {
      while (this.daySteps) this.stepDay()
      this.horizon(keyOf(this.dest, this.given) + '@' + (this.hour ?? ''))
      this.dim = 1
    }
    this.shimmerAge = Math.min(SHIMMER_SECONDS, this.shimmerAge + dt)

    if (hidden) {
      mesh.visible = false
      this.sinceRender = FAR_LOW_RATE_INTERVAL
      this.prepare()
      this.pump()
      this.advance(dt)
      this.matchGrades()
      if (this.tier === FAR_VIEW_PAINTED) {
        this.placeFar(this.site)
        this.takeSettings()
        this.uHaze.value = this.haze
        this.trimGround(this.farP.y + H / 2, FAR_PICTURE_BACK)
        this.paintLayers(dt, false, this.shownFront !== this.front)
      } else this.fadeOn(dt)
      return
    }
    const near = orthonormalPortalFrame(nearArchPose.n, nearArchPose.up)
    const p = nearArchPose.p
    this.uR.value.fromArray(near.right); this.uU.value.fromArray(near.up); this.uN.value.fromArray(near.n)
    mesh.position.set(p[0], p[1], p[2])
    this.m4.makeBasis(this.uR.value, this.uU.value, this.uN.value)
    mesh.quaternion.setFromRotationMatrix(this.m4)

    const eye = camera.getWorldPosition(this.eye)
    const dx = eye.x - p[0], dy = eye.y - p[1], dz = eye.z - p[2]
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const range = archFarRange.value
    // At the far end of its range the opening grows from its middle to its rim, at rest at both ends. How far off the
    // eye is says all of it, so it is the same coming, going or turning round. The picture keeps to the screen and is not stretched.
    const grown = this.fill > 0 ? 1 : Math.min(1, Math.max(0, (range - dist) / (range * FAR_GROWS)))
    mesh.scale.setScalar(Math.max(grown * grown * (3 - 2 * grown), 1e-3))
    mesh.updateMatrixWorld()
    const front = dx * near.n[0] + dy * near.n[1] + dz * near.n[2]
    if (this.releasing > 0) {
      this.releasing += Math.min(dt, 0.1) / this.releaseSeconds
      const k = Math.min(1, this.releasing)
      this.dissolve = k * k * (3 - 2 * k)
      if (this.releasing >= 1) { this.releasing = 0; this.fill = 0; this.dissolve = 0 }
    }
    const filling = this.fill > 0, began = filling && !this.held
    const following = this.following = filling && this.tier !== FAR_VIEW_PAINTED && (this.driveOn || (this.releasing > 0 && this.following))
    if (filling !== this.held) this.hold(filling)
    // Beside the opening and level with the stone's depth, the ring hides it: nothing to show or draw.
    const inJamb = !filling && front < 1.5 && archRingGap(dx * near.right[0] + dy * near.right[1] + dz * near.right[2], dx * near.up[0] + dy * near.up[1] + dz * near.up[2]) < 0
    const inRange = following || (dist < range && (front > 0 || filling) && !inJamb)
    mesh.visible = inRange
    mesh.frustumCulled = !filling
    if (!inRange) return
    if (!filling) {
      this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem)
      this.sphere.center.set(p[0], p[1], p[2])
      if (!this.frustum.intersectsSphere(this.sphere)) return
    }
    showsSky(this, true)

    this.prepare()
    this.pump()
    this.advance(dt)
    this.matchGrades()

    // The far arch's frame on the face the driver comes out of, and the turn that carries a sight line through: -n in, +n out, up to up.
    const far = this.placeFar(this.site), fp = this.site.pose.p
    // The driver's left is +right of the far arch: a sight line through the opening turns half round.
    this.marker?.position.copy(this.farP).addScaledVector(this.farN, 30).addScaledVector(this.farR, 8).addScaledVector(this.farU, -H / 2)
    const r1 = near.right, u1 = near.up, n1 = near.n, r2 = far.right, u2 = far.up, n2 = far.n
    const t = this.turn.elements // column major: turn = -r2 r1^T + u2 u1^T - n2 n1^T
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) t[c * 3 + r] = -r2[r] * r1[c] + u2[r] * u1[c] - n2[r] * n1[c]

    const fill = filling && front < HOLD_AT_ONCE ? 1 : Math.min(1, Math.max(0, this.fill))
    this.uFill.value = fill
    this.uDissolve.value = Math.min(1, Math.max(0, this.dissolve))
    this.uGrain.value = (this.uGrain.value + 5.588238) % 64
    this.uHoldDepth.value = this.sheetDistance > 0 ? this.sheetDistance : dist + HOLD_BEHIND
    this.uDim.value = this.dim
    this.uGlow.value.copy(this.glow)
    {
      const age = this.shimmerAge / SHIMMER_SECONDS, on = this.uShimmer.value.set(0, 0, age, Math.min(1, age * 12) * (1 - age) * (1 - age) * archShimmer.value * FarPool.left(this.crossingIn))
      if (on.w > 0) {
        const s = this.v.copy(this.shimmerAt).sub(mesh.position), x = s.dot(this.uR.value), y = s.dot(this.uU.value) - ARCH_RING_CENTRE_Y
        const k = Math.min(1, ARCH_RING_RADIUS * SHIMMER_WITHIN / Math.max(Math.hypot(x, y), 1e-3))
        on.x = x * k; on.y = y * k + ARCH_RING_CENTRE_Y
      }
    }
    this.uHaze.value = this.haze
    this.takeSettings()
    // The picture holds the far world's light at the far world's own exposure. Divided by this
    // world's exposure here, the main scene's tone mapping multiplies it back: what reaches the
    // screen is the far world exposed and tone mapped exactly as the game shows it from inside.
    const exposure = this.renderer.toneMappingExposure > 1e-3 ? this.renderer.toneMappingExposure : 1
    this.uGain.value = archFarExposure.value / exposure
    // In a painted picture the far sea lies still: its pieces are painted some frames apart, and one light gives way to another on the same water.
    if (this.tier !== FAR_VIEW_PAINTED) this.uTime.value += dt

    // The eye carried through the arch: (a, b, c) in the near frame is (-a, b, -c) in the far frame.
    const a = dx * r1[0] + dy * r1[1] + dz * r1[2], b = dx * u1[0] + dy * u1[1] + dz * u1[2]
    const depth = following ? front : Math.max(front, MIN_EYE)
    const sill = this.farP.y - H / 2, radius = this.farRadius
    // This world draws its arch on a round planet, lower than its flat place and leaning away. The
    // sight lines are the screen's own, so the far eye is set to see the far sill where the near
    // one is drawn. While the picture fills the screen the height found last is kept; once it follows
    // the camera that eases away, for from there on the two worlds' heights are to be the same.
    copyCurveState(this.bendNear)
    this.bendNear.x = eye.x; this.bendNear.y = eye.z
    if (!this.curve) this.bendNear.z = 0
    this.pivot.set(p[0], p[1], p[2])
    if (!filling && front > 1) {
      const foot = Math.min(ARCH_SILL_HALF_WIDTH, Math.max(-ARCH_SILL_HALF_WIDTH, a)), q = this.drawnNear(p, r1, u1, foot, -H / 2)
      const fall = -q.y / Math.max(Math.hypot(q.x, q.z), 1e-3), flat = Math.hypot(a - foot, depth)
      this.lift = farEyeOverSill(fall, flat, radius, sill) - (b + H / 2)
      this.lines.nearSill = fall
    } else if (following) this.lift = Math.abs(this.lift) < 1e-3 ? 0 : this.lift * Math.exp(-Math.min(dt, 0.1) * LIFT_EASE)
    const over = b + H / 2 + this.lift
    this.lines.eyeOverSill = over
    Object.assign(this.lines, farLines(over, depth, this.front ? ARCH_DECK_BACK : ARCH_DECK_FRONT, radius, sill))
    this.farEye.set(fp[0], sill + over, fp[2]).addScaledVector(this.farR, -a).addScaledVector(this.farN, -depth)
    this.farLook.set(0, 0, -1).transformDirection(camera.matrixWorld).applyMatrix3(this.turn).normalize()
    this.looks.extractRotation(camera.matrixWorld).premultiply(this.m4.setFromMatrix3(this.turn))
    this.lens.copy(camera.projectionMatrix)
    this.lost = lost
    const speed = dt > 0 && Number.isFinite(this.lastEye.x) ? Math.min(60, Math.hypot(a - this.lastEye.x, b - this.lastEye.y, depth - this.lastEye.z) / dt) : 0
    this.lastEye.set(a, b, depth)
    this.pool.step(dt, archShimmer.value, {
      coming: this.crossingIn, held: filling, off: Math.hypot(depth, Math.max(0, Math.hypot(a, b - ARCH_RING_CENTRE_Y) - ARCH_RING_RADIUS)), speed,
      left: 1 - this.shimmerAge / SHIMMER_SECONDS, calm: this.lessMotion?.matches === true,
    })
    const poolLean = this.poolApproachLean > 0 ? Math.max(this.pool.lean, this.poolApproachLean) : this.pool.lean
    const poolMirror = this.poolApproachLean > 0 && this.pool.mirror <= 0 ? 0.002 : this.pool.mirror
    this.uPool.value.set(poolLean, poolMirror); this.uPoolBeat.value.fromArray(this.pool.beat)
    const rows = this.renderer.getDrawingBufferSize?.(this.v2d.set(0, 0)).y
    this.uPoolGrain.value = rows ? 2 * Math.max(Math.hypot(a, b, depth), 1) / (camera.projectionMatrix.elements[5] * rows) : 0.05
    this.mirrorSky(exposure)
    this.setSky(camera, this.v.set(-dx, -dy, -dz), filling)
    const turned = this.shownFront !== this.front
    // Every line of sight goes through the opening, under its crown, until the view is held over the screen.
    this.trimGround(sill + (filling ? Math.max(H, over) : H), Math.max(FAR_PICTURE_BACK, filling ? Math.hypot(a, depth) : 0))

    if (this.tier === FAR_VIEW_PAINTED) {
      // What the opening's shader needs to find each layer's land from this eye. A point y metres
      // up a planet of radius R is drawn as if every height were 1 + y / R times smaller, so both
      // eyes' heights are given in that measure.
      const k = Number.isFinite(radius) ? 1 + sill / radius : 1, held = Math.max(over, 0.05)
      this.uView.value.set(a, held / k, depth, horizonFall(held, radius, sill))
      this.uPainter.value = FAR_PICTURE_EYE / k
      // Land of another world, or seen from the other side. An eye resting in the doorway may sway across
      // its plane many times a second: it is not begun again within half a second. A car on its way in
      // does not hold this up, or it would drive into a picture without land; a new world still
      // building round a driver who has just come out does.
      this.paintLayers(dt, filling, turned)
      return
    }
    this.fadeOn(dt)
    this.sinceRender += dt
    if (this.tier === FAR_VIEW_LOW_RATE && this.sinceRender < FAR_LOW_RATE_INTERVAL && !this.paintDirty && !turned && !began && !following) return
    const cam = this.windowCam
    cam.position.set(0, sill + over, 0).addScaledVector(this.farR, -a).addScaledVector(this.farN, -depth)
    // Looking out along the exit's normal: camera x is n x up (which is -right), y is up, z is -n.
    // A picture that follows the camera looks where the camera looks, and its window is the screen: the
    // opening's shader then reads it by the camera's own axes.
    if (following) {
      camera.matrixWorld.extractBasis(this.uR.value, this.uU.value, this.uN.value)
      this.uR.value.normalize(); this.uU.value.normalize(); this.uN.value.normalize()
      this.m4.makeBasis(this.v.copy(this.uR.value).applyMatrix3(this.turn), this.v2.copy(this.uU.value).applyMatrix3(this.turn), this.v3.copy(this.uN.value).applyMatrix3(this.turn))
    } else this.m4.makeBasis(this.v.copy(this.farR).negate(), this.farU, this.v2.copy(this.farN).negate())
    cam.quaternion.setFromRotationMatrix(this.m4)
    cam.updateMatrixWorld()
    // The window, as tangents from straight through the opening: what the sheet covers as it is
    // drawn, and as the far view fills the screen, the screen's own reach.
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity
    // And where the screen has it, in pixels, for how many of them the picture needs. Held over the
    // screen it takes all it has, and so it does for a stand-in renderer, which has no screen.
    let whole = filling
    const screen = this.renderer.getDrawingBufferSize?.(this.v2d.set(0, 0)), lens = camera.projectionMatrix.elements, nine = this.nine
    if (!screen?.x) whole = true
    this.toScreen.setFromMatrix4(camera.matrixWorldInverse)
    if (!following && (!filling || fill < 1)) for (let i = 0; i < 9; i++) {
      const x = ((i % 3) - 1) * WW / 2, y = (Math.floor(i / 3) - 1) * HH / 2, q = this.drawnNear(p, r1, u1, x, y)
      const seen = this.v2.copy(q).applyMatrix3(this.toScreen), ahead = -seen.z
      let toward = -(q.x * n1[0] + q.y * n1[1] + q.z * n1[2]), tx = q.x * r1[0] + q.y * r1[1] + q.z * r1[2], ty = q.x * u1[0] + q.y * u1[1] + q.z * u1[2]
      if (toward < MIN_EYE) { toward = depth; tx = x - a; ty = y - b }
      left = Math.min(left, tx / toward); right = Math.max(right, tx / toward); top = Math.max(top, ty / toward); bottom = Math.min(bottom, ty / toward)
      if (whole || ahead < 0.2) { whole = true; continue }
      nine[i * 4] = tx / toward; nine[i * 4 + 1] = ty / toward
      nine[i * 4 + 2] = lens[0] * seen.x / ahead * screen!.x / 2; nine[i * 4 + 3] = lens[5] * seen.y / ahead * screen!.y / 2
    }
    // A low rate picture is read until the next one: it takes in what the opening will uncover by then.
    const pad = WINDOW_PAD + (this.tier === FAR_VIEW_LOW_RATE ? Math.min(0.35, speed * FAR_LOW_RATE_INTERVAL * 1.3 / Math.max(depth, 1)) : 0)
    // And what a sight line that leans on the opening's surface sees past its edge.
    const lean = poolLean * POOL_STEEPEST
    const px = (right - left) * pad + lean, py = (top - bottom) * pad + lean
    left -= px; right += px; top += py; bottom -= py
    if (fill > 0) {
      const box = following ? this.screenReach(camera, this.uR.value.toArray(), this.uU.value.toArray(), this.uN.value.toArray(), FILL_PAD) : this.screenReach(camera, r1, u1, n1, FILL_PAD)
      if (box && (fill >= 1 || following)) { left = box[0]; right = box[1]; top = box[2]; bottom = box[3] }
      else if (box) { left = Math.min(left, box[0]); right = Math.max(right, box[1]); top = Math.max(top, box[2]); bottom = Math.min(bottom, box[3]) }
      else { const s = 1 + fill * FILL_WINDOW; left = (-WW / 2 * s - a) / depth; right = (WW / 2 * s - a) / depth; top = (HH / 2 * s - b) / depth; bottom = (-HH / 2 * s - b) / depth }
    } else if (this.tier === FAR_VIEW_LIVE) {
      // Close to, the screen shows less than the whole sheet: the picture's pixels go to what it shows.
      const box = this.screenReach(camera, r1, u1, n1, SCREEN_PAD)
      if (box && Math.min(right, box[1]) - Math.max(left, box[0]) > 0.02 && Math.min(top, box[2]) - Math.max(bottom, box[3]) > 0.02) {
        left = Math.max(left, box[0]); right = Math.min(right, box[1]); top = Math.min(top, box[2]); bottom = Math.max(bottom, box[3])
      }
    }
    const reach = drawnAt(radius, sill, depth).run, near0 = filling ? OPEN_NEAR : Math.max(0.12, reach - Math.min(SILL_OVERLAP, reach * 0.5))
    cam.setWindow(left * near0, right * near0, top * near0, bottom * near0, near0)
    this.uWin.value.set(1 / (right - left), 1 / (top - bottom), left, top)
    const plane = this.plane!, size = this.drawnSize
    if (whole) { size[0] = plane.width; size[1] = plane.height } else farPictureFit(nine, right - left, top - bottom, [plane.width, plane.height], size)
    plane.viewport.set(0, 0, size[0], size[1])
    this.uPart.value.set(size[0] / plane.width, size[1] / plane.height, 0.5 / size[0], 0.5 / size[1])
    this.draw(() => {
      this.renderer.setRenderTarget(plane)
      this.renderer.render(this.scene, cam)
    })
    {
      // Read back after the draw, in which three settles which way the depth runs.
      const e = cam.projectionMatrix.elements, whole = cam.coordinateSystem === THREE.WebGPUCoordinateSystem || (cam as unknown as { reversedDepth?: boolean }).reversedDepth === true
      this.uPlaneDeep.value.set((whole ? 1 : 2) / e[14], (whole ? e[10] : e[10] - 1) / e[14])
    }
    this.stats.renders++
    this.stats.drawnWide = size[0]; this.stats.drawnHigh = size[1]
    this.sinceRender = 0
    this.paintDirty = false
    this.shownFront = this.front
  }

  /**
   * A frame that keeps motion is about to show the picture: where the far world's camera stands in it and
   * where it stood in the last. All in the far world, where a crossing is no jump: that carries this world's
   * camera and the opening together, and the eye beyond stays where it was. From one frame drawn to the next,
   * however many updates lie between: a paused world is drawn again without one, and there nothing has moved.
   * Nor has it where the last frame did not show it.
   */
  private roll(frame: number): void {
    if (frame === this.rolledFrame) return
    // What is redrawn less often than the screen is seen from where it was drawn.
    const now = this.looks.setPosition(this.tier === FAR_VIEW_PAINTED ? this.farEye : this.windowCam.position), was = this.looked
    if (this.lost || this.v.setFromMatrixPosition(now).distanceTo(this.v2.setFromMatrixPosition(was)) > FAR_LEAP) { was.copy(now); this.lensWas.copy(this.lens) }
    this.uNow.value.copy(this.lens)
    this.uWas.value.copy(was).invert().multiply(now).premultiply(this.lensWas)
    was.copy(now); this.lensWas.copy(this.lens)
    this.rolledFrame = frame; this.lost = false
  }

  /**
   * What the opening's surface has to mirror: this world's sky and sun, exposed as this frame is. The lamp
   * (Environment.ts) has the sky's light spread over all of it. The sky itself is brighter, most at the horizon,
   * and deeper in colour, which is read off the game's own frame of a clear day. On a world with next to no sky the
   * ring's own light is there, for a surface that nothing lights could not be seen. None in a bare test scene.
   */
  private mirrorSky(exposure: number): void {
    if (!this.skyLamp?.parent && this.lampLook-- <= 0) {
      const lamps = this.apertureMesh.parent?.children
      this.skyLamp = (lamps?.find(o => (o as THREE.HemisphereLight).isHemisphereLight) as THREE.HemisphereLight | undefined) ?? null
      this.sunLamp = (lamps?.find(o => (o as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight | undefined) ?? null
      this.lampLook = this.skyLamp ? 0 : 120
    }
    const lamp = this.skyLamp, sun = this.sunLamp, horizon: THREE.Color = this.uPoolHorizon.value, high: THREE.Color = this.uPoolSky.value
    if (!lamp) return
    horizon.copy(lamp.color).multiplyScalar(lamp.intensity / Math.PI * exposure * HORIZON_GAIN)
    const bright = brightness(horizon)
    deeper(horizon, horizon, HORIZON_DEEP)
    if (bright < HORIZON_LEAST) horizon.add(this.tint.copy(this.glow).multiplyScalar((HORIZON_LEAST - bright) / Math.max(brightness(this.glow), 1e-3)))
    else if (bright > HORIZON_MOST) horizon.multiplyScalar(HORIZON_MOST / bright)
    deeper(high, horizon, ZENITH_DEEP).multiplyScalar(ZENITH_SHARE)
    const shine: THREE.Color = this.uPoolShine.value, way = this.v
    if (!sun) { shine.setRGB(0, 0, 0); return }
    way.copy(sun.position).sub(sun.target.position).normalize()
    this.uPoolSun.value.set(way.dot(this.uR.value), way.dot(this.uU.value))
    // Its colour, and no brighter than a full day's: a moon's glint is a faint one.
    shine.copy(sun.color).multiplyScalar(sun.intensity * exposure / Math.PI)
    shine.multiplyScalar(1 / Math.max(shine.r, shine.g, shine.b, 1))
  }

  /** The far arch's frame on the face the driver comes out of, in the far scene, whose origin is that arch's ground point: small numbers, exact at any world size. */
  private placeFar(site: ArchSite): { right: readonly number[]; up: readonly number[]; n: readonly number[] } {
    const exit = archExitPose(site.pose, this.front), far = orthonormalPortalFrame(exit.n, exit.up), p = site.pose.p
    this.farR.fromArray(far.right); this.farU.fromArray(far.up); this.farN.fromArray(far.n)
    this.farP.set(0, p[1], 0)
    this.uTile.value.set(p[0], p[2], this.uTile.value.z)
    return far
  }

  /**
   * Change between the opening in its frame and the held view over the screen. The opening's mesh
   * stays visible, on no layer, so that its two passes are drawn and it is not.
   */
  private hold(on: boolean): void {
    this.held = on
    this.heldMesh.visible = this.wipeMesh.visible = on
    if (on) this.apertureMesh.layers.disableAll()
    else this.apertureMesh.layers.set(0)
  }

  /**
   * Where this world draws the point (x, y) of its opening, from the eye: bent round the planet as
   * the stone is, which leans as one piece about the opening's centre (curve.ts, `world.rigidCurve`).
   */
  private drawnNear(p: readonly number[], r: readonly number[], u: readonly number[], x: number, y: number): THREE.Vector3 {
    const at = this.v3.set(p[0] + r[0] * x + u[0] * y, p[1] + r[1] * x + u[1] * y, p[2] + r[2] * x + u[2] * y)
    if (this.bendNear.z > 0) {
      if (rigidCurve.value) at.applyMatrix4(rigidCurveMatrix(this.bendNear, this.pivot, this.rigid))
      else at.add(curveOffsetAt(this.bendNear, at.x, at.y, at.z, this.v2) as THREE.Vector3)
    }
    return at.sub(this.eye)
  }

  /**
   * How far the screen's four corners reach, as tangents from straight through the opening: left,
   * right, top, bottom, `pad` of the screen past its edge. Null when a corner's sight line does not
   * go through.
   */
  private screenReach(camera: THREE.PerspectiveCamera, r1: readonly number[], u1: readonly number[], n1: readonly number[], pad: number): [number, number, number, number] | null {
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity
    for (let i = 0; i < 4; i++) {
      const d = this.v2.set(i & 1 ? 1 : -1, i & 2 ? 1 : -1, 0.5).applyMatrix4(camera.projectionMatrixInverse).normalize().transformDirection(camera.matrixWorld)
      const toward = -(d.x * n1[0] + d.y * n1[1] + d.z * n1[2])
      if (toward < 0.08) return null
      const x = (d.x * r1[0] + d.y * r1[1] + d.z * r1[2]) / toward, y = (d.x * u1[0] + d.y * u1[1] + d.z * u1[2]) / toward
      left = Math.min(left, x); right = Math.max(right, x); top = Math.max(top, y); bottom = Math.min(bottom, y)
    }
    const px = (right - left) * pad, py = (top - bottom) * pad
    const box = this.box
    box[0] = left - px; box[1] = right + px; box[2] = top + py; box[3] = bottom - py
    return box
  }

  /**
   * Covered preparation: draws the far scene once into this tier's picture, so its pipelines exist
   * before a player can see the arch, and works out the whole of a sky still on its way. Call during
   * world entry and behind the settings veil. Nothing is spread over frames here: what the cover
   * lifts on is whole and at rest, if the far ground has come.
   */
  warm(): void {
    if (this.disposed) return
    this.still = false
    this.takeSettings()
    if (this.dest) do this.stepDay(); while (this.daySteps || this.shadeDue())
    if (this.placed) this.showDay()
    this.rest()
    const ground = this.ground.visible, sheet = this.sheet.visible, painted = this.tier === FAR_VIEW_PAINTED
    this.showGround(true)
    this.sheet.visible = true
    try {
      if (painted) {
        if (this.site) this.placeFar(this.site)
        this.uHaze.value = this.haze
        this.paintWhole()
        // A piece of the spare light, which is laid in by a pipeline of its own.
        this.startPaint(true)
        this.paintPiece()
      } else this.draw(() => { this.renderer.setRenderTarget(this.plane); this.renderer.render(this.scene, this.windowCam) })
    } finally { this.stopPaint(); this.showGround(ground); this.sheet.visible = sheet }
    this.paintDirty = !(painted && ground)
    if (painted && ground) { this.land = this.uLand.value = 1; this.shownFront = this.front; this.sincePaint = 0 }
  }

  private showGround(shown: boolean): void { this.ground.visible = this.fine.visible = this.deck.visible = this.standing.visible = shown }

  /** Draw no more of the coarse ground than can be seen from a height `eye`, `off` metres from the arch. The numbers change, never the buffers. */
  private trimGround(eye: number, off: number): void {
    const extent = this.extent
    if (!extent) return
    const { from, to } = farGroundRings(extent, eye, off, this.farRadius), first = farRingIndices(from), count = farRingIndices(to) - first
    this.ground.geometry.setDrawRange(first, count)
    this.stats.groundTriangles = count / 3 + (FAR_FINE_SIDE - 1) * (FAR_FINE_SIDE - 1) * 2
  }

  /** The opening and the held view, for the game's covered precompile of the main scene. */
  precompileMeshes(): Iterable<THREE.Mesh> { return [this.apertureMesh, this.heldMesh, this.wipeMesh] }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    opens(this, false)
    this.apertureMesh.removeFromParent()
    if (this.ownQueue) this.queue.dispose()
    else this.queue.giveUp(this)
    this.steps = this.daySteps = null
    this.stopPaint()
    this.plane?.dispose(); this.layers?.dispose(); this.spare?.dispose(); this.puffs.dispose()
    ;(this.copy.material as THREE.Material).dispose(); (this.puffsDraw.material as THREE.Material).dispose()
    this.endPrePassSkip?.()
    for (const m of [this.apertureMesh, this.heldMesh, this.wipeMesh]) (m.material as THREE.Material).dispose()
    this.apertureMesh.geometry.dispose()
    for (const m of [this.ground, this.fine, this.sheet, this.deck, this.standing]) { m.geometry.dispose(); (m.material as THREE.Material).dispose() }
    this.skyTex.dispose(); this.openSky.dispose(); this.depthTex.dispose(); this.gradeTex.dispose()
    this.airTex.through.dispose(); this.airTex.shade.dispose(); this.airTex.glow.dispose()
    this.shade.dispose(); this.planets.dispose()
  }

  // -------------------------------------------------------------------------------------
  // Generation
  // -------------------------------------------------------------------------------------

  private request(): void {
    const dest = this.dest, site = this.given
    if (!dest || this.holdGround) return
    const key = keyOf(dest, site) + '@' + (this.hour ?? '')
    if (this.requested === key) return
    this.requested = key
    this.stats.generations++
    const id = ++this.requestId
    if (!this.useWorker) { this.fallBack(); return }
    this.queue.send(this, { kind: 'farWorld', id, dest, ...(site ? { site } : {}), ...(this.hour === undefined ? {} : { hour: this.hour }) }, data => {
      if (id !== this.requestId || this.disposed) return
      if (!data || 'error' in data) { this.fallBack(); return }
      this.stats.generationMs = data.ms
      this.pendingWorld = { key, world: data.world, mesh: data.mesh, fine: data.fine, deck: data.deck, rows: data.rows }
    })
  }

  /** The worker failed: generate in slices instead, from the start. */
  private fallBack(): void {
    if (!this.dest || this.disposed) return
    this.stats.sliced = true
    this.steps = { key: this.requested, gen: farWorldSteps(this.dest, this.hour, undefined, this.given ?? undefined) }
  }

  /** A few milliseconds of sliced generation, where there is no worker. */
  private pump(): void {
    const s = this.steps
    if (!s) return
    const start = performance.now()
    while (performance.now() - start < SLICE_MS) {
      const r = s.gen.next()
      if (!r.done) continue
      this.steps = null
      const { site } = r.value, [cx, , cz] = site.pose.p
      if (s.key === this.requested && this.dest) {
        const mesh = buildFarMesh(r.value, cx, cz), fine = buildFarFineMesh(r.value, cx, cz, site), deck = buildFarDeck(r.value, site)
        this.pendingWorld = { key: s.key, world: r.value, mesh, fine, deck, rows: farWorldRows(r.value, mesh, fine, deck, farPlanetRadius(farRecipe(this.dest))) }
      }
      return
    }
  }

  // -------------------------------------------------------------------------------------
  // What is on show
  // -------------------------------------------------------------------------------------

  /** Dim, swap and clear. The opening always shows something true of the destination. */
  private advance(dt: number): void {
    const step = Math.min(dt, 0.1)
    const toward = (v: number, target: number, rate: number) => (v < target ? Math.min(target, v + rate * step) : Math.max(target, v - rate * step))
    const key = keyOf(this.dest!, this.given) + '@' + (this.hour ?? '')
    const arrived = this.pendingWorld !== null && this.pendingWorld.key === key
    // The day for the place shown next is worked out: it waits, or is on show already.
    const whole = this.daySteps === null && this.dayFor?.site === this.nextSite() && !this.shadeDue()
    if (whole && this.day && !arrived && this.phase !== 'swap') {
      // For land on show already: its sun has moved on, and the light slides after it. One slide at a time.
      if (!this.placed) this.showDay()
      else if (!this.still && this.fade >= 1 && !this.painting) this.showDay(true)
    }
    if (this.phase === 'swap') {
      // A driver watching the directory change keeps the whole old day until the new one stands.
      if (this.replacingPlanet) {
        if (!arrived || !whole) return
        this.skyKey = key
        this.load()
        this.haze = 0
        this.phase = 'show'
        return
      }
      this.dim = toward(this.dim, 0.1, 5)
      if (this.dim <= 0.1 && whole) {
        // The destination's sky and horizon: instant, no terrain needed. Until the coarse copy brings
        // its own site, only that shows, and any upright pose will do for it. The world that was on
        // show keeps its own to the last.
        this.horizon(key)
      }
    } else if (this.phase === 'wait') {
      this.dim = toward(this.dim, 0.5, 2)
      // A painted picture cannot clear gradually, and a view that takes its pose from the arriving world turns as it loads: both dim first.
      if (arrived && (this.tier === FAR_VIEW_PAINTED || !this.given)) this.phase = 'dip'
      else if (arrived && whole) { this.load(); this.phase = 'show' }
    } else if (this.phase === 'dip') {
      this.dim = toward(this.dim, 0.1, 4)
      if (this.dim <= 0.1 && whole) { this.load(); if (this.tier === FAR_VIEW_PAINTED) this.haze = 0; this.phase = 'show' }
    } else if (this.phase === 'show') {
      this.dim = toward(this.dim, 1, 2.2)
      const before = this.haze
      this.haze = toward(this.haze, 0, 1.3)
      if (this.haze !== before && this.tier !== FAR_VIEW_PAINTED) this.paintDirty = true
      if (this.dim >= 1 && this.haze <= 0 && (this.tier !== FAR_VIEW_PAINTED || this.land >= 1)) this.phase = 'idle'
    }
  }

  private horizon(key: string): void {
    this.stopPaint()
    this.site = this.given ?? STAND_IN
    this.shadeLand = null
    this.shade.hide()
    this.showDay()
    this.showGround(false)
    this.sheet.visible = false
    this.land = this.uLand.value = 0
    this.rows = [FAR_ROWS_LEVEL, FAR_ROWS_LEVEL]
    this.haze = 1
    this.skyKey = key
    this.worldKey = ''
    this.plants = null
    this.phase = 'wait'
  }

  private get replacingPlanet(): boolean {
    return this.phase === 'swap' && this.crossingIn === null && !this.fill && !!this.worldKey &&
      this.dayShown?.dest.recipe === this.dest?.recipe && this.dayShown?.dest.seed !== this.dest?.seed
  }

  /** The far arch's place in the world shown next: the stand-in's while one world gives way to another, the arriving ground's own from the moment it has come. */
  private nextSite(): ArchSite {
    if (this.phase === 'swap' && !this.replacingPlanet) return this.given ?? STAND_IN
    return this.given ?? this.pendingWorld?.world.site ?? this.site ?? STAND_IN
  }

  /**
   * One step toward the next sky, light and haze. If the destination, its place or a setting they
   * follow has changed since the first step, they are begun again: what was done is for another day.
   * A new sun alone does that only until the place has a day on show. After that the one under way is
   * finished and shown, and the next begins from the newest sun: a day can be a minute long, and
   * begun again at each new sun none would ever be whole. Such a day waits until a crossing is over.
   */
  private stepDay(): void {
    const dest = this.dest!, site = this.nextSite(), { sun, hour } = this, plain = unposted(this.plain()), tone = shownTone(plain), strength = archFarAir.value, was = this.dayFor
    const here = this.dayShown?.dest === dest && this.dayShown.site === site, busy = this.daySteps !== null || this.day !== null
    if (here && this.still) {
      // Land still on its way comes in all the same, and not without its shade.
      if (this.pendingWorld && !this.daySteps) this.stepShade()
      return
    }
    if (!was || was.dest !== dest || was.site !== site || was.hour !== hour || was.plain !== plain || was.tone !== tone || was.strength !== strength || (was.sun !== sun && !(here && busy))) {
      this.dayFor = { dest, site, sun, hour, plain, tone, strength, asked: was && was.sun !== sun ? this.sunAsked : performance.now() }
      this.day = null
      const [x, y, z] = site.pose.p
      this.daySteps = farDaySteps(farRecipe(dest), {
        hour, sun: sun ?? undefined, place: site === STAND_IN ? undefined : [x, z], plain, eye: y - H / 2 + FAR_DRIVER_EYE, strength,
      }, this.dayTables)
    }
    if (!this.daySteps) { this.stepShade(); return }
    const step = this.daySteps.next()
    if (step.done) { this.day = step.value; this.daySteps = null }
  }

  /**
   * The land shown next and the light on it, where its hills' shade is not worked out yet: under the
   * day that waits to be shown, or the one on show. Null: nothing to do, as wherever hills take no light.
   */
  private shadeDue(): { heights: Float32Array; size: number; key: readonly number[] } | null {
    const next = this.pendingWorld?.world, land = next ? { heights: next.shade, size: next.size } : this.phase === 'show' || this.phase === 'idle' ? this.shadeLand : null
    if (!land) return null
    const { key, casts, shadeDeep: deep } = this.day?.sky.light ?? { key: this.dayNow.at.key, casts: this.dayNow.at.casts[0], shadeDeep: this.dayNow.at.shadeDeep[0] }
    return farHill(key, casts, deep)[0] > 0 && !this.shade.has(land.heights, key) ? { ...land, key } : null
  }

  /** One stage of that shade. It is shown with its day or its land; where both are on show already, as when a setting brings it, as soon as it is whole. */
  private stepShade(): void {
    const due = this.shadeDue()
    if (!due) return
    const radius = farPlanetRadius(farRecipe(this.dest!))
    this.shade.step(due.heights, due.key, due.size, Number.isFinite(radius) && radius > 0 ? 1 / radius : 0)
    if (this.pendingWorld || this.day || !this.shade.has(due.heights, due.key)) return
    this.shade.show(due.heights, false)
    this.lightAnew()
  }

  /** True where the frame gets no colour grade: a bare scene, or a quality level without the post chain. */
  private plain(): boolean {
    // Diagnostics can disconnect the chain without changing the quality profile.
    if (!this.graded()) return true
    const now = qualityLevel.value * 8 + qualityProfile.value
    if (now !== this.plainAt) { this.plainAt = now; this.plainNow = qualityBudget().postTier === 'off' }
    return this.plainNow
  }

  /**
   * Show the far world in its own colours through this world's grade. Both are read again each frame:
   * the moment the worlds change places behind the held view they are one and the same, and the picture
   * must stand still through it. A few milliseconds when either has changed, else nothing.
   */
  private matchGrades(): void {
    const plain = this.plain(), [here, there] = this.gradeNow, tone = frameTone()
    worldGrade(this.gradeKind, this.gradeLook, plain, there, shadowToeNow(own('post.shadowToe', 0.7), this.openSunY))
    // At handover keep the tenth already on screen. At 0.34 the picture may still be
    // using 0.4 while rounding from the departing night's zero would give 0.3.
    if (this.fill && this.gradeLook === own('terrain.look', -1) && this.gradeKind === own('terrain.kind', 0)) here.toe = there.toe
    frameGrade(plain, here, plain ? 0 : this.post?.shadowToe)
    if (tone === this.gradeTone && sameGrade(here, this.gradeHere) && sameGrade(there, this.gradeThere)) return
    this.gradeTone = tone
    copyGrade(here, this.gradeHere); copyGrade(there, this.gradeThere)
    this.fillGrades(gradeCube(tone, here, there))
  }

  private fillGrades(cube: Float32Array): void {
    const data = this.gradeTex.image.data as unknown as Uint16Array
    for (let i = 0; i < cube.length; i++) data[i] = THREE.DataUtils.toHalfFloat(cube[i])
    this.gradeTex.needsUpdate = true
  }

  /** The land on show, or clearing, stands where the day being worked out is for: that day only lights it anew. */
  private get placed(): boolean {
    return this.ready && (this.phase === 'show' || this.phase === 'idle') && this.dayShown !== null && this.dayShown.dest === this.dest && this.dayShown.site === this.nextSite()
  }

  /** The game's own ground and light settings, some of them the graphics level's: the picture is made anew when one has changed. */
  private takeSettings(): void {
    const detail = archFarDetail.value, share = own('light.skyReflection', 0.15), rock = own('terrain.cliffRelief', 0.35), all = own('terrain.relief', 0.2), ledges = own('terrain.cliffGeologyRelief', 1)
    const beds = geologyTier(own('terrain.cliffGeology', 1), own('terrain.cliffGeologyDetail', 2)), r = this.uRelief.value, { dayNow: { at: now }, dayWas: { at: was } } = this
    const hill = farHill(now.key, now.casts[0], now.shadeDeep[0])
    if (this.dayShown && hill.some((v, i) => v !== now.hill[i])) {
      now.hill = hill
      was.hill = farHill(was.key, was.casts[0], was.shadeDeep[0])
      if (this.fade >= 1 || this.tier === FAR_VIEW_PAINTED) this.lightScene(1)
      this.lightAnew()
    }
    if (detail === this.uDetail.value && share === this.uSkyShare.value && rock === r.x && all === r.y && ledges === r.z && beds === r.w) return
    this.uDetail.value = detail
    this.uSkyShare.value = share
    r.set(rock, all, ledges, beds)
    this.lightAnew()
  }

  /** A setting has changed the land's light and none of its shape. While one is being drawn along its slider, the painting begins again each time. */
  private lightAnew(): void {
    this.asked = performance.now()
    if (this.tier !== FAR_VIEW_PAINTED) this.paintDirty = true
    else if (this.painting) this.painting.next = 0
    else this.relight = true
  }

  /**
   * Show the day that waits, if one does: sky, light and haze together, and the picture made anew by
   * them. `slide`: from the day before, over the land that is on show; else all of it at once.
   */
  private showDay(slide = false): void {
    const { day, dayFor: shown } = this
    if (!day || !shown) return
    this.day = null
    this.dayShown = shown
    this.asked = shown.asked
    ;[this.dayWas, this.dayNow] = [this.dayNow, this.dayWas]
    readFarHour(day, this.dayNow)
    this.uDiscShape.value.set(day.sky.disc[0], SUN_DISC_EDGE * day.sky.disc[1], 40)
    this.sunsetDepth = day.sky.sunsetDepth
    this.shade.show(this.shadeLand?.heights ?? null, slide && this.dayWas.at.hill[0] > 0)
    const [x, , z] = shown.site.pose.p, recipe = farRecipe(shown.dest)
    this.sunPlace = shown.site === STAND_IN ? null : [x, z]
    this.farRadius = farPlanetRadius(recipe)
    this.gradeKind = Number(recipe.values['terrain.kind'] ?? 0); this.gradeLook = Number(recipe.values['terrain.look'] ?? -1)
    const round = Number.isFinite(this.farRadius) && this.farRadius > 0
    this.uRadius.value = round ? this.farRadius : 1e9
    this.uInvR.value = round ? 1 / this.farRadius : 0
    if (!slide) { this.rest(); this.paintDirty = true; return }
    this.fade = 0
    // The painter needs the new light now, while the opening still shows the old one.
    if (this.tier === FAR_VIEW_PAINTED) { this.relight = true; this.lightScene(1) }
  }

  /** All of it at rest: the newest day everywhere, no light still to come, no piece still to paint. */
  private rest(): void {
    this.stopPaint()
    this.relight = this.spareOn = false
    this.painted = null
    this.fade = 1
    this.uSpare.value = 0
    if (this.dayShown) { this.lightScene(1); this.lightOpening(1) }
  }

  /** The light in the far scene, `k` of the way from the last day to the newest. */
  private lightScene(k: number): void {
    const { dayWas: was, dayNow: now } = this, at = slideNumbers(was.at, now.at, k, this.lit)
    slideAir(was.air, now.air, k, this.air)
    this.airTex.through.needsUpdate = this.airTex.shade.needsUpdate = this.airTex.glow.needsUpdate = true
    slideSky(was.sky, now.sky, k, this.skyTex.image.data as Uint16Array)
    this.skyTex.needsUpdate = true
    this.uAirAt.value.set(at.sea[0], at.up[0])
    this.uSun.value.fromArray(at.sun); this.uKey.value.fromArray(at.key); this.uSunFlat.value.fromArray(at.bearing)
    this.uSunlight.value.fromArray(at.keyLight); this.uSunUp.value = at.sunUp[0]
    this.dusk.show(at)
    this.lava.show(at)
    this.uGlass.value.fromArray(at.glass)
    this.uFogToward.value.fromArray(at.toward); this.uFogAway.value.fromArray(at.away); this.uFogSide.value.fromArray(at.side)
    this.uFillSky.value.fromArray(at.fillSky); this.uFillGround.value.fromArray(at.fillGround)
    this.uRound.forEach((wave, i) => { wave.value.fromArray(at.round, i * 3) })
    this.uBelow.value.fromArray(at.below)
    this.uExpose.value = at.exposure[0]
    this.uLamps.value = at.lamps[0]
    this.uHill.value.fromArray(at.hill)
    this.shade.blend = k
  }

  /** And in the opening, which sets the sky, its sun's light, its cloud and its stars behind the land. Where they stand is `setSky`'s. */
  private lightOpening(k: number): void {
    const { dayWas: was, dayNow: now } = this, at = slideNumbers(was.at, now.at, k, this.lit)
    slideSky(was.sky, now.sky, k, this.openSky.image.data as Uint16Array)
    this.openSky.needsUpdate = true
    this.uOpenDisc.value.fromArray(at.keyLight).multiplyScalar(at.sunUp[0])
    this.uOpenSide.value.fromArray(at.side)
    this.openSunY = at.sun[1]
    this.farExposure = this.uOpenExpose.value = at.exposure[0]
    this.uClouds.value = at.clouds[0]
    this.uCloudLight.value.fromArray(at.cloudLight); this.uCloudSky.value.fromArray(at.cloudSky)
    this.uStars.value.fromArray(at.stars); this.uStarLook.value.fromArray(at.starLook); this.uStarDay.value.fromArray(at.starDay)
  }

  /** The light goes on from the last day shown toward the newest: the sky and all else in the opening, and the land with them. One not begun waits while a crossing is close. */
  private fadeOn(dt: number): void {
    if (this.fade >= 1 || (this.fade === 0 && this.still)) return
    this.fade = Math.min(1, this.fade + Math.min(dt, 0.1) / FAR_FADE_SECONDS)
    const k = this.fade * this.fade * (3 - 2 * this.fade)
    this.lightOpening(k)
    if (this.tier !== FAR_VIEW_PAINTED) { this.lightScene(k); return }
    this.uSpare.value = this.spareOn ? 1 - k : k
    if (this.fade < 1) return
    this.spareOn = !this.spareOn
    if (!this.painted) return
    const spread = this.stats.spread = { ...this.painted, seconds: (performance.now() - this.asked) / 1000 }
    this.painted = null
    if (import.meta.env.DEV) console.info(`far view: new light in ${spread.pieces} pieces, the longest ${spread.longest.toFixed(1)} ms of script and all of them ${spread.whole.toFixed(1)} ms, ${spread.seconds.toFixed(1)} s from the sun's move to the end of the fade`)
  }

  /** Put the arrived world's ground and sea into the far scene, under the day worked out for it. */
  private load(): void {
    const arrived = this.pendingWorld
    if (!arrived) return
    this.pendingWorld = null
    const { world, mesh } = arrived
    const fill = (geo: THREE.BufferGeometry, from: FarMesh) => {
      const set = (name: string, array: Float32Array | Uint8Array) => {
        const attr = geo.getAttribute(name) as THREE.BufferAttribute
        if (attr.array.length === array.length) { attr.array = array; attr.needsUpdate = true }
      }
      set('position', from.positions); set('normal', from.normals); set('farColor', from.colors); set('farRock', from.rocks)
    }
    fill(this.ground.geometry, mesh)
    this.rows = arrived.rows
    this.extent = { cell: world.cell, lowest: world.lowest, highest: world.highest, liquid: world.liquid }
    fill(this.fine.geometry, arrived.fine)
    {
      const { deck } = arrived, geo = this.deck.geometry
      for (const [name, array] of [['position', deck.positions], ['normal', deck.normals], ['farLocal', deck.local], ['farBed', deck.bed]] as const) {
        const attr = geo.getAttribute(name) as THREE.BufferAttribute
        if (attr.array.length === array.length) { attr.array = array; attr.needsUpdate = true }
      }
    }
    this.standing.geometry.dispose()
    this.standing.geometry = standingGeometry(world.standing)
    this.stats.standingTriangles = world.standing.indices.length / 3
    this.stats.baseTriangles = world.standing.baseTriangles
    this.plants = world.plants
    // The depth map drops the copy's last row and column, which repeat its first.
    const n = world.resolution, dn = FAR_WORLD_CELLS - 1, depth = this.depthTex.image.data as Uint8Array
    if (n === FAR_WORLD_CELLS) for (let z = 0; z < dn; z++) depth.set(world.depth.subarray(z * n, z * n + dn), z * dn)
    this.depthTex.needsUpdate = true
    // With the day found for that place: its sun there, and the haze for an eye at its height.
    this.site = this.given ?? world.site
    this.shadeLand = { heights: world.shade, size: world.size }
    this.shade.hide()
    this.shade.show(world.shade, false)
    if (this.dest) this.lava.read(farRecipe(this.dest))
    this.showDay()
    const kind = world.liquid.kind
    this.uKind.value.set(kind === 'water' ? 1 : 0, kind === 'lava' ? 1 : 0, kind === 'ice' ? 1 : 0, kind === 'none' ? 1 : 0)
    this.uDeep.value.setHex(world.liquid.deep); this.uShallow.value.setHex(world.liquid.shallow)
    this.uRockDark.value.setHex(world.rock.dark); this.uRockLight.value.setHex(world.rock.light)
    this.uFloor.value.setHex(world.rock.dark).lerp(new THREE.Color(world.rock.light), 0.5)
    this.uBasaltDark.value.setHex(world.rock.basaltDark); this.uBasaltLight.value.setHex(world.rock.basaltLight)
    const mineral = new THREE.Color(world.rock.accent)
    this.uMineral.value.set(mineral.r, mineral.g, mineral.b, world.recipe === 'alpine' ? 3 : world.rock.accent === 0 ? 0 : 1)
    this.uGlassy.value = world.look === LOOK_KALRAITH ? 1 : 0
    this.uSheen.value = world.look === LOOK_GLACIAL ? GLACIAL_SNOW_ROUGHNESS : 1
    this.uStill.value = world.liquid.mirror * (world.look === LOOK_ALPINE ? calmLakeOptics.skyGlare : 1)
    const beds = geologyStyle(world.look)
    this.uBeds.value.set(beds.bed, beds.tone, beds.parting, beds.cast)
    this.uSilt.value = beds.silt
    this.uInlandLava.value = world.inlandLava ? 1 : 0
    this.uTile.value.z = 1 / world.size
    this.uEdge.value = (FAR_MESH_SIDE - 1) / 2 * world.cell
    // A sea hides the ground under it by a cut in the ground's own shader: an exact shoreline at any distance.
    this.uSeaCut.value = kind === 'none' ? -1e9 : world.liquid.level
    this.sheet.visible = true
    this.sheet.position.y = kind === 'none' ? world.lowest - 1 : world.liquid.level
    this.weatherStone(world.look, this.site)
    this.showGround(true)
    this.land = 0
    this.worldKey = keyOf(this.dest!, this.given)
    this.paintDirty = true
  }

  /** The far arch's stone as its own world leaves it: archShapes.ts' body colour and archMaterial.ts' weathering. */
  private weatherStone(look: number, site: ArchSite): void {
    const base = monumentColours(look), w = ARCH_WEATHER[look] ?? ARCH_WEATHER[0], pal = paletteFor(look)
    this.uStone.value.setRGB(...farDeckStone(look))
    this.uSettle.value.setHex(w.settle)
    this.uSoil.value.setHex(pal.groundDark).lerp(new THREE.Color(pal.groundLight), 0.3).multiplyScalar(0.8)
    this.uWeather.value.set(w.settleUp, w.settleFoot, w.creep, w.settleRough)
    this.uWetSite.value = site.wet ? 1 : 0
    const frame = orthonormalPortalFrame(site.pose.n, site.pose.up)
    this.uSiteR.value.fromArray(frame.right); this.uSiteN.value.fromArray(frame.n)
    this.uSill.value = site.pose.p[1] - H / 2
  }

  // -------------------------------------------------------------------------------------
  // Drawing the far scene
  // -------------------------------------------------------------------------------------

  /** Run `body` with the renderer set for an offscreen draw, then put everything back. `body` is given the way to choose what several pictures drawn at once each hold. */
  private draw(body: (each: (mrt: unknown) => void) => void): void {
    const r = this.renderer
    const mrtHost = r as unknown as { getMRT?: () => unknown; setMRT?: (mrt: unknown) => void }
    const saved = { target: r.getRenderTarget(), face: r.getActiveCubeFace(), mip: r.getActiveMipmapLevel(), autoClear: r.autoClear, alpha: r.getClearAlpha(), mrt: mrtHost.getMRT?.() }
    r.getClearColor(this.clearWas)
    try {
      mrtHost.setMRT?.(null)
      r.autoClear = true
      // Where nothing is drawn a picture holds nothing, and the far sky shows there.
      r.setClearColor(0x000000, 0)
      if (!this.puffsDrawn) { this.puffsDrawn = true; r.setRenderTarget(this.puffs); this.puffsDraw.render(r) }
      const eye = this.tier === FAR_VIEW_PAINTED ? this.pictureEye : this.windowCam.position
      this.sheet.position.x = eye.x; this.sheet.position.z = eye.z
      body(each => { mrtHost.setMRT?.(each) })
    } finally {
      mrtHost.setMRT?.(saved.mrt ?? null)
      r.autoClear = saved.autoClear
      r.setClearColor(this.clearWas, saved.alpha)
      r.setRenderTarget(saved.target, saved.face, saved.mip)
    }
  }

  /** Turn the painter's camera `turn` radians to its right of straight out of the far arch. */
  private aim(turn: number): void {
    // Looking out along the exit's normal: camera x is -right, y is up, z is -n.
    const c = Math.cos(turn), s = Math.sin(turn), cam = this.paintCam
    this.v.copy(this.farR).multiplyScalar(-c).addScaledVector(this.farN, -s)
    this.v2.copy(this.farN).multiplyScalar(-c).addScaledVector(this.farR, s)
    cam.position.copy(this.pictureEye)
    cam.quaternion.setFromRotationMatrix(this.m4.makeBasis(this.v, this.farU, this.v2))
    cam.updateMatrixWorld()
  }

  /**
   * Begin painting the far land for this destination, side and sun from a driver's place before the
   * far sill: three layers, slice by slice through a many-sample picture that lives only until the
   * last is laid. `hidden`: only its light, into the one not on show.
   */
  private startPaint(hidden: boolean): void {
    this.stopPaint()
    if (!this.layers) return
    this.pictureEye.copy(this.farP).addScaledVector(this.farU, FAR_PICTURE_EYE - H / 2).addScaledVector(this.farN, -FAR_PICTURE_BACK)
    this.rows[this.front ? 0 : 1].forEach((rows, k) => { this.uRows[k].value.set(...rows) })
    // Four samples a pixel where the level affords the memory. Else one sample in a picture 1.4 times the
    // size each way, which the copy smooths down: WebGPU has no two-sample picture, only one or four.
    const fine = !this.size.light && archFarPaint.value >= 0.5, grow = fine ? 1 : FAR_PAINT_GROW
    const width = Math.round(this.size.width / FAR_LAYERS_SLICES * grow), height = Math.round(Math.max(...this.size.layers.map(l => l.rows)) * grow)
    const through = layered(width, height, fine ? FAR_PICTURE_SAMPLES : 0, true)
    this.copyLight.value = through.textures[0]; this.copyPlace.value = through.textures[1]
    this.painting = { hidden, front: this.front, through, width, height, grow, next: 0, longest: 0, whole: 0 }
  }

  private stopPaint(): void {
    const job = this.painting
    if (!job) return
    this.painting = null
    this.copyLight.value = this.copyPlace.value = this.skyTex
    job.through.dispose()
  }

  /** Paint one layer of one slice, the next in turn. The camera's near and far planes part the layers. */
  private paintPiece(): void {
    const job = this.painting, layers = this.layers, { renderer, paintCam: cam } = this
    if (!job || !layers) return
    const from = performance.now(), slice = Math.floor(job.next / this.size.layers.length), k = job.next % this.size.layers.length, layer = this.size.layers[k]
    const across = this.size.width / FAR_LAYERS_SLICES, half = FAR_LAYERS_ARC / FAR_LAYERS_SLICES / 2, side = Math.tan(half), spread = 1 / Math.cos(half)
    // A slice is flat, so at its sides the same rise lies farther from its middle row.
    const { x: low, y: high } = this.uRows[k].value as THREE.Vector3, under = Math.min(low, low * spread), over = Math.max(high, high * spread), near = layer.from
    const middle = (slice + 0.5) / FAR_LAYERS_SLICES, used = Math.round(layer.rows * job.grow), light = job.hidden && !this.spareOn ? this.spare : null
    try {
      this.draw(each => {
        this.aim((middle - 0.5) * FAR_LAYERS_ARC)
        job.through.viewport.set(0, 0, job.width, used)
        cam.setWindow(-side * near, side * near, over * near, under * near, near, k < this.size.layers.length - 1 ? layer.to : FAR_PLANE)
        each(this.layersMrt)
        renderer.autoClear = true
        renderer.setRenderTarget(job.through)
        renderer.render(this.scene, cam)
        this.uCopy.value.set(middle, layer.top, layer.rows, side)
        this.uCopyRows.value.set(low, high, under, over)
        this.uCopyFrom.value.set(used / job.height, 1 / job.height)
        // Beside the first light lies how far off the land is: written with it, the same numbers as before when only the light is new.
        const into = light ?? layers
        into.viewport.set(slice * across, layer.top, across, layer.rows)
        each(light ? null : this.copyMrt)
        renderer.autoClear = false
        renderer.setRenderTarget(into)
        this.copy.render(renderer)
      })
    } catch (error) { this.stopPaint(); throw error }
    const took = performance.now() - from
    job.longest = Math.max(job.longest, took); job.whole += took
    this.stats.pieces++
    if (++job.next < FAR_PAINT_PIECES) return
    this.stats.paints++
    if (job.hidden) this.painted = { pieces: FAR_PAINT_PIECES, longest: job.longest, whole: job.whole }
    this.stopPaint()
  }

  /** All twelve pieces in this one frame, in place. Only under a cover: in play a phone would stand still for it. */
  private paintWhole(): void {
    this.startPaint(false)
    while (this.painting) this.paintPiece()
  }

  /**
   * What a frame does for the painted picture: at most one piece of it, then the land clearing or its
   * light fading over. A light not yet on show is left as it is while a crossing is close (`still`);
   * land that is missing is painted if it is `due`.
   */
  private paintLayers(dt: number, filling: boolean, turned: boolean): void {
    const due = filling || this.crossingIn !== 0
    this.sincePaint += dt
    if ((this.paintDirty || (turned && this.sincePaint > 0.5)) && this.ground.visible && due) {
      this.rest()
      this.land = 0
      this.startPaint(false)
      this.paintDirty = false; this.shownFront = this.front; this.sincePaint = 0
    }
    this.paintOn(dt, due)
  }

  private paintOn(dt: number, due: boolean): void {
    const facing = this.shownFront === this.front
    if (this.relight && !this.painting && facing && !this.still && !this.paintDirty && this.ground.visible && (this.fade === 0 || this.fade >= 1)) {
      // For a setting: under the day on show.
      if (this.fade >= 1) { copyFarHour(this.dayNow, this.dayWas); this.fade = 0 }
      this.relight = false
      this.startPaint(true)
    }
    if (this.painting && this.painting.front === this.front && (this.painting.hidden ? !this.still : due)) this.paintPiece()
    if (!this.paintDirty && this.ground.visible && this.painting?.hidden !== false) this.land = Math.min(1, this.land + Math.min(dt, 0.1) / FAR_LAND_SECONDS)
    if (!this.painting && (this.fade > 0 || !this.relight)) this.fadeOn(dt)
    this.uLand.value = this.land * this.land * (3 - 2 * this.land)
  }

  /** Make the redrawn picture as large as the quality level has it. No shader or pipeline knows its size, so nothing is built. */
  private sizePlane(plane: THREE.RenderTarget): void {
    this.widest = archFarPixels.value
    const wide = farPlaneWidth(this.tier, this.widest)
    plane.setSize(wide, Math.round(wide * HH / WW))
    this.paintDirty = true
  }

  /** Make this tier's picture and the opening's material for it. Only ever behind a cover. */
  private buildTier(): void {
    this.uCopyWidth.value = this.size.width
    this.rest()
    this.land = 0
    this.layers?.dispose(); this.layers = null
    this.spare?.dispose(); this.spare = null
    this.plane?.dispose(); this.plane = null
    if (this.built) for (const m of [this.apertureMesh, this.heldMesh, this.wipeMesh]) (m.material as THREE.Material).dispose()
    if (this.tier === FAR_VIEW_PAINTED) {
      this.layers = layered(this.size.width, this.size.height, 0, false)
      this.spare = new THREE.RenderTarget(this.size.width, this.size.height, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: false, samples: 0 })
      this.spare.texture.minFilter = this.spare.texture.magFilter = THREE.LinearFilter
    } else {
      // Its depth is kept as three keeps it anyway, in the format three would give it; named here, it can be read (`picture`).
      const depthTexture = new THREE.DepthTexture(1, 1, (this.renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer ? THREE.FloatType : THREE.UnsignedIntType)
      this.plane = new THREE.RenderTarget(1, 1, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: true, depthTexture, samples: FAR_PLANE_SAMPLES })
      this.plane.texture.minFilter = this.plane.texture.magFilter = THREE.LinearFilter
      this.sizePlane(this.plane)
    }
    this.apertureMesh.material = this.openingMaterial()
    this.heldMesh.material = this.heldMaterial(false)
    this.wipeMesh.material = this.heldMaterial(true)
    this.built = true
    this.paintDirty = true
    this.sinceRender = Infinity
  }

  // -------------------------------------------------------------------------------------
  // Materials. One of each for every world: a change of destination changes numbers, never a shader.
  // -------------------------------------------------------------------------------------

  /** Sky radiance toward a unit direction, from the table. Below the horizon it is the horizon's. */
  private skyAt(dir: N): N { return this.skyRead(dir).rgb }

  /**
   * What a polished face gives back, by the sums the game's own materials do (three's standard
   * shading, for a face that reflects 4% head on): its sky, spread as wide as the face is rough,
   * at the game's own strength (`light.skyReflection`), with the ground's light in its lower half
   * as `SkyEnvironmentMap.ts` has it; and the highlight of the sun, or of the night's key. Both go
   * as the face turns matt (`useMatteDielectricSpecular`): dry soil and rock have no shine at all.
   * The hemisphere light is not mirrored too: in the game it is for matt faces alone (#1897).
   * `shade`: the share of that direct light which reaches the face.
   */
  private polish(n: N, sight: N, rough: N, shade: N): N {
    const { sky, share, gleam } = this.shine(n, sight, rough, shade)
    return sky.mul(share).add(this.uSunlight.mul(gleam))
  }

  /** The parts of `polish`: the sky a face that rough looks on, the share of it that it returns, and its highlight of a white light. */
  private shine(n: N, sight: N, rough: N, shade: N): { sky: N; share: N; gleam: N } {
    const toEye: N = sight.negate(), nv: N = clamp(dot(toEye, n), 0, 1).toVar(), nl: N = clamp(dot(n, this.uKey), 0, 1).toVar()
    const a: N = rough.mul(rough).toVar(), a2: N = a.mul(a).toVar()
    // Karis' fit to how much of a sky a rough face returns, by the angle it is seen at.
    const r: N = float(1).sub(rough), dip: N = min(r.mul(r), exp2(nv.mul(-9.28))).mul(r).add(rough.mul(-0.0275).add(0.0425))
    const keeps: N = float(1).sub(smoothstep(MATTE_SPECULAR_FROM, MATTE_SPECULAR_TO, rough)).toVar()
    const share: N = dip.mul(0.9984).add(rough.mul(-0.00088).add(0.0016)).mul(keeps)
    const to: N = reflect(sight, n).toVar(), above: N = smoothstep(a.negate().sub(0.12), a, to.y)
    const sky: N = this.skyAt(normalize(vec3(to.x, max(to.y, 0).add(a.mul(0.6)), to.z))).toVar()
    const round: N = mix(this.uBelow, sky, above).mul(this.uSkyShare)
    const half: N = normalize(toEye.add(this.uKey)), nh: N = clamp(dot(n, half), 0, 1), peak: N = nh.mul(nh).mul(a2.sub(1)).add(1)
    const spread: N = nl.mul(sqrt(a2.add(nv.mul(nv).mul(float(1).sub(a2))))).add(nv.mul(sqrt(a2.add(nl.mul(nl).mul(float(1).sub(a2))))))
    const fresnel: N = pow(float(1).sub(clamp(dot(toEye, half), 0, 1)), 5).mul(0.96).add(0.04)
    const gleam: N = a2.div(peak.mul(peak).mul(Math.PI)).mul(float(0.5).div(max(spread, 1e-4))).mul(fresnel).mul(nl).mul(shade).mul(keeps)
    return { sky: round, share, gleam }
  }

  /** As in Environment's hemisphere light, a hill takes skylight but leaves the ground bounce. */
  private fillLight(n: N, sky: N): N {
    return mix(this.uFillGround, this.uFillSky.mul(sky), n.y.mul(0.5).add(0.5)).add(this.around(n).mul(Math.PI))
  }

  /**
   * What a matt face takes from all it looks on, sky and lit ground, over the light `uFillSky` and
   * `uFillGround` already give it: the game's materials take both. Times its colour.
   */
  private around(n: N): N {
    const [all, x, y, z, high, wide, xy, yz, xz] = this.uRound, { x: a, y: b, z: c } = n as { x: N; y: N; z: N }
    const sum: N = all.add(x.mul(a)).add(y.mul(b)).add(z.mul(c)).add(high.mul(b.mul(b).mul(3).sub(1))).add(wide.mul(a.mul(a).sub(c.mul(c)))).add(xy.mul(a.mul(b))).add(yz.mul(b.mul(c))).add(xz.mul(a.mul(c)))
    return max(sum, 0).mul(this.uSkyShare)
  }

  /** `skyAt`, and in `a` how much of a star's light the air lets through there. */
  private skyRead(dir: N, table = this.skyTex): N {
    const az = atan(dir.z, dir.x).div(Math.PI * 2).add(0.5 / FAR_SKY_AZ)
    const el = asin(clamp(dir.y, 0, 1))
    const row = sqrt(el.div(Math.PI / 2)).mul(FAR_SKY_EL - 1)
    return texture(table, vec2(az, row.add(0.5).div(FAR_SKY_EL)), float(0))
  }

  /**
   * `rgb` at `world` seen through the far world's own air (farAir.ts), which thickens to all haze
   * while the ground is not ready. `n`: which way the face there looks. The haze before a face
   * turned from the sun lies in that face's own shadow and holds none of its glow, as in the game.
   */
  private aired(rgb: N, world: N, edge: N, n: N): N {
    const sight = world.sub(cameraPosition)
    const dist = length(sight)
    const flat = normalize(vec3(sight.x, 0, sight.z).add(vec3(1e-4, 0, 0)))
    const bearing = dot(flat, this.uSunFlat).toVar()
    const steps = vec3(FAR_AIR_TURN, FAR_AIR_DIST, FAR_AIR_HEIGHT)
    const at = sqrt(clamp(vec3(acos(clamp(bearing, -1, 1)).div(Math.PI), dist.div(FAR_AIR_REACH), world.y.sub(this.uAirAt.x).div(FAR_AIR_TOP)), 0, 1)).mul(steps.sub(1)).add(0.5).div(steps).toVar()
    const read = (tex: THREE.Data3DTexture): N => texture3D(tex, at, float(0)).rgb
    const lit = mix(mix(float(1), smoothstep(-0.1, 0.25, dot(n, this.uSun)), this.uAirAt.y), float(1), smoothstep(400, 1800, dist))
    const seen = rgb.mul(read(this.airTex.through)).add(read(this.airTex.shade)).add(read(this.airTex.glow).mul(lit))
    // What all haze looks like: the horizon to the sun's side, leaning to the horizon away from the
    // sun or, in a lobe round its bearing, toward it. Each capped as the game caps it.
    const fog = mix(mix(this.uFogSide, this.uFogAway, max(bearing.negate(), 0)), this.uFogToward, pow(max(bearing, 0), 4))
    return mix(seen, fog, max(edge, this.uHaze))
  }

  /**
   * A pixel of land in a picture: light in the far world's units, exposed as that world exposes it
   * and packed. Alpha is how much of the pixel is land: all of it, where anything is drawn.
   */
  private stored(rgb: N): N { return vec4(encodeFar(rgb.mul(this.uExpose)), 1) }

  /** A far scene vertex where it really is, on the flat ground the world is generated as. */
  private flatWorld(): N { return modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz }

  /**
   * Draw a far material on the round planet: the game's own mapping (curve.ts `curveOffsetAt`),
   * with the far eye as its anchor and the far world's radius. A point d away along the ground
   * goes to angle d / R on the sphere: sideways to (R + y) sin(t), down by (R + y)(1 - cos(t)).
   * The far scene's meshes are only ever moved, never turned or scaled, so a move in the world is the same move in the mesh.
   */
  private bend(m: THREE.NodeMaterial): void {
    const flat = this.flatWorld()
    const delta = flat.xz.sub(cameraPosition.xz)
    const d = max(length(delta), 1e-4)
    const t = min(d.mul(this.uInvR), Math.PI)
    const r = this.uRadius.add(flat.y)
    const k = r.mul(sin(t)).div(d).sub(1)
    const move = vec3(delta.x.mul(k), r.mul(cos(t).sub(1)), delta.y.mul(k))
    m.positionNode = positionGeometry.add(select(this.uInvR.greaterThan(0), move, vec3(0, 0, 0)))
  }

  /** 1 in the sun, 0 in the ring's shadow, at a place in the arch's own frame (right, up from the sill, out of the front): softer the farther it falls. Starlight casts none. */
  private archShade(at: N): N {
    const sun = this.uSun, sx = dot(sun, this.uSiteR), sz0 = dot(sun, this.uSiteN)
    const sz = select(abs(sz0).lessThan(1e-3), float(1e-3), sz0)
    const face = (z: number): { solid: N; hole: N } => {
      const t = float(z).sub(at.z).div(sz), x = at.x.add(sx.mul(t)), y = at.y.add(sun.y.mul(t)), soft = max(t, 0).mul(0.008).add(0.08)
      const out = length(vec2(x, y.sub(ARCH_RING_CENTRE))), within = (radius: number): N => float(1).sub(smoothstep(soft.negate(), soft, out.sub(radius)))
      return { solid: step(0, t).mul(within(ARCH_RING_OUTER_RADIUS)), hole: within(ARCH_RING_RADIUS) }
    }
    const a = face(ARCH_RING_DEPTH / 2), b = face(-ARCH_RING_DEPTH / 2)
    return float(1).sub(max(a.solid, b.solid).mul(float(1).sub(a.hole.mul(b.hole))).mul(this.uSunUp))
  }

  /** What that world's hills leave of the sun (x) and of the sky's fill (y) at a place in the far scene. Call inside an `Fn`. */
  private hillShade(world: N): N { return this.shade.left(world.add(vec3(this.uTile.x, 0, this.uTile.y)), this.uTile.z, this.uHill) }
  /** And of the colour of open water, whose light is not told apart (`water/surface.ts`). `sun`: what is left of the sun there. */
  private waterShade(sun: N): N { return sun.mul(1 - LAND_SHADE_SEA).add(LAND_SHADE_SEA) }

  /**
   * The far arch's footing in the far world's light and air: archMaterial.ts' stone on a level face
   * and a wall, with the same grain, seams, drifts and soil in the same places, so what lies on the
   * far deck in the picture is what lies on it when the vehicle comes out there.
   */
  private deckMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    m.side = THREE.DoubleSide
    this.bend(m)
    m.colorNode = Fn(() => {
      const world = this.flatWorld().toVarying('farFlat')
      const at: N = attribute('farLocal', 'vec3'), bed: N = attribute('farBed', 'float'), n = normalize(attribute('normal', 'vec3'))
      // archMaterial.ts measures from the opening's centre.
      const p = at.sub(vec3(0, H / 2, 0))
      const dist = length(world.sub(cameraPosition))
      const under = (x: N, lo: N, hi: N): N => float(1).sub(smoothstep(lo, hi, x))
      const close = under(dist, 10, 34)
      const big: N = fastNoise3(p.mul(0.21)), mid: N = fastNoise3(p.mul(1.1).add(17.3)), fine: N = fastNoise3(p.mul(5.3)).mul(under(dist, 60, 160)), grit: N = fastNoise3(p.mul(23)).mul(close)
      const up: N = smoothstep(0.35, 0.8, n.y), bare = 0.844, near: N = under(dist, 60, 160)
      // A tall course of panels, 4.1 m by 8.2, with one fine joint across each one.
      const side = step(0.5, abs(dot(n, this.uSiteR)))
      const run: N = mix(p.x, p.z, side), rise: N = mix(p.y, p.z, step(0.5, n.y))
      const colF: N = run.mul(1 / 4.1).add(0.5), rowF: N = rise.mul(1 / 8.2).add(0.5)
      const toRow: N = abs(fract(rowF).sub(0.5)).mul(8.2), toCol: N = abs(fract(colF).sub(0.5)).mul(4.1)
      const toJoint: N = min(float(4.1).sub(toRow), float(2.05).sub(toCol)), seam: N = dist.mul(0.0003).add(0.017)
      const groove: N = max(under(toJoint, seam, seam.mul(2.2)), under(toRow, float(0.006), seam).mul(under(dist, 20, 65)).mul(0.55)).mul(under(dist, 65, 155))
      const lip: N = under(toJoint, seam.mul(2.2), seam.mul(3.8)).mul(near)
      const plate: N = fract(sin(floor(rowF).mul(12.9898).add(floor(colF).mul(78.233))).mul(43758.5453)).sub(0.5)
      const stone: N = this.uStone.mul(big.mul(0.07).add(mid.mul(0.035)).add(fine.mul(0.08)).add(grit.mul(0.12)).add(1)).mul(float(1).sub(groove.mul(0.9)).add(lip.mul(0.18)).add(plate.mul(0.14)))
      // What the world leaves on it. Wheels clear the paving: growth and dust keep to the joints and the sheltered foot of each pier, and its soil lies at the edges.
      const edge: N = mid.mul(0.7).add(fine.mul(0.45)).add(grit.mul(0.3))
      const pier = smoothstep(ARCH_SILL_HALF_WIDTH - 0.8, ARCH_SILL_HALF_WIDTH, abs(p.x)).mul(under(abs(p.z), 2.5, 4.1)).mul(under(abs(p.x), 11, 14))
      const onTop = up.mul(this.uWeather.x).mul(max(pier, lip.mul(0.6)).mul(smoothstep(-0.25, 0.45, edge)))
      const creep = this.uWeather.z.mul(big.mul(0.45).add(0.75)).mul(mix(float(1), float(0.22), up))
      const atFoot = under(bed, creep.mul(0.25), creep).mul(this.uWeather.y).mul(smoothstep(-0.45, 0.2, edge))
      const settled: N = clamp(max(onTop, atFoot).add(groove.mul(this.uWeather.x).mul(0.12)), 0, 1).mul(bare)
      const soilTop = mid.mul(0.3).add(0.58).add(grit.mul(0.08)).mul(mix(float(1), float(0.3), up))
      const soil: N = under(bed, soilTop.mul(0.3), soilTop)
      const soaked: N = under(min(bed, at.y.add(0.7)), 0, 1.25).mul(this.uWetSite).mul(bare)
      const weathered: N = mix(stone, this.uSettle.mul(fine.mul(0.25).add(grit.mul(0.2)).add(1)), settled)
      const albedo: N = mix(weathered, this.uSoil.mul(grit.mul(0.3).add(mid.mul(0.15)).add(1)), soil).mul(float(1).sub(soaked.mul(0.36)))
      const rough: N = clamp(mix(mix(mid.mul(0.04).add(fine.mul(0.03)).add(plate.mul(0.07)).add(groove.mul(0.3)).add(0.39), this.uWeather.w, settled), float(0.96), soil).sub(soaked.mul(0.62)), 0.06, 1)
      // A shadow within a shadow is no darker: the ring's or the hill's, whichever leaves less.
      const hill: N = this.hillShade(world), shade: N = min(this.archShade(at), hill.x).toVar()
      const fill = this.fillLight(n, hill.y)
      // A little of the stone is metal (`metalnessNode`), which has no colour of its own but in its reflection.
      const lit: N = albedo.mul(0.87).mul(this.uSunlight.mul(max(dot(n, this.uKey), 0)).mul(shade).add(fill)).div(Math.PI).toVar()
      lit.addAssign(this.polish(n, normalize(world.sub(cameraPosition)), rough, shade))
      lit.assign(this.dusk.standing(lit, albedo, n, hill, null, null, 0.87))
      return this.stored(this.aired(lit, world, float(0), n))
    })()
    return m
  }

  /** What stands on the far world: its bases' cladding, glass and lamps, and its trees, in its own light and air. */
  private standingMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    m.side = THREE.DoubleSide
    this.bend(m)
    m.colorNode = Fn(() => {
      const world = this.flatWorld().toVarying('farFlat')
      const tint = attribute('farColor', 'vec4'), own: N = normalize(attribute('normal', 'vec3'))
      const sight: N = normalize(world.sub(cameraPosition))
      const glow = step((FAR_SURFACE.glass + FAR_SURFACE.glow) / 510, tint.a), glassy = step((FAR_SURFACE.leaf + FAR_SURFACE.glass) / 510, tint.a)
      const glass = glassy.mul(float(1).sub(glow)), leaf: N = step(FAR_SURFACE.leaf / 510, tint.a).mul(float(1).sub(glassy))
      // A crown is not a solid: gaps between its sprays, closing where they would be finer than the picture.
      const gaps: N = fastNoise3(world.mul(2.4)).add(fastNoise3(world.mul(5.9).add(11.3)).mul(0.5))
      const solid = smoothstep(120, 320, length(world.sub(cameraPosition))).mul(2).add(0.3)
      If(leaf.greaterThan(0.5).and(gaps.greaterThan(solid) as N), () => { Discard() })
      // Walls are single sheets: the side in view is the one that is lit. A crown is lit as the round thing it is.
      const n: N = own.mul(select(dot(own, sight).greaterThan(0).and(leaf.lessThan(0.5) as N), float(-1), float(1)))
      const albedo = pow(tint.rgb, vec3(2.2)).mul(fastNoise3(world.mul(0.12)).mul(0.1).add(fastNoise3(world.mul(0.7).add(5.1)).mul(0.07)).add(1)).toVar()
      const hill: N = this.hillShade(world), fill = this.fillLight(n, hill.y)
      // Leaves pass light round and through: a crown is never black on its far side, and glows with the sun behind it.
      const facing = dot(n, this.uKey), through = pow(max(dot(sight, this.uKey), 0), 4).mul(0.35)
      const sun = mix(max(facing, 0), max(facing.mul(0.75).add(0.25), 0).add(through), leaf)
      const lit = albedo.mul(this.uSunlight.mul(sun).mul(hill.x).add(fill)).div(Math.PI).toVar()
      // A dome's glass (`biosphereFx.ts`): clear face on, so half of what lies behind it is taken for
      // light, and closer to a pane of its own colour and sky the more it is seen edge on. A pool is fuller.
      const pane: N = pow(float(1).sub(clamp(dot(sight.negate(), n), 0, 1)), 2.4).mul(0.46).add(0.14).add(smoothstep(0.82, 0.96, abs(n.y)).mul(0.32)).toVar()
      const behind = lit.mul(mix(float(0.5), float(1), pane)).add(this.polish(n, sight, float(0.2), hill.x).mul(pane)).toVar()
      lit.assign(mix(this.dusk.standing(lit, albedo, n, hill, leaf, float(1).sub(glass)), behind, glass))
      lit.addAssign(albedo.mul(glow).mul(this.uLamps))
      return this.stored(this.aired(lit, world, float(0), n))
    })()
    return m
  }

  /** `picture`: one that draws into the far picture, whose alpha is a number of its own (`stored`) and so must not be taken for opacity. */
  private bare(picture = true): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial()
    if (picture) m.blending = THREE.NoBlending
    m.fog = false
    m.toneMapped = false
    m.lights = false
    return m
  }

  /** The far sky as the opening shows it, toward a unit direction, with its sun, `planets` and its high cloud, and in `a` how much of a star's light comes through. */
  private skyLight(dir: N, planets: ReturnType<FarPlanets['over']>): N {
    const read: N = this.skyRead(dir, this.openSky).toVar()
    // The sun's disc, the game's own size (AlienSkyMesh.ts). Its glow is the sky model's own.
    const disc = clamp(dot(dir, this.uOpenSun).sub(this.uDiscShape.x).mul(this.uDiscShape.y), 0, 1).mul(this.uDiscShape.z)
    const sky: N = read.rgb.add(this.uOpenDisc.mul(disc).mul(planets.past))
    // High thin cloud from the recipe's cover: still, and lit as `farLight` says.
    const puff = texture(this.puffs.texture, vec2(atan(dir.z, dir.x).div(Math.PI * 2), sqrt(asin(clamp(dir.y, 0, 1)).div(Math.PI / 2))), float(0)).r
    const cover = smoothstep(float(1.02).sub(this.uClouds.mul(0.75)), float(1.32).sub(this.uClouds.mul(0.75)), puff.add(0.25))
      .mul(smoothstep(0.015, 0.2, dir.y)).mul(smoothstep(0, 0.05, this.uClouds))
    // Seen through the air before it, as a star is.
    const veil = cover.mul(0.8).mul(read.a)
    const bare = read.a.mul(float(1).sub(veil)).toVar()
    // A planet stands behind the air and the cloud: its light comes through them, and the sky's own from behind it is gone.
    const stands = planets.light.sub(read.rgb.mul(planets.hides)).mul(bare)
    return vec4(max(mix(sky, sky.mul(this.uCloudSky).add(this.uCloudLight), veil).add(stands), 0), bare.mul(planets.past))
  }

  /** The far ground. `coarse`: the two-tile copy, which leaves the finer ring's square to the ring. */
  private groundMaterial(coarse: boolean): THREE.NodeMaterial {
    const m = this.bare()
    this.bend(m)
    m.colorNode = Fn(() => {
      const world = this.flatWorld().toVarying('farFlat')
      If(world.y.lessThan(this.uSeaCut), () => { Discard() })
      if (coarse) If(max(abs(world.x), abs(world.z)).lessThan(FAR_FINE_REACH - FAR_FINE_CUT), () => { Discard() })
      const tint = attribute('farColor', 'vec4')
      const base = normalize(attribute('normal', 'vec3'))
      const rocks = attribute('farRock', 'vec4')
      // The game's own two slow fields, at the same places on that world, so its bands of rock lie here where they lie there.
      const at = world.add(vec3(this.uTile.x, 0, this.uTile.y)).toVar()
      const big = mx_noise_float(at.mul(0.012)).toVar(), mid = mx_noise_float(at.mul(0.09)).toVar()
      const dist = length(world.sub(cameraPosition)).toVar()
      const sight: N = normalize(world.sub(cameraPosition)).toVar()
      const slope = float(1).sub(base.y).toVar()
      // Lit as the game lights its ground: the sun's light by the angle it strikes at, the sky's
      // hemisphere fill and its map, all over pi for a matt surface. No strength of its own to tune.
      const hill: N = this.hillShade(world)
      const open: N = (coarse ? hill.x : min(this.archShade(vec3(dot(world, this.uSiteR), world.y.sub(this.uSill), dot(world, this.uSiteN))), hill.x)).toVar()
      const matt = (albedo: N, n: N): N => albedo.mul(this.uSunlight.mul(max(dot(n, this.uKey), 0).mul(open)).add(this.fillLight(n, hill.y))).div(Math.PI)
      // Rougher where one pixel spans a bend.
      const smoothed = (rough: N, n: N): N => {
        const bentX: N = dFdx(n).toVar(), bentY: N = dFdy(n).toVar(), bends: N = min(dot(bentX, bentX).add(dot(bentY, bentY)).mul(SPECULAR_AA_GAIN), SPECULAR_AA_CAP)
        return sqrt(sqrt(pow(rough, 4).add(bends))).toVar()
      }
      const albedo = vec3(0).toVar(), lit = vec3(0).toVar(), n: N = vec3(base).toVar()
      If(this.uGlassy.greaterThan(0.5), () => {
        const glass = this.glassGround(at, base, big, mid, dist, slope, this.footprint(world), rocks)
        albedo.assign(glass.colour)
        n.assign(glass.normal)
        const rough: N = smoothed(glass.rough, n)
        const { sky, share, gleam } = this.shine(n, sight, rough, open)
        const mirrored: N = sky.mul(FIRE_REFLECTION).toVar()
        const shown: N = this.uSunlight.mul(gleam).toVar(), weights = vec3(0.2126, 0.7152, 0.0722)
        // The sun is white in the crests and the edges of the glass, whatever the hour gives its light.
        const spark: N = fireEdgeSpark(cross(vec3(glass.edge.x, 0, glass.edge.y), base).toVar(), normalize(this.uKey.sub(sight)), max(dot(base, this.uKey), 0))
        const flash: N = dot(this.uSunlight, weights).mul(open).mul(spark).add(dot(shown, weights).mul(glass.edge.z))
        shown.assign(shown.mul(float(1).sub(glass.edge.z)).add(vec3(...FIRE_SUN).mul(flash)))
        const least: N = vec3(0).toVar()
        lit.assign(this.dusk.ground(matt(albedo, n).add(mirrored.mul(share)).add(shown), albedo, n, sight, hill, null, least))
        lit.addAssign(fireSkyFloor({
          irradiance: this.fillLight(n, hill.y), radiance: mirrored, colour: albedo, open: hill.y, back: this.uGlass.x,
          up: clamp(n.y, 0, 1), facing: dot(n, sight), seen: max(lit.sub(shown), 0),
        }).mul(glass.natural).add(least))
      }).Else(() => {
        // Between the coarse samples: grain.
        const g2 = fastNoise3(world.mul(0.31).add(7.3)).toVar()
        // Close to the doorway the ground needs grain at the scale of a hand and a boot, or it reads as a smear.
        const close = smoothstep(140, 16, dist)
        const grain = fastNoise3(world.mul(1.9)).mul(0.13).add(fastNoise3(world.mul(6.7).add(3.1)).mul(0.09)).mul(close).toVar()
        const varied = float(1).add(big.mul(0.12).add(g2.mul(0.14)).add(grain).mul(this.uDetail))
        // Where soil gives way to cliff, its edge wandering as the game's does. The coarse shape's
        // slopes are gentler than the real ground's, so rock begins at a gentler slope here.
        const cliff = smoothstep(0.1, 0.34, slope.add(mid.mul(0.09).add(big.mul(0.04)).mul(smoothstep(0.02, 0.12, slope)))).toVar()
        const { colour: rock, rise } = this.cliffRock(at, big, mid, g2, slope, rocks, dist)
        // Snow, a road, a shore and trees lie over the rock.
        const shown = cliff.mul(float(1).sub(rocks.b)).toVar()
        albedo.assign(mix(pow(tint.rgb, vec3(2.2)), rock, shown))
        // Fresh Alpine is Sierra. Use its granite colours and slope transition (alpineCliffs/surface),
        // with the picture's existing grain in place of the close view's faults and individual beds.
        If(this.uMineral.w.greaterThan(2.5), () => {
          const face = smoothstep(GRANITE_FACE.lo, GRANITE_FACE.hi, slope).mul(float(1).sub(rocks.b))
          const mineral = clamp(big.mul(0.23).add(mid.mul(0.26)).add(grain.mul(0.46)).add(0.59), 0, 1)
          albedo.assign(mix(albedo, mix(color(0x685c51), color(0xdacabc), mineral), face))
        })
        albedo.mulAssign(varied)
        n.assign(normalize(this.relieved(base, world, at, big, mid, shown, dist).sub(vec3(0, rise.mul(shown).mul(this.uRelief.z), 0))))
        lit.assign(matt(albedo, n))
        // Only Glacial's snow is smooth enough to shine: soil and rock are matt to the last degree.
        const rough: N = smoothed(mix(this.uSheen, float(MATTE_SPECULAR_TO), shown), n)
        If(rough.lessThan(MATTE_SPECULAR_TO), () => { lit.addAssign(this.polish(n, sight, rough, open)) })
        lit.assign(this.dusk.ground(lit, albedo, n, sight, hill))
      })
      // A lake, river or pool: molten where the world's inland liquid is, else a mirror of its sky.
      // Molten rock makes its own light, whatever the hour. Its edge is sharp, and lies halfway to the first dry sample.
      If(this.uInlandLava.greaterThan(0.5), () => {
        If(tint.a.lessThan(LAVA_EDGE[1]), () => {
          lit.assign(mix(this.lava.inland(at.xz, this.uTile.z, tint.a, dist, this.uTime), lit, smoothstep(LAVA_EDGE[0], LAVA_EDGE[1], tint.a)))
        })
      }).Else(() => {
        If(tint.a.lessThan(1), () => {
          // As much of its sky as the game's own still water gives back at that angle, over its dark body.
          const body = albedo.mul(this.uFillSky).mul(0.25 / Math.PI).mul(this.waterShade(hill.x)), up = sight.y.negate()
          const mirror = mix(body, this.skyAt(reflect(sight, vec3(0, 1, 0))).mul(this.uStill), calmLakeOptics.fresnel(up, float(1), float(1)))
          lit.assign(mix(mirror, lit, tint.a))
        })
      })
      // The far ground ends two tiles out: it melts into the horizon before its edge.
      const edge = smoothstep(this.uEdge.mul(0.7), this.uEdge.mul(0.97), length(world.xz))
      return this.stored(this.aired(lit, world, edge, n))
    })()
    return m
  }

  /** How much ground a pixel spans, metres. */
  private footprint(world: N): N { const sx: N = dFdx(world).toVar(), sy: N = dFdy(world).toVar(); return sqrt(max(dot(sx, sx), dot(sy, sy))).toVar() }

  /**
   * Fire's ground: black volcanic glass all over, with ash on its roads. The flow, its folds and the cuts near by are
   * the game's own functions over the same places of that world, and the colours, slopes and strengths are its pack's
   * (`fireGroundLook`), laid as `pbrLayeredGround.ts` lays them. The pack's photographs are not in the picture: each
   * layer has its average. `edge`: the cuts' edges, and how much of the sun's highlight is a crest's. Call inside an `Fn`.
   */
  private glassGround(at: N, base: N, big: N, mid: N, dist: N, slope: N, foot: N, rocks: N): { colour: N; normal: N; rough: N; edge: N; natural: N } {
    const fine: N = float(0).toVar(), look = fireGroundLook
    If(dist.lessThan(220), () => { fine.assign(mx_noise_float(at.mul(ROCK_NOISE.fine)).mul(float(1).sub(smoothstep(150, 220, dist)))) })
    const { tone, flow } = fireGround(slope, rocks.g.mul(2).sub(1), float(0), big, mid, fine, float(0), foot)
    // Cover below, then the shore's fines, the broken flow, and the walls.
    const wall: N = smoothstep(...look.wallSlope, slope.add(mid.mul(0.03)).add(fine.mul(0.015))).toVar()
    const shore: N = float(1).sub(smoothstep(...look.shoreTop, at.y.sub(this.uSeaCut).add(mid.mul(0.35)).add(fine.mul(0.12))))
    const layers = [[PACK_ROLE_SHORE, shore], [PACK_ROLE_LOOSE, flow.broken], [PACK_ROLE_WALL, wall]] as const
    const laid: N = vec3(...look.colour[PACK_ROLE_COVER]).toVar(), steep: N = flow.coverDetail.mul(look.relief[PACK_ROLE_COVER]).toVar()
    for (const [role, amount] of layers) {
      const edge: N = smoothstep(0.2, 0.8, amount)
      laid.assign(mix(laid, vec3(...look.colour[role]), edge))
      // The walls have no cuts of their own: theirs are in the photographs.
      steep.assign(mix(steep, role === PACK_ROLE_WALL ? float(0) : float(look.relief[role]), edge))
    }
    // The cuts and blocks of the glass near by, where a tyre's width fills a pixel.
    const natural: N = float(1).sub(rocks.b).toVar(), lean: N = vec3(0).toVar(), rim: N = vec2(0).toVar()
    const near: N = float(1).sub(smoothstep(13, 18, dist)).mul(float(1).sub(wall)).toVar()
    If(near.greaterThan(0), () => {
      const cut: N = (this.mobile() ? phoneFireShells : fireShells)(at.xz, foot, float(0)).toVar()
      lean.assign(vec3(cut.x, 0, cut.y).mul(steep).mul(near))
      rim.assign(cut.zw.mul(near).mul(float(1).sub(smoothstep(0.018, 0.055, foot))))
      laid.mulAssign(mix(float(1), fine.mul(0.31).add(1), near))
    })
    const shape: N = fireFlowRelief(at, dist, vec3(big, mid, fine).toVar(), foot, lean, mix(fine.mul(0.067).mul(near).add(0.294), float(look.wallRoughness), wall).toVar())
    const tilt: N = shape.tilted.sub(base.mul(dot(base, shape.tilted))).mul(0.55).mul(natural)
    return {
      natural, colour: mix(vec3(FIRE_ASH), min(laid.mul(tone), 0.09), natural), normal: normalize(base.add(tilt)),
      rough: mix(float(0.9), shape.rough, natural), edge: vec3(rim, shape.flash).mul(natural).mul(this.uGlass.y).toVar(),
    }
  }

  /**
   * Which way the ground faces with the relief the game's own shader gives it (`terrain/material.ts`
   * `buildNormal`, `terrain/macroRelief.ts`): low swells near by, ledges and crags on a near cliff,
   * strata and buttresses on a far one, each gone before it is finer than a pixel. It is slight, and
   * the light must not be given more: a highlight that follows a stronger noise is a pale scribble
   * over the whole cliff. Call inside an `Fn`.
   */
  private relieved(base: N, world: N, at: N, big: N, mid: N, rock: N, dist: N): N {
    const sx: N = dFdx(world).toVar(), sy: N = dFdy(world).toVar(), foot: N = sqrt(max(dot(sx, sx), dot(sy, sy))).toVar()
    const whole = (perMetre: number): N => float(1).sub(smoothstep(0.25, 0.75, foot.mul(perMetre)))
    const crag = mx_noise_float(vec3(at.x.mul(0.32), at.y.mul(0.68), at.z.mul(0.32)).add(19)).mul(0.32).mul(whole(0.68))
    const near = sin(at.y.mul(0.95).add(big.mul(5.5)).add(mid.mul(2.2))).mul(0.28).mul(whole(0.5)).add(crag).mul(float(1).sub(smoothstep(60, 380, dist)))
    const strata = abs(sin(at.y.mul(STRATA_RATE).add(big.mul(STRATA_BIG)).add(mid.mul(STRATA_MID)))).mul(STRATA_HEIGHT).mul(whole(STRATA_FREQUENCY))
    const far = strata.add(mid.mul(CRAG_HEIGHT).add(big.mul(BUTTRESS_HEIGHT)).mul(whole(CRAG_FREQUENCY)))
      .mul(smoothstep(MACRO_FROM, MACRO_FULL, dist)).mul(float(1).sub(smoothstep(MACRO_FADE, MACRO_TO, dist)))
    const swell = mid.mul(0.5).mul(float(1).sub(smoothstep(40, 220, dist)))
    const height: N = near.add(far).mul(MACRO_GAIN).mul(rock).mul(this.uRelief.x).add(swell).mul(this.uRelief.y).mul(this.uDetail).toVar()
    // Mikkelsen's bump from the height's own screen derivatives, as in the game.
    const r1: N = cross(sy, base).toVar(), det: N = dot(sx, r1).toVar()
    const lean: N = r1.mul(dFdx(height)).add(cross(base, sx).mul(dFdy(height))).mul(sign(det))
    const bent: N = abs(det).mul(base).sub(lean).toVar(), size: N = length(bent).toVar()
    return select(size.greaterThan(1e-12), bent.div(max(size, 1e-12)), base)
  }

  /**
   * A cliff's own colour as the game paints it (`terrain/material.ts`), and how its ledges tilt the
   * light: the palette's two rocks in strata that follow height, basalt where the world has it, the
   * mineral in streaks down the face, and the beds of `cliffGeology.ts` where a
   * pixel can hold them and the graphics level draws them. `at`: the place on that world. Call inside an `Fn`.
   */
  private cliffRock(at: N, big: N, mid: N, grain: N, slope: N, rocks: N, dist: N): { colour: N; rise: N } {
    const strata = sin(at.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
    const colour: N = mix(this.uRockDark, this.uRockLight, clamp(strata.mul(0.22).add(mid.mul(0.45)).add(0.35), 0, 1)).toVar()
    const basalt = rocks.r, wander = big.mul(0.4).add(mid.mul(0.3)).mul(0.6).mul(basalt.mul(float(1).sub(basalt)).mul(4))
    colour.assign(mix(colour, mix(this.uBasaltDark, this.uBasaltLight, smoothstep(-0.8, 0.8, big.mul(0.7).add(mid.mul(0.3)))), clamp(basalt.add(wander).mul(smoothstep(0.03, 0.2, slope).mul(0.4).add(0.5)), 0, 1)))
    // Where this place lies in the rock's beds, counted in beds, and how many beds a pixel spans.
    const wave = sin(at.x.mul(BED_WAVE.kx)).mul(BED_WAVE.ax).add(sin(at.z.mul(BED_WAVE.kz)).mul(BED_WAVE.az))
    const level = at.y.add(wave).add(big.mul(BED_WAVE.big)).add(mid.mul(BED_WAVE.mid)).div(this.uBeds.x)
    const bed = level.add(sin(level.mul(BED_UNEVEN.k).add(BED_UNEVEN.p)).mul(BED_UNEVEN.a)).toVar(), span: N = fwidth(bed).toVar()
    const through: N = fract(bed).toVar(), edge = min(through, float(1).sub(through)).toVar(), number: N = floor(bed).toVar()
    const resolved = float(1).sub(smoothstep(0.25, 0.6, span)).toVar()
    // Broad streaks of its mineral down the face.
    const run = smoothstep(0.2, 0.65, mx_noise_float(vec3(at.x.mul(0.11), at.y.mul(0.015), at.z.mul(0.11)).add(9))).mul(smoothstep(0, 0.45, mx_noise_float(at.mul(0.006).add(3))))
    colour.assign(mix(colour, this.uMineral.xyz, run.mul(clamp(this.uMineral.w, 0, 1)).mul(0.6)))
    // Each bed its own tone and cast, and shade at the foot. At the full detail, running into its
    // neighbour's at their boundary, a dark parting between them, broken off where the stone has
    // healed, and pale dust on the ledge.
    const full: N = step(1.5, this.uRelief.w), healed = smoothstep(-0.45, 0.1, mid.mul(0.5).add(grain.mul(float(1).sub(smoothstep(150, 220, dist)))))
    const hardOf = (k: N): N => sin(k.mul(BED_HARD.k).add(BED_HARD.p)).mul(0.5).add(0.5), castOf = (k: N): N => sin(k.mul(BED_CAST.k).add(BED_CAST.p))
    const beside = number.add(sign(through.sub(0.5))), into = float(0.5).sub(smoothstep(0, max(float(0.035), span.mul(1.5)), edge).mul(0.5)).mul(full)
    const hard = hardOf(number).toVar(), tone = mix(hard, hardOf(beside), into), cast: N = mix(castOf(number), castOf(beside), into).mul(this.uBeds.w)
    const parting = float(1).sub(smoothstep(0.012, max(float(0.06), span.mul(2.5)), edge)).mul(sin(floor(bed.add(0.5)).mul(3.7).add(1.1)).mul(0.4).add(0.6)).mul(healed).mul(full).toVar()
    const dust = smoothstep(0.74, 0.94, through).mul(float(1).sub(hard.mul(0.5))).mul(float(1).sub(parting)).mul(this.uSilt).mul(0.5).mul(full)
    const lit = colour.mul(tone.sub(0.5).mul(this.uBeds.y).add(1)).mul(float(1).sub(parting.mul(this.uBeds.z))).mul(smoothstep(0, 0.3, edge).mul(0.24).add(0.76)).mul(vec3(cast.add(1), 1, float(1).sub(cast.mul(1.2))))
    const pale = mix(colour, vec3(dot(colour, vec3(0.3, 0.55, 0.15))), 0.6).mul(vec3(1.5, 1.46, 1.3))
    const share = resolved.mul(float(1).sub(smoothstep(GEOLOGY_FADE, GEOLOGY_REACH, dist))).mul(step(0.5, this.uRelief.w)).toVar()
    colour.assign(mix(colour, mix(lit, pale, dust), share))
    // A bed's nose stands proud, 1 - x^4 across it, taller on a hard one: how steeply it rises with height.
    const x = through.mul(2).sub(1)
    return { colour, rise: x.mul(x).mul(x).mul(-8 * NOSE_HEIGHT).mul(hard.mul(0.55).add(0.45)).mul(share) }
  }

  private sheetMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    m.depthWrite = false
    m.side = THREE.DoubleSide
    this.bend(m)
    m.colorNode = Fn(() => {
      const world = this.flatWorld().toVarying('farFlat')
      const uv = world.xz.add(this.uTile.xy).mul(this.uTile.z).add(0.5).add(0.5 / (FAR_WORLD_CELLS - 1))
      const deepness = texture(this.depthTex, uv).r.toVar()
      const sight: N = normalize(world.sub(cameraPosition))
      const g1 = fastNoise3(vec3(world.x.mul(0.09), this.uTime.mul(0.12), world.z.mul(0.09)))
      const g2 = fastNoise3(vec3(world.x.mul(0.021), 3.7, world.z.mul(0.021)))
      const g3 = fastNoise3(vec3(world.x.mul(0.09).add(40), this.uTime.mul(0.12), world.z.mul(0.09)))
      const hill: N = this.hillShade(world), direct: N = this.uSunlight.mul(max(this.uKey.y, 0))
      const light = direct.mul(hill.x).add(this.uFillSky.mul(hill.y)).div(Math.PI), matt = light.add(this.around(vec3(0, 1, 0)))
      // Water: pale over the shallows, its sky in it at a low angle, and the sun's road.
      const up = normalize(vec3(g1.mul(0.05), 1, g3.mul(0.05)))
      const bounce = reflect(sight, up)
      // The game's calm water (water/calmOptics.ts): 2% of the sky head on, rising by the fourth-and-a-bit
      // power toward grazing, less over the shallows, and 0.72 of the sky's light kept. On the round
      // planet a surface d away has turned from the eye by d / R, half of which the sight line shares.
      const away = length(world.xz.sub(cameraPosition.xz))
      const cosine = clamp(dot(sight.negate(), up).sub(away.mul(this.uInvR).mul(0.5)), 0, 1)
      const fresnel = float(0.0204).add(pow(float(1).sub(cosine), 4.4).mul(1 - 0.0204).mul(smoothstep(0.025, 0.56, deepness.mul(FAR_DEPTH_SPAN))))
      const body = mix(this.uShallow, this.uDeep, smoothstep(0.0, 0.5, deepness)).mul(direct.add(this.uFillSky).div(Math.PI)).mul(this.waterShade(hill.x))
      const water = mix(body, this.skyAt(bounce).mul(0.72), fresnel).add(this.uSunlight.mul(pow(max(dot(bounce, this.uSun), 0), 420).mul(this.uSunUp).mul(hill.x.mul(hill.x)).mul(3)))
      // Lava: the game's own, and worked out only where the sea is lava.
      const lava = vec3(0).toVar()
      If(this.uKind.y.greaterThan(0.5), () => {
        lava.assign(this.lava.sea(world.xz.add(this.uTile.xy), this.uTile.z, deepness.mul(FAR_DEPTH_SPAN), length(world.sub(cameraPosition)), this.uTime))
      })
      // Ice: floes in two whites with blue cracks, matt. To the game it is a thing that lies there, and not water.
      const k = this.uKind, level = vec3(0, 1, 0)
      const floe: N = mix(this.uDeep, this.uShallow, smoothstep(-0.2, 0.25, g2)).mul(float(1).sub(smoothstep(0.035, 0.0, abs(g1)).mul(0.5))).toVar()
      const ice = this.dusk.standing(floe.mul(matt), floe, level, hill, null, k.z)
      // No sea: the plain beyond the far ground's edge.
      const plain = this.dusk.ground(this.uFloor.mul(matt), this.uFloor, level, sight, hill, k.w)
      const rgb = water.mul(k.x).add(lava.mul(k.y)).add(ice.mul(k.z)).add(plain.mul(k.w))
      return this.stored(this.aired(rgb, world, float(0), vec3(0, 1, 0)))
    })()
    return m
  }

  /**
   * The painted land along a sight line, packed light by coverage and its coverage, from the driver's
   * own eye. Layer by layer from the near one: a guess at how far along the line the land is, the
   * painted distance in that place, twice over, and the place the two steps are making for. Heights,
   * bearings and rises are as the planet's curve draws them round each eye. Its light is read from
   * `spare` where that is the one on show, and from both only while one fades over to the other.
   * A line that passes over all of a layer's land is not looked up in it: most of an open sky.
   * Call inside an `Fn`.
   */
  private landAt(layers: THREE.RenderTarget, spare: THREE.Texture, across: N, up: N, out: N, nearness?: N): N {
    const [light, places] = layers.textures
    const flat = max(length(vec2(across, out)), 1e-4), way: N = vec2(across, out).div(flat).toVar(), rise: N = clamp(up.div(flat), -40, 40).toVar()
    // From the painter: the driver's eye on the ground, and over it by a share of the planet's radius.
    const inv: N = max(this.uInvR, 1e-5), eye: N = vec2(this.uView.x, float(FAR_PICTURE_BACK).sub(this.uView.z)).toVar()
    const over: N = this.uView.y.sub(this.uPainter).mul(inv).div(this.uView.y.mul(inv).add(1)).toVar()
    const back: N = dot(eye, way).toVar(), aside: N = back.mul(back).sub(dot(eye, eye)).toVar()
    /** How far along the line it is `d` metres from the painter. */
    const along = (d: N): N => max(sqrt(max(aside.add(d.mul(d)), 0)).sub(back), 0.5)
    const seen = (s: N): N => painterSees(s, eye, way, vec3(rise, over, inv)).toVar()
    const uvOf = (at: N, layer: FarLayer, rows: N): N => vec2(
      clamp(at.x.div(FAR_LAYERS_ARC).add(0.5), 0.5 / this.size.width, 1 - 0.5 / this.size.width),
      clamp(rows.y.sub(at.y).div(rows.y.sub(rows.x)).mul(layer.rows), 0.5, layer.rows - 0.5).add(layer.top).div(this.size.height),
    )
    // Where level ground would meet the line. Over the horizon nothing is known: begin at the end of
    // the layer where the painter would see the line lowest, so that it finds the land and not the sky over it.
    const fall: N = rise.negate(), horizon: N = this.uView.w, level: N = this.uView.y.mul(2).div(max(fall.add(sqrt(max(fall.mul(fall).sub(horizon.mul(horizon)), 0))), 1e-4)).toVar()
    const got: N = vec4(0, 0, 0, 0).toVar()
    this.size.layers.forEach((layer, k) => {
      If(got.a.lessThan(0.996), () => {
        const rows = this.uRows[k], near: N = along(float(layer.from)).toVar(), far: N = along(float(layer.to)).toVar()
        // At the horizon or over it only the layer's two ends are tried, below. Where the line passes over all its land at both, they would find nothing.
        const search: N = float(1).toVar()
        If(fall.lessThanEqual(horizon), () => { search.assign(step(min(seen(near).y, seen(far).y), rows.z)) })
        If(search.greaterThan(0), () => {
          const held = (s: N): N => clamp(s, near.mul(0.98), far.mul(1.02))
          // The land painted there, how much of the pixel it is and how far along the line it stands. Both
          // pictures fade to nothing over a ridge by the same shares, so one over the other is the ridge's
          // own distance right up to its last pixel. The faded number alone is a place where there is nothing.
          const look = (s: N): N => { const uv: N = uvOf(seen(s), layer, rows).toVar(); return vec2(texture(light, uv, float(0)).a, texture(places, uv, float(0)).r).toVar() }
          const stands = (at: N, s: N): N => select(at.x.greaterThan(0.02), held(along(at.x.div(max(at.y, 1e-6)))), s)
          const first: N = select(fall.greaterThan(horizon), clamp(level, near, far), select(eye.y.lessThan(0), far, near)).toVar()
          // Sky where the first guess looks is no proof that the line meets none of this layer: look again from its other end.
          const there: N = look(first), met = there.x.greaterThan(0.02)
          const second: N = select(met, stands(there, first), select(first.lessThan(far), far, near)).toVar(), third: N = stands(look(second), second).toVar()
          const was: N = second.sub(first).toVar(), now: N = third.sub(second).toVar()
          const still = abs(was).lessThan(1e-3), ratio = clamp(now.div(select(still, float(1), was)), -3, 0.85)
          const place = held(select(met.and(still.not()), second.add(now.div(float(1).sub(ratio))), third))
          const at: N = place.toVar(), shown: N = vec4(0, 0, 0, 0).toVar(), meets: N = float(0).toVar(), other = this.uSpare
          // The steps can end on land that stands well off the line, where the line has passed over a fold: what
          // is painted there counts only if it lies about where the line is. A line a little way in behind the
          // land has met it all the same, so more is allowed on that side.
          const arrive = (front: number, back: number): void => {
            const uv: N = uvOf(seen(at), layer, rows).toVar()
            shown.assign(vec4(0, 0, 0, 0))
            If(other.lessThan(1), () => { shown.addAssign(texture(light, uv, float(0)).mul(float(1).sub(other))) })
            If(other.greaterThan(0), () => { shown.addAssign(texture(spare, uv, float(0)).mul(other)) })
            const off: N = stands(vec2(shown.a, texture(places, uv, float(0)).r), at).sub(at).toVar()
            meets.assign(step(off, at.mul(front).add(0.5)).mul(step(off.negate(), at.mul(back).add(0.5))))
          }
          arrive(0.1, 0.2)
          // The last step can overshoot land the step before it had found, or read between two depths at an edge.
          If(meets.lessThan(0.5).and(abs(place.sub(third)).greaterThan(0.5)), () => { at.assign(third); arrive(0.2, 0.3) })
          shown.mulAssign(meets)
          if (nearness) nearness.addAssign(flat.div(at).mul(shown.a).mul(float(1).sub(got.a)))
          got.addAssign(shown.mul(float(1).sub(got.a)))
        })
      })
    })
    if (nearness) nearness.assign(nearness.div(max(got.a, 0.02)))
    return got
  }

  /**
   * What a vehicle's passing adds to this pixel of the opening: a touch on a still pool stood on edge.
   * A few low swells spread from where it went through, slower as they go. Each shows only where its
   * slope faces up, or a little toward the way it is looked at, in the light of the far horizon, so
   * they are broken arcs and never whole rings; and they are gone before the stone. Light on top:
   * nothing in the picture is moved by it.
   */
  private shimmerLight(across: N, out: N): N {
    const at: N = positionGeometry.xy, off: N = at.sub(this.uShimmer.xy).toVar(), far = max(length(off), 0.5).toVar(), age = this.uShimmer.z
    const left = float(1).sub(age), run = far.sub(float(1.5).add(float(1).sub(left.mul(left)).mul(17))).toVar(), width = run.div(age.mul(2).add(1.8))
    const slope = exp(width.mul(width).negate()).mul(sin(run.mul(Math.PI * 2 / 2.6))).mul(off.y.add(off.x.mul(across)).div(far))
    const sheen = max(slope, 0).toVar(), rim = smoothstep(0, 3, float(ARCH_RING_RADIUS).sub(length(at.sub(vec2(0, ARCH_RING_CENTRE_Y)))))
    const from: N = (max as N)(this.uOpenSide.mul(this.uOpenExpose), this.uGlow.mul(0.05))
    // A pool gives back more of the light the more it is looked along.
    return from.mul(sheen.mul(sheen).mul(rim).mul(float(1).sub(out.mul(0.5))).mul(this.uShimmer.w))
  }

  /** The far picture along this pixel's sight line, as light for the main scene, and in `a` how much of it may glow. `opening`: in its ring, not held over the screen. `builder`: of the shader this goes into, which in a pass that keeps motion is given the picture's own. Call inside an `Fn`. */
  private picture(opening: boolean, builder: unknown): N {
    const moving = keepsMotion(builder)
    const { plane, layers, spare } = this
    // The sight line as the screen has it. The opening is drawn bent round this world's planet, so
    // its own flat position would look too high through it: 0.4 m at 25 m off, enough to hide the
    // whole far deck under the near sill.
    const view = (getViewPosition as N)(screenUV, float(0.5), cameraProjectionMatrixInverse)
    const sight = normalize(cameraWorldMatrix.mul(vec4(view, 0)).xyz).toVar()
    // In the opening's frame: across, up, and through it.
    const across = dot(sight, this.uR).toVar(), up = dot(sight, this.uU).toVar(), out = max(dot(sight, this.uN).negate(), 1e-4).toVar()
    // From here on the sight line is the one that leans on the opening's surface. The light on that surface, and in `a` how much of the picture it covers, waits to be laid over it.
    const onSurface: N = vec4(0, 0, 0, 0).toVar(), gather: N = float(1).toVar(), line: N = float(0).toVar()
    if (opening) If(this.uPool.y.greaterThan(0), () => {
      const surface = poolSurface(positionGeometry.xy, up, out, { pool: this.uPool, beat: this.uPoolBeat, grain: this.uPoolGrain, high: this.uPoolSky, low: this.uPoolHorizon, sun: this.uPoolSun, shine: this.uPoolShine })
      const lean: N = surface.lean.toVar()
      onSurface.assign(vec4(surface.light, surface.cover)); gather.assign(surface.gather); line.assign(surface.line)
      sight.addAssign(this.uR.mul(lean.x).add(this.uU.mul(lean.y))); across.addAssign(lean.x); up.addAssign(lean.y)
    })
    // One over how many times this sight line's length off the land lies that it meets. The sky's is 0.
    const nearness: N = float(0).toVar()
    let far: N
    if (layers && spare) {
      far = vec4(0, 0, 0, 0).toVar()
      If(this.uLand.greaterThan(0), () => { far.assign(this.landAt(layers, spare.texture, across, up, out, moving ? nearness : undefined).mul(this.uLand)) })
    } else {
      // The window the picture was drawn through is held as tangents, so a place in it is the sight
      // line's own. v runs down the picture: a render target's first row is its top.
      const uv: N = clamp(vec2(across.div(out).sub(this.uWin.z), this.uWin.w.sub(up.div(out))).mul(this.uWin.xy), this.uPart.zw, float(1).sub(this.uPart.zw)).mul(this.uPart.xy).toVar()
      far = texture(plane!.texture, uv)
      if (moving) {
        const depth: N = texture(plane!.depthTexture!, uv)
        nearness.assign(depth.load(ivec2(uv.mul(vec2(depth.size())))).r.mul(this.uPlaneDeep.x).add(this.uPlaneDeep.y).mul(out))
      }
    }
    if (moving) this.motion.assign(this.motionOf(normalize(view), nearness))
    const land = vec4(far).toVar(), sky = vec4(0, 0, 0, 0).toVar(), open = float(1).sub(land.a)
    const toSky: N = normalize(this.uTurn.mul(sight)).toVar(), planets = this.planets.over(toSky)
    If(land.a.lessThan(0.996), () => { sky.assign(this.skyLight(toSky, planets)) })
    // Laid together packed, as the pixels of the land's own edges are: a bright sky does not eat them.
    const light = decodeFar(land.rgb.add(encodeFar(sky.rgb.mul(this.uOpenExpose)).mul(open))).toVar()
    // The game's own stars (`AlienSkyMesh.ts`), set here at the screen's sharpness wherever the far sky
    // is open and dark enough. The light so far is exposed as the far world's, and so are they.
    const toStars = vec3(this.uStarTurn.mul(sight)).toVar(), stepX = dFdx(toStars).toVar(), stepY = dFdy(toStars).toVar()
    If(this.uStars.x.greaterThan(0), () => {
      const skyLum: N = dot(light, vec3(0.2126, 0.7152, 0.0722)).div(max(this.uOpenExpose, 1e-4)).toVar()
      const dark: N = float(1).sub(smoothstep(0.015, 0.335, skyLum)).toVar(), tint: N = vec3(1).toVar()
      // Fire's are out by day from just above the glow along its horizon, in the colour of its vapour, and not round the sun.
      If(this.uStarDay.x.greaterThan(0.001), () => {
        const V = FIRE_COSMIC_VAULT, high: N = smoothstep(V.starLo, V.starHi, toSky.y.add(this.uStarDay.z).div(this.uStarDay.z.add(1)))
        dark.assign(max(dark, float(1).sub(smoothstep(V.starSky, V.starSky + V.starSkySpan, skyLum)).mul(high).mul(float(1).sub(smoothstep(0.96, 0.996, dot(toSky, this.uOpenSun)))).mul(this.uStarDay.x)))
        tint.assign(mix(tint, vec3(...V.starTint), this.uStarDay.y))
      })
      const gain = this.uStars.x.mul(sky.a).mul(open).mul(dark).toVar()
      If(gain.greaterThan(0.002), () => {
        light.addAssign(tint.mul(galacticSkyNode({
          skyDir: normalize(toStars), pixelAngle: sqrt(max(dot(stepX, stepX), dot(stepY, stepY))), gain, starSize: this.uStarLook.x, radius: this.uStars.y,
          twinkle: this.uStars.z, clarity: this.uStars.w, orbitalStars: float(1), milkyWay: this.uStarLook.y, boost: this.uStarLook.z, exposure: float(1),
          milkyWayLookMode: milkyWayLook.value >= 0.5 ? 1 : 0, leanMobile: resolvedQualityProfile() === 'mobile',
        })))
      })
    })
    if (opening) If(this.uShimmer.w.greaterThan(0), () => { light.addAssign(this.shimmerLight(across, out)) })
    // The surface's own light is laid over it here, before the bend: that turns a bright sky into light so lopsided that anything mixed with it after would come out yellow.
    // None of it feeds this world's glow, however strong it is set: over the far land too, only that land's own light may.
    const quiet: N = open.toVar()
    if (opening) If(this.uPool.y.greaterThan(0), () => {
      light.assign(throughPool(light, { gather, line, cover: onSurface.a, light: onSurface.rgb }, land.a))
      const measure = vec3(0.2126, 0.7152, 0.0722)
      quiet.assign((mix as N)(open, 1, clamp(dot(onSurface.rgb, measure).div(max(dot(light, measure), 1e-4)), 0, 1)))
    })
    // Bent the other way from this world's colour grade, which the whole frame is about to go through, to the far world's own.
    const own = texture3D(this.gradeTex, encodeFar(light).mul((FAR_GRADE_SIDE - 1) / FAR_GRADE_SIDE).add(0.5 / FAR_GRADE_SIDE), float(0)).rgb
    const shows: N = this.uDim.mul(this.uDim), seen = decodeFar(own).mul(shows)
    // Only between destinations does the opening hold a little of the frame's own light, and the surface alone, as it lies over a black sky.
    const between: N = onSurface.rgb.mul(float(1).sub(shows)).mul(POOL_OVER_DARK)
    return vec4(seen.add(between).mul(this.uGain).add(this.uGlow.mul(float(1).sub(this.uDim).mul(0.05))), glowShare(quiet))
  }

  /**
   * How far across the screen a far place has moved since the last frame, as the game's own motion is
   * written (CurvedVelocity.ts). `sight`: the way to it as the camera sees it, `nearness`: one over how far off
   * it is, and 0 for the sky, which only turns.
   */
  private motionOf(sight: N, nearness: N): N {
    const on = (seen: N): N => { const at: N = seen.mul(vec4(sight, nearness)).toVar(); return at.xy.div(max(at.w, 1e-3)) }
    return on(this.uNow).sub(on(this.uWas))
  }

  /**
   * In a pass that keeps motion, have this material write the picture's own in place of its sheet's: the
   * sheet stands in this world, and what is seen through it lies far behind. By the sheet's, a drive past
   * looks the last frame up in the wrong place, and the far world goes soft in a sharp ring.
   */
  private moves(m: THREE.NodeMaterial): void {
    const setup = m.setup.bind(m)
    m.setup = (builder: THREE.NodeBuilder) => {
      // Set for this build alone. Left on the material it would be part of what names its program, and that would be built twice.
      m.mrtNode = keepsMotion(builder) ? this.motionOut : null
      try { return setup(builder) } finally { m.mrtNode = null }
    }
  }

  /**
   * Lay a material's pixels down as they are, alpha and all: that is the glow's mark (glowMark.ts), and
   * no opacity. Not `NoBlending`, for which the weather's fog would take a mark of 0 on something see-through for a pixel unseen.
   */
  private laid(m: THREE.Material): void {
    m.blending = THREE.CustomBlending
    m.blendSrc = THREE.OneFactor
    m.blendDst = THREE.ZeroFactor
  }

  /**
   * The opening in its frame: as solid as the stone round it. It is drawn with the world's solid things,
   * so whatever stands behind it, sea and sky too, is thrown away by its depth before it is shaded, and
   * the water, the mist and the glass in front of it lie over the picture as they do over the stone.
   * Nothing in its shader may `Discard`: on many devices that puts the depth test after the shading.
   * Not blended: its alpha is the glow's mark (glowMark.ts), and stands as it is.
   */
  private openingMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    m.fog = true // the near world's own air lies over the opening, as over everything else at that distance
    m.side = THREE.FrontSide
    if (this.curve) applyCurve(m)
    m.colorNode = Fn((_: unknown[], builder: unknown) => this.picture(true, builder))()
    this.moves(m)
    return m
  }

  /**
   * The held view: the opening's sheet, opened out to the whole screen with `fill`, at one depth just
   * past the vehicle. Two passes. The first is opaque, over all of the world drawn so far whatever
   * its depth, and leaves its own depth for the vehicle to be drawn in front of. The second (`wipe`)
   * comes after the world's transparent things and draws the same picture wherever the first still
   * shows, so no water, spray or snow of the world being replaced is left on it.
   *
   * The dissolve takes pixels away one by one, both passes the same ones: each pixel is all picture
   * or all world, its water too. A see-through sheet cannot do that, the sea would come on at once.
   */
  private heldMaterial(wipe: boolean): THREE.NodeMaterial {
    const m = this.bare(false)
    m.transparent = wipe
    m.depthFunc = wipe ? THREE.LessEqualDepth : THREE.AlwaysDepth
    m.depthWrite = !wipe
    m.side = THREE.DoubleSide
    m.forceSinglePass = true
    this.laid(m)
    if (this.curve) applyCurve(m)
    const square = attribute('farSquare', 'vec2'), open = smoothstep(0, 1, this.uFill)
    // The depth of a point straight ahead, whichever way the renderer's depth runs. The wipe is a hair nearer.
    const ahead: N = cameraProjectionMatrix.mul(vec4(0, 0, this.uHoldDepth.mul(wipe ? -0.995 : -1), 1))
    const at: N = (mix as N)(modelViewProjection, vec4(square.x, square.y, 0, 1), open)
    m.vertexNode = vec4(at.xy, ahead.z.div(ahead.w).mul(at.w), at.w)
    m.colorNode = Fn((_: unknown[], builder: unknown) => {
      If((interleavedGradientNoise as N)(screenCoordinate.xy.add(this.uGrain)).lessThan(this.uDissolve), () => { Discard() })
      return this.picture(false, builder)
    })()
    this.moves(m)
    return m
  }
}

const STAND_IN: ArchSite = { pose: { p: [0, 0, 0], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false }

function standingGeometry(s: FarStanding): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(s.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(s.normals, 3))
  geo.setAttribute('farColor', new THREE.BufferAttribute(s.colors, 4, true))
  geo.setIndex(new THREE.BufferAttribute(s.indices, 1))
  return geo
}

function keyOf(dest: ArchDestination, site: ArchSite | null): string {
  const world = `${dest.recipe}:${dest.seed}:${dest.spaceBases ?? ''}`
  if (!site) return `${world}:own`
  const { p, n } = site.pose
  return `${world}:${p[0].toFixed(1)},${p[1].toFixed(1)},${p[2].toFixed(1)}:${n[0].toFixed(3)},${n[2].toFixed(3)}`
}

export { FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED }
