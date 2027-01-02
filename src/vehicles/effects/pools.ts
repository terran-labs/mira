/**
 * Ground pools: the light other vehicles' headlights throw on the ground ahead of them. The
 * owner, 24 November 2026: "if the frame rate can be supported, bot headlights should
 * illuminate the ground."
 *
 * No light is added for them. A real light per bot would rebuild every lit shader when one
 * arrives and costs every lit pixel on screen; only your own vehicle has real spot lights
 * (effects/index.ts). Instead each other vehicle with its lamps on gets a patch of mesh laid on
 * the ground ahead of it:
 *
 *   - one mesh for every pool, one draw call, one material, built under cover with the rest
 *     (EffectWorld.registerWarm), so nothing is built when a bot arrives or leaves;
 *   - each patch is a small grid draped over the terrain on the CPU each frame (terrain.heightAt
 *     at each vertex of the visible terrain grid) and bent with the planet like everything else drawn (applyCurve);
 *   - the shape of the light is computed per pixel in the shader from each vertex's place in its
 *     patch: brightest just ahead of the lamps, widening and fading down the road, soft at the
 *     sides. Nothing is loaded;
 *   - it adds light tinted by the colour of the ground under it (groundTone.ts groundColour, the
 *     colour the terrain itself is drawn from), plus the lamp's own warm white in its hot centre
 *     (POOL_CORE), as a strongly lit patch of ground saturates toward the beam's colour. So the
 *     core is pale, the edges red on red sand and dark rock stays dark,
 *     and the amount added does not depend on how much moon or dusk light is already there, as
 *     with a real lamp. (A first version multiplied the ground instead; at dusk the ground is
 *     darker than under the moon and the pools nearly vanished.) No depth or colour copy is
 *     read, and the shadow pass is not involved.
 *
 * Where the light falls is not drawn by hand: each pixel of the patch evaluates the same spot
 * equation as the player's own lamps, from the vehicle's one lamp pose (lamps.ts): the lamp's
 * place and axis, its spread with an even fall from the axis, a linear fall with distance to its
 * reach, and the ground facing the lamp. So a pool is exactly where the beam in mist (cones.ts)
 * lands, bright centre and soft skirt out to the full spread. A lamp too high for its lower
 * edge to reach the ground throws no pool at all.
 *
 * In a cave there are two grounds, the hill and the floor under it (caves/lampCave.ts, #1227), and
 * one patch cannot lie on both without a curtain of light hung between them. So a lamp in a cave or
 * shining into one lays two patches of the same light: one on the hill, faded out where the mouth is
 * cut from it, and one on the floor. Deep in, only the floor's.
 *
 * The player's own lamp lights the cave's rock in the rock's shader (caveHeadlight.ts), so it lays no sheet on the
 * floor. The first metres of a mouth wear the outdoor ground instead, floor and walls, and that shader has no lamp:
 * there the patch lies on the very triangles that are drawn (layMouth, #1028).
 *
 * A frozen sea with open water in it has two as well, the ice and the bed under the water
 * (terrain/lampIce.ts, #1233). A lamp over the ice lays its patch on the ice, level past its edge, and
 * each pixel ends the light just inside that edge, so none hangs over the water.
 *
 * Strength per vehicle follows its lamps as the beams in mist do (cones.ts): the dusk-to-dawn
 * ramp of the real spot lights, the room's buggy headlight setting (light.buggyHeadlights) for
 * buggies, and each kind's beam factor (light.buggyBeams, light.hovercraftBeams, light.jetBeams),
 * all in the Game card's Vehicle looks. Then light.groundPools, each player's own: 0 is off,
 * and the quality level sets it (core/quality.ts PRESET_TABLE).
 */
