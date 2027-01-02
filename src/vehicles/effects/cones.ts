/**
 * Headlight cones in mist: the beam of each front lamp seen in the air, the "flashlight in the
 * fog" look (the owner, 18 November 2026: simulated, not real scattered light).
 *
 * One instanced mesh of soft, open cones, one per front headlight of every buggy with effects
 * (bots and remote players too: no real light is needed per lamp). Other kinds join one at a
 * time once their lamps have been checked in frames. Each cone sits on its lamp
 * point (VehicleEffects' lamp points: even ones are the front headlights) and points down the
 * road as the real beam does. Its brightness is the lamp's (the beam's dusk-to-dawn ramp, and
 * for the buggy the headlight setting) times the haze in the air at each point of the cone, from
 * the shared haze field: the height haze (weather/fog.ts) and the fog banks (weather/fogMap.ts).
 * So it shows where there is mist to show it and is nothing in clear air or by day.
 *
 * Soft everywhere: brightest down its middle and fading to nothing at its rim (by the angle to
 * the view), fading along its length, and fading where it meets the road or a wall (the scene
 * depth behind it), so it never cuts a line into the world. Additive, depth tested, writes no
 * depth.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraFar, cameraNear, clamp, dot, exp, float, inverseSqrt, max, min, mix, normalize, perspectiveDepthToViewZ,
  positionGeometry, positionLocal, positionView, positionWorld, pow, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { GatedViewportDepthTexture, midPassCopyAllowed, midPassCopyNode } from '../../core/midPassCopy'
import { addCurvePivots, applyCurve, writeCurvePivot } from '../../world/curve'
import { skyAccessHere } from '../../world/terrain/caves/skyAccessNodes'
import { defineParam } from '../../../shared/params'
import { cameraInWaterNode } from '../../world/water/daylight'
import { waterFieldParams } from '../../world/water/localSurface'
import { SIDE_BAND, splitBedHeightNode, surfaceOffsetNode } from '../../world/water/sideOfSurface'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { MAX_SPREAD, lampDepth, lampPitch, lampRangeScale, underwaterBeam, type LampPose } from './lamps'
import { lightTwilightReadability, underwaterReachScale } from '../../../shared/previewParams'
import { waterClarity } from '../../world/water/params'
import { toneMappingExposure } from 'three/tsl'
import { addFroxelLamp, froxelLampsActive } from '../../fx/post/froxelLamps'
import { FROXEL_NO_WATER_CEIL, LAMP_REACH_SCALE } from '../../fx/post/froxelGrid'

/**
 * How much of each dry-air beam the froxel volume draws, 0 to 1 (effects/index.ts): each cone then
 * carries only the share of its lamp the volume does not, so a submerged lamp still throws its beam
 * (#732: at Cinematic and Ultra every beam under water was lost between the two), and a beam crosses
 * between the two while the volume fades (#954).
 */
let coneHandoff = 0
/** The most a cone keeps where the volume has its beam, seen square from the side (post.froxelBeamKeep, #860). */
let coneKeep = 0
export function setConeHandoff(share: number, keep = 0): void { coneHandoff = share; coneKeep = keep }

/** Share of a lamp's beam injected into the dry-air froxel volume: 1 in air, smoothly 0 once >= 0.35 m under water (#508). */
export function froxelLampDryShare(depth: number): number {
  if (!Number.isFinite(depth) || depth <= 0) return 1
  return Math.max(0, 1 - depth / 0.35)
}

type N = any // TSL node

/** Clear-air dust scatter floor for headlight cones in dry dusk/night air (#549 Option B, gated by light.twilightReadability). */
export const CLEAR_AIR_CONE_DUST = 0.00075
/** How bright the cones are, on top of the lamps' own brightness. 0 turns them off. */
export const headlightCones = defineParam({ id: 'light.headlightCones', label: 'Headlight beams in mist', group: 'Light', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })

/**
 * How bright each kind's beam is in the air, on top of its lamp's brightness and leaving the
 * lamps themselves alone. The buggy's lamps follow light.buggyHeadlights (0.4 since 18
 * November) and its beam with them; the hovercraft's and jet's lamps are still at 1, so their
 * beams start at 0.4 to match the buggy's. If the owner dims their lamps, set these to 1.
 * World settings since 22 November 2026 (how vehicles look to everyone). Whether beams are drawn
 * at all stays each player's: headlightCones above, which their quality level sets (0 at Minimal).
 */
