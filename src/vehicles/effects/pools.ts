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
import { applyCurve } from '../../world/curve'
import { cameraInWaterNode } from '../../world/water/daylight'
import type { LampCave } from '../../world/terrain/caves/lampCave'
import { ICE_EDGE_FAR, type LampIce } from '../../world/terrain/lampIce'
import { groundHit, lampAxis, lampRangeScale, lampWetness, type LampPose } from './lamps'
import { underwaterReachScale } from '../../../shared/previewParams'
import { headlightDarkGround, lampGroundGain } from './lampDarkGround'
import { RIDE_GRAZE_GAIN_MAX, rideDistanceEnvelope, rideGrazingIncidence } from './rideLamp'
import {
  POOL_BEAM_COLOUR, POOL_CORE, POOL_CORE_POWER, POOL_INV_DIST_MAX, POOL_MAX_SHAPE, POOL_PEAK, POOL_REFERENCE,
  clearActivePoolLight, setActivePoolLight,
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

// 56 cells holds 110 m at 2 m pitch (every vehicle's dry Ride beam on steep #1352 curved hills)
// and 220 m at 4 m pitch (every vehicle's underwater beam), preventing coarse 8 m cutouts (#912).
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

/** The colour of the surface a pool lies on; `beneath` when it lies on the bed under water, `inCave` on a cave's floor, `onIce` on ice whose edge is nearer than the place. */
export type TintAt = (x: number, z: number, out: { r: number; g: number; b: number }, beneath?: boolean, inCave?: boolean, onIce?: boolean) => void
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

const POOL_RANGE_SQ = POOL_RANGE * POOL_RANGE
const POOL_FADE_START_SQ = (POOL_RANGE - FADE_FAR) * (POOL_RANGE - FADE_FAR)
const INV_FADE_FAR = 1 / FADE_FAR
const INV_MAX_CELLS_M1 = 1 / (MAX_CELLS - 1)
const INV_LN2 = 1 / Math.LN2
const lamp = new T.Vector3(), lower = new T.Vector3()
let cachedSpread = NaN, cachedCosSpread = 1, cachedSinSpread = 0, cachedTanSpread = 0

/**
 * A pool vertex's floats, side by side in one buffer: position, slope (x, z and the reach scale),
 * strength, beneath, tint, lamp (place and cosine of its spread), axis (and reach) and the ice's edge. A frame's
 * pools are then one upload, not eight.
 */
const POS = 0, SLOPE = 3, STRENGTH = 6, BENEATH = 7, TINT = 8, LAMP = 11, AXIS = 15, EDGE = 19, WATER_DELTA = 20, STRIDE = 21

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
  /** Pools drawn last frame, for checks. */
  drawn = 0

  constructor(capacity = 24) {
    this.capacity = capacity
    const geometry = new T.BufferGeometry()
    this.data = new Float32Array(capacity * VERTS * STRIDE)
    this.indices = new Uint32Array(capacity * INDICES)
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
    // twice, each pool in exactly one of the two via object.userData.waterFarHalf.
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

  /**
   * Lay this frame's pools. `heightAt` is the surface under a world point (the ground, or water
   * over it); `tintAt` its colour; `camera` is where the view is; `caveAt` the cave a lamp shines in;
   * `iceAt` the edge of the ice by it.
   * Allocates nothing.
   */
  update(sources: readonly PoolSource[], camera: T.Vector3, heightAt: (x: number, z: number) => number, tintAt: TintAt, cell = 4, origin = 0, groundAt?: (x: number, z: number) => number, caveAt?: CaveAt, iceAt?: IceAt): void {
    let n = 0, vertexCount = 0, indexCount = 0
    let localUpdated = false
    const d = this.data, indices = this.indices
    const hasGroundAt = groundAt !== undefined
    for (let si = 0; si < sources.length; si++) {
      const s = sources[si]
      if (n >= this.capacity) break
      if (!(s.strength > 0) || !s.object.visible) continue
      const o = s.object
      const distSq = camera.distanceToSquared(o.position)
      if (distSq > POOL_RANGE_SQ) continue
      const fade = distSq <= POOL_FADE_START_SQ ? 1 : (POOL_RANGE - Math.sqrt(distSq)) * INV_FADE_FAR
      const strength = s.strength * fade, near0 = s.near0 ?? 0, near1 = s.near1 ?? 0
      const rawFarRatio = s.farRatio ?? 1, rawGraze = s.graze ?? 0
      if (!(strength > 0.002)) continue
      // The lamp's place and axis in the world, from its one pose (all local vectors have x = 0,
      // so columns Y and Z of o.quaternion suffice for lamp, axis, lower edge, and nose fallback).
      const pose = s.pose
      const qx = o.quaternion.x, qy = o.quaternion.y, qz = o.quaternion.z, qw = o.quaternion.w
      const uyX = 2 * (qx * qy - qw * qz), uyY = 1 - 2 * (qx * qx + qz * qz), uyZ = 2 * (qy * qz + qw * qx)
      const uzX = 2 * (qx * qz + qw * qy), uzY = 2 * (qy * qz - qw * qx), uzZ = 1 - 2 * (qx * qx + qy * qy)
      const py = pose.y * s.size, pz = pose.z * s.size
      const lx = o.position.x + uyX * py + uzX * pz
      const ly = o.position.y + uyY * py + uzY * pz
      const lz = o.position.z + uyZ * py + uzZ * pz
      lamp.set(lx, ly, lz)
      let scale = 1
      let submerged = 0
      if (groundAt) {
        const level = heightAt(lx, lz)
        if (level > ly && level > groundAt(lx, lz) + .01) {
          const depth = level - ly
          submerged = lampWetness(depth)
          if (underwaterReachScale.value > 1) scale = lampRangeScale(depth)
        }
      }
      // Underwater pools already receive `rangeGain = scale^2` in the shader; taper #912's dry-road
      // `farRatio` and `graze` off smoothly on submergence so they never double-stack (#912).
      const dryShare = 1 - submerged
      const farRatio = 1 + (rawFarRatio - 1) * dryShare
      const graze = rawGraze * dryShare
      const reach = pose.reach * scale
      lampAxis(pose, lower, scale)
      const lay = lower.y, laz = lower.z
      const ax = uyX * lay + uzX * laz, ay = uyY * lay + uzY * laz, az = uyZ * lay + uzZ * laz
      // Light falls on the bed under transparent water, never on the water's surface, whether the
      // lamp is under the water or over it (the owner, 4 December 2026, #277: no lit patch on
      // the water). `groundAt` is that bed; it is the surface itself for opaque lava.
      // By an edge of the sea's ice it is the ice alone, or the bed alone (lampIce.ts).
      const ice = iceAt ? iceAt(lx, ly, lz, reach) : null
      const hillAt = ice !== null ? ice.surfaceAt : groundAt ?? heightAt
      // No pool unless the lower edge of the light reaches the ground within the reach.
      if (pose.spread !== cachedSpread) {
        cachedSpread = pose.spread
        cachedCosSpread = Math.cos(pose.spread)
        cachedSinSpread = Math.sin(pose.spread)
        cachedTanSpread = cachedSinSpread / cachedCosSpread
      }
      const cosSpread = cachedCosSpread, sinSpread = cachedSinSpread
      if (s.local === true) {
        setActivePoolLight(lx, ly, lz, cosSpread, ax, ay, az, reach, strength, near0, near1, farRatio, graze)
        localUpdated = true
      }
      // Pitch local axis (0, lay, laz) down by pose.spread about +X, then rotate by o.quaternion.
      const lowLocalY = lay * cosSpread + laz * sinSpread
      const lowLocalZ = -lay * sinSpread + laz * cosSpread
      lower.set(uyX * lowLocalY + uzX * lowLocalZ, uyY * lowLocalY + uzY * lowLocalZ, uyZ * lowLocalY + uzZ * lowLocalZ)
      const cave = caveAt ? caveAt(lx, ly, lz, ax, az, reach) : null
      // The hill (or the only ground there is), then the floor of the cave under it.
      for (let sheet = 0; sheet < 2; sheet++) {
        const onFloor = sheet === 1
        if (onFloor ? (cave === null || s.skipCaveFloor === true) : cave !== null && cave.sealed) continue
        if (n >= this.capacity) break
        const surfaceAt = onFloor ? cave!.floorAt : hillAt
        const shareAt = cave === null ? null : onFloor ? cave.mouthShare : null
        const caveEdgeAt = cave === null ? null : onFloor ? cave.floorEdge : cave.groundEdge
        const mouthSoft = cave !== null && !onFloor && s.skipCaveFloor === true ? cave.mouthSoft : CAVE_MOUTH_SOFT
        const caveEdgeScale = ICE_SOFT / mouthSoft
        const caveEdgeFarMapped = ICE_CLEAR + ICE_EDGE_FAR * caveEdgeScale
        if (groundHit(lamp, lower, reach, surfaceAt) === null) continue
        // The patch runs along the ground under the axis (or the vehicle's nose, if the axis is
        // nearly straight down), as wide as the spread at each distance.
        let alongX = ax, alongZ = az
        let alongLenSq = alongX * alongX + alongZ * alongZ
        if (alongLenSq < .04) {
          alongX = -uzX; alongZ = -uzZ
          alongLenSq = alongX * alongX + alongZ * alongZ
        }
        if (alongLenSq > 0) {
          const invAlong = 1 / Math.sqrt(alongLenSq)
          alongX *= invAlong; alongZ *= invAlong
        }
        // Bound the cone projected onto the horizontal plane, including a lamp aimed down.
        const radius = reach * cachedTanSpread
        const endX = lx + ax * reach, endZ = lz + az * reach
        const rx = radius * Math.sqrt(Math.max(0, 1 - ax * ax))
        const rz = radius * Math.sqrt(Math.max(0, 1 - az * az))
        const minX = Math.min(lx, endX - rx), maxX = Math.max(lx, endX + rx)
        const minZ = Math.min(lz, endZ - rz), maxZ = Math.max(lz, endZ + rz)
        // Near a cave mouth (unsealed), refine both hill and floor sheets to half-cell pitch (2 m
        // on a 4 m world) on the exact same lattice so a steep 3 m mouth opening never falls
        // between 4 m vertices and both sheets cross-fade cleanly with zero dark band (#1254).
        // For the local dry pool, also refine to half-cell pitch whenever the beam crosses steep
        // curved terrain (#1352 bicubic > 32 deg) whose 2 m midpoint bows past LIFT, keeping the
        // pool flush with the 2 m phone clipmap with zero extra vertices on flat roads (#912).
        let needHalfPitch = cave !== null && !cave.sealed
        let steepTerrain = false
        if (!needHalfPitch && s.local === true && submerged === 0 && cell >= 4) {
          const probeReach = Math.min(reach, 72)
          const halfCell = cell * 0.5
          const halfRad = cachedTanSpread * 0.55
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
        const minPitch = Math.max(maxX - minX, maxZ - minZ) * INV_MAX_CELLS_M1
        const pitch = minPitch <= basePitch ? basePitch : basePitch * (1 << Math.ceil(Math.log(minPitch / basePitch) * INV_LN2))
        const invPitch = 1 / pitch
        const left = origin + pitch * Math.floor((minX - origin) * invPitch)
        const back = origin + pitch * Math.floor((minZ - origin) * invPitch)
        const cols = Math.ceil((maxX - left) * invPitch) + 1, rows = Math.ceil((maxZ - back) * invPitch) + 1
        const darkGround = headlightDarkGround.value
        const tx = lx + alongX * 8, tz = lz + alongZ * 8
        const onIce = ice !== null && !onFloor
        tintAt(tx, tz, this.tint, !onFloor && hasGroundAt && surfaceAt(tx, tz) < heightAt(tx, tz) - 0.01, onFloor, onIce && ice.edgeAt(tx, tz) < 0)
        const first = vertexCount
        // Dark ground returns a visible pool too (#715, lampDarkGround.ts): the lamps see it at least this bright.
        const baseLift = lampGroundGain(0.2126 * this.tint.r + 0.7152 * this.tint.g + 0.0722 * this.tint.b, darkGround)
        const baseTr = this.tint.r * baseLift, baseTg = this.tint.g * baseLift, baseTb = this.tint.b * baseLift
        // Evaluate ground tint per vertex inside a conservative margin around the cone (#912) so
        // rock, grass, sand, and snow each keep their own tone instead of snapping the whole patch
        // when the single 8 m probe crosses a surface boundary. Extra +2 m margin covers steep cliffs.
        const pad = pitch * 1.5 + 2
        const reachPad = reach + pad
        const reachPadSq = reachPad * reachPad
        const conePad = pad * (1 + Math.max(0, cosSpread))
        for (let j = 0; j < rows; j++) {
          const z = back + j * pitch
          for (let i = 0; i < cols; i++) {
            const x = left + i * pitch
            const o = vertexCount++ * STRIDE
            const y = surfaceAt(x, z)
            const there = shareAt === null ? strength : strength * shareAt(x, z)
            const waterSurface = !onFloor && hasGroundAt ? heightAt(x, z) : y
            const isUnder = !onFloor && hasGroundAt && y < waterSurface - 0.01
            d[o + POS] = x; d[o + POS + 1] = y + patchLift; d[o + POS + 2] = z
            // The driver's own pool from the seat eases in over its first metres (#858) and recovers
            // far-beam power down dry roads (#912). Keep full dry strength across both sides of a
            // shoreline triangle so dry land right above the waterline never dips, and pack the
            // plain-to-dry ratio (<= 1) into SLOPE+2 so submerged fragments damp back to 1x per
            // fragment without glowing under far-shore water (#912).
            const dvx = x - lx, dvy = y - ly, dvz = z - lz
            const dvSq = dvx * dvx + dvy * dvy + dvz * dvz
            const alongV = dvx * ax + dvy * ay + dvz * az
            const inReach = !onFloor && dvSq <= reachPadSq && alongV >= -pad
            const distV = near1 > 0 || inReach ? Math.sqrt(dvSq) : 0
            const dryEnv = near1 > 0 ? rideDistanceEnvelope(distV, near0, near1, farRatio) : 1
            const plainEnv = near1 > 0 && submerged === 0 && farRatio > 1 ? rideDistanceEnvelope(distV, near0, near1, 1) : dryEnv
            d[o + STRENGTH] = there * dryEnv
            d[o + SLOPE + 2] = submerged === 0 && dryEnv > 1e-6 ? Math.min(1, plainEnv / dryEnv) : scale
            // Per vertex: a pool that crosses a shore is beyond the water only where it is under it.
            d[o + BENEATH] = isUnder ? 1 : 0
            d[o + WATER_DELTA] = isUnder ? waterSurface - y : -100
            const iceEdge = onIce ? ice.edgeAt(x, z) : ICE_EDGE_FAR
            let tr = baseTr, tg = baseTg, tb = baseTb
            if (inReach && alongV + conePad >= distV * cosSpread) {
              tintAt(x, z, this.tint, isUnder, false, onIce && iceEdge < 0)
              const lift = lampGroundGain(0.2126 * this.tint.r + 0.7152 * this.tint.g + 0.0722 * this.tint.b, darkGround)
              tr = this.tint.r * lift; tg = this.tint.g * lift; tb = this.tint.b * lift
            }
            d[o + TINT] = tr; d[o + TINT + 1] = tg; d[o + TINT + 2] = tb
            d[o + LAMP] = lx; d[o + LAMP + 1] = ly; d[o + LAMP + 2] = lz; d[o + LAMP + 3] = cosSpread
            d[o + AXIS] = ax; d[o + AXIS + 1] = ay; d[o + AXIS + 2] = az; d[o + AXIS + 3] = reach
            let edge = iceEdge
            if (caveEdgeAt !== null) {
              const ce = caveEdgeAt(x, z)
              const mapped = ce < ICE_EDGE_FAR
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
        // Match the terrain's anti-diagonal. Interpolate the slope between vertices so the
        // falloff of a grazing light is continuous across each shared triangle edge.
        // On a hill sheet near a cave mouth (#1254), sample the true local terrain slope (+/-0.5 m)
        // on solid vertices and gently round steep approach-bank normals toward horizontal as the
        // ground crests into the tunnel floor (`REAL_HOLE_BEVEL = 1.4 m`), matching real SpotLight
        // roll-off over the rounded `cavern-outer-rock` lip while cut-opening heights never corrupt
        // neighbouring flat approach ground.
        const guardCutSlope = cave !== null && !onFloor
        const inv2Pitch = 0.5 * invPitch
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
              if (s.skipCaveFloor === true) {
                const belowLip = cave!.floorAt(vx, vz) - (d[o + POS + 1] - LIFT)
                if (belowLip > -0.2 && belowLip < CAVE_LIP_SLOPE_BEVEL) {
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
            if (!onFloor && hasGroundAt && d[o + BENEATH] < 0.5) {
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
              const dx = lx - d[o + POS], dy = ly - (d[o + POS + 1] - patchLift), dz = lz - d[o + POS + 2]
              const dist = Math.hypot(dx, dy, dz)
              if (dist > 1e-4) {
                const sxV = d[o + SLOPE], szV = d[o + SLOPE + 1]
                const geomNL = (dy - dx * sxV - dz * szV) / (dist * Math.hypot(sxV, 1, szV))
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
            if (submerged === 0 && d[o + BENEATH] > 0.5 && d[o + SLOPE + 2] < 1) {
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
                const cutScale = s.skipCaveFloor === true ? CAVE_LIP_SLOPE_FLOOR : 1
                d[o + SLOPE] = sx * cutScale
                d[o + SLOPE + 1] = sz * cutScale
              }
            }
          }
        }
        n++
      }
    }
    if (!localUpdated) clearActivePoolLight()
    if (!n) {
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
    }
    this.drawn = n
    const geometry = this.mesh.geometry
    geometry.setDrawRange(0, indexCount)
    const vertices = this.vertices
    vertices.clearUpdateRanges()
    vertices.addUpdateRange(0, vertexCount * STRIDE)
    vertices.needsUpdate = true
    const index = geometry.index!
    index.clearUpdateRanges()
    index.addUpdateRange(0, indexCount)
    index.needsUpdate = true
  }

  dispose(): void {
    clearActivePoolLight()
    this.mesh.removeFromParent(); this.beyond.removeFromParent(); this.mesh.dispose(); this.beyond.dispose(); this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose()
  }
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
  const slope = attribute('poolSlope', 'vec3') as N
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
          const facingNum = l.y.sub(l.x.mul(slope.x)).sub(l.z.mul(slope.y)).toVar() as N
          If(facingNum.greaterThan(0), () => {
            const spotT = clamp(cosAng.sub(lampA.w).mul(vPoolParams.z), 0, 1).toVar() as N
            const spot = spotT.mul(spotT).mul(float(3).sub(spotT.mul(2))) as N
            // A rising slope can face the lamp even above its elevation.
            const facing = facingNum.mul(inverseSqrt(slope.x.mul(slope.x).add(1).add(slope.y.mul(slope.y)))) as N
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
