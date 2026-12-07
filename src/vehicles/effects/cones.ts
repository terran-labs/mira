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
  Fn, If, abs, attribute, cameraFar, cameraNear, clamp, dot, exp, float, instanceColor, inverseSqrt, max, mix, normalize, perspectiveDepthToViewZ,
  positionGeometry, positionView, positionWorld, pow, smoothstep, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { GatedViewportDepthTexture, midPassCopyNode } from '../../core/midPassCopy'
import { addCurvePivots, applyCurve, writeCurvePivot } from '../../world/curve'
import { defineParam } from '../../../shared/params'
import { cameraInWaterNode } from '../../world/water/daylight'
import { SIDE_BAND, surfaceOffsetNode } from '../../world/water/sideOfSurface'
import { MAX_SPREAD, lampDepth, lampPitch, lampRangeScale, underwaterBeam, type LampPose } from './lamps'
import { underwaterReachScale } from '../../../shared/previewParams'

type N = any // TSL node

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
  return kind.startsWith('buggy') || kind === 'hovercraft' || kind === 'jet' || kind === 'tank'
}
/**
 * Brightness of a cone in thick mist, per unit of lamp brightness, and the haze density (per
 * metre) at which it reaches about two thirds of that: the glow saturates, so a dense bank
 * reads as a bright beam rather than a white-out. Tuned by frames.
 */
export const CONE_GAIN = 19.6, CONE_DENSITY_SCALE = 120
/** Fraction of a cone's length over which its root eases in from nothing at the lamp. Was 0.2. */
export const CONE_ROOT = 0.32
/** Metres over which a cone fades where it meets the scene behind it. */
export const CONE_SOFT_DEPTH = 1.5
/**
 * Metres above the water over which an air beam fades in: the water writes no depth, so the
 * fade against the scene behind (CONE_SOFT_DEPTH) cannot soften a beam's end on it.
 */