export const buggyBeams = defineParam({ id: 'light.buggyBeams', label: 'Buggy beams in mist (lamps unchanged)', group: 'Vehicle looks', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
export const hovercraftBeams = defineParam({ id: 'light.hovercraftBeams', label: 'Hovercraft beams in mist (lamps unchanged)', group: 'Vehicle looks', scope: 'world', default: 0.4, min: 0, max: 2, step: 0.05 })
export const jetBeams = defineParam({ id: 'light.jetBeams', label: 'Jet beams in mist (lamps unchanged)', group: 'Vehicle looks', scope: 'world', default: 0.4, min: 0, max: 2, step: 0.05 })
/** The beam-only factor for a vehicle kind (1 for kinds without one). */
export function beamFactorFor(kind: string): number {
  if (kind.startsWith('buggy')) return Number(buggyBeams.value)
  return kind === 'hovercraft' ? Number(hovercraftBeams.value) : kind === 'jet' ? Number(jetBeams.value) : 1
}

/** A cone's reference length (m), for insideFade's default. Each cone's own runs to the ground (lamps.ts). */
export const CONE_LENGTH = 18

/** Kinds that draw a beam in mist. Every kind shares the one batch and material. */
export function hasCone(kind: string): boolean {
  return kind.startsWith('buggy') || kind === 'hovercraft' || kind === 'jet' || kind === 'tank' || kind === 'cyber' || kind === 'omega'
}
/**
 * Brightness of a cone in thick mist, per unit of lamp brightness, and the haze density (per
 * metre) at which it reaches about two thirds of that: the glow saturates, so a dense bank
 * reads as a bright beam rather than a white-out. Tuned by frames.
 */
export const CONE_GAIN = 19.6, CONE_DENSITY_SCALE = 120
/** Retain a trace of dust even with the cave sky floor at zero (#1521). */
const CAVE_DUST = 0.25 * (1 - Math.exp(-CLEAR_AIR_CONE_DUST * CONE_DENSITY_SCALE))
/** Fraction of a cone's length over which its root eases in from nothing at the lamp. */
export const CONE_ROOT = 0.32
/** Water extends the throw without pushing the visible start of the beam away from its lamp. */
export const underwaterConeRoot = defineParam({ id: 'light.underwaterConeRoot', label: 'Underwater beam fade-in (m)', group: 'Light', scope: 'client', default: 3, min: .5, max: 10, step: .5 })
/** Brightness of light scattered toward an immersed camera, before water sight attenuation. */
/**
 * How visible a headlight's shaft is in the water, as a share of its beam in haze (#732). The
 * owner, 15 December 2026: "Maybe they should illuminate the terrain the same at night, but the
 * beams should be less blinding themselves." What the lamps light under water (the spot light,
 * light.underwaterBeamGain) is a separate control and unchanged; this is only the shaft.
 */
export const underwaterShaft = defineParam({ id: 'light.underwaterShaft', label: 'Underwater beam shaft visibility', group: 'Light', scope: 'client', default: 0.12, min: 0, max: 1, step: .01 })
/**
 * The most an underwater shaft may add to a pixel, as a share of white after exposure. At night
 * under water the scene is near black and auto exposure climbs about sevenfold, which turned a
 * beam tuned by day into a wash over half the frame; the shaft is divided by the exposure and
 * held under this, whatever the hour.
 */
export const SHAFT_CAP = 0.28
/** Metres over which a cone fades where it meets the scene behind it. */
export const CONE_SOFT_DEPTH = 1.5
/** Vertical clearance over the ground on devices that cannot copy scene depth. */
export const CONE_GROUND_SOFT = 0.75
/** No tunnel below this lamp. Use the outdoor terrain without a ceiling. */
export const NO_CONE_FLOOR = 1e9
/**
 * Metres above the water over which an air beam fades in: the water writes no depth, so the
 * fade against the scene behind (CONE_SOFT_DEPTH) cannot soften a beam's end on it.
 */
export const CONE_WATERLINE_SOFT = 0.75
/**
 * Metres below the water surface over which a submerged beam eases out as it rises toward the
 * air-water boundary (#1336): symmetric with CONE_WATERLINE_SOFT so wide underwater cones never
 * slice a hard geometric arc across the rippled surface.
 */
export const CONE_UNDERWATER_SURFACE_SOFT = 0.75

/**
 * Pure CPU mirror of the per-fragment water crossing weights in `buildConeMaterial` (#1336).
 * Computes the near/far water-half weight (`halfWeight`), medium-ownership fade (`kept`), and
 * their product (`weight = halfWeight * kept`) for a cone fragment.
 */
export function coneWaterCrossingWeights(input: {
  cameraInWater: number
  hasWaterSurface: number
  surfaceOffsetY: number
  lampWetness: number
  seaFlag: number
  waterFieldLive: number
  inlandGap?: number
  isFar: boolean
}): { halfWeight: number; kept: number; weight: number } {
  const herm = (x: number, lo: number, span: number): number => {
    const t = Math.min(1, Math.max(0, (x - lo) / span))
    return t * t * (3 - 2 * t)
  }
  const camWater = Math.min(1, Math.max(0, input.cameraInWater))
  const sideX = Math.min(1, Math.max(0, input.hasWaterSurface))
  const sideY = input.surfaceOffsetY
  const wet = Math.min(1, Math.max(0, input.lampWetness))
  const sea = Math.min(1, Math.max(0, input.seaFlag))
  const fieldLive = Math.min(1, Math.max(0, input.waterFieldLive))
  const below = sideY < SIDE_BAND ? (sideY > -SIDE_BAND ? 1 - herm(sideY, -SIDE_BAND, 2 * SIDE_BAND) : 1) : 0
  const inWater = below * sideX
  const beyond = inWater + (1 - 2 * inWater) * camWater
  const halfWeight = input.isFar ? beyond * (1 - camWater) : 1 - beyond
  const hasWaterClip = sideX * Math.max(sea, fieldLive)
  let airKept = 1
  if (hasWaterClip > 0.001) {
    const airSide = sideY > 0 ? (sideY < CONE_WATERLINE_SOFT ? herm(sideY, 0, CONE_WATERLINE_SOFT) : 1) : 0
    airKept = 1 + (airSide - 1) * hasWaterClip
  }
  let waterKept = 0
  if (wet > 0.001) {
    if (sideX > 0.001) {
      const underDepth = -sideY
      if (underDepth > 0) {
        waterKept = (underDepth < CONE_UNDERWATER_SURFACE_SOFT ? herm(underDepth, 0, CONE_UNDERWATER_SURFACE_SOFT) : 1) * sideX
      }
    } else if (fieldLive < 0.5 && sea < 0.5) {
      waterKept = 1
    }
  }
  let kept = airKept + (waterKept - airKept) * wet
  const inlandGap = input.inlandGap ?? 1e9
  if (inlandGap < CONE_UNDERWATER_SURFACE_SOFT) {
    kept = inlandGap > 0 ? kept * herm(inlandGap, 0, CONE_UNDERWATER_SURFACE_SOFT) : 0
  }
  return { halfWeight, kept, weight: halfWeight * kept }
}
/** Most cones drawn (two per vehicle). */
export const MAX_CONES = 128

/** The shared haze numbers a cone reads, written by the effects world each frame. */
export interface ConeHaze {
  hazeD: N; hazeH: N; hazeInvH: N; sea: N
  /**
   * The fog bank map (fogMap.ts) and its weights, or zero weights with no banks. `bankMaps`
   * holds the shader's final sampled node for every batch built from this haze: set each
   * entry's `value` to swap the live map in (a texture node's sample() and level() copy it, so
   * only the last one drawn from is live).
   */
  bankMaps: N[]; bankWeights: N; bankInvSize: N
}

export function createConeHaze(): ConeHaze {
  return {
    hazeD: uniform(0), hazeH: uniform(40), hazeInvH: uniform(1 / 40), sea: uniform(0),
    bankMaps: [], bankWeights: uniform(new T.Vector2(0, 0)), bankInvSize: uniform(1 / 2048),
  }
}
let empty: T.DataTexture | null = null
function emptyMap(): T.DataTexture {
  if (!empty) { empty = new T.DataTexture(new Uint16Array(4), 1, 1, T.RGBAFormat, T.HalfFloatType); empty.needsUpdate = true }
  return empty
}

/** The cone geometry: apex at the origin, opening along -Z, length 1 and end radius 1. */
function coneGeometry(): T.BufferGeometry {
  // Sweep the point lamp along the bar. Each half cone moves as a unit,
  // joined by two flat faces. With zero width the faces collapse and the
  // original 32 triangles remain. Stretching each rim vertex separately
  // twists the panels and leaves visible stripes in the shaft.
  const g = new T.BufferGeometry()
  const positions: number[] = [], ends: number[] = [], indices: number[] = []
  const steps = 16
  for (const side of [1, -1]) {
    const tip = ends.length
    positions.push(0, 0, 0)
    ends.push(side)
    for (let i = 0; i <= steps; i++) {
      const angle = Math.PI * i / steps
      positions.push(i === steps ? 0 : side * Math.sin(angle), side * Math.cos(angle), -1)
      ends.push(side)
      if (i) indices.push(tip, tip + i + 1, tip + i)
    }
  }
  const left = steps + 2
  for (const [a, b] of [[0, left], [left, 0]]) {
    indices.push(a, b + 1, a + steps + 1, a, b, b + 1)
  }
  g.setIndex(indices)
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.computeVertexNormals()
  g.setAttribute('stripEnd', new T.Float32BufferAttribute(ends, 1))
  g.setAttribute('lampBar', new T.InstancedBufferAttribute(new Float32Array(MAX_CONES * 3), 3).setUsage(T.StreamDrawUsage))
  g.setAttribute('lampEye', new T.InstancedBufferAttribute(new Float32Array(MAX_CONES * 4), 4).setUsage(T.StreamDrawUsage))
  if (!midPassCopyAllowed()) {
    // A height field sees the roof over a tunnel. Allow its floor to replace that height.
    g.setAttribute('lampFloor', new T.InstancedBufferAttribute(new Float32Array(MAX_CONES * 2).fill(NO_CONE_FLOOR), 2).setUsage(T.StreamDrawUsage))
  }
  addCurvePivots(g, MAX_CONES)
  // Per cone: how far under water its lamp is (0 in the air, 1 submerged: lamps.ts lampWetness),
  // whether its beam meets the sea, the inland water ceiling, and its root fade as a share of length.
  g.setAttribute('lampWater', new T.InstancedBufferAttribute(new Float32Array(MAX_CONES * 4), 4).setUsage(T.StreamDrawUsage))
  // Per cone: its colour, brightness and fade, applied once in the shader (#728). Not the mesh's
  // instanceColor: three multiplies a material's colour by instanceColor on its own as well, so
  // reading it here too squared every cone's brightness and fade.
  // w: the cone's length in metres, for the shaft's absorption with distance through water.
  g.setAttribute('coneColour', new T.InstancedBufferAttribute(new Float32Array(MAX_CONES * 4), 4).setUsage(T.StreamDrawUsage))
  return g
}

/**
 * Which half of each beam a batch draws (sideOfSurface.ts): 'near' the part on the camera's side
 * of the sea surface, drawn after the water as before; 'far' the part beyond it, drawn before the
 * water so the water refracts and tints it exactly as it does the sea bed the beam lights. The two
 * halves' weights add to one, so a beam in clear air is drawn once, as before.
 */
export type ConeHalf = 'near' | 'far'
/** Render order of the cones on the camera's side of the water. */
export const CONE_ORDER = 5
/**
 * Render order of the half beyond the water: acrossSurface.ts orderFor(CONE_ORDER, true), below
 * the water's. Written out so the cones need not import the sea's module; a test keeps them equal.
 */
export const CONE_ORDER_BEYOND_WATER = CONE_ORDER - 32

/** The cone batch: one instanced mesh for every vehicle's front lamps. */
export function createConeBatch(haze: ConeHaze, half: ConeHalf = 'near', share?: T.InstancedMesh): T.InstancedMesh {
  const material = share ? (share.material as T.MeshBasicNodeMaterial) : buildConeMaterial(haze)
  const mesh = new T.InstancedMesh(share?.geometry ?? coneGeometry(), material, MAX_CONES)
  mesh.userData.waterFarHalf = half === 'far'
  // Each fragment is drawn by exactly one half, by its side of the surface: split, as attachWaterHalf marks (#736).
  mesh.userData.splitAcrossWater = true
  mesh.name = half === 'far' ? 'headlight-cones-beyond-water' : 'headlight-cones'
  mesh.frustumCulled = false
  mesh.count = 0
  // The far half sorts below the water (acrossSurface.ts), so the water is blended over it.
  mesh.renderOrder = half === 'far' ? CONE_ORDER_BEYOND_WATER : CONE_ORDER
  if (share) {
    // One set of instances for both halves: written once, drawn twice (the geometry, and so its
    // coneColour attribute, is shared too).
    mesh.instanceMatrix = share.instanceMatrix
  } else {
    mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
  }
  return mesh
}

function buildConeMaterial(haze: ConeHaze): T.MeshBasicNodeMaterial {
  const material = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending, fog: false })
  material.name = 'headlamp-cones'
  const depthTex = midPassCopyAllowed() ? new GatedViewportDepthTexture() : null
  const m = (texture(emptyMap()) as N).sample(vec2(positionWorld.x, positionWorld.z).mul(haze.bankInvSize).add(0.5)).level(float(0))
  haze.bankMaps.push(m)
  // Per-instance colour * CONE_GAIN and inverse cone-normal length (1/sqrt(1+eye.w^2)) are constant across the cone: evaluate once per vertex.
  const bar = attribute('lampBar', 'vec3')
  const end = attribute('stripEnd', 'float')
  material.positionNode = positionLocal.add(bar.mul(end))
  const eye = attribute('lampEye', 'vec4')
  const water = attribute('lampWater', 'vec4') as N
  // Under water the shaft is its own, much dimmer control (#732); in air the beam is as tuned.
  const shaftU = uniform(0.12).onRenderUpdate(() => Math.max(0, underwaterShaft.value))
  const scatterGain = mix(float(1), shaftU, water.x)
  const colourIn = attribute('coneColour', 'vec4') as N
  // A tenth of the light survives each clarity length of water (water.clarity), out to the eye.
  const absorbPerMetre = uniform(0.15).onRenderUpdate(() => 2.3 / Math.max(1, waterClarity.value))
  const coneMetres = colourIn.w.toVarying('vConeMetres')
  const offset = end.mul(bar.length()).div(max(colourIn.w, .001)).toVarying('vLampOffset')
  // The cone's colour is applied here once (coneColour; #728). Where the froxel volume draws a dry
  // lamp's beam, that lamp's cone carries only the rest of it, weighted on the CPU per lamp
  // (writeVehicleCones, coneHandoff): a submerged lamp's cone stays whole (#732).
  const vCone = vec4(colourIn.xyz.mul(float(CONE_GAIN).mul(scatterGain)), inverseSqrt(float(1).add(eye.w.mul(eye.w)))).toVarying('vCone')
  const wetScatter = uniform(0).onRenderUpdate(() => Math.min(1, underwaterReachScale.value - 1))
  const airDustFloor = uniform(0).onRenderUpdate(() => (lightTwilightReadability.value > 0 ? CLEAR_AIR_CONE_DUST * lightTwilightReadability.value : 0))
  const isFar = uniform(0).onObjectUpdate(({ object }: { object?: T.Object3D | null }) => (object?.userData?.waterFarHalf ? 1 : 0)) as N
  material.colorNode = Fn(() => {
    const out = vec3(0).toVar()
    const hermite = (x: N, lo: number, invSpan: N): N => {
      const t = clamp((lo === 0 ? x : x.sub(lo)).mul(invSpan), 0, 1).toVar() as N
      return t.mul(t).mul(float(3).sub(t.mul(2)))
    }
    // Uniform early-out: in clear air (no height haze, fog banks, or active dry-air dust floor)
    // or for the far half when camera is submerged (halfWeight == 0), skip surfaceOffsetNode
    // (10 wave sines), depth copy, fog-bank texture fetch, pow(2.6), and 2x normalize across the batch.
    const hasHeightHaze = (haze.hazeD as N).greaterThan(0.0001).toVar()
    const hasBankHaze = (haze.bankWeights.x as N).add(haze.bankWeights.y).greaterThan(0.001).toVar()
    const hasDustFloor = airDustFloor.greaterThan(0.00001).and(froxelLampsActive.lessThan(0.5)).toVar()
    const hasAirHaze = hasHeightHaze.or(hasBankHaze).or(hasDustFloor)
    const waterDensity = water.x.mul(wetScatter).mul(.006).toVar() as N
    const hasMedium = hasAirHaze.or(waterDensity.greaterThan(.0001))
    const activeHalf = hasMedium.and(isFar.lessThan(0.5).or(cameraInWaterNode.lessThan(0.999)))
    If(activeHalf, () => {
      // Evaluate cheap local cone rim and axial falloff before sampling the 10-sine wave surface,
      // depth buffer, and fog-bank map, skipping all of them on grazing rims and faded cone ends.
      const along = clamp(positionGeometry.z.negate(), 0, 1).toVar() as N
      const radial = positionGeometry.xy.mul(inverseSqrt(max(dot(positionGeometry.xy, positionGeometry.xy), float(1e-12)))).toVar()
      const surfaceNormal = vec3(radial, eye.w).mul(vCone.w)
      // The offset interpolates across the two faces and stays constant
      // around each end. Only the eye vector needs the translation.
      const toEye = eye.xyz.sub(positionGeometry).mul(vec3(eye.w, eye.w, 1)).sub(vec3(offset, 0, 0))
      const facing = abs(dot(surfaceNormal, normalize(toEye))).toVar() as N
      const up = float(0).toVar()
      // Lower 40% of cone (radial.y <= -0.2) has up == 0: skip Hermite.
      If(radial.y.greaterThan(-0.2), () => {
        up.assign(hermite(radial.y, -0.2, 1 / 1.2))
      })
      const rim = facing.mul(facing).mul(facing).mul(float(1).sub(up.mul(0.75))).toVar()
      If(rim.greaterThan(0.0001).and(along.lessThan(0.985)), () => {
        const rootFade = float(1).toVar()
        If(along.lessThan(water.w), () => {
          rootFade.assign(hermite(along, 0, float(1).div(water.w)))
        })
        const fall = pow(float(1).sub(along), float(2.6)).mul(rootFade)
        const rf = rim.mul(fall).toVar()
        If(rf.greaterThan(0.0001), () => {
          // The water surface here: whether one is live, and how far above it this fragment is.
          const side = surfaceOffsetNode(positionWorld, haze.sea).toVar() as N
          const below = float(0).toVar()
          // >98% of beam pixels lie outside the narrow [-SIDE_BAND, +SIDE_BAND] band: skip Hermite.
          If(side.y.lessThan(SIDE_BAND), () => {
            If(side.y.greaterThan(-SIDE_BAND), () => {
              below.assign(float(1).sub(hermite(side.y, -SIDE_BAND, 1 / (2 * SIDE_BAND))))
            }).Else(() => {
              below.assign(1)
            })
          })
          // Fragment water membership: 1 strictly below a live water surface, 0 everywhere in air
          // (including over dry shores and above maxWater + swellMargin where side.x == 0, #1336).
          const inWater = below.mul(side.x).toVar() as N
          // The half beyond the surface from the camera: when submerged, every air fragment
          // (including dry-land and high-altitude beams with side.x == 0) is beyond the surface.
          const beyond = mix(inWater, float(1).sub(inWater), cameraInWaterNode).toVar() as N
          // And nothing above the water is drawn for a camera under it: a passing vehicle's beam in
          // the air must not glow through a dark sea. The near half there is the water's own side.
          const halfWeight = mix(float(1).sub(beyond), beyond.mul(float(1).sub(cameraInWaterNode)), isFar).toVar() as N
          // Skip depth copy fetch, fog-bank fetch, and 2x exp on the inactive water half.
          If(halfWeight.greaterThan(0.001), () => {
            // A beam belongs to its lamp's side of the water (#277, #1336):
            // - Dry-air beams ease out smoothly over CONE_WATERLINE_SOFT above any live water
            //   surface (sea or inland lake when waterField is live; sea otherwise; dry craters/worlds
            //   keep side.x == 0 and stay untouched).
            // - Submerged beams ease out smoothly over CONE_UNDERWATER_SURFACE_SOFT approaching the
            //   rippled water surface from below and stay strictly 0 wherever side.x == 0 on a
            //   water world so wide underwater cones never reappear above maxWater + swellMargin
            //   or over dry shores.
            const hasWaterClip = side.x.mul(max(water.y, waterFieldParams.x)).toVar()
            const airKept = float(1).toVar()
            If(hasWaterClip.greaterThan(0.001), () => {
              const airSide = float(0).toVar()
              If(side.y.greaterThan(0), () => {
                If(side.y.lessThan(CONE_WATERLINE_SOFT), () => {
                  airSide.assign(hermite(side.y, 0, 1 / CONE_WATERLINE_SOFT))
                }).Else(() => {
                  airSide.assign(1)
                })
              })
              airKept.assign(mix(float(1), airSide, hasWaterClip))
            })
            const waterKept = float(0).toVar()
            If(water.x.greaterThan(0.001), () => {
              If(side.x.greaterThan(0.001), () => {
                const underDepth = side.y.negate().toVar()
                If(underDepth.greaterThan(0), () => {
                  If(underDepth.lessThan(CONE_UNDERWATER_SURFACE_SOFT), () => {
                    waterKept.assign(hermite(underDepth, 0, 1 / CONE_UNDERWATER_SURFACE_SOFT).mul(side.x))
                  }).Else(() => {
                    waterKept.assign(side.x)
                  })
                })
              }).ElseIf(waterFieldParams.x.lessThan(0.5).and(water.y.lessThan(0.5)), () => {
                // Standalone lab / unit scene without a water split surface: preserve wet cones.
                waterKept.assign(1)
              })
            })
            const kept = mix(airKept, waterKept, water.x).toVar()
            const inlandGap = water.z.sub(positionWorld.y).toVar()
            If(inlandGap.lessThan(CONE_UNDERWATER_SURFACE_SOFT), () => {
              If(inlandGap.greaterThan(0), () => {
                kept.mulAssign(hermite(inlandGap, 0, 1 / CONE_UNDERWATER_SURFACE_SOFT))
              }).Else(() => {
                kept.assign(0)
              })
            })
            If(kept.greaterThan(0.001), () => {
              let shapeWeight: N = rf
              if (depthTex) {
                const soft = float(1).toVar()
                If(midPassCopyNode.greaterThan(0.5), () => {
                  const sceneZ = perspectiveDepthToViewZ(depthTex.x, cameraNear, cameraFar) as N
                  const dz = positionView.z.sub(sceneZ).toVar()
                  If(dz.lessThan(CONE_SOFT_DEPTH), () => {
                    If(dz.greaterThan(0), () => {
                      soft.assign(hermite(dz, 0, 1 / CONE_SOFT_DEPTH))
                    }).Else(() => {
                      soft.assign(0)
                    })
                  })
                })
                shapeWeight = rf.mul(soft).toVar()
              } else {
                // A cone's axis can still be in the air when its lower wall cuts a slope.
                // Reuse the water split's filtered terrain field, without a mid-pass copy.
                const floor = attribute('lampFloor', 'vec2')
                const ground = min(splitBedHeightNode(positionWorld.xz), mix(floor.x, floor.y, along))
                shapeWeight = rf.mul(hermite(positionWorld.y.sub(ground), 0, 1 / CONE_GROUND_SOFT)).toVar()
              }
              If(shapeWeight.greaterThan(0.0001), () => {
                // The haze here: height haze, plus the fog banks from the map at this place.
                const height = float(0).toVar()
                If(hasHeightHaze, () => {
                  const hArg = (positionWorld.y as N).sub(haze.sea).mul(haze.hazeInvH).toVar()
                  If(hArg.lessThan(14), () => {
                    height.assign((haze.hazeD as N).mul(exp(hArg.negate())))
                  })
                })
                const bank = float(0).toVar()
                If(hasBankHaze, () => {
                  const bm = m.toVar()
                  bank.assign(bm.r.mul(haze.bankWeights.x).add(bm.g.mul(haze.bankWeights.y)))
                })
                const density = max(max(height.add(bank), airDustFloor), waterDensity).toVar()
                If(density.greaterThan(0.0001), () => {
                  const glow = float(1).sub(exp(density.mul(-CONE_DENSITY_SCALE)))
                  const lit = max(vCone.xyz.mul(glow).mul(shapeWeight).mul(kept).mul(halfWeight), vec3(0)).toVar() as N
                  // Under water the shaft falls off as the water swallows it, metre by metre from the
                  // lamp, and is held under SHAFT_CAP of white after exposure, so a midnight exposure
                  // never turns it into a wash (#732).
                  const absorbed = lit.mul(exp(along.mul(coneMetres).mul(absorbPerMetre).negate()))
                  const capped = min(absorbed, vec3(float(SHAFT_CAP).div(max(toneMappingExposure as N, float(0.001)))))
                  out.assign(mix(lit, capped, water.x))
                })
              })
            })
          })
        })
      })
    })
    return out
  })()
  applyCurve(material, 'vehicle')
  // Unfogged (additive): the beam seen from afar dims with the water between, as the hull does (issue 501).
  fadeGlowWithWater(material, 'additive')
  return material
}