import * as T from 'three/webgpu'
import { Fn, If, attribute, clamp, dot, float, inverseSqrt, max, min, mix, positionGeometry, uniform, varying, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { WAVE_MAX_AMPLITUDE } from '../../../shared/water/waves'
import { applyCurve } from '../../world/curve'
import { cameraInPocket, cameraInWater, cameraInWaterNode } from '../../world/water/daylight'
import { lampLightThroughWater, waterSight } from '../../world/water/sight'
import type { LampCave } from '../../world/terrain/caves/lampCave'
import { ICE_EDGE_FAR, type LampIce } from '../../world/terrain/lampIce'
import { groundHit, lampAxis, lampHere, lampWetness, type LampPose } from './lamps'
import { DEEP_WATER } from './poolGround'
import { headlightDarkGround, lampGroundGain } from './lampDarkGround'
import { RIDE_GRAZE_GAIN_MAX, rideDistanceEnvelope, rideGrazingIncidence } from './rideLamp'
import {
  POOL_BEAM_COLOUR, POOL_CORE, POOL_CORE_POWER, POOL_INV_DIST_MAX, POOL_MAX_SHAPE, POOL_PEAK, POOL_REFERENCE,
  clearActivePoolLight, setActivePoolLight, smooth01,
} from './poolLight'

export { POOL_CORE, POOL_CORE_POWER, POOL_PEAK, POOL_REFERENCE }

type N = any // TSL node

/**
 * Other vehicles' headlight pools on the ground: 0 off, 1 the strength matched to your own
 * vehicle's real beam on the same ground (tuned by night frames). Each player's own setting,
 * set by the quality level.
 */
export const groundPools = defineParam({
  id: 'light.groundPools', label: "Other vehicles' headlights on the ground", group: 'Light', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})

// Room for 56 by 56 cells, or as many in a wider and shorter patch: 110 m square at 2 m pitch (every
// vehicle's dry Ride beam on steep #1352 curved hills), and at 4 m pitch the Jet's 272 by 150 m under
// water, where the lamps open wide (lampHere). So none falls back to coarse 8 m cutouts (#912, #1372).
const MAX_CELLS = 56
const VERTS = (MAX_CELLS + 1) ** 2, INDICES = MAX_CELLS ** 2 * 6
/** Metres above the ground the patch is laid, against flicker with the terrain's own surface. */
const LIFT = 0.06
/** Render order of the pools, and of those beyond the water (acrossSurface.ts orderFor). */
export const POOL_ORDER = 1, POOL_ORDER_BEYOND_WATER = POOL_ORDER - 32
/** Pools beyond this distance from the camera are not drawn; they fade over the last FADE_FAR m. */
export const POOL_RANGE = 220
const FADE_FAR = 40
/** The beam's warm white, as the real spot lights use. */
const BEAM = POOL_BEAM_COLOUR

/** One vehicle's pool to draw this frame. */
export interface PoolSource {
  /** A moving lens supplies its world position directly. */
  readonly origin?: T.Vector3
  readonly object: T.Object3D
  /** The vehicle's one lamp pose (lamps.ts), and the scale its lamp points are drawn at. */
  readonly pose: LampPose
  readonly size: number
  /** 0 to 1 and beyond: night ramp times the lamp's and the kind's factors times groundPools. */
  readonly strength: number
  /** The local driver's Ride view only (rideLamp.ts): metres from the lamp where its light starts and is full. */
  readonly near0?: number
  readonly near1?: number
  /** Far-beam strength multiplier beyond `near1` and rough-ground grazing lift (#912). */
  readonly farRatio?: number
  readonly graze?: number
  /** True for the player's own fallback pool when real SpotLights are off (#1179). */
  readonly local?: boolean
  /** True for the local vehicle when `cave-rock` evaluates the analytical headlight beam directly (#1254). */
  readonly skipCaveFloor?: boolean
}

/** Optional update hints for `GroundPools.update` (#1560). */
export interface PoolUpdateOptions {
  /** Monotonic world/terrain revision; enables lossless full-frame stationary caching when supplied. */
  readonly cacheEpoch?: number
  /** Minimal-quality fast path (`gfx=0`): keeps native cell pitch on dunes, culls out-of-cone vertices, and interpolates dry ground tint along the beam axis. */
  readonly coarse?: boolean
  /** The water's surface with its waves, where `heightAt` gives deep water its level at rest (poolGround.ts). */
  readonly waveAt?: (x: number, z: number) => number
}

/** Preallocated per-source snapshot used for staging and lossless stationary pose caching (#1560). */
interface PoolSourceSnapshot {
  lx: number; ly: number; lz: number
  ax: number; ay: number; az: number
  lowX: number; lowY: number; lowZ: number
  uzX: number; uzZ: number
  cosSpread: number; sinSpread: number; tanSpread: number
  reach: number; strength: number
  near0: number; near1: number; farRatio: number; graze: number
  submerged: number; scale: number
  local: boolean; skipCaveFloor: boolean;
  cave: LampCave | null; ice: LampIce | null; mouth: T.BufferGeometry | null
}

function makeSnapshot(): PoolSourceSnapshot {
  return {
    lx: 0, ly: 0, lz: 0,
    ax: 0, ay: 0, az: 0,
    lowX: 0, lowY: 0, lowZ: 0,
    uzX: 0, uzZ: 0,
    cosSpread: 1, sinSpread: 0, tanSpread: 0,
    reach: 0, strength: 0,
    near0: 0, near1: 0, farRatio: 1, graze: 0,
    submerged: 0, scale: 1,
    local: false, skipCaveFloor: false,
    cave: null, ice: null, mouth: null,
  }
}

/** The colour of the surface a pool lies on; `beneath` when it lies on the bed under water, `inCave` on a cave's floor, `onIce` on ice whose edge is nearer than the place. */
export type TintAt = (x: number, z: number, out: { r: number; g: number; b: number }, beneath?: boolean, inCave?: boolean, onIce?: boolean, bankRock?: number) => void
/** The cave a lamp shines in, if any (Terrain.lampCave). */
export type CaveAt = (x: number, y: number, z: number, dirX: number, dirZ: number, reach: number) => LampCave | null
/** The edge of a frozen sea's ice by a lamp, if any (Terrain.lampIce). */
export type IceAt = (x: number, y: number, z: number, reach: number) => LampIce | null

/**
 * Where the light ends at the edge of the ice: ICE_CLEAR metres inside it, gone from full over the ICE_SOFT
 * before that. The edge is known at the patch's corners, 4 m apart, and is ragged between them: a straight
 * line from corner to corner strays 0.57 m onto the water at most (three Glacial worlds, 25 December 2026),
 * so the clearance keeps the light off it. Held by ice-edge-headlights-1233.test.ts.
 */
export const ICE_CLEAR = 0.6, ICE_SOFT = 1.2
/**
 * Default bot cross-fade width (m) at a cave mouth's HoleSkin underlap lip (`dFloor` from `+0.12 m`
 * down to `-0.04 m`) where sheet 0 and sheet 1 sum cleanly to 1. For the local vehicle (`skipCaveFloor`),
 * sheet 0 uses `cave.mouthSoft` (~1.25 m horizontal roll-off scaled by approach slope) so rising
 * approach banks soften naturally over the crest into the tunnel mouth with zero hard slice (#1254).
 */
export const CAVE_MOUTH_SHIFT = 0.04
export const CAVE_MOUTH_SOFT = 0.16
/** Vertical range (m) below the mouth floor over which steep approach bank normals round gently toward the cave floor grade (#1254). */
const CAVE_LIP_SLOPE_BEVEL = 1.4
const CAVE_LIP_SLOPE_FLOOR = 0.50
// The bank turns down 32 cm behind the floor (realHoles.ts). Keep the
// existing fade clear of that overlap. Otherwise the bank hides an already
// lit floor triangle and its silhouette cuts a notch out of the beam.
const FLOOR_START = 0.32 + CAVE_MOUTH_SOFT
const FLOOR_FADE = 0.24
const FLOOR_END = FLOOR_START + FLOOR_FADE

const POOL_RANGE_SQ = POOL_RANGE * POOL_RANGE
const POOL_FADE_START_SQ = (POOL_RANGE - FADE_FAR) * (POOL_RANGE - FADE_FAR)
const INV_FADE_FAR = 1 / FADE_FAR
const lamp = new T.Vector3(), lower = new T.Vector3()
let cachedSpread = NaN, cachedCosSpread = 1, cachedSinSpread = 0, cachedTanSpread = 0

/**
 * A pool vertex's floats, side by side in one buffer: position, slope (x, z and the reach scale),
 * strength, beneath, tint, lamp (place and cosine of its spread), axis (and reach), the ice's edge and the upward part
 * of its normal: 1 beside the slope of a ground seen from above, less on a mouth's walls, below 0 on its roof. A frame's
 * pools are then one upload, not eight.
 */
const POS = 0, SLOPE = 3, STRENGTH = 6, BENEATH = 7, TINT = 8, LAMP = 11, AXIS = 15, EDGE = 19, WATER_DELTA = 20, UP = 21, STRIDE = 22
/** Metres the light stands off a mouth's own triangles, against flicker with them. */
const MOUTH_LIFT = 0.01
/** Metres round the light in which a mouth's corners are taken along: the far level's triangles are up to 3.5 m long. */
const MOUTH_MARGIN = 4
/** A normal's upward part between which a mouth's rock goes from wall to ground: about the slope at which open ground turns to rock (surface.ts). */
const MOUTH_WALL_UP = 0.63, MOUTH_GROUND_UP = 0.83

/** Corners of a mouth's rock measured in one frame: the largest public mouth has 4,500 and takes 5 ms at once. The light first touches it from far off. */
const MOUTH_STEP = 400
/** The lamp may move this far (m) and turn this much (radians) before the lit part of a mouth is chosen again; the choice reaches as much further than the light. */
const MOUTH_MOVE = 2, MOUTH_TURN = 0.05
/** Below this much movement (m) and turning a parked car's light on a mouth stays as it lies. */
const MOUTH_STILL = 0.002, MOUTH_STILL_TURN = 1e-4
/** Floats kept for a corner: the edge of its light (NaN until the light first touches it) and its place in the cave. */
const MOUTH_AT = 4
/** A mouth's rock: what stays the same about each corner, the corners and triangles chosen last, and each corner's place among them. */
interface Mouth { readonly rock: T.BufferGeometry; readonly corners: Float32Array; readonly at: Int32Array; readonly chosen: Int32Array; readonly triangles: Uint32Array }
const inCave = { s: 0, t: 0, floor: 0 }
const seen: [number, number, number] = [1, 1, 1]
/**
 * How far along an axis a light gets that leans `along` it (a cosine), as a share of its reach. It ends at its reach in every
 * direction; the flat end of its cone lies further out, and where the lamps open wide (lampHere) would spread the same cells
 * twice as thin.
 */
const lightExtent = (along: number, cos: number, sin: number): number =>
  along >= cos ? 1 : Math.max(0, along * cos + sin * Math.sqrt(Math.max(0, 1 - along * along)))
const away2 = (v: T.Vector3, x: number, y: number, z: number): number => (v.x - x) ** 2 + (v.y - y) ** 2 + (v.z - z) ** 2

/**
 * The player's light on the rock of a cave's mouth (#1028): a copy of the triangles it can reach, with their own normals,
 * its walls and roof in the cave's colour, its floor in that of the ground before it, as they are drawn.
 *
 * It lies at the start of the buffers and stays there: which triangles are lit is chosen again only when the lamp has moved
 * or turned by a fair amount, between choices only what moves with the lamp is written, and for a parked car nothing.
 */
class MouthLight {
  /** What lies at the start of the buffers. */
  corners = 0
  indices = 0
  /** Patches' room that takes. */
  room = 0
  /** Whether this frame's lamp lights it. */
  lit = false
  /** What of it was written this frame. */
  moved = false
  replaced = false
  private readonly mouths = new WeakMap<T.BufferGeometry, Mouth>()
  private mouth: Mouth | null = null
  private next: Mouth | null = null
  private nextCorners = 0
  private nextIndices = 0
  /** False while corners still wait to be measured. */
  private whole = false
  // The lamp at the last choice, and as last written.
  private readonly chosenLamp = new T.Vector3()
  private readonly chosenAxis = new T.Vector3()
  private readonly lamp = new T.Vector3()
  private readonly axis = new T.Vector3()
  private readonly tints: readonly [Parameters<TintAt>[2], Parameters<TintAt>[2]] = [{ r: 0, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }]
  private ox = 0
  private oz = 0
  private cosSpread = 0
  private chosenSpread = 0
  private reach = 0
  private wet = 0
  private dark = 0
  private strength = -1
  private near0 = 0
  private near1 = 0
  private farRatio = 0

  constructor(private readonly d: Float32Array, private readonly index: Uint32Array) {}

  /** Before the frame's patches: puts the last choice at the start of the buffers. */
  begin(): void {
    this.lit = this.moved = this.replaced = false
    const mouth = this.next
    if (mouth === null) return
    this.next = null; this.mouth = mouth
    this.corners = this.nextCorners; this.indices = this.nextIndices
    this.room = Math.ceil(Math.max(this.corners / VERTS, this.indices / INDICES))
    this.replaced = true; this.strength = -1
    const d = this.d, p = mouth.rock.getAttribute('position').array, normal = mouth.rock.getAttribute('insetFrame').array, [wall, ground] = this.tints
    for (let v = 0; v < this.corners; v++) {
      const i = mouth.chosen[v], o = v * STRIDE, nx = normal[i * 4], ny = normal[i * 4 + 1], nz = normal[i * 4 + 2]
      d[o + POS] = p[i * 3] + this.ox + nx * MOUTH_LIFT; d[o + POS + 1] = p[i * 3 + 1] + ny * MOUTH_LIFT; d[o + POS + 2] = p[i * 3 + 2] + this.oz + nz * MOUTH_LIFT
      d[o + BENEATH] = 0; d[o + WATER_DELTA] = -100
      const rise = p[i * 3 + 1] - mouth.corners[i * MOUTH_AT + 3]
      const bank = smooth01((0.5 - rise) / 0.25) * smooth01((ny - 0.3) / (MOUTH_WALL_UP - 0.3))
      const level = Math.max(bank, smooth01((ny - MOUTH_WALL_UP) / (MOUTH_GROUND_UP - MOUTH_WALL_UP)))
      // The daylight normal carries hillside paint onto the level floor.
      // Do not let that slope turn the floor away from a lamp driving out.
      const tilt = 1 - level
      d[o + SLOPE] = -nx * tilt; d[o + SLOPE + 1] = -nz * tilt; d[o + SLOPE + 2] = this.wet; d[o + UP] = ny
      d[o + TINT] = wall.r + (ground.r - wall.r) * level
      d[o + TINT + 1] = wall.g + (ground.g - wall.g) * level
      d[o + TINT + 2] = wall.b + (ground.b - wall.b) * level
      d[o + AXIS + 3] = this.reach
    }
    for (let k = 0; k < this.indices; k++) this.index[k] = mouth.triangles[k]
  }

  /** The lamp as it stands this frame. A new choice is laid with the next one. */
  shine(rock: T.BufferGeometry, cave: LampCave, room: number, lx: number, ly: number, lz: number, ax: number, ay: number, az: number, cosSpread: number, reach: number,
    strength: number, near0: number, near1: number, farRatio: number, wet: number, tintAt: TintAt, hillAt: (x: number, z: number) => number): void {
    // The same rock on the same side of the wrapping world: its place carries rounding that changes as the lamp moves.
    this.lit = this.mouth !== null && this.mouth.rock === rock && Math.abs(this.ox - cave.mouthRockX) < 1 && Math.abs(this.oz - cave.mouthRockZ) < 1
    if (this.lit && (away2(this.lamp, lx, ly, lz) > MOUTH_STILL * MOUTH_STILL || away2(this.axis, ax, ay, az) > MOUTH_STILL_TURN * MOUTH_STILL_TURN
      || Math.abs(this.strength - strength) > 0.002 * strength || Math.abs(this.cosSpread - cosSpread) > MOUTH_STILL_TURN || this.near0 !== near0 || this.near1 !== near1 || this.farRatio !== farRatio)) {
      this.moved = true
      this.lamp.set(lx, ly, lz); this.axis.set(ax, ay, az)
      this.strength = strength; this.cosSpread = cosSpread; this.near0 = near0; this.near1 = near1; this.farRatio = farRatio
      const d = this.d, c = this.mouth!.corners, chosen = this.mouth!.chosen
      const share = rock.getAttribute('lampShare')
      // Looking out, the floor hides the bank instead. Let the beam on
      // that floor reach the lip as the lamp passes under the hill.
      const floorEdge = FLOOR_START - FLOOR_END * cave.underHill
      for (let v = 0, o = 0; v < this.corners; v++, o += STRIDE) {
        const q = chosen[v] * MOUTH_AT
        const floor = d[o + POS + 1] <= c[q + 3] + 0.5 && d[o + UP] > 0.3
        d[o + EDGE] = ICE_CLEAR + ICE_SOFT * (floor ? (c[q] - floorEdge) / FLOOR_FADE
          : (c[q] + CAVE_MOUTH_SOFT - CAVE_MOUTH_SHIFT) / CAVE_MOUTH_SOFT)
        const mdx = d[o + POS] - lx, mdy = d[o + POS + 1] - ly, mdz = d[o + POS + 2] - lz
        const dryEnv = near1 > 0 ? rideDistanceEnvelope(Math.sqrt(mdx * mdx + mdy * mdy + mdz * mdz), near0, near1, farRatio) : 1
        d[o + STRENGTH] = strength * cave.mouthShareAt(c[q + 1], c[q + 2], c[q + 3]) * dryEnv * (share?.getX(chosen[v]) ?? 1)
        d[o + LAMP] = lx; d[o + LAMP + 1] = ly; d[o + LAMP + 2] = lz; d[o + LAMP + 3] = cosSpread
        d[o + AXIS] = ax; d[o + AXIS + 1] = ay; d[o + AXIS + 2] = az
      }
    }
    // A light that opens as the car drives in (lampHere) uses up the same spare angle as one that turns.
    const spread = Math.acos(cosSpread), spare = MOUTH_TURN - Math.abs(spread - this.chosenSpread)
    if (this.lit && this.whole && this.reach === reach && this.wet === wet && this.dark === headlightDarkGround.value && spare > 0
      && away2(this.chosenLamp, lx, ly, lz) < MOUTH_MOVE * MOUTH_MOVE && this.chosenAxis.x * ax + this.chosenAxis.y * ay + this.chosenAxis.z * az > Math.cos(spare)) return
    this.chosenLamp.set(lx, ly, lz); this.chosenAxis.set(ax, ay, az)
    this.chosenSpread = spread; this.reach = reach; this.wet = wet; this.dark = headlightDarkGround.value
    this.choose(rock, cave, room, hillAt)
    tintAt(lx + ax * 8, lz + az * 8, this.tints[0], false, true)
    tintAt(cave.frontX, cave.frontZ, this.tints[1], true, false, false, cave.bankRock)
    for (const tint of this.tints) {
      const lift = lampGroundGain(0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b, this.dark)
      tint.r *= lift; tint.g *= lift; tint.b *= lift
    }
  }

  /** After the frame's patches: the light is gone from a mouth the lamp has left. */
  end(): void {
    if (this.lit) return
    this.mouth = null
    this.corners = this.indices = this.room = 0
  }

  private choose(rock: T.BufferGeometry, cave: LampCave, room: number, hillAt: (x: number, z: number) => number): void {
    const p = rock.getAttribute('position').array, triangles = rock.index!.array, count = p.length / 3
    let mouth = this.mouths.get(rock)
    if (!mouth) this.mouths.set(rock, mouth = { rock, corners: new Float32Array(count * MOUTH_AT).fill(NaN), at: new Int32Array(count), chosen: new Int32Array(count), triangles: new Uint32Array(triangles.length) })
    const c = mouth.corners, at = mouth.at, ox = this.ox = cave.mouthRockX, oz = this.oz = cave.mouthRockZ
    const { x: lx, y: ly, z: lz } = this.chosenLamp, { x: ax, y: ay, z: az } = this.chosenAxis
    // -2: out of the light. -1: in it, not yet chosen. The light's cone is as much wider as the lamp may turn.
    const margin = MOUTH_MARGIN + MOUTH_MOVE, far = this.reach + margin, farSq = far * far
    const cosWide = Math.cos(this.chosenSpread + MOUTH_TURN)
    for (let i = 0, q = 0; i < count; i++, q += 3) {
      const x = p[q] + ox - lx, y = p[q + 1] - ly, z = p[q + 2] + oz - lz, dSq = x * x + y * y + z * z
      at[i] = dSq < farSq && x * ax + y * ay + z * az + margin >= Math.sqrt(dSq) * cosWide ? -1 : -2
    }
    let chosen = 0, added = 0, measured = 0
    this.whole = true
    for (let t = 0; t < triangles.length; t += 3) {
      if (at[triangles[t]] === -2 && at[triangles[t + 1]] === -2 && at[triangles[t + 2]] === -2) continue
      if (chosen + 3 > room * VERTS || added + 3 > room * INDICES) break
      let light = false, known = true
      for (let k = t; k < t + 3; k++) {
        const i = triangles[k], q = i * MOUTH_AT
        if (Number.isNaN(c[q])) {
          if (measured === MOUTH_STEP) { known = this.whole = false; break }
          measured++
          const x = p[i * 3] + ox, z = p[i * 3 + 2] + oz
          // All of the light under the hill; where the rock comes out to the hill's surface, what the hill's own sheet leaves.
          const cover = hillAt(x, z) - p[i * 3 + 1]
          c[q] = cover > 1 ? cover - 0.5 : Math.max(cover - 0.5, -cave.groundEdge(x, z))
          cave.placeAt(x, z, inCave)
          c[q + 1] = inCave.s; c[q + 2] = inCave.t; c[q + 3] = inCave.floor
        }
        light ||= c[q] > -FLOOR_FADE
      }
      // What lies on the hill's surface is lit by the hill's own sheet.
      if (!known || !light) continue
      for (let k = t; k < t + 3; k++) {
        const i = triangles[k]
        if (at[i] < 0) { at[i] = chosen; mouth.chosen[chosen++] = i }
        mouth.triangles[added++] = at[i]
      }
    }
    this.next = mouth; this.nextCorners = chosen; this.nextIndices = added
  }
}

export class GroundPools {
  readonly mesh: T.Mesh
  /** The pools beyond the water from the camera, drawn before it (see the constructor). */
  readonly beyond: T.Mesh
  readonly capacity: number
  /** Every vertex's values (POS to EDGE). */
  private readonly data: Float32Array
  private readonly vertices: T.InterleavedBuffer
  private readonly indices: Uint32Array
  private readonly tint = { r: 0, g: 0, b: 0 }
  private empty = true
  private readonly mouth: MouthLight
  /** Grid-to-vertex remap for cone-culled coarse sheets (zero per-frame allocations). */
  private readonly gridMap = new Int32Array(VERTS)
  /** Staged and previous-frame active source snapshots for lossless stationary caching (#1560). */
  private staged: PoolSourceSnapshot[]
  private cached: PoolSourceSnapshot[]
  private cacheValid = false
  private cachedCount = 0
  private cachedDrawn = 0
  private cachedEpoch = -1
  private cachedCoarse = false
  private cachedCell = 0
  private cachedOrigin = 0
  private cachedHasGroundAt = false
  private cachedDarkGround = NaN
  private cachedHeightAt: ((x: number, z: number) => number) | null = null
  private cachedTintAt: TintAt | null = null
  private cachedGroundAt: ((x: number, z: number) => number) | undefined = undefined
  /** Pools drawn last frame, for checks. */
  drawn = 0
  /** Whether any of the last light laid can fall under water, and whether any above it or less than a wave below. */
  private wet = false
  private dry = true
  /** Stationary frames served directly from the cached vertex/index buffers, for checks (#1560). */
  cacheHits = 0
  /** Vertex count written on the most recent buffer rebuild, for checks (#1560). */
  lastVertexCount = 0

  constructor(capacity = 24) {
    this.capacity = capacity
    this.staged = Array.from({ length: capacity }, makeSnapshot)
    this.cached = Array.from({ length: capacity }, makeSnapshot)
    const geometry = new T.BufferGeometry()
    this.data = new Float32Array(capacity * VERTS * STRIDE)
    this.indices = new Uint32Array(capacity * INDICES)
    this.mouth = new MouthLight(this.data, this.indices)
    // Stream these buffers to avoid a full upload on every render pass.
    this.vertices = new T.InterleavedBuffer(this.data, STRIDE).setUsage(T.StreamDrawUsage)
    const at = (name: string, size: number, offset: number) => geometry.setAttribute(name, new T.InterleavedBufferAttribute(this.vertices, size, offset))
    at('position', 3, POS)
    at('poolSlope', 3, SLOPE)
    at('poolStrength', 1, STRENGTH)
    at('poolBeneath', 1, BENEATH)
    at('poolTint', 3, TINT)
    // Per vertex, its pool's lamp: place and the cosine of its spread; axis and reach.
    at('poolLamp', 4, LAMP)
    at('poolAxis', 4, AXIS)
    // Metres to the edge of the ice it lies on; ICE_EDGE_FAR where there is none near.
    at('poolEdge', 1, EDGE)
    // Signed depth below the local water surface (waterY - groundY, metres; -100 well inland)
    // so the fragment shader splits above/below water at the exact sub-pixel waterline (#912).
    at('poolWaterDelta', 1, WATER_DELTA)
    at('poolUp', 1, UP)
    geometry.setIndex(new T.BufferAttribute(this.indices, 1).setUsage(T.StreamDrawUsage))
    // Never culled by bounds: the positions move every frame.
    geometry.boundingSphere = new T.Sphere(new T.Vector3(), Infinity)
    const mat = poolMaterial()
    this.mesh = new T.Mesh(geometry, mat)
    this.mesh.name = "Other vehicles' headlight pools"
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = POOL_ORDER
    // Pools on the far side of the water from the camera (a submerged lamp's pool on the bed seen
    // from above, or a pool on land seen from under the water): drawn before the water, so the
    // water refracts and tints them as it does the bed itself. Same geometry and material, drawn
    // twice, each pool in exactly one of the two via object.userData.waterFarHalf. A half with
    // nothing to draw is left out (leaveIdleHalf).
    this.beyond = new T.Mesh(geometry, mat)
    this.beyond.userData.waterFarHalf = true
    this.beyond.name = "Other vehicles' headlight pools beyond the water"
    this.beyond.frustumCulled = false
    this.beyond.renderOrder = POOL_ORDER_BEYOND_WATER
    // Each pool vertex is drawn by exactly one of the two, by its side of the surface (#736).
    this.mesh.userData.splitAcrossWater = this.beyond.userData.splitAcrossWater = true
    // One patch always submitted (at strength 0 it changes nothing), so the pipeline is built by
    // the covered preparation draw and never during play.
    geometry.setDrawRange(0, 3)
  }

  /** Drop the stationary pose cache so the next update rebuilds pool geometry from scratch. */
  invalidate(): void {
    this.cacheValid = false
  }

  /**
   * Lay this frame's pools. `heightAt` is the surface under a world point (the ground, or water
   * over it); `tintAt` its colour; `camera` is where the view is; `caveAt` the cave a lamp shines in;
   * `iceAt` the edge of the ice by it.
   * Allocates nothing in steady state.
   */
  update(sources: readonly PoolSource[], camera: T.Vector3, heightAt: (x: number, z: number) => number, tintAt: TintAt, cell = 4, origin = 0, groundAt?: (x: number, z: number) => number, caveAt?: CaveAt, iceAt?: IceAt, options?: PoolUpdateOptions): void {
    // The light on a cave's mouth lies before the other patches and stays from frame to frame.
    const kept = this.mouth
    kept.begin()
    const cacheEpoch = options?.cacheEpoch
    const coarse = options?.coarse === true
    const hasGroundAt = groundAt !== undefined
    // A camera in the water sees the lit bed through it. From above, and from a seabed dome's air, the surface drawn over it does that.
    const throughWater = cameraInWater.value > 0.5 && cameraInPocket.value === 0
    const darkGround = headlightDarkGround.value
    let localUpdated = false
    let activeCount = 0
    let anySpecial = kept.lit || kept.corners > 0
    // Stage active sources once so stationary frames can verify exact pose/light parity before
    // running any terrain height probes, surfaceAt lookups, slope passes, or GPU uploads (#1560).
    for (let si = 0; si < sources.length; si++) {
      const s = sources[si]
      if (!(s.strength > 0) || !s.object.visible) continue
      const o = s.object
      const distSq = camera.distanceToSquared(o.position)
      if (distSq > POOL_RANGE_SQ) continue
      const fade = distSq <= POOL_FADE_START_SQ ? 1 : (POOL_RANGE - Math.sqrt(distSq)) * INV_FADE_FAR
      const strength = s.strength * fade, near0 = s.near0 ?? 0, near1 = s.near1 ?? 0
      const rawFarRatio = s.farRatio ?? 1, rawGraze = s.graze ?? 0
      if (!(strength > 0.002)) continue
      const pose = s.pose
      const qx = o.quaternion.x, qy = o.quaternion.y, qz = o.quaternion.z, qw = o.quaternion.w
      const uyX = 2 * (qx * qy - qw * qz), uyY = 1 - 2 * (qx * qx + qz * qz), uyZ = 2 * (qy * qz + qw * qx)
      const uzX = 2 * (qx * qz + qw * qy), uzY = 2 * (qy * qz - qw * qx), uzZ = 1 - 2 * (qx * qx + qy * qy)
      const py = pose.y * s.size, pz = pose.z * s.size
      const lx = s.origin?.x ?? o.position.x + uyX * py + uzX * pz
      const ly = s.origin?.y ?? o.position.y + uyY * py + uzY * pz
      const lz = s.origin?.z ?? o.position.z + uyZ * py + uzZ * pz
      let depth = -Infinity
      if (groundAt) {
        const level = heightAt(lx, lz)
        if (level > ly && level > groundAt(lx, lz) + .01) depth = level - ly
      }
      const submerged = lampWetness(depth), { spread, aim: scale } = lampHere(pose, depth)
      const dryShare = 1 - submerged
      const farRatio = 1 + (rawFarRatio - 1) * dryShare
      const graze = rawGraze * dryShare
      const reach = pose.reach * scale
      lampAxis(pose, lower, scale)
      const lay = lower.y, laz = lower.z
      const ax = uyX * lay + uzX * laz, ay = uyY * lay + uzY * laz, az = uyZ * lay + uzZ * laz
      const ice = iceAt ? iceAt(lx, ly, lz, reach) : null
      if (spread !== cachedSpread) {
        cachedSpread = spread
        cachedCosSpread = Math.cos(spread)
        cachedSinSpread = Math.sin(spread)
        cachedTanSpread = cachedSinSpread / cachedCosSpread
      }
      const cosSpread = cachedCosSpread, sinSpread = cachedSinSpread, tanSpread = cachedTanSpread
      if (s.local === true) {
        setActivePoolLight(lx, ly, lz, cosSpread, ax, ay, az, reach, strength, near0, near1, farRatio, graze)
        localUpdated = true
      }
      const lowLocalY = lay * cosSpread + laz * sinSpread
      const lowLocalZ = -lay * sinSpread + laz * cosSpread
      const lowX = uyX * lowLocalY + uzX * lowLocalZ
      const lowY = uyY * lowLocalY + uzY * lowLocalZ
      const lowZ = uyZ * lowLocalY + uzZ * lowLocalZ
      const cave = caveAt ? caveAt(lx, ly, lz, ax, az, reach) : null
      const mouth = s.skipCaveFloor === true && cave !== null && !cave.sealed ? cave.mouthRock : null
      if (submerged > 0 || cave !== null || ice !== null || mouth !== null) anySpecial = true
      if (activeCount >= this.staged.length) {
        this.staged.push(makeSnapshot())
        this.cached.push(makeSnapshot())
      }
      const st = this.staged[activeCount++]
      st.lx = lx; st.ly = ly; st.lz = lz
      st.ax = ax; st.ay = ay; st.az = az
      st.lowX = lowX; st.lowY = lowY; st.lowZ = lowZ
      st.uzX = uzX; st.uzZ = uzZ
      st.cosSpread = cosSpread; st.sinSpread = sinSpread; st.tanSpread = tanSpread
      st.reach = reach; st.strength = strength
      st.near0 = near0; st.near1 = near1; st.farRatio = farRatio; st.graze = graze
      st.submerged = submerged; st.scale = scale
      st.local = s.local === true; st.skipCaveFloor = s.skipCaveFloor === true;
      st.cave = cave; st.ice = ice; st.mouth = mouth
    }
    if (!localUpdated) clearActivePoolLight()
    if (
      cacheEpoch !== undefined
      && this.cacheValid
      && !anySpecial
      && activeCount > 0
      && activeCount === this.cachedCount
      && this.cachedEpoch === cacheEpoch
      && this.cachedCoarse === coarse
      && this.cachedCell === cell
      && this.cachedOrigin === origin
      && this.cachedHasGroundAt === hasGroundAt
      && this.cachedDarkGround === darkGround
      && this.cachedHeightAt === heightAt
      && this.cachedTintAt === tintAt
      && this.cachedGroundAt === groundAt
      && !throughWater
    ) {
      let same = true
      for (let k = 0; k < activeCount; k++) {
        const st = this.staged[k], pv = this.cached[k]
        if (
          Math.abs(st.lx - pv.lx) > MOUTH_STILL
          || Math.abs(st.ly - pv.ly) > MOUTH_STILL
          || Math.abs(st.lz - pv.lz) > MOUTH_STILL
          || Math.abs(st.ax - pv.ax) > MOUTH_STILL_TURN
          || Math.abs(st.ay - pv.ay) > MOUTH_STILL_TURN
          || Math.abs(st.az - pv.az) > MOUTH_STILL_TURN
          || Math.abs(st.cosSpread - pv.cosSpread) > MOUTH_STILL_TURN
          || Math.abs(st.reach - pv.reach) > 0.01
          || Math.abs(st.strength - pv.strength) > 0.002 * st.strength
          || st.near0 !== pv.near0
          || st.near1 !== pv.near1
          || st.farRatio !== pv.farRatio
          || st.graze !== pv.graze
          || st.scale !== pv.scale
          || st.local !== pv.local
          || st.skipCaveFloor !== pv.skipCaveFloor
        ) {
          same = false
          break
        }
      }
      if (same) {
        kept.end()
        this.drawn = this.cachedDrawn
        this.cacheHits++
        return
      }
    }
    let n = kept.room, vertexCount = kept.corners, indexCount = kept.indices
    let anyWater = false, anyShallow = false
    const d = this.data, indices = this.indices, gridMap = this.gridMap
    for (let si = 0; si < activeCount; si++) {
      if (n >= this.capacity) break
      const st = this.staged[si]
      const lx = st.lx, ly = st.ly, lz = st.lz
      const ax = st.ax, ay = st.ay, az = st.az
      const cosSpread = st.cosSpread, sinSpread = st.sinSpread, tanSpread = st.tanSpread
      const reach = st.reach, strength = st.strength
      const near0 = st.near0, near1 = st.near1, farRatio = st.farRatio, graze = st.graze
      const submerged = st.submerged, scale = st.scale
      const isLocal = st.local, skipCaveFloor = st.skipCaveFloor
      const cave = st.cave, ice = st.ice, mouth = st.mouth
      const hillAt = ice !== null ? ice.surfaceAt : groundAt ?? heightAt
      lamp.set(lx, ly, lz)
      lower.set(st.lowX, st.lowY, st.lowZ)
      // The hill (or the only ground there is), then the floor of the cave under it.
      for (let sheet = 0; sheet < 2; sheet++) {
        const onFloor = sheet === 1
        if (onFloor ? (cave === null || skipCaveFloor) : cave !== null && cave.sealed) continue
        if (n >= this.capacity) break
        const surfaceAt = onFloor ? cave!.floorAt : hillAt
        const shareAt = cave === null ? null : onFloor ? cave.mouthShare : null
        const caveEdgeAt = cave === null ? null : onFloor ? cave.floorEdge : cave.groundEdge
        const mouthSoft = cave !== null && !onFloor && skipCaveFloor && mouth === null ? cave.mouthSoft : CAVE_MOUTH_SOFT
        const caveEdgeScale = ICE_SOFT / mouthSoft
        const caveEdgeFarMapped = ICE_CLEAR + ICE_EDGE_FAR * caveEdgeScale
        if (groundHit(lamp, lower, reach, surfaceAt) === null) continue
        // The patch runs along the ground under the axis (or the vehicle's nose, if the axis is
        // nearly straight down), as wide as the spread at each distance.
        let alongX = ax, alongZ = az
        let alongLenSq = alongX * alongX + alongZ * alongZ
        if (alongLenSq < .04) {
          alongX = -st.uzX; alongZ = -st.uzZ
          alongLenSq = alongX * alongX + alongZ * alongZ
        }
        if (alongLenSq > 0) {
          const invAlong = 1 / Math.sqrt(alongLenSq)
          alongX *= invAlong; alongZ *= invAlong
        }
        // Bound the light projected onto the horizontal plane, including a lamp aimed down.
        const minX = lx - reach * lightExtent(-ax, cosSpread, sinSpread), maxX = lx + reach * lightExtent(ax, cosSpread, sinSpread)
        const minZ = lz - reach * lightExtent(-az, cosSpread, sinSpread), maxZ = lz + reach * lightExtent(az, cosSpread, sinSpread)
        // Near a cave mouth (unsealed), refine both hill and floor sheets to half-cell pitch (2 m
        // on a 4 m world) on the exact same lattice so a steep 3 m mouth opening never falls
        // between 4 m vertices and both sheets cross-fade cleanly with zero dark band (#1254).
        // For the local dry pool on Low..Ultra, also refine to half-cell pitch whenever the beam
        // crosses steep curved terrain (#1352 bicubic > 32 deg) whose 2 m midpoint bows past LIFT,
        // keeping the pool flush with the 2 m phone clipmap with zero extra vertices on flat roads (#912).
        // On Minimal (`coarse`), stay at native cell pitch on dry dunes to cut vertex/sample cost (#1560).
        let needHalfPitch = cave !== null && !cave.sealed
        let steepTerrain = false
        if (!needHalfPitch && !coarse && isLocal && submerged === 0 && cell >= 4) {
          const probeReach = Math.min(reach, 72)
          const halfCell = cell * 0.5
          const halfRad = tanSpread * 0.55
          const steepDelta = cell * 0.6
          for (let k = 1; k <= 6 && !needHalfPitch; k++) {
            const dist = probeReach * (k / 6)
            const cx = lx + alongX * dist, cz = lz + alongZ * dist
            const side = dist * halfRad
            for (let sgn = -1; sgn <= 1; sgn++) {
              const px = cx - alongZ * (side * sgn), pz = cz + alongX * (side * sgn)
              const x0 = origin + cell * Math.floor((px - origin) / cell)
              const z0 = origin + cell * Math.floor((pz - origin) / cell)
              const h00 = surfaceAt(x0, z0)
              const h10 = surfaceAt(x0 + cell, z0)
              const h01 = surfaceAt(x0, z0 + cell)
              const mid = surfaceAt(x0 + halfCell, z0 + halfCell)
              const edgeMid = surfaceAt(x0 + halfCell, z0)
              if (
                Math.abs(mid - 0.5 * (h10 + h01)) > 0.03
                || Math.abs(edgeMid - 0.5 * (h00 + h10)) > 0.03
                || Math.abs(h10 - h00) > steepDelta
                || Math.abs(h01 - h00) > steepDelta
              ) {
                needHalfPitch = true
                steepTerrain = true
                break
              }
            }
          }
        }
        const basePitch = needHalfPitch ? cell * 0.5 : cell
        // Steep terrain at 2 m pitch aligns directly with the phone clipmap ring; keep vertical
        // lift minimal (polygonOffset provides depth clearance) so steep silhouette edges never
        // overhang and double-draw with AdditiveBlending onto ground behind them (#912).
        const patchLift = steepTerrain && !onFloor ? 0.004 : LIFT
        let pitch = basePitch
        while ((Math.ceil((maxX - minX) / pitch) + 2) * (Math.ceil((maxZ - minZ) / pitch) + 2) > VERTS) pitch *= 2
        const invPitch = 1 / pitch
        const left = origin + pitch * Math.floor((minX - origin) * invPitch)
        const back = origin + pitch * Math.floor((minZ - origin) * invPitch)
        const cols = Math.ceil((maxX - left) * invPitch) + 1, rows = Math.ceil((maxZ - back) * invPitch) + 1
        const onIce = ice !== null && !onFloor
        // On Minimal (`coarse`), dry open-ground pools skip out-of-cone corner vertices (exact 3D cone
        // horizontal projection bound with a 2-cell + 1 m margin so every lit triangle and its
        // finite-difference slope neighbors remain intact) and interpolate ground colour from 3
        // probes along the beam axis instead of calling `surfaceAt` on every vertex (#1560).
        const useConeCull = coarse && !onFloor && submerged === 0 && cave === null && !onIce && Math.abs(ay) < cosSpread * 0.85
        const useAxisTint = coarse && !onFloor && cave === null && !onIce
        const coneMaxSlope = useConeCull ? sinSpread / Math.sqrt(cosSpread * cosSpread - ay * ay) : 0
        const cullPad = pitch * 2 + 1
        const cullReach = reach + cullPad
        const cullReachSq = cullReach * cullReach
        let baseTr = 0, baseTg = 0, baseTb = 0
        let tintD0 = 6, tintD1 = 18, tintD2 = 38
        let t0r = 0, t0g = 0, t0b = 0, t1r = 0, t1g = 0, t1b = 0, t2r = 0, t2g = 0, t2b = 0
        if (useAxisTint) {
          tintD0 = Math.min(6, reach * 0.2)
          tintD1 = Math.min(18, reach * 0.5)
          tintD2 = Math.min(38, reach * 0.85)
          const p0x = lx + alongX * tintD0, p0z = lz + alongZ * tintD0
          tintAt(p0x, p0z, this.tint, hasGroundAt && surfaceAt(p0x, p0z) < heightAt(p0x, p0z) - 0.01, false, false)
          const l0 = lampGroundGain(0.2126 * this.tint.r + 0.7152 * this.tint.g + 0.0722 * this.tint.b, darkGround)
          t0r = this.tint.r * l0; t0g = this.tint.g * l0; t0b = this.tint.b * l0
          const p1x = lx + alongX * tintD1, p1z = lz + alongZ * tintD1
          tintAt(p1x, p1z, this.tint, hasGroundAt && surfaceAt(p1x, p1z) < heightAt(p1x, p1z) - 0.01, false, false)
          const l1 = lampGroundGain(0.2126 * this.tint.r + 0.7152 * this.tint.g + 0.0722 * this.tint.b, darkGround)
          t1r = this.tint.r * l1; t1g = this.tint.g * l1; t1b = this.tint.b * l1
          const p2x = lx + alongX * tintD2, p2z = lz + alongZ * tintD2
          tintAt(p2x, p2z, this.tint, hasGroundAt && surfaceAt(p2x, p2z) < heightAt(p2x, p2z) - 0.01, false, false)
          const l2 = lampGroundGain(0.2126 * this.tint.r + 0.7152 * this.tint.g + 0.0722 * this.tint.b, darkGround)
          t2r = this.tint.r * l2; t2g = this.tint.g * l2; t2b = this.tint.b * l2
        } else {
          const tx = lx + alongX * 8, tz = lz + alongZ * 8
          tintAt(tx, tz, this.tint, !onFloor && hasGroundAt && surfaceAt(tx, tz) < heightAt(tx, tz) - 0.01, onFloor, onIce && ice.edgeAt(tx, tz) < 0)
          // Dark ground returns a visible pool too (#715, lampDarkGround.ts): the lamps see it at least this bright.
          const baseLift = lampGroundGain(0.2126 * this.tint.r + 0.7152 * this.tint.g + 0.0722 * this.tint.b, darkGround)
          baseTr = this.tint.r * baseLift; baseTg = this.tint.g * baseLift; baseTb = this.tint.b * baseLift
        }
        const invTintSpan01 = tintD1 > tintD0 ? 1 / (tintD1 - tintD0) : 0
        const invTintSpan12 = tintD2 > tintD1 ? 1 / (tintD2 - tintD1) : 0
        const first = vertexCount
        // Evaluate ground tint per vertex inside a conservative margin around the cone (#912) so
        // rock, grass, sand, and snow each keep their own tone instead of snapping the whole patch
        // when the single 8 m probe crosses a surface boundary. Extra +2 m margin covers steep cliffs.
        const pad = pitch * 1.5 + 2
        const reachPad = reach + pad
        const reachPadSq = reachPad * reachPad
        const conePad = pad * (1 + Math.max(0, cosSpread))
        for (let j = 0; j < rows; j++) {
          const z = back + j * pitch
          const rowG = j * cols
          const dz = z - lz
          for (let i = 0; i < cols; i++) {
            const x = left + i * pitch
            const dx = x - lx
            const fwd = useConeCull || useAxisTint ? dx * alongX + dz * alongZ : 0
            if (useConeCull) {
              const lat = Math.abs(-dx * alongZ + dz * alongX)
              const horSq = dx * dx + dz * dz
              if (fwd < -cullPad || fwd > cullReach || horSq > cullReachSq || lat > (fwd > 0 ? fwd : 0) * coneMaxSlope + cullPad) {
                gridMap[rowG + i] = -1
                continue
              }
              gridMap[rowG + i] = vertexCount
            }
            const o = vertexCount++ * STRIDE
            const y = surfaceAt(x, z)
            const there = shareAt === null ? strength : strength * shareAt(x, z)
            const waterSurface = !onFloor && hasGroundAt ? heightAt(x, z) : y
            const isUnder = !onFloor && hasGroundAt && y < waterSurface - 0.01
            if (isUnder) anyWater = true
            if (!(waterSurface - y > WAVE_MAX_AMPLITUDE)) anyShallow = true
            d[o + POS] = x; d[o + POS + 1] = y + patchLift; d[o + POS + 2] = z
            d[o + UP] = 1
            // The driver's own pool from the seat eases in over its first metres (#858) and recovers
            // far-beam power down dry roads (#912). Keep full dry strength across both sides of a
            // shoreline triangle so dry land right above the waterline never dips, and pack the
            // plain-to-dry ratio (<= 1) into SLOPE+2 so submerged fragments damp back to 1x per
            // fragment without glowing under far-shore water (#912).
            const dvy = y - ly
            const dvSq = dx * dx + dvy * dvy + dz * dz
            const alongV = dx * ax + dvy * ay + dz * az
            const inReach = !onFloor && dvSq <= reachPadSq && alongV >= -pad
            const distV = near1 > 0 || (!useAxisTint && inReach) || (isUnder && inReach) ? Math.sqrt(dvSq) : 0
            const dryEnv = near1 > 0 ? rideDistanceEnvelope(distV, near0, near1, farRatio) : 1
            const plainEnv = near1 > 0 && submerged === 0 && farRatio > 1 ? rideDistanceEnvelope(distV, near0, near1, 1) : dryEnv
            d[o + STRENGTH] = there * dryEnv
            d[o + SLOPE + 2] = submerged === 0 && dryEnv > 1e-6 ? Math.min(1, plainEnv / dryEnv) : scale
            // Per vertex: a pool that crosses a shore is beyond the water only where it is under it.
            d[o + BENEATH] = isUnder ? 1 : 0
            d[o + WATER_DELTA] = isUnder ? waterSurface - y : -100
            const iceEdge = onIce ? ice.edgeAt(x, z) : ICE_EDGE_FAR
            const ce = caveEdgeAt ? caveEdgeAt(x, z) : ICE_EDGE_FAR
            // Keep the floor transition off the arch. Return to the normal
            // ground tint over the last two metres of the approach bank.
            const bank = mouth && ce < ICE_EDGE_FAR ? smooth01((4 - Math.abs(y - cave!.floorAt(x, z))) / 2) : 0
            let tr = baseTr, tg = baseTg, tb = baseTb
            if (useAxisTint && !isUnder) {
              if (fwd <= tintD0) {
                tr = t0r; tg = t0g; tb = t0b
              } else if (fwd <= tintD1) {
                const u = (fwd - tintD0) * invTintSpan01
                tr = t0r + (t1r - t0r) * u; tg = t0g + (t1g - t0g) * u; tb = t0b + (t1b - t0b) * u
              } else if (fwd <= tintD2) {
                const u = (fwd - tintD1) * invTintSpan12
                tr = t1r + (t2r - t1r) * u; tg = t1g + (t2g - t1g) * u; tb = t1b + (t2b - t1b) * u
              } else {
                tr = t2r; tg = t2g; tb = t2b
              }
            } else if (inReach && alongV + conePad >= distV * cosSpread) {
              tintAt(x, z, this.tint, isUnder, false, onIce && iceEdge < 0, bank && !isUnder ? bank * cave!.bankRock : 0)
              const lift = lampGroundGain(0.2126 * this.tint.r + 0.7152 * this.tint.g + 0.0722 * this.tint.b, darkGround)
              tr = this.tint.r * lift; tg = this.tint.g * lift; tb = this.tint.b * lift
              if (throughWater) {
                // A bank that rises out of the water is seen through it too, up to where the sight line leaves the surface.
                const level = waterSight.level, wet = y > level && camera.y < level ? (level - camera.y) / (y - camera.y) : 1
                lampLightThroughWater(Math.hypot(x - camera.x, y - camera.y, z - camera.z) * wet, distV * (1 - 1 / scale) * smooth01((distV - 3) / 9), seen)
                tr *= seen[0]; tg *= seen[1]; tb *= seen[2]
              }
            }
            d[o + TINT] = tr; d[o + TINT + 1] = tg; d[o + TINT + 2] = tb
            d[o + LAMP] = lx; d[o + LAMP + 1] = ly; d[o + LAMP + 2] = lz; d[o + LAMP + 3] = cosSpread
            d[o + AXIS] = ax; d[o + AXIS + 1] = ay; d[o + AXIS + 2] = az; d[o + AXIS + 3] = reach
            let edge = iceEdge
            if (caveEdgeAt !== null) {
              const mapped = bank ? ICE_CLEAR + (ce + FLOOR_END) * (ICE_SOFT / FLOOR_FADE) : ce < ICE_EDGE_FAR
                ? ICE_CLEAR + (onFloor ? ce + (mouthSoft - CAVE_MOUTH_SHIFT) : ce + CAVE_MOUTH_SHIFT) * caveEdgeScale
                : caveEdgeFarMapped
              // Never clamp positive cave-mouth edges down to ICE_EDGE_FAR (= 5): capping the
              // positive side while negative edges scale by caveEdgeScale pulls the linear
              // zero-crossing metres backward into solid ground (#1254).
              edge = onIce && edge < ICE_EDGE_FAR ? (mapped < edge ? mapped : edge) : mapped
            }
            d[o + EDGE] = edge
          }
        }
        if (anyWater && !onFloor && options?.waveAt) this.shoreWaves(first, cols, rows, useConeCull, patchLift, options.waveAt)
        // Match the terrain's anti-diagonal. Interpolate the slope between vertices so the
        // falloff of a grazing light is continuous across each shared triangle edge.
        // On a hill sheet near a cave mouth (#1254), sample the true local terrain slope (+/-0.5 m)
        // on solid vertices and gently round steep approach-bank normals toward horizontal as the
        // ground crests into the tunnel floor (`REAL_HOLE_BEVEL = 1.4 m`), matching real SpotLight
        // roll-off over the rounded `cavern-outer-rock` lip while cut-opening heights never corrupt
        // neighbouring flat approach ground.
        const guardCutSlope = cave !== null && !onFloor
        const inv2Pitch = 0.5 * invPitch
        if (useConeCull) {
          for (let j = 0; j < rows; j++) {
            const rowG = j * cols
            const hasRowN = j > 0, hasRowS = j + 1 < rows
            for (let i = 0; i < cols; i++) {
              const g = rowG + i
              const v = gridMap[g]
              if (v < 0) continue
              const o = v * STRIDE
              const vW = i > 0 ? gridMap[g - 1] : -1
              const vE = i + 1 < cols ? gridMap[g + 1] : -1
              const vN = hasRowN ? gridMap[g - cols] : -1
              const vS = hasRowS ? gridMap[g + cols] : -1
              const vEN = i + 1 < cols && hasRowN ? gridMap[g - cols + 1] : -1
              const vWS = i > 0 && hasRowS ? gridMap[g + cols - 1] : -1
              const vSE = i + 1 < cols && hasRowS ? gridMap[g + cols + 1] : -1
              const oW = vW >= 0 ? vW * STRIDE : o, oE = vE >= 0 ? vE * STRIDE : o
              const oN = vN >= 0 ? vN * STRIDE : o, oS = vS >= 0 ? vS * STRIDE : o
              d[o + SLOPE] = (d[oE + POS + 1] - d[oW + POS + 1]) * (vW >= 0 && vE >= 0 ? inv2Pitch : invPitch)
              d[o + SLOPE + 1] = (d[oS + POS + 1] - d[oN + POS + 1]) * (vN >= 0 && vS >= 0 ? inv2Pitch : invPitch)
              if (hasGroundAt && anyWater && d[o + BENEATH] < 0.5) {
                const vy = d[o + POS + 1] - patchLift
                let bestDelta = -Infinity, fallbackDepth = 0
                if (vW >= 0 && d[oW + BENEATH] > 0.5) {
                  const nd = d[oW + WATER_DELTA], dl = (d[oW + POS + 1] - patchLift) + nd - vy
                  if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
                }
                if (vE >= 0 && d[oE + BENEATH] > 0.5) {
                  const nd = d[oE + WATER_DELTA], dl = (d[oE + POS + 1] - patchLift) + nd - vy
                  if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
                }
                if (vN >= 0 && d[oN + BENEATH] > 0.5) {
                  const nd = d[oN + WATER_DELTA], dl = (d[oN + POS + 1] - patchLift) + nd - vy
                  if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
                }
                if (vS >= 0 && d[oS + BENEATH] > 0.5) {
                  const nd = d[oS + WATER_DELTA], dl = (d[oS + POS + 1] - patchLift) + nd - vy
                  if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
                }
                if (vEN >= 0 && d[vEN * STRIDE + BENEATH] > 0.5) {
                  const oEN = vEN * STRIDE
                  const nd = d[oEN + WATER_DELTA], dl = (d[oEN + POS + 1] - patchLift) + nd - vy
                  if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
                }
                if (vWS >= 0 && d[vWS * STRIDE + BENEATH] > 0.5) {
                  const oWS = vWS * STRIDE
                  const nd = d[oWS + WATER_DELTA], dl = (d[oWS + POS + 1] - patchLift) + nd - vy
                  if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
                }
                if (bestDelta > -Infinity) {
                  d[o + WATER_DELTA] = Math.min(-0.001, bestDelta)
                } else if (fallbackDepth > 0) {
                  d[o + WATER_DELTA] = -Math.max(0.5, fallbackDepth)
                }
              }
              if (graze > 0 && d[o + STRENGTH] > 0) {
                const gdx = lx - d[o + POS], gdy = ly - (d[o + POS + 1] - patchLift), gdz = lz - d[o + POS + 2]
                const dist = Math.sqrt(gdx * gdx + gdy * gdy + gdz * gdz)
                if (dist > 1e-4) {
                  const sxV = d[o + SLOPE], szV = d[o + SLOPE + 1]
                  const geomNL = (gdy - gdx * sxV - gdz * szV) / (dist * Math.sqrt(sxV * sxV + 1 + szV * szV))
                  if (geomNL > 1e-4) {
                    const lifted = rideGrazingIncidence(geomNL, dist, near1, graze)
                    const crestFade = geomNL < 0.015 ? geomNL * (1 / 0.015) : 1
                    const gain = 1 + (Math.min(RIDE_GRAZE_GAIN_MAX, lifted / geomNL) - 1) * crestFade
                    d[o + STRENGTH] *= gain
                    d[o + SLOPE + 2] /= gain
                  }
                }
              }
              if (anyWater && d[o + BENEATH] > 0.5 && d[o + SLOPE + 2] < 1) {
                const bw = (d[o + POS + 1] - patchLift) + d[o + WATER_DELTA]
                let hasDryShore = false, hasDryBelowWater = false
                if (vW >= 0 && d[oW + BENEATH] < 0.5) {
                  if (bw > (d[oW + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
                }
                if (vE >= 0 && d[oE + BENEATH] < 0.5) {
                  if (bw > (d[oE + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
                }
                if (vN >= 0 && d[oN + BENEATH] < 0.5) {
                  if (bw > (d[oN + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
                }
                if (vS >= 0 && d[oS + BENEATH] < 0.5) {
                  if (bw > (d[oS + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
                }
                if (vEN >= 0 && d[vEN * STRIDE + BENEATH] < 0.5) {
                  if (bw > (d[vEN * STRIDE + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
                }
                if (vWS >= 0 && d[vWS * STRIDE + BENEATH] < 0.5) {
                  if (bw > (d[vWS * STRIDE + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
                }
                if (!hasDryShore || hasDryBelowWater) {
                  d[o + STRENGTH] *= d[o + SLOPE + 2]
                  d[o + SLOPE + 2] = 1
                }
              }
              if (vE < 0 || vS < 0 || vSE < 0) continue
              indices[indexCount++] = v; indices[indexCount++] = vS; indices[indexCount++] = vE
              indices[indexCount++] = vE; indices[indexCount++] = vS; indices[indexCount++] = vSE
            }
          }
        } else {
        for (let j = 0; j < rows; j++) {
          const hasN = j > 0, hasS = j + 1 < rows
          const scaleZ = hasN && hasS ? inv2Pitch : invPitch
          const rowBase = first + j * cols
          const north = hasN ? -cols * STRIDE : 0, south = hasS ? cols * STRIDE : 0
          for (let i = 0, v = rowBase, o = rowBase * STRIDE; i < cols; i++, v++, o += STRIDE) {
            const hasW = i > 0, hasE = i + 1 < cols
            if (guardCutSlope && d[o + EDGE] >= ICE_CLEAR) {
              const vx = d[o + POS], vz = d[o + POS + 2]
              let sx = surfaceAt(vx + 0.5, vz) - surfaceAt(vx - 0.5, vz)
              let sz = surfaceAt(vx, vz + 0.5) - surfaceAt(vx, vz - 0.5)
              if (skipCaveFloor) {
                const belowLip = cave!.floorAt(vx, vz) - (d[o + POS + 1] - LIFT)
                if (belowLip > (mouth ? -FLOOR_END : -0.2) && belowLip < CAVE_LIP_SLOPE_BEVEL) {
                  const t = Math.max(0, Math.min(1, belowLip / CAVE_LIP_SLOPE_BEVEL))
                  const round = CAVE_LIP_SLOPE_FLOOR + (1 - CAVE_LIP_SLOPE_FLOOR) * t * t * (3 - 2 * t)
                  sx *= round
                  sz *= round
                }
              }
              d[o + SLOPE] = sx
              d[o + SLOPE + 1] = sz
            } else {
              const west = hasW ? o - STRIDE : o, east = hasE ? o + STRIDE : o
              d[o + SLOPE] = (d[east + POS + 1] - d[west + POS + 1]) * (hasW && hasE ? inv2Pitch : invPitch)
              d[o + SLOPE + 1] = (d[o + south + POS + 1] - d[o + north + POS + 1]) * scaleZ
            }
            // Dry vertices touching a submerged vertex carry signed depth below that neighbor's
            // water surface (<= 0) so shoreline triangles split cleanly at waterY per fragment (#912).
            // Prefer submerged neighbors whose water surface is <= this vertex's elevation (true
            // horizontal waterline); if every submerged neighbor is an elevated sloping river above
            // a dry canyon bank, mirror the river depth so the split stays at the bank midpoint
            // instead of pinning to -0.001 on dry rock (#912).
            if (!onFloor && hasGroundAt && anyWater && d[o + BENEATH] < 0.5) {
              const vy = d[o + POS + 1] - patchLift
              let bestDelta = -Infinity, fallbackDepth = 0
              if (hasW && d[o - STRIDE + BENEATH] > 0.5) {
                const nd = d[o - STRIDE + WATER_DELTA], dl = (d[o - STRIDE + POS + 1] - patchLift) + nd - vy
                if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
              }
              if (hasE && d[o + STRIDE + BENEATH] > 0.5) {
                const nd = d[o + STRIDE + WATER_DELTA], dl = (d[o + STRIDE + POS + 1] - patchLift) + nd - vy
                if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
              }
              if (hasN && d[o + north + BENEATH] > 0.5) {
                const nd = d[o + north + WATER_DELTA], dl = (d[o + north + POS + 1] - patchLift) + nd - vy
                if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
              }
              if (hasS && d[o + south + BENEATH] > 0.5) {
                const nd = d[o + south + WATER_DELTA], dl = (d[o + south + POS + 1] - patchLift) + nd - vy
                if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
              }
              if (hasE && hasN && d[o + STRIDE + north + BENEATH] > 0.5) {
                const nd = d[o + STRIDE + north + WATER_DELTA], dl = (d[o + STRIDE + north + POS + 1] - patchLift) + nd - vy
                if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
              }
              if (hasW && hasS && d[o - STRIDE + south + BENEATH] > 0.5) {
                const nd = d[o - STRIDE + south + WATER_DELTA], dl = (d[o - STRIDE + south + POS + 1] - patchLift) + nd - vy
                if (dl <= 0) { if (dl > bestDelta) bestDelta = dl } else if (nd > fallbackDepth) fallbackDepth = nd
              }
              if (bestDelta > -Infinity) {
                d[o + WATER_DELTA] = Math.min(-0.001, bestDelta)
              } else if (fallbackDepth > 0) {
                d[o + WATER_DELTA] = -Math.max(0.5, fallbackDepth)
              }
            }
            // Ride-camera rough-ground grazing response (#912): lifts shallow front-facing ground
            // angles past the near foreground in exact parity with HeadlightSpot, while dividing
            // SLOPE+2 by the same gain so submerged fragments still evaluate at 1x plain strength
            // and dry shoreline triangles stay dip-free right down to the waterline (#912).
            if (graze > 0 && d[o + STRENGTH] > 0) {
              const gdx = lx - d[o + POS], gdy = ly - (d[o + POS + 1] - patchLift), gdz = lz - d[o + POS + 2]
              const dist = Math.sqrt(gdx * gdx + gdy * gdy + gdz * gdz)
              if (dist > 1e-4) {
                const sxV = d[o + SLOPE], szV = d[o + SLOPE + 1]
                const geomNL = (gdy - gdx * sxV - gdz * szV) / (dist * Math.sqrt(sxV * sxV + 1 + szV * szV))
                if (geomNL > 1e-4) {
                  const lifted = rideGrazingIncidence(geomNL, dist, near1, graze)
                  // Fade vertex grazing gain softly near backface crests (geomNL < 0.015) so rough
                  // hill crests never bleed an 8x vertex multiplier onto adjacent steep faces (#912).
                  const crestFade = geomNL < 0.015 ? geomNL * (1 / 0.015) : 1
                  const gain = 1 + (Math.min(RIDE_GRAZE_GAIN_MAX, lifted / geomNL) - 1) * crestFade
                  d[o + STRENGTH] *= gain
                  if (submerged === 0) d[o + SLOPE + 2] /= gain
                }
              }
            }
            // Keep deferred dry-strength + per-fragment wetAtten ONLY on submerged vertices that
            // border a horizontal shoreline (every adjacent dry vertex sits at or above this water
            // surface). Deep submerged vertices and elevated sloping-river vertices bordering lower
            // dry canyon rock bake directly to 1x plain strength so exposed rock faces beside alpine
            // rivers never show a sharp wetAtten step (#912).
            if (submerged === 0 && anyWater && d[o + BENEATH] > 0.5 && d[o + SLOPE + 2] < 1) {
              const bw = (d[o + POS + 1] - patchLift) + d[o + WATER_DELTA]
              let hasDryShore = false, hasDryBelowWater = false
              if (hasW && d[o - STRIDE + BENEATH] < 0.5) {
                if (bw > (d[o - STRIDE + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
              }
              if (hasE && d[o + STRIDE + BENEATH] < 0.5) {
                if (bw > (d[o + STRIDE + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
              }
              if (hasN && d[o + north + BENEATH] < 0.5) {
                if (bw > (d[o + north + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
              }
              if (hasS && d[o + south + BENEATH] < 0.5) {
                if (bw > (d[o + south + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
              }
              if (hasE && hasN && d[o + STRIDE + north + BENEATH] < 0.5) {
                if (bw > (d[o + STRIDE + north + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
              }
              if (hasW && hasS && d[o - STRIDE + south + BENEATH] < 0.5) {
                if (bw > (d[o - STRIDE + south + POS + 1] - patchLift) + 0.05) hasDryBelowWater = true; else hasDryShore = true
              }
              if (!hasDryShore || hasDryBelowWater) {
                d[o + STRENGTH] *= d[o + SLOPE + 2]
                d[o + SLOPE + 2] = 1
              }
            }
            if (!hasE || !hasS) continue
            indices[indexCount++] = v; indices[indexCount++] = v + cols; indices[indexCount++] = v + 1
            indices[indexCount++] = v + 1; indices[indexCount++] = v + cols; indices[indexCount++] = v + cols + 1
          }
        }
        }
        // Carry the lowest adjacent solid vertex's slope onto cut-opening vertices so triangles
        // straddling the lower mouth lip interpolate the approach bank's true slope, never the steep
        // cliff brow above the opening (#1254).
        if (guardCutSlope) {
          for (let j = 0; j < rows; j++) {
            const rowBase = first + j * cols
            for (let i = 0, o = rowBase * STRIDE; i < cols; i++, o += STRIDE) {
              if (d[o + EDGE] >= ICE_CLEAR) continue
              let bestY = Infinity, sx = 0, sz = 0
              if (i > 0 && d[o - STRIDE + EDGE] >= ICE_CLEAR && d[o - STRIDE + POS + 1] < bestY) {
                bestY = d[o - STRIDE + POS + 1]; sx = d[o - STRIDE + SLOPE]; sz = d[o - STRIDE + SLOPE + 1]
              }
              if (i + 1 < cols && d[o + STRIDE + EDGE] >= ICE_CLEAR && d[o + STRIDE + POS + 1] < bestY) {
                bestY = d[o + STRIDE + POS + 1]; sx = d[o + STRIDE + SLOPE]; sz = d[o + STRIDE + SLOPE + 1]
              }
              if (j > 0 && d[o - cols * STRIDE + EDGE] >= ICE_CLEAR && d[o - cols * STRIDE + POS + 1] < bestY) {
                bestY = d[o - cols * STRIDE + POS + 1]; sx = d[o - cols * STRIDE + SLOPE]; sz = d[o - cols * STRIDE + SLOPE + 1]
              }
              if (j + 1 < rows && d[o + cols * STRIDE + EDGE] >= ICE_CLEAR && d[o + cols * STRIDE + POS + 1] < bestY) {
                bestY = d[o + cols * STRIDE + POS + 1]; sx = d[o + cols * STRIDE + SLOPE]; sz = d[o + cols * STRIDE + SLOPE + 1]
              }
              if (bestY < Infinity) {
                // Keep cut-opening vertices rounded at CAVE_LIP_SLOPE_FLOOR so triangles straddling
                // the crest never spike back up in brightness right before fading out (#1254).
                const cutScale = skipCaveFloor ? CAVE_LIP_SLOPE_FLOOR : 1
                d[o + SLOPE] = sx * cutScale
                d[o + SLOPE + 1] = sz * cutScale
              }
            }
          }
        }
        n++
      }
      if (mouth !== null) kept.shine(mouth, cave!, this.capacity - 1, lx, ly, lz, ax, ay, az, cosSpread, reach, strength, near0, near1, farRatio, submerged === 0 ? 1 : scale, tintAt, hillAt)
    }
    const first = kept.lit ? 0 : kept.indices, corners = kept.corners, patches = kept.indices
    if (!kept.lit) n -= kept.room
    kept.end()
    if (!n) {
      this.cacheValid = false
      if (this.empty) {
        this.drawn = 0
        return
      }
      this.empty = true
      this.indices.fill(0, 0, 3)
      this.data[STRENGTH] = 0
      this.data[BENEATH] = 0
      this.data[WATER_DELTA] = -100
      vertexCount = 1; indexCount = 3
    } else {
      this.empty = false
      // Light seen through water is dimmed corner by corner for where the camera stands, so those patches are laid again every frame.
      if (cacheEpoch !== undefined && !anySpecial && !anyWater && !throughWater && !kept.lit && kept.corners === 0) {
        const prev = this.cached
        this.cached = this.staged
        this.staged = prev
        this.cacheValid = true
        this.cachedCount = activeCount
        this.cachedDrawn = n
        this.cachedEpoch = cacheEpoch
        this.cachedCoarse = coarse
        this.cachedCell = cell
        this.cachedOrigin = origin
        this.cachedHasGroundAt = hasGroundAt
        this.cachedDarkGround = darkGround
        this.cachedHeightAt = heightAt
        this.cachedTintAt = tintAt
        this.cachedGroundAt = groundAt
      } else {
        this.cacheValid = false
      }
    }
    this.drawn = n
    this.wet = anyWater && !anyShallow
    this.dry = !anyWater || kept.lit
    if (anyWater && anyShallow) this.findSides(patches, indexCount)
    this.lastVertexCount = vertexCount
    const geometry = this.mesh.geometry
    geometry.setDrawRange(n ? first : 0, n ? indexCount - first : 3)
    // three empties the ranges when it has uploaded them: any left over mean a frame that was not drawn.
    const vertices = this.vertices, missed = vertices.updateRanges.length > 0
    vertices.clearUpdateRanges()
    const from = kept.lit && !kept.moved && !missed ? corners : 0
    vertices.addUpdateRange(from * STRIDE, (vertexCount - from) * STRIDE)
    vertices.needsUpdate = true
    const index = geometry.index!, fromIndex = kept.lit && !kept.replaced && !missed ? kept.indices : 0
    index.clearUpdateRanges()
    index.addUpdateRange(fromIndex, indexCount - fromIndex)
    index.needsUpdate = true
  }

  /**
   * Light that lies wholly on one side of the water is black in one of the two meshes: that one is left out (#1549).
   * Each pixel takes its side from the corners' own depths and from the camera's side, so those two decide here as well.
   * Ask after every system's update, when the camera's side is the one this frame is drawn with. `split` is false in a
   * world without water. With no light laid both stay as they are: a covered preparation may be showing them.
   */
  leaveIdleHalf(split: boolean): void {
    if (this.drawn === 0) return
    const inWater = cameraInWater.value > 0
    this.mesh.visible = !split || (inWater ? this.wet : this.dry)
    this.beyond.visible = split && (inWater ? this.dry : this.wet)
  }

  /**
   * On which sides of the water these triangles can show light. A patch is a whole rectangle round its light, so its corners
   * often stand on a shore that the lamp does not reach: only triangles that may be lit count. Less than the highest wave
   * under water counts as both sides.
   */
  private findSides(from: number, to: number): void {
    const d = this.data, index = this.indices
    for (let k = from; k < to && !(this.wet && this.dry); k += 3) {
      const a = index[k] * STRIDE, b = index[k + 1] * STRIDE, c = index[k + 2] * STRIDE
      const da = d[a + WATER_DELTA], db = d[b + WATER_DELTA], dc = d[c + WATER_DELTA]
      const wet = !this.wet && (da > 0 || db > 0 || dc > 0)
      const dry = !this.dry && !(da > WAVE_MAX_AMPLITUDE && db > WAVE_MAX_AMPLITUDE && dc > WAVE_MAX_AMPLITUDE)
      if (!(wet || dry) || unlit(d, a, b, c)) continue
      if (wet) this.wet = true
      if (dry) this.dry = true
    }
  }

  /**
   * Deep water beside dry ground: the waterline between two corners follows the wave, so these few are asked for it where `heightAt`
   * gave the level at rest.
   */
  private shoreWaves(first: number, cols: number, rows: number, culled: boolean, lift: number, waveAt: (x: number, z: number) => number): void {
    const d = this.data, map = culled ? this.gridMap : null
    for (let j = 0, g = 0; j < rows; j++) for (let i = 0; i < cols; i++, g++) {
      const v = map ? map[g] : first + g, o = v * STRIDE
      if (v < 0 || !(d[o + WATER_DELTA] > DEEP_WATER)) continue
      const w = i > 0, e = i + 1 < cols, n = j > 0, s = j + 1 < rows
      if (!(w && dryAt(d, map, first, g - 1) || e && dryAt(d, map, first, g + 1) || n && dryAt(d, map, first, g - cols) || s && dryAt(d, map, first, g + cols)
        || e && n && dryAt(d, map, first, g - cols + 1) || w && s && dryAt(d, map, first, g + cols - 1))) continue
      d[o + WATER_DELTA] = waveAt(d[o + POS], d[o + POS + 2]) - (d[o + POS + 1] - lift)
    }
  }

  dispose(): void {
    clearActivePoolLight()
    this.mesh.removeFromParent(); this.beyond.removeFromParent(); this.mesh.dispose(); this.beyond.dispose(); this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose()
  }
}

/** Metres a triangle has to stand clear of the light before it counts as outside: far more than rounding can move a corner. */
const UNLIT_CLEAR = 0.05
/**
 * Whether none of a triangle is in its lamp's light, which ends at the spread and at the reach (poolMaterial). The light is
 * convex, so a plane with all of it on one side and the triangle on the other proves that: one across the reach, or one
 * that touches the cone. Both face the triangle's middle. False when neither proves it, lit or not.
 */
function unlit(d: Float32Array, a: number, b: number, c: number): boolean {
  const lx = d[a + LAMP], ly = d[a + LAMP + 1], lz = d[a + LAMP + 2], cos = d[a + LAMP + 3]
  const ax = d[a + AXIS], ay = d[a + AXIS + 1], az = d[a + AXIS + 2], reach = d[a + AXIS + 3]
  const mx = (d[a + POS] + d[b + POS] + d[c + POS]) / 3 - lx, my = (d[a + POS + 1] + d[b + POS + 1] + d[c + POS + 1]) / 3 - ly, mz = (d[a + POS + 2] + d[b + POS + 2] + d[c + POS + 2]) / 3 - lz
  const length = Math.sqrt(mx * mx + my * my + mz * mz)
  if (length > reach && cornersPast(d, a, b, c, mx / length, my / length, mz / length) > reach + UNLIT_CLEAR) return true
  const along = mx * ax + my * ay + mz * az, sx = mx - ax * along, sy = my - ay * along, sz = mz - az * along, side = Math.sqrt(sx * sx + sy * sy + sz * sz)
  // A cone of 90 degrees or more to a side would not be convex; no lamp opens that wide.
  if (!(cos > 0) || side < 1e-4) return false
  const sin = Math.sqrt(1 - cos * cos), out = cos / side
  return cornersPast(d, a, b, c, sx * out - ax * sin, sy * out - ay * sin, sz * out - az * sin) > UNLIT_CLEAR
}
/** How far the nearest corner of a triangle lies in a direction, from its lamp. */
function cornersPast(d: Float32Array, a: number, b: number, c: number, nx: number, ny: number, nz: number): number {
  return Math.min(nx * d[a + POS] + ny * d[a + POS + 1] + nz * d[a + POS + 2], nx * d[b + POS] + ny * d[b + POS + 1] + nz * d[b + POS + 2], nx * d[c + POS] + ny * d[c + POS + 1] + nz * d[c + POS + 2])
    - nx * d[a + LAMP] - ny * d[a + LAMP + 1] - nz * d[a + LAMP + 2]
}

function dryAt(d: Float32Array, map: Int32Array | null, first: number, g: number): boolean {
  const v = map ? map[g] : first + g
  return v >= 0 && d[v * STRIDE + BENEATH] < 0.5
}

/**
 * The pool's light: the spot equation the player's own lamps use (lamps.ts poseSpot), evaluated
 * at each pixel from its pool's lamp: an even fall from the axis to nothing at the spread
 * (penumbra 1), a linear fall with distance (decay 1, with three.js's cutoff at the reach),
 * times the ground facing the lamp. Tinted by the ground's colour and added.
 */
function poolMaterial(): T.MeshBasicNodeMaterial {
  const material = new T.MeshBasicNodeMaterial()
  material.name = 'headlamp-pools'
  const tint = attribute('poolTint', 'vec3') as N
  const isFar = uniform(0).onObjectUpdate(({ object }: { object?: T.Object3D | null }) => (object?.userData?.waterFarHalf ? 1 : 0)) as N
  const vWaterDelta = varying(attribute('poolWaterDelta', 'float') as N, 'vWaterDelta') as N
  const lampA = attribute('poolLamp', 'vec4') as N, axisA = attribute('poolAxis', 'vec4') as N
  // Hoist per-pool strength (scaled by POOL_PEAK), 1/reach^2, 1/(1 - cosSpread) and the
  // ice's edge to one vertex varying.
  const vPoolParams = varying(vec4(
    (attribute('poolStrength', 'float') as N).mul(POOL_PEAK),
    float(1).div(max(axisA.w.mul(axisA.w), float(1e-6))),
    float(1).div(max(float(1).sub(lampA.w), float(1e-4))),
    attribute('poolEdge', 'float') as N,
  ), 'vPoolParams') as N
  const slope = attribute('poolSlope', 'vec3') as N, up = attribute('poolUp', 'float') as N
  const lamp = vec3(BEAM.r, BEAM.g, BEAM.b) as N
  const vPoolBase = varying(lamp.mul(tint), 'vPoolBase') as N
  // Skip spot-cone math and normalizations when pool strength is zero or outside the cone/reach.
  material.colorNode = Fn(() => {
    const out = vec3(0).toVar()
    // Sub-pixel shoreline split (#912): interpolate signed water depth (waterY - groundY) per
    // fragment so above-water pools stop cleanly at the waterline with zero sawtooth triangles.
    // Strictly 0 for all dry fragments (vWaterDelta <= 0) so dry vertices right beside water or an
    // elevated sloping river never evaluate partial submersion.
    const under = clamp(vWaterDelta.mul(50), 0, 1).toVar() as N
    const beyond = under.add(float(1).sub(under.mul(2)).mul(cameraInWaterNode)) as N
    const halfWeight = mix(float(1).sub(beyond), beyond, isFar) as N
    // For dry-air Ride pools, slope.z packs plain/dry attenuation (<= 1); ease it in smoothly
    // over 0..40 cm below the waterline so dry land stays dip-free right to the waterline, steep
    // canyon banks beside rivers never get a hard step, and far-shore underwater beds stay at 1x (#912).
    const wetAtten = mix(float(1), min(slope.z, float(1)), clamp(vWaterDelta.mul(2.5), 0, 1))
    // Nothing past the edge of the ice (#1233): 1 wherever there is no edge near.
    const st = vPoolParams.x.mul(halfWeight).mul(wetAtten).mul(clamp(vPoolParams.w.sub(ICE_CLEAR).mul(1 / ICE_SOFT), 0, 1)).toVar()
    If(st.greaterThan(0.001), () => {
      // The patch's own vertices are world positions (the mesh is not moved), before the planet's curve.
      // Compare normalized squared distance (distSq * invReachSq) against 1, skipping sqrt/div.
      const toLamp = lampA.xyz.sub(positionGeometry).toVar() as N
      const distSq = dot(toLamp, toLamp).toVar() as N
      const dRatio2 = distSq.mul(vPoolParams.y).toVar() as N
      If(dRatio2.lessThan(float(1)), () => {
        const invDist = inverseSqrt(max(distSq, float(1e-10))).toVar() as N
        const l = toLamp.mul(invDist).toVar() as N
        const cosAng = dot(l.negate(), axisA.xyz).toVar() as N
        // Skip smoothstep division and slope inverseSqrt on bounding-quad corners outside the cone.
        If(cosAng.greaterThan(lampA.w), () => {
          const facingNum = l.y.mul(up).sub(l.x.mul(slope.x)).sub(l.z.mul(slope.y)).toVar() as N
          If(facingNum.greaterThan(0), () => {
            const spotT = clamp(cosAng.sub(lampA.w).mul(vPoolParams.z), 0, 1).toVar() as N
            const spot = spotT.mul(spotT).mul(float(3).sub(spotT.mul(2))) as N
            // A rising slope can face the lamp even above its elevation.
            const facing = facingNum.mul(inverseSqrt(slope.x.mul(slope.x).add(up.mul(up)).add(slope.y.mul(slope.y)))) as N
            const cutBase = float(1).sub(dRatio2.mul(dRatio2)).toVar() as N
            const cutoff = cutBase.mul(cutBase) as N
            // decay 1, as the player's own spots: a linear fall with distance.
            // Skip underwater grazing gain and both smoothsteps on dry-land pools (slope.z <= 1).
            const rangeGain = float(1).toVar() as N
            If(slope.z.greaterThan(1.001), () => {
              const dist = distSq.mul(invDist).toVar() as N
              const far = float(0).toVar() as N
              If(dist.greaterThan(3), () => {
                If(dist.lessThan(12), () => {
                  const farT = dist.sub(3).mul(1 / 9).toVar() as N
                  far.assign(farT.mul(farT).mul(float(3).sub(farT.mul(2))))
                }).Else(() => {
                  far.assign(1)
                })
              })
              const depthMix = float(1).toVar() as N
              If(slope.z.lessThan(1.25), () => {
                const depthT = slope.z.sub(1).mul(4).toVar() as N
                depthMix.assign(depthT.mul(depthT).mul(float(3).sub(depthT.mul(2))))
              })
              rangeGain.assign(mix(float(1), slope.z, far).pow2().mul(mix(float(1), under, depthMix)))
            })
            const shape = clamp(spot.mul(facing).mul(cutoff).mul(min(invDist, float(POOL_INV_DIST_MAX))).mul(rangeGain).mul(1 / POOL_REFERENCE), 0, POOL_MAX_SHAPE).toVar() as N
            if (POOL_CORE > 0) {
              out.assign(vPoolBase.mul(shape).add(lamp.mul(shape.mul(shape).mul(POOL_CORE))).mul(st))
            } else {
              out.assign(vPoolBase.mul(shape).mul(st))
            }
          })
        })
      })
    })
    return out
  })() as N
  material.transparent = true
  material.depthWrite = false
  material.fog = false
  material.toneMapped = false
  material.blending = T.AdditiveBlending
  material.polygonOffset = true
  material.polygonOffsetFactor = -2
  material.polygonOffsetUnits = -2
  applyCurve(material)
  return material
}