export const CONE_WATERLINE_SOFT = 0.75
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
  const g = new T.ConeGeometry(1, 1, 32, 1, true)
  g.translate(0, -0.5, 0) // apex at the origin, base at y = -1
  g.rotateX(Math.PI / 2) // y -> z: base at z = -1
  g.setAttribute('lampEye', new T.InstancedBufferAttribute(new Float32Array(MAX_CONES * 4), 4).setUsage(T.StreamDrawUsage))
  addCurvePivots(g, MAX_CONES)
  // Per cone: how far under water its lamp is (0 in the air, 1 submerged: lamps.ts lampWetness),
  // whether its beam meets the sea, and the local ceiling of a submerged inland beam.
  g.setAttribute('lampWater', new T.InstancedBufferAttribute(new Float32Array(MAX_CONES * 3), 3).setUsage(T.StreamDrawUsage))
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
  const material = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, blending: T.AdditiveBlending, fog: false })
  const depthTex = new GatedViewportDepthTexture()
  const m = (texture(emptyMap()) as N).sample(vec2(positionWorld.x, positionWorld.z).mul(haze.bankInvSize).add(0.5)).level(float(0))
  haze.bankMaps.push(m)
  // Per-instance colour * CONE_GAIN and inverse cone-normal length (1/sqrt(1+eye.w^2)) are constant across the cone: evaluate once per vertex.
  const eye = attribute('lampEye', 'vec4')
  const vCone = vec4(vec3(instanceColor).mul(CONE_GAIN), inverseSqrt(float(1).add(eye.w.mul(eye.w)))).toVarying(half === 'far' ? 'vConeFar' : 'vConeNear')
  const water = attribute('lampWater', 'vec3') as N
  const wetScatter = uniform(0).onRenderUpdate(() => Math.min(1, underwaterReachScale.value - 1))
  material.colorNode = Fn(() => {
    const out = vec3(0).toVar()
    // Uniform early-out: in clear air (no height haze or fog banks) or for the far half when
    // camera is submerged (halfWeight == 0), skip surfaceOffsetNode (10 wave sines), depth copy,
    // fog-bank texture fetch, pow(2.6), and 2x normalize across the entire cone batch.
    const hasHeightHaze = (haze.hazeD as N).greaterThan(0.0001).toVar()
    const hasBankHaze = (haze.bankWeights.x as N).add(haze.bankWeights.y).greaterThan(0.001).toVar()
    const hasAirHaze = hasHeightHaze.or(hasBankHaze)
    const waterDensity = water.x.mul(wetScatter).mul(.006)
    const hasMedium = hasAirHaze.or(waterDensity.greaterThan(.0001))
    const activeHalf = half === 'far' ? hasMedium.and(cameraInWaterNode.lessThan(0.999)) : hasMedium
    If(activeHalf, () => {
      // The sea surface here: whether one is live, and how far above it this fragment is.
      const side = surfaceOffsetNode(positionWorld, haze.sea).toVar() as N
      const below = float(1).sub(smoothstep(-SIDE_BAND, SIDE_BAND, side.y)).toVar() as N
      // The half beyond the surface from the camera, as beyondSurfaceNode gives it.
      const beyond = mix(below, float(1).sub(below), cameraInWaterNode).mul(side.x) as N
      // And nothing above the water is drawn for a camera under it: a passing hovercraft's beam in
      // the air must not glow through a dark sea. The near half there is the water's own side.
      const halfWeight = (half === 'far' ? beyond.mul(float(1).sub(cameraInWaterNode)) : float(1).sub(beyond)).toVar() as N
      // Skip depth copy fetch, fog-bank fetch, 2x exp, pow(2.6), and 2x normalize on the inactive water half.
      If(halfWeight.greaterThan(0.001), () => {
        // A beam belongs to its lamp's side of the water (#277): air beam stops at water, underwater stays under.
        const ownSide = mix(smoothstep(0.0, CONE_WATERLINE_SOFT, side.y), below, water.x) as N
        const inland = smoothstep(0, SIDE_BAND, water.z.sub(positionWorld.y))
        const kept = mix(float(1), ownSide, side.x.mul(water.y)).mul(inland).toVar() as N
        If(kept.greaterThan(0.001), () => {
          // How far along the cone (0 at the lamp, 1 at its end).
          const along = clamp(positionGeometry.z.negate(), 0, 1).toVar() as N
          // Brightest through the middle of the beam, nothing at its rim.
          // On the unit cone (radius == -z == along), radial.y === positionGeometry.y / along, and |vec3(radial, eye.w)| === sqrt(1 + eye.w^2).
          const radial = positionGeometry.xy.mul(inverseSqrt(max(dot(positionGeometry.xy, positionGeometry.xy), float(1e-12)))).toVar()
          const surfaceNormal = vec3(radial, eye.w).mul(vCone.w)
          const toEye = eye.xyz.sub(positionGeometry).mul(vec3(eye.w, eye.w, 1))
          const facing = abs(dot(surfaceNormal, normalize(toEye))).toVar() as N
          const up = smoothstep(-0.2, 1.0, radial.y)
          const rim = facing.mul(facing).mul(facing).mul(float(1).sub(up.mul(0.75))).toVar()
          // Skip pow(1 - along, 2.6), depth read, 2x exp(), and fog-bank fetch on grazing cone rims.
          If(rim.greaterThan(0.0001), () => {
            const fall = pow(float(1).sub(along), float(2.6)).mul(smoothstep(0.0, CONE_ROOT, along))
            const rf = rim.mul(fall).toVar()
            // Skip viewport depth read + perspectiveDepthToViewZ division, 2x exp(), and fog-bank fetch
            // on transparent cone apex and far base where rim*fall is already near zero.
            If(rf.greaterThan(0.0001), () => {
              const soft = float(1).toVar()
              If(midPassCopyNode.greaterThan(0.5), () => {
                const sceneZ = perspectiveDepthToViewZ(depthTex.x, cameraNear, cameraFar) as N
                soft.assign(smoothstep(0.0, CONE_SOFT_DEPTH, positionView.z.sub(sceneZ)))
              })
              const shapeWeight = rf.mul(soft).toVar()
              If(shapeWeight.greaterThan(0.0001), () => {
                // The haze here: height haze, plus the fog banks from the map at this place.
                const height = float(0).toVar()
                If(hasHeightHaze, () => {
                  height.assign((haze.hazeD as N).mul(exp((positionWorld.y as N).sub(haze.sea).mul(haze.hazeInvH).negate())))
                })
                const bank = float(0).toVar()
                If(hasBankHaze, () => {
                  bank.assign(m.r.mul(haze.bankWeights.x).add(m.g.mul(haze.bankWeights.y)))
                })
                const density = max(height.add(bank), waterDensity).toVar()
                If(density.greaterThan(0.0001), () => {
                  const glow = float(1).sub(exp(density.mul(-CONE_DENSITY_SCALE)))
                  out.assign(max(vCone.xyz.mul(glow).mul(shapeWeight).mul(kept).mul(halfWeight), vec3(0)))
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
  const mesh = new T.InstancedMesh(share?.geometry ?? coneGeometry(), material, MAX_CONES)
  mesh.name = half === 'far' ? 'headlight-cones-beyond-water' : 'headlight-cones'
  mesh.frustumCulled = false
  mesh.count = 0
  // The far half sorts below the water (acrossSurface.ts), so the water is blended over it.
  mesh.renderOrder = half === 'far' ? CONE_ORDER_BEYOND_WATER : CONE_ORDER
  if (share) {
    // One set of instances for both halves: written once, drawn twice.
    mesh.instanceMatrix = share.instanceMatrix
    mesh.instanceColor = share.instanceColor
  } else {
    mesh.setColorAt(0, new T.Color(0, 0, 0))
    mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
    mesh.instanceColor?.setUsage(T.StreamDrawUsage)
  }
  return mesh
}

const tilt = new T.Matrix4()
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
export function writeVehicleCones(mesh: T.InstancedMesh, index: number, object: T.Object3D, points: readonly T.Object3D[], colour: T.Color, brightness: number, scratch: T.Matrix4, camera: T.Vector3 | undefined, pose: LampPose, lengths: readonly number[], water?: readonly number[], depths?: readonly number[]): number {
  const lampEye = mesh.geometry.getAttribute('lampEye') as T.InstancedBufferAttribute
  const lampWater = mesh.geometry.getAttribute('lampWater') as T.InstancedBufferAttribute | undefined
  const active = object.visible && brightness > 0
  if (!active) {
    for (let i = 0; i < points.length && index < MAX_CONES; i += 2, index++) {
      lampEye.setXYZW(index, 0, 0, 1, 0)
      if (lampWater) lampWater.setXYZ(index, 0, 0, 1e9)
      mesh.setMatrixAt(index, hidden)
      mesh.setColorAt(index, zeroColour)
    }
    lampEye.needsUpdate = true
    if (lampWater) lampWater.needsUpdate = true
    return index
  }
  for (let i = 0, k = 0; i < points.length && index < MAX_CONES; i += 2, k++, index++) {
    // The lamp's world height is the translation row of its matrix.
    const depth = depths?.[k] ?? lampDepth(points[i].matrixWorld.elements[13])
    tilt.makeRotationX(-lampPitch(pose, lampRangeScale(depth)))
    const boost = underwaterBeam(depth)
    const spreadAngle = Math.min(MAX_SPREAD, pose.spread * boost.spread)
    if (spreadAngle !== cachedSpreadAngle) { cachedSpreadAngle = spreadAngle; cachedSpreadTan = Math.tan(spreadAngle) }
    const slope = cachedSpreadTan
    // A cone that met no ground runs to the reach, which the water extends.
    const length = Math.max(.1, lengths[k] ?? pose.reach * boost.reach), radius = length * slope
    scratch.copy(points[i].matrixWorld).multiply(tilt)
    const se = scratch.elements
    se[0] *= radius; se[1] *= radius; se[2] *= radius
    se[4] *= radius; se[5] *= radius; se[6] *= radius
    se[8] *= length; se[9] *= length; se[10] *= length
    let fade = 1
    if (camera) fade = insideFade(scratch, camera, radius, length)
    lampEye.setXYZW(index, camera ? local.x : 0, camera ? local.y : 0, camera ? local.z : 1, slope)
    if (lampWater) {
      const sea = water?.[k * 2 + 1] ?? 0
      const inlandLevel = !sea && depth > 0 && underwaterReachScale.value > 1 ? points[i].matrixWorld.elements[13] + depth : 1e9
      lampWater.setXYZ(index, water?.[k * 2] ?? 0, sea, inlandLevel)
    }
    if (!(brightness * fade > 0)) scratch.makeScale(0, 0, 0)
    mesh.setMatrixAt(index, scratch)
    writeCurvePivot(mesh.geometry, index, object.matrixWorld)
    mesh.setColorAt(index, tmpColour.copy(colour).multiplyScalar(brightness * fade * boost.gain))
  }
  lampEye.needsUpdate = true
  if (lampWater) lampWater.needsUpdate = true
  return index
}

const inverse = new T.Matrix4(), local = new T.Vector3()
/**
 * A shell of a cone cannot show the beam from inside it (its walls would draw as a tunnel), so
 * a cone fades out as the camera comes within CONE_INSIDE_FADE metres of its surface and is
 * gone with the camera inside. From in front, the lamps' own glare carries the look.
 */
export function insideFade(matrix: T.Matrix4, camera: T.Vector3, radius: number, length = CONE_LENGTH): number {
  local.copy(camera).applyMatrix4(inverse.copy(matrix).invert())
  const along = -local.z
  if (along > 1.2) return 1
  // Metres outside the cone's wall, roughly: the radial gap at this depth, or the distance
  // behind the lamp.
  const outside = along <= 0
    ? Math.sqrt(local.x * local.x * radius * radius + local.y * local.y * radius * radius + along * along * length * length)
    : (Math.sqrt(local.x * local.x + local.y * local.y) - (along > 0 ? along : 0)) * radius
  const t = Math.min(1, Math.max(0, outside * (1 / CONE_INSIDE_FADE)))
  return t * t * (3 - 2 * t)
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