let cachedPitch = Number.NaN, cachedPitchCos = 1, cachedPitchSin = 0
let cachedSpreadAngle = Number.NaN, cachedSpreadTan = 0
/**
 * Write one vehicle's cones from its lamp points (even ones are the front headlights) at
 * `brightness` (the lamp's, before haze). Each follows the lamp's full outer angle, along the
 * pose's axis, `lengths[k]` metres long for the k-th front lamp (to
 * where its axis meets the ground, or the reach). Under water a lamp's cone is wider, longer
 * when it meets no ground, and brighter, as its spot light is (lamps.ts underwaterBeam).
 * `water` holds two numbers per front lamp for the shader's waterline clip (the lampWater
 * attribute): the lamp's wetness, and 1 where its beam meets the sea. Left out, nothing is clipped.
 * Returns the next free index.
 */
export function writeVehicleCones(mesh: T.InstancedMesh, index: number, object: T.Object3D, points: readonly T.Object3D[], colour: T.Color, brightness: number, scratch: T.Matrix4, camera: T.Vector3 | undefined, pose: LampPose, lengths: readonly number[], water?: readonly number[], depths?: readonly number[], exposure = 1): number {
  const lampEye = mesh.geometry.getAttribute('lampEye') as T.InstancedBufferAttribute
  const lampWater = mesh.geometry.getAttribute('lampWater') as T.InstancedBufferAttribute | undefined
  const coneColour = mesh.geometry.getAttribute('coneColour') as T.InstancedBufferAttribute | undefined
  const lampBar = mesh.geometry.getAttribute('lampBar') as T.InstancedBufferAttribute | undefined
  const width = pose.barHalfWidth ?? 0
  const pointCount = width ? Math.min(points.length, 2) : points.length
  const active = object.visible && brightness > 0
  if (!active) {
    for (let i = 0; i < pointCount && index < MAX_CONES; i += 2, index++) {
      lampEye.setXYZW(index, 0, 0, 1, 0)
      if (lampWater) lampWater.setXYZW(index, 0, 0, 1e9, CONE_ROOT)
      mesh.setMatrixAt(index, hidden)
      coneColour?.setXYZW(index, zeroColour.r, zeroColour.g, zeroColour.b, 1)
    }
    // Uploaded by the caller once every vehicle's cones are written (effects/index.ts writeConeBatch).
    return index
  }
  const se = scratch.elements
  // Sample the existing CPU grid once between the lamps. At a slanted mouth the
  // pair must fade together. Keep the outdoor fog and the volume's lamps intact.
  let air = brightness
  if (index < MAX_CONES && points.length && coneHandoff < 1) {
    const a = points[0].matrixWorld.elements, b = points[2]?.matrixWorld.elements ?? a
    const sky = skyAccessHere((a[12] + b[12]) * .5, (a[13] + b[13]) * .5, (a[14] + b[14]) * .5)
    if (sky < 1) {
      // Ease in slowly at the mouth. Deep halls retain some sky light, so
      // reach the full limit while 10% of the sky is still visible.
      const sheltered = 1 - sky
      const scatter = brightness * (sky + sheltered * CAVE_DUST)
      const limit = T.MathUtils.smoothstep(sheltered * sheltered, 0, 0.9 * 0.9)
      const dim = scatter / (1 + limit * scatter * CONE_GAIN * exposure / SHAFT_CAP)
      air = T.MathUtils.lerp(dim, brightness, coneHandoff)
    }
  }
  for (let i = 0, k = 0; i < pointCount && index < MAX_CONES; i += 2, k++, index++) {
    const pe = points[i].matrixWorld.elements
    lampBar?.setXYZ(index, pe[0] * width, pe[1] * width, pe[2] * width)
    // The lamp's world height is the translation row of its matrix.
    const depth = depths?.[k] ?? lampDepth(pe[13])
    const pitch = -lampPitch(pose, lampRangeScale(depth))
    if (pitch !== cachedPitch) { cachedPitch = pitch; cachedPitchCos = Math.cos(pitch); cachedPitchSin = Math.sin(pitch) }
    const cp = cachedPitchCos, sp = cachedPitchSin
    const boost = underwaterBeam(depth)
    const spreadAngle = Math.min(MAX_SPREAD, pose.spread * boost.spread)
    if (spreadAngle !== cachedSpreadAngle) { cachedSpreadAngle = spreadAngle; cachedSpreadTan = Math.tan(spreadAngle) }
    const slope = cachedSpreadTan
    const wet = water?.[k * 2] ?? 0
    const reach = pose.reach * boost.reach
    const axisLength = Math.max(.1, lengths[k] ?? reach)
    const rootMetres = underwaterConeRoot.value
    // Near the bed the axis can hit almost at the lamp while the upper beam still lights open
    // water. Leave room for that part of a wet cone and let the scene depth clip the buried part.
    const wetLength = Math.max(axisLength, Math.min(reach, rootMetres / CONE_ROOT))
    const length = T.MathUtils.lerp(axisLength, wetLength, wet), radius = length * slope
    // Apply X-rotation tilt and (radius, radius, length) scale directly to columns of points[i].matrixWorld.
    se[0] = pe[0] * radius; se[1] = pe[1] * radius; se[2] = pe[2] * radius; se[3] = 0
    se[4] = (pe[4] * cp + pe[8] * sp) * radius
    se[5] = (pe[5] * cp + pe[9] * sp) * radius
    se[6] = (pe[6] * cp + pe[10] * sp) * radius
    se[7] = 0
    se[8] = (-pe[4] * sp + pe[8] * cp) * length
    se[9] = (-pe[5] * sp + pe[9] * cp) * length
    se[10] = (-pe[6] * sp + pe[10] * cp) * length
    se[11] = 0
    se[12] = pe[12]; se[13] = pe[13]; se[14] = pe[14]; se[15] = 1
    let fade = 1
    if (camera) fade = insideFadeOrthogonal(se, camera, radius, length, width)
    // While the froxel volume draws the dry-air beams, this cone carries only what the volume
    // does not: none of a lamp in the air, all of one under water, a blend in its first 0.35 m,
    // and the rest of each while the volume is fading.
    // A cone seen from the side keeps some of what the volume has (#860): none of it at a setting of 0.
    if (coneHandoff > 0) fade *= 1 - froxelLampDryShare(depth) * coneHandoff * (1 - (camera && coneKeep > 0 ? keptShare(radius, length) : 0))
    lampEye.setXYZW(index, camera ? local.x : 0, camera ? local.y : 0, camera ? local.z : 1, slope)
    if (lampWater) {
      const sea = water?.[k * 2 + 1] ?? 0
      const inlandLevel = !sea && depth > 0 ? points[i].matrixWorld.elements[13] + depth : 1e9
      const wetRoot = Math.min(CONE_ROOT, rootMetres / length)
      const dryRoot = width ? Math.min(CONE_ROOT, width / length) : CONE_ROOT
      lampWater.setXYZW(index, wet, sea, inlandLevel, T.MathUtils.lerp(dryRoot, wetRoot, wet))
    }
    if (!(brightness * fade > 0)) scratch.makeScale(0, 0, 0)
    mesh.setMatrixAt(index, scratch)
    writeCurvePivot(mesh.geometry, index, object.matrixWorld)
    // The underwater boost brightens what the lamp lights (its spot light), never its shaft (#732):
    // the cone takes the boost's spread and reach only; the shaft has its own control in the shader.
    const shaft = air === brightness ? brightness : T.MathUtils.lerp(air, brightness, wet)
    tmpColour.copy(colour).multiplyScalar(shaft * fade)
    coneColour?.setXYZW(index, tmpColour.r, tmpColour.g, tmpColour.b, length)
    // The same lamp for the dry-air froxel volume: submerged lamps never receive the underwater
    // scatter boost in air and taper cleanly to zero once beneath the water surface (#508).
    const dryShare = froxelLampDryShare(depth)
    if (dryShare > 0) {
      const light = brightness * dryShare, il = -1 / length
      const drySlope = Math.tan(Math.min(MAX_SPREAD, pose.spread))
      const waterY = depth > 0 ? pe[13] + depth : FROXEL_NO_WATER_CEIL
      addFroxelLamp(pe[12], pe[13], pe[14], se[8] * il, se[9] * il, se[10] * il, pose.reach * LAMP_REACH_SCALE, drySlope, colour.r * light, colour.g * light, colour.b * light, waterY, pe[0] * width, pe[1] * width, pe[2] * width)
    }
  }
  return index
}

/**
 * Push a vehicle's front lamps into the froxel volume directly without touching the simulated
 * cone geometry buffers or ground-hit raymarches (used while froxel fog draws the beams).
 */
export function writeVehicleFroxelLamps(object: T.Object3D, points: readonly T.Object3D[], colour: T.Color, brightness: number, pose: LampPose, depths?: readonly number[]): void {
  if (!object.visible || !(brightness > 0)) return
  const width = pose.barHalfWidth ?? 0
  const pointCount = width ? Math.min(points.length, 2) : points.length
  for (let i = 0, k = 0; i < pointCount; i += 2, k++) {
    const pe = points[i].matrixWorld.elements
    const depth = depths?.[k] ?? lampDepth(pe[13])
    // Submerged vehicles must never inject underwater-boosted beams into the dry-air froxel volume (#508).
    const dryShare = froxelLampDryShare(depth)
    if (!(dryShare > 0)) continue
    const pitch = -lampPitch(pose, 1)
    if (pitch !== cachedPitch) { cachedPitch = pitch; cachedPitchCos = Math.cos(pitch); cachedPitchSin = Math.sin(pitch) }
    const cp = cachedPitchCos, sp = cachedPitchSin
    const spreadAngle = Math.min(MAX_SPREAD, pose.spread)
    if (spreadAngle !== cachedSpreadAngle) { cachedSpreadAngle = spreadAngle; cachedSpreadTan = Math.tan(spreadAngle) }
    const dx = pe[4] * sp - pe[8] * cp
    const dy = pe[5] * sp - pe[9] * cp
    const dz = pe[6] * sp - pe[10] * cp
    const light = brightness * dryShare
    const waterY = depth > 0 ? pe[13] + depth : FROXEL_NO_WATER_CEIL
    addFroxelLamp(pe[12], pe[13], pe[14], dx, dy, dz, pose.reach * LAMP_REACH_SCALE, cachedSpreadTan, colour.r * light, colour.g * light, colour.b * light, waterY, pe[0] * width, pe[1] * width, pe[2] * width)
  }
}

const inverse = new T.Matrix4(), local = new T.Vector3()
function insideFadeLocal(radius: number, length: number, width = 0): number {
  const along = -local.z
  if (along > 1.2) return 1
  // Metres outside the cone's wall, roughly: the radial gap at this depth, or the distance
  // behind the lamp.
  const x = width ? Math.max(0, Math.abs(local.x) - width / radius) : local.x
  const outside = along <= 0
    ? Math.sqrt((x * x + local.y * local.y) * radius * radius + along * along * length * length)
    : (Math.sqrt(x * x + local.y * local.y) - along) * radius
  const t = Math.min(1, Math.max(0, outside * (1 / CONE_INSIDE_FADE)))
  return t * t * (3 - 2 * t)
}

/** Fast orthogonal-column inverse transform for cone world matrices built in writeVehicleCones. */
function insideFadeOrthogonal(e: ArrayLike<number>, camera: T.Vector3, radius: number, length: number, width: number): number {
  const dx = camera.x - e[12], dy = camera.y - e[13], dz = camera.z - e[14]
  const c0Sq = e[0] * e[0] + e[1] * e[1] + e[2] * e[2]
  const c1Sq = e[4] * e[4] + e[5] * e[5] + e[6] * e[6]
  const c2Sq = e[8] * e[8] + e[9] * e[9] + e[10] * e[10]
  local.set(
    c0Sq > 0 ? (dx * e[0] + dy * e[1] + dz * e[2]) / c0Sq : 0,
    c1Sq > 0 ? (dx * e[4] + dy * e[5] + dz * e[6]) / c1Sq : 0,
    c2Sq > 0 ? (dx * e[8] + dy * e[9] + dz * e[10]) / c2Sq : 0,
  )
  return insideFadeLocal(radius, length, width)
}

/**
 * The part of its light a cone keeps where the volume draws the same beam (#860): the squared sine of the
 * angle between the beam and the line from the lamp to the eye, so all of `coneKeep` square from the side
 * and almost none head on or behind. Reads `local`, the eye as insideFadeOrthogonal has just left it.
 */
function keptShare(radius: number, length: number): number {
  const x = local.x * radius, y = local.y * radius, z = local.z * length
  const across = x * x + y * y, all = across + z * z
  return all > 0 ? coneKeep * (across / all) : 0
}

/**
 * A shell of a cone cannot show the beam from inside it (its walls would draw as a tunnel), so
 * a cone fades out as the camera comes within CONE_INSIDE_FADE metres of its surface and is
 * gone with the camera inside. From in front, the lamps' own glare carries the look.
 */
export function insideFade(matrix: T.Matrix4, camera: T.Vector3, radius: number, length = CONE_LENGTH): number {
  local.copy(camera).applyMatrix4(inverse.copy(matrix).invert())
  return insideFadeLocal(radius, length)
}
/** Metres from a cone's surface over which it fades as the camera comes in. */
export const CONE_INSIDE_FADE = 2
const tmpColour = new T.Color()
const zeroColour = new T.Color(0, 0, 0)
const hidden = new T.Matrix4().makeScale(0, 0, 0)
/** Collapse the slots no vehicle wrote this frame. */
export function hideUnusedCones(mesh: T.InstancedMesh, index: number): void {
  for (let i = index; i < mesh.count; i++) mesh.setMatrixAt(i, hidden)
}
