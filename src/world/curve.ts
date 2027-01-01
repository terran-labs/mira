/**
 * Round planet: draws the flat, wrapping world as the sphere it would be, without touching
 * physics.
 *
 * The world is a square tile `size` metres across that wraps. Its true planet is the sphere
 * with the same surface area (see planetRadius): nothing is tuned by eye. The roundness
 * setting then draws that planet at its true size or scaled.
 *
 * Terrain vertices and rigid object pivots follow the sphere, seen from the camera. For a
 * point at ground distance d from the camera's ground point and height h above the sea:
 *
 *   angle round the planet   t = d / R
 *   along the ground         (R + fan * h) * sin t
 *   up                       (R + h) * cos t - R
 *
 * The flight adjustment leaves the sea and the 150 m chase ring at natural
 * proportions (fan = 1). Elsewhere it reduces the spread of tall ridges.
 * So the horizon is where a real one would be (about sqrt(2 R eye) away), mountains rise
 * over it as you approach, and from high up the world is a ball. Points further than half
 * way round (t > pi) are gathered at the far pole, behind the planet. The wrapping tile
 * is a torus, not a sphere, so the far side cannot match exactly; it is always hidden by
 * the planet itself.
 *
 * Where it happens: in the material's `setupPositionView`, after the world position is
 * known, and only for the position that is projected to the screen. `positionWorld` is NOT
 * moved, so everything that colours by world position (terrain palette, snow, shore, roads)
 * and the shadow lookup stay put as the camera moves. Lighting is the flat world's: the
 * sun is in the same direction everywhere. Hooking `setupPositionView` rather than
 * `positionNode` means one call works for ordinary meshes, instanced meshes, skinned
 * meshes, sprites and materials that already have a `positionNode`.
 *
 * Every drawn object must be bent or it will float off the ground. The sky must not be.
 */
import { InstancedBufferAttribute, Matrix4, StreamDrawUsage, Vector3, Vector4, type BufferGeometry, type Material, type Object3D } from 'three/webgpu'
import { rigidCurve } from '../../shared/previewParams'
import { Fn, If, attribute, cameraViewMatrix, cos, float, inverseSqrt, max, modelWorldMatrix, positionLocal, referenceAttribute, renderGroup, select, sin, smoothstep, sqrt, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { outsideShaderStack } from '../core/shaderStack'
import { curveParam } from './curveParam'
import { flightRadius, flightFanout } from '../../shared/params'
import { flightBlend, fanWeight, FAN_START_SQ, FAN_END_SQ } from './terrain/limbEase'

export { curveParam }

/**
 * The true radius of the planet for a world tile `size` metres across.
 *
 * The world is a square that wraps, which is a torus, and a torus cannot be laid onto a
 * sphere exactly, so "true" has to choose what to keep. This keeps surface area: the
 * sphere has exactly as much ground as the world, 4 pi R^2 = size^2, so
 * R = size / (2 sqrt(pi)), about 0.282 of the tile (578 m for a 2 km world). Then every
 * point of the world has its own place on the sphere: the farthest point of the tile, a
 * corner, is 0.707 size away, short of the far pole at pi R = 0.886 size.
 *
 * The other candidate, the sphere whose circumference is the tile (R = size / 2 pi), has
 * less than a third of the world's area and would crush the corners onto the far side.
 * It is reachable as roundness sqrt(pi), about 1.77.
 */
export function planetRadius(size: number): number {
  return size / (2 * Math.sqrt(Math.PI))
}

/** The radius drawn for a roundness setting: the true radius at 1, larger below, Infinity at 0. */
export function curveRadius(size: number, curve: number): number {
  if (!(size > 0) || !Number.isFinite(size) || !(curve > 0) || !Number.isFinite(curve)) return Infinity
  return planetRadius(size) / curve
}

/** Camera x, camera z and 1 / R (0 when flat). Written by updateCurve. */
const state = new Vector3(0, 0, 0)
/**
 * The same, as one uniform shared by every bent material. A plain object-group uniform
 * stayed frozen at its first upload on static instanced meshes (the trees) in r187, so this
 * is a render-group uniform refreshed on every render, the pattern Environment.ts uses for
 * the fog. One upload per render, not per object.
 */
const curveState = uniform(new Vector3(0, 0, 0)).setGroup(renderGroup).onRenderUpdate(() => state)
/** Precomputed planet radius R (1 / invR when curved, 1e9 when flat) so vertex/water shaders skip 1/invR. */
const curveRadiusU = uniform(1e9).setGroup(renderGroup).onRenderUpdate(() => (curveR > 0 ? curveR : 1e9))
/** The bend as shader nodes: (the camera's ground point x, z, 1 / R) and R (1e9 when flat). */
export const curveStateNode = curveState
export const curveRadiusNode = curveRadiusU

let lastSeaR = -1
let cachedSeaTopAngle = 0
let lastUpdSize = Number.NaN
let lastUpdCurve = Number.NaN
let lastUpdEye = Number.NaN
let lastUpdFloor = Number.NaN

/**
 * The view floor of the horizon culling (issue 489). Everything here took the planet's surface
 * to be the sphere at height 0, which every world has always been culled with. A camera below
 * 0, down in a crater or a dry basin, is inside that sphere: the ground it can see beyond the
 * crater's rim may be lower than 0. There the floor drops to the lowest ground in the world's
 * own height data, the one sphere no ground goes below. From height 0 and above it stays 0:
 * using the lowest ground there would draw far more of the map over the horizon. The sky's own
 * ground is set apart, per world (planetaryAtmo.skyFloorHeight).
 */
let worldLowest = 0
const lowestCache = new WeakMap<object, number>()
/** Metres below 0 over which the view floor goes from 0 to the world's lowest ground. Keeps a camera bobbing round 0 from flicking the horizon. */
export const VIEW_FLOOR_BLEND = 4

/** The lowest value in a world's height grid, never above 0. Computed once per grid. */
export function lowestHeight(heights: ArrayLike<number> & object): number {
  const cached = lowestCache.get(heights)
  if (cached !== undefined) return cached
  let lo = 0
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i]
    if (h < lo) lo = h
  }
  lowestCache.set(heights, lo)
  return lo
}

/** Hand the curve the lowest ground of the world in play (lowestHeight). 0 for none. */
export function setWorldLowest(lowest: number): void {
  const next = Number.isFinite(lowest) && lowest < 0 ? lowest : 0
  if (next !== worldLowest) { worldLowest = next; lastUpdFloor = Number.NaN }
}

/** The lowest ground of the world in play, as last set. */
export function getWorldLowest(): number {
  return worldLowest
}

/**
 * The height of the sphere the planet is taken to fill up to, seen from a camera at height
 * `cameraY`: exactly 0 at or above height 0, falling smoothly to `lowest` over the first
 * VIEW_FLOOR_BLEND metres below it. Never above 0.
 */
export function viewFloor(cameraY: number, lowest = worldLowest): number {
  if (!(cameraY < 0) || !(lowest < 0)) return 0
  const t = Math.min(1, -cameraY / VIEW_FLOOR_BLEND)
  return lowest * (t * t * (3 - 2 * t))
}
let cachedR = Infinity
let cachedInvR = 0
let cachedFinite = false

/**
 * The planet's outline from above (#607; the rule and its derived floor are in
 * terrain/limbEase.ts). Near the limb, seen from high up, everything that stands above the sphere
 * is drawn lowered toward it by the same share at the same place: a point at height y and angle t
 * round the planet is drawn at y * (1 - w(t)). The land, a structure on it, rocks, plants and a
 * lake's surface at that place are all scaled alike, so they keep meeting. A rigid object (a
 * vehicle) is lowered as a whole by its pivot's share and keeps its shape. Drawn positions only:
 * physics and every queried height are the flat world's. With gain 0 the outline is unchanged.
 * The clipmap's update sets it each frame (setLimbEase).
 */
const limbState = new Vector4(0, 0, 1, 0)
/** Gain, start and end angles in radians, and the share of lateral spread removed. */
export const limbEaseUniform = uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate(() => limbState)
export function copyLimbState(out: Vector4): Vector4 { return out.copy(limbState) }
export function setLimbEase(gain: number, from: number, to: number): void {
  const safeGain = Number.isFinite(gain) && gain > 0 ? gain : 0
  const safeFrom = Number.isFinite(from) ? from : 0
  const safeTo = Number.isFinite(to) && to > safeFrom ? to : safeFrom + 1e-3
  limbState.set(safeGain, safeFrom, safeTo, limbState.w)
}
/**
 * A flat height above the sphere as the outline ease draws it, at angle `t` (radians) round the
 * planet from the camera: y * (1 - w(t)), unchanged at or below 0. For a pass that compares a
 * drawn height with a flat one, such as the land's shadow top read by the sky's limb shafts and the
 * volumetric fog. Exactly `y` while the ease is off.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function limbEasedHeight(y: any, t: any) {
  return Fn(() => {
    const out = float(y).toVar()
    If(limbEaseUniform.x.greaterThan(0).and(out.greaterThan(0)), () => {
      out.assign(out.sub(out.mul(smoothstep(limbEaseUniform.y, limbEaseUniform.z, t)).mul(limbEaseUniform.x)))
    })
    return out
  })()
}
/** How far below its height a flat point (x, y, z) is drawn by the outline ease, metres; 0 below the sphere. */
export function limbDrop(bend: Vector3, x: number, y: number, z: number): number {
  const limb = projectionOf(bend)
  const gain = limb.x
  if (!(gain > 0) || !(y > 0) || !(bend.z > 0)) return 0
  const dx = x - bend.x, dz = z - bend.y
  const t = Math.sqrt(dx * dx + dz * dz) * bend.z
  const s = Math.min(1, Math.max(0, (t - limb.y) / (limb.z - limb.y)))
  return y * gain * s * s * (3 - 2 * s)
}

/** Call once per frame before rendering, with the camera's world position. */
export function updateCurve(cameraPosition: Vector3, size: number, groundHeight = 0): void {
  const blend = flightBlend(cameraPosition.y, groundHeight)
  currentFlight = blend
  flightScale = 1 + (flightRadius.value - 1) * blend
  limbState.w = (1 - flightFanout.value) * blend
  const cv = curveParam.value / flightScale
  // The camera is taken at least a metre above the floor, as it always was above height 0.
  const floor = viewFloor(cameraPosition.y)
  const eyeLow = floor + 1
  const eye = cameraPosition.y > eyeLow ? cameraPosition.y : eyeLow
  cameraHeight = cameraPosition.y
  if (size !== lastUpdSize || cv !== lastUpdCurve) {
    lastUpdSize = size
    lastUpdCurve = cv
    cachedR = curveRadius(size, cv)
    cachedFinite = Number.isFinite(cachedR)
    cachedInvR = cachedFinite ? 1 / cachedR : 0
    lastUpdEye = Number.NaN
  }
  const R = cachedR
  const finite = cachedFinite
  state.set(cameraPosition.x, cameraPosition.z, cachedInvR)
  curveR = finite ? R : 0
  if (eye !== lastUpdEye || floor !== lastUpdFloor) {
    lastUpdEye = eye
    lastUpdFloor = floor
    // How far round the planet the camera can see ground at sea level: the horizon.
    eyeAngle = finite ? floorEyeAngle(R, eye, floor) : 0
    eyeAngleMargin = eyeAngle + 0.02
    eyeHorizonDist = finite ? eyeAngleMargin * R : 0
    if (finite) {
      if (R !== lastSeaR) { lastSeaR = R; cachedSeaTopAngle = Math.acos(R / (R + 2)) }
      seaHorizonAngle = eyeAngleMargin + cachedSeaTopAngle
    } else {
      seaHorizonAngle = 0
    }
  }
}

/**
 * The eye's share of the horizon test, d / R > eye + acos(R / (R + top)), for an occluding
 * sphere at height `floor` instead of 0. Every caller adds the top's share measured from 0
 * (overHorizon, the terrain's chunks, trees, reefs, caverns), so below 0 this also carries the
 * most the top's share can grow by when measured from the floor instead, which is at a top of
 * 0: acos((R + f) / (R + 2)) less acos(R / (R + 2)). The test stays exact at floor 0 and only
 * ever shows more below it. `eye` is at least a metre above the floor.
 */
export function floorEyeAngle(R: number, eye: number, floor: number): number {
  if (!(floor < 0)) return Math.acos(R / (R + eye))
  const g = R + Math.max(floor, -0.9 * R)
  return Math.acos(Math.min(1, g / (R + eye))) + Math.acos(g / (R + 2)) - Math.acos(R / (R + 2))
}

let flightScale = 1
let currentFlight = 0

/** The same clearance gate as the current frame’s vertex bend, even on high roads. */
export function flightProgress(): number {
  return currentFlight
}

/** The chase arm is solved before terrain follows this frame's camera. Use
 * the last rendered scale with the current world's size and roundness. */
export function chaseRadius(size: number): number {
  return curveRadius(size, curveParam.value / flightScale)
}
let curveR = 0
let eyeAngle = 0
let eyeAngleMargin = 0.02
let eyeHorizonDist = 0
let seaHorizonAngle = 0
let cameraHeight = 0
const dropScratch = { x: 0, y: 0, z: 0 }

/**
 * Is something entirely behind the planet? On a round world most of the map is over the
 * horizon, so this replaces frustum culling as the main way of not drawing things.
 *
 * The thing is given by a circle on the ground that contains it (centre and radius, at the
 * image it is drawn at) and the height of its top above the sea. It is hidden when even
 * its nearest edge is further round the planet than the camera's horizon plus the extra
 * distance at which something that tall still pokes over it:
 *
 *   d / R  >  acos(R / (R + eye))  +  acos(R / (R + top))
 *
 * Exact for a sphere, and conservative: it never hides something that could be seen.
 * Always false on a flat world.
 */
export function overHorizon(x: number, z: number, radius: number, top: number): boolean {
  const invR = state.z
  if (!(invR > 0)) return false
  const dx = x - state.x
  const dz = z - state.y
  const d2 = dx * dx + dz * dz
  // Since acos(R / (R + t)) > 0 for all t > 0, anything within eyeHorizonDist + radius can never
  // lie over the horizon; skip both Math.sqrt and Math.acos for all nearby chunks and props.
  const minD = eyeHorizonDist + radius
  if (d2 <= minD * minD) return false
  const d = Math.sqrt(d2) - radius
  if (!(top > 0)) return d * invR > seaHorizonAngle
  const R = curveR || 1 / invR
  return d * invR > eyeAngleMargin + Math.acos(R / (R + top + 2))
}

/**
 * `overHorizon` for a camera that is not there yet, on a world that has not been drawn yet: nothing here is taken from the
 * last frame, which may have shown another planet. `size` is that world's tile and `lowest` its lowestHeight. High up, where
 * the planet is drawn larger with the height over the ground, that ground is taken as 0: it never hides what a frame shows.
 */
export function overHorizonFrom(eye: { readonly x: number; readonly y: number; readonly z: number }, size: number, lowest: number, x: number, z: number, radius: number, top: number): boolean {
  const R = curveRadius(size, curveParam.value) * (1 + (flightRadius.value - 1) * flightBlend(eye.y, 0))
  if (!Number.isFinite(R)) return false
  const floor = viewFloor(eye.y, lowest)
  return Math.hypot(x - eye.x, z - eye.z) - radius > (floorEyeAngle(R, Math.max(eye.y, floor + 1), floor) + 0.02 + Math.acos(R / (R + Math.max(0, top) + 2))) * R
}

/**
 * How far off, in metres over the ground, the camera can still see what lies in the sea's own flat surface at
 * height `level` and stands no more than `above` over it: Infinity on a flat world. For a frozen sea's cracks
 * (#1019). overHorizon gives everything two metres more for waves and tops, which from a driver's seat keeps
 * open water that lies flat in the ice for 55 metres after the ice has hidden it. The sheet hides it here, so
 * the sheet's own sphere is the horizon. From under the surface it is overHorizon's reach: a crack is seen
 * along its length from below.
 */
export function surfaceReach(level: number, above: number): number {
  if (!(state.z > 0)) return Infinity
  const R = curveR || 1 / state.z, top = level + above
  if (!(cameraHeight > level)) return (top > 0 ? eyeAngleMargin + Math.acos(R / (R + top + 2)) : seaHorizonAngle) * R
  const sheet = R + level, eye = Math.max(cameraHeight, level + 1)
  return (Math.acos(sheet / (R + eye)) + Math.acos(sheet / (sheet + above)) + 0.02) * R
}

/** 1 / R in use, 0 when flat. For tests and tools. */
export function curveFactor(): number {
  return state.z
}

/** Current curved-world horizon state for callers that cache per-chunk top angles across frames. */
export function horizonState(): { x: number; z: number; invR: number; R: number; eyeAngleMargin: number; seaHorizonAngle: number } {
  horizonStateOut.x = state.x
  horizonStateOut.z = state.y
  horizonStateOut.invR = state.z
  horizonStateOut.R = curveR || (state.z > 0 ? 1 / state.z : 0)
  horizonStateOut.eyeAngleMargin = eyeAngleMargin
  horizonStateOut.seaHorizonAngle = seaHorizonAngle
  return horizonStateOut
}
const horizonStateOut = { x: 0, z: 0, invR: 0, R: 0, eyeAngleMargin: 0, seaHorizonAngle: 0 }

// A saved anchor also needs its frame's relief and lateral spread. Reuse
// the snapshot for each caller's scratch vector, as for the bend itself.
const projections = new WeakMap<Vector3, Vector4>()
function projectionOf(bend: Vector3): Vector4 {
  return bend === state ? limbState : projections.get(bend) ?? limbState
}
export function copyCurveState(out: Vector3): Vector3 {
  const saved = projections.get(out)
  if (saved) saved.copy(limbState)
  else projections.set(out, limbState.clone())
  return out.copy(state)
}

/**
 * Where a world point is drawn, relative to where it really is: the same mapping the
 * shader applies. For anything placed by hand in world space (labels, markers).
 */
export function curveOffset(x: number, y: number, z: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  return curveOffsetAt(state, x, y, z, out)
}

/** CPU mapping with an explicit current or historical bend state. */
export function curveOffsetAt(bend: Vector3, x: number, y: number, z: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const invR = bend.z
  if (!(invR > 0) || !Number.isFinite(invR)) { out.x = 0; out.y = 0; out.z = 0; return out }
  const dx = x - bend.x
  const dz = z - bend.y
  const d = Math.sqrt(dx * dx + dz * dz)
  if (d < 1e-6) { out.x = 0; out.y = 0; out.z = 0; return out }
  const drop = limbDrop(bend, x, y, z)
  const t = Math.min(d * invR, Math.PI)
  const r = 1 / invR + y - drop
  const k = lateralRadius(bend, r, y - drop, d) * Math.sin(t) / d - 1
  out.x = dx * k
  out.z = dz * k
  out.y = r * (Math.cos(t) - 1) - drop
  return out
}

function lateralRadius(bend: Vector3, r: number, h: number, d: number): number {
  const damping = projectionOf(bend).w
  return damping && h > 0 ? r - h * damping * fanWeight(d * d) : r
}

/** How far below its true height a point on the sea surface at (x, z) is drawn, in metres. */
export function curveDrop(x: number, z: number): number {
  return -curveOffset(x, 0, z, dropScratch).y
}

/**
 * The move from the flat position to the position on the sphere, as a view-space offset.
 * `worldPoint` is the flat world position the mapping is measured from.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function viewDrop(worldPoint: any, pivot?: any) {
  return cameraViewMatrix.mul(vec4(curveWorldOffset(worldPoint, curveState, false, pivot), 0)).xyz
}

/**
 * The sine of the angle between the straight sight line from the camera to a point on a liquid
 * surface and that surface, as drawn on the bent planet: positive when the camera is above it.
 * On a flat world, the flat view vector's height. On a small planet the surface a few dozen
 * metres out is tilted toward the camera by d / R, so this is larger than the flat value there.
 * The camera is the bend's anchor, so it is drawn where it is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const bentGrazingFn = Fn(([worldPoint, camera, curveSt, curveR]: [any, any, any, any]) => {
  const invR = curveSt.z
  const out = float(0).toVar()
  If(invR.greaterThan(0), () => {
    const R = curveR
    const deltaXZ = worldPoint.xz.sub(curveSt.xy).toVar()
    const d2 = deltaXZ.dot(deltaXZ).toVar()
    const t2 = d2.mul(invR.mul(invR)).toVar()
    const r = R.add(worldPoint.y).toVar()
    const st = float(0).toVar()
    const ctm1 = float(0).toVar()
    // Within 0.25 rad (~192 m on a 2 km planet), degree-6 Horner series matches sin/cos to <4e-10 (below float32 ulp).
    If(t2.lessThanEqual(0.0625), () => {
      const t = d2.sqrt().mul(invR).toVar()
      st.assign(t.mul(float(1).sub(t2.mul(float(1 / 6).sub(t2.mul(float(1 / 120).sub(t2.mul(1 / 5040))))))))
      ctm1.assign(t2.mul(float(-0.5).add(t2.mul(float(1 / 24).sub(t2.mul(1 / 720))))))
    }).Else(() => {
      const t = d2.sqrt().mul(invR).min(Math.PI).toVar()
      st.assign(sin(t))
      ctm1.assign(cos(t).sub(1))
    })
    const ct = ctm1.add(1)
    // In the plane through the camera, the point and the planet's centre: the point's drawn place,
    // the line from it to the camera, and the surface's normal there.
    const vxy = vec2(r.mul(st).negate(), camera.y.sub(worldPoint.y).sub(r.mul(ctm1))).toVar()
    out.assign(vxy.dot(vec2(st, ct)).mul(inverseSqrt(max(vxy.dot(vxy), 1e-12))))
  }).Else(() => {
    const toCam = camera.sub(worldPoint).toVar()
    out.assign(toCam.y.mul(inverseSqrt(max(toCam.dot(toCam), 1e-12))))
  })
  return out
}, { worldPoint: 'vec3', camera: 'vec3', curveSt: 'vec4', curveR: 'float', return: 'float' })

/** The sea melts into the horizon's haze over the last quarter of the way to its own horizon. */
export const HORIZON_MELT_FROM = 0.75
/** On a flat world the sea has no horizon of its own: the melt is this band of grazing sine. */
export const HORIZON_MELT_FLAT = 0.18
/**
 * bentGrazing at the share `u` of the way to the horizon, for a camera `height` metres over a
 * sea on a planet of radius 1 / `invR`: sqrt(h / 2R) (1 / u - u), 0 on the horizon itself.
 * HORIZON_MELT_FLAT on a flat world.
 */
export function horizonMeltGrazing(height: number, invR: number, u = HORIZON_MELT_FROM): number {
  if (!(invR > 0)) return HORIZON_MELT_FLAT
  return Math.sqrt(Math.max(0, height) * invR * 0.5) * (1 / u - u)
}
/**
 * horizonMeltGrazing as a node: the grazing sine under which a sea pixel is within the last
 * quarter of the way to the sea's horizon, for this camera's height over the pixel.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function horizonMeltWidth(worldPoint: any, camera: any) {
  const invR = curveState.z
  const curved = sqrt(max(camera.y.sub(worldPoint.y), 0.05).mul(invR).mul(0.5)).mul(1 / HORIZON_MELT_FROM - HORIZON_MELT_FROM)
  return select(invR.greaterThan(0), curved, float(HORIZON_MELT_FLAT))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function bentGrazing(worldPoint: any, camera: any) {
  return bentGrazingFn(worldPoint, camera, curveState, curveRadiusU)
}

/** 1 / R in use for drawing (0 when flat), as a shader node. */
export const curveInverseRadius = curveState.z

/** Bend the pivot onto its spherical shell and rotate its local up into the radial normal. */
export function rigidCurveMatrix(bend: Vector3, pivot: Vector3, out: Matrix4): Matrix4 {
  const invR = bend.z
  if (!(invR > 0) || !Number.isFinite(invR)) return out.identity()
  const dx = pivot.x - bend.x, dz = pivot.z - bend.y
  const d = Math.sqrt(dx * dx + dz * dz)
  if (!d) return out.identity()
  const angle = Math.min(Math.PI, d * invR)
  const s = Math.sin(angle), c = Math.cos(angle), invD = 1 / d, u = dx * invD, v = dz * invD
  const k = c - 1, ku = k * u, kv = k * v, kuv = ku * v
  out.set(
    1 + ku * u, s * u, kuv, 0,
    -s * u, c, -s * v, 0,
    kuv, s * v, 1 + kv * v, 0,
    0, 0, 0, 1,
  )
  rotatedPivot.copy(pivot).applyMatrix4(out)
  // Reuse d, s, c, k instead of calling curveOffsetAt (which recomputed sqrt, sin, cos).
  if (d >= 1e-6) {
    // The outline ease lowers a rigid object as a whole by its pivot's share.
    const drop = limbDrop(bend, pivot.x, pivot.y, pivot.z)
    const r = 1 / invR + pivot.y - drop
    const ok = lateralRadius(bend, r, pivot.y - drop, d) * s * invD - 1
    offsetPivot.set(dx * ok, r * k - drop, dz * ok)
  } else {
    offsetPivot.set(0, 0, 0)
  }
  return out.setPosition(offsetPivot.add(pivot).sub(rotatedPivot))
}

const rotatedPivot = new Vector3(), offsetPivot = new Vector3()

const attachmentMatrix = new Matrix4()

/**
 * Flat coordinates whose spherical projection meets a rigid attachment, for a world-space cord.
 * It does not undo the outline ease: cords join vehicles near the camera, where that ease is 0.
 */
export function curveAttachment(pivot: Vector3, point: Vector3): Vector3 {
  if (!rigidCurve.value || !state.z) return point
  point.applyMatrix4(rigidCurveMatrix(state, pivot, attachmentMatrix))
  const dx = point.x - state.x, dz = point.z - state.y
  const horizontal = Math.sqrt(dx * dx + dz * dz), radial = point.y + curveR
  const scale = horizontal > 0 ? curveR * Math.atan2(horizontal, radial) / horizontal : 0
  return point.set(state.x + dx * scale, Math.sqrt(horizontal * horizontal + radial * radial) - curveR, state.y + dz * scale)
}

const detachedOwners = new WeakMap<Object3D, Object3D>()
export function setCurveOwner(mesh: Object3D, owner: Object3D): void {
  detachedOwners.set(mesh, owner)
}
// Keep the pivot in world space. A static landmark can reuse its object uniform
// while the render-group bend still follows the moving camera.
const noRigid = new Vector4(0, 0, 0, 0)
const rootFrames = new WeakMap<Object3D, { frame: number; now: Vector4; previous: Vector4 }>()
function objectPivot(object: Object3D | null | undefined, frame: number, previous: boolean) {
  // When rigidCurve is off (default), rigidEnabled == 0 masks root.w to 0 in every shader;
  // skip per-draw parent-chain traversal across scene, shadow, and reflection passes.
  if (!rigidCurve.value) return noRigid
  let root = object
  while (root && !root.userData.rigidCurveRoot) root = detachedOwners.get(root) ?? root.parent
  if (!root) return noRigid
  let pose = rootFrames.get(root)
  if (!pose) {
    pose = { frame: -Infinity, now: new Vector4(), previous: new Vector4() }
    rootFrames.set(root, pose)
  }
  if (pose.frame !== frame) {
    pose.previous.copy(pose.now)
    const m = root.matrixWorld.elements
    pose.now.set(m[12], m[13], m[14], 1)
    if (pose.frame !== frame - 1) pose.previous.copy(pose.now)
    pose.frame = frame
  }
  return previous ? pose.previous : pose.now
}
const currentRigid = uniform(new Vector4()).onObjectUpdate(({ object, frameId }) => objectPivot(object, frameId, false))
const previousRigid = uniform(new Vector4()).onObjectUpdate(({ object, frameId }) => objectPivot(object, frameId, true))

/** Shared GPU mapping for visible geometry and its previous-frame projection. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function curveWorldOffset(worldPoint: any, bend: typeof curveState, previous = false, pivot?: any, limb = limbEaseUniform) {
  return Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    const invR = bend.z
    If(invR.greaterThan(0), () => {
      const wp = vec3(worldPoint.xyz).toVar()
      const R = bend === curveState ? curveRadiusU : float(1).div(invR.max(1e-9)).toVar()
      const root = previous ? previousRigid : currentRigid
      const enabled = (pivot ? rigidEnabled.greaterThan(0) : rigidEnabled.mul(root.w).greaterThan(0)).toVar()
      const center = vec3(wp).toVar()
      // Guard pivot evaluation so instanced meshes skip modelWorldMatrix * instanceCenter when rigidCurve is off.
      If(enabled, () => { center.assign(vec3(pivot ?? root.xyz)) })
      // The outline ease (#607): lower the point and its anchor alike, bend, then report the drop.
      const drop = float(0).toVar()
      const delta = center.xz.sub(bend.xy).toVar()
      const d2 = delta.dot(delta).toVar()
      If(limb.x.greaterThan(0).and(center.y.greaterThan(0)), () => {
        const angle = d2.sqrt().mul(invR)
        drop.assign(center.y.mul(smoothstep(limb.y, limb.z, angle)).mul(limb.x))
        center.assign(center.sub(vec3(0, drop, 0)))
        wp.assign(wp.sub(vec3(0, drop, 0)))
      })
      const t2 = d2.mul(invR.mul(invR)).toVar()
      const r = R.add(center.y).toVar()
      const lateral = center.y.sub(center.y.max(0).mul(limb.w).mul(smoothstep(FAN_START_SQ, FAN_END_SQ, d2))).toVar()
      // Within 0.25 rad (~192 m on a 2 km planet), degree-6 Horner series matches sin(t)/t and cos(t)-1
      // to <4e-10 (below float32 precision), skipping inverseSqrt, sin, and cos on ~80% of terrain/grass/sea vertices.
      If(enabled.not().and(t2.lessThanEqual(0.0625)), () => {
        const sTail = t2.mul(float(1 / 6).sub(t2.mul(float(1 / 120).sub(t2.mul(1 / 5040))))).toVar()
        const yInvR = lateral.mul(invR).toVar()
        const scale = yInvR.sub(float(1).add(yInvR).mul(sTail)).toVar()
        const ctm1 = t2.mul(float(-0.5).add(t2.mul(float(1 / 24).sub(t2.mul(1 / 720)))))
        out.assign(vec3(delta.x.mul(scale), r.mul(ctm1), delta.y.mul(scale)))
      }).Else(() => {
        // Share one inverseSqrt for d and 1/max(d, 1e-4), and share sin(t)/(cos(t)-1) across rigid vehicles.
        const invD = inverseSqrt(max(d2, 1e-8)).toVar()
        const d = d2.mul(invD).toVar()
        const st = float(0).toVar()
        const ctm1 = float(0).toVar()
        If(t2.lessThanEqual(0.0625), () => {
          const t = d.mul(invR).toVar()
          st.assign(t.mul(float(1).sub(t2.mul(float(1 / 6).sub(t2.mul(float(1 / 120).sub(t2.mul(1 / 5040))))))))
          ctm1.assign(t2.mul(float(-0.5).add(t2.mul(float(1 / 24).sub(t2.mul(1 / 720))))))
        }).Else(() => {
          // Angle round the planet, stopped at the far pole.
          const t = d.mul(invR).min(Math.PI).toVar()
          st.assign(sin(t))
          ctm1.assign(cos(t).sub(1))
        })
        const scale = R.add(lateral).mul(st).sub(d).mul(invD).toVar()
        // (R + y) * cos(t) - R - y === r * (cos(t) - 1), avoiding R - R cancellation near camera.
        out.assign(vec3(delta.x.mul(scale), r.mul(ctm1), delta.y.mul(scale)))
        If(enabled, () => {
          const local = wp.sub(center).toVar()
          const axis = delta.mul(invD).toVar()
          const radial = local.xz.dot(axis).toVar()
          const radialChange = ctm1.mul(radial).add(st.mul(local.y)).toVar()
          const dy = ctm1.mul(local.y).sub(st.mul(radial))
          out.addAssign(vec3(axis.x.mul(radialChange), dy, axis.y.mul(radialChange)))
        })
      })
      out.assign(out.sub(vec3(0, drop, 0)))
    })
    return out
  })()
}

const rigidEnabled = uniform(0).setGroup(renderGroup).onRenderUpdate(() => rigidCurve.value)
/** The vehicle center shared by all vertices of a lamp in a multi-vehicle draw. */
export function addCurvePivots(geometry: BufferGeometry, count: number): void {
  geometry.setAttribute('curvePivot', new InstancedBufferAttribute(new Float32Array(count * 3), 3).setUsage(StreamDrawUsage))
}
export function writeCurvePivot(geometry: BufferGeometry, index: number, owner: Matrix4): void {
  if (!rigidCurve.value) return
  const pivots = geometry.getAttribute('curvePivot') as InstancedBufferAttribute | undefined
  if (!pivots) return
  const m = owner.elements
  const arr = pivots.array as Float32Array
  const base = index * 3
  const x = Math.fround(m[12]), y = Math.fround(m[13]), z = Math.fround(m[14])
  if (arr[base] === x && arr[base + 1] === y && arr[base + 2] === z) return
  arr[base] = x
  arr[base + 1] = y
  arr[base + 2] = z
  // Keep one upload per attribute. Hidden batches can collect writes across frames
  // before either renderer consumes the range (including the shared glare geometry).
  const pending = pivots.updateRanges[0]
  if (pending) {
    const end = Math.max(pending.start + pending.count, base + 3)
    pending.start = Math.min(pending.start, base)
    pending.count = end - pending.start
  } else {
    pivots.addUpdateRange(base, 3)
  }
  pivots.needsUpdate = true
}

type BatchPivot = 'instance' | 'vehicle'
// The instance matrix has already transformed positionLocal when the view hook runs.
// Bind only column 3 (translation, offset 12, 1 vec4) instead of all 4 mat4 columns so
// multi-attribute InstancedMeshes (e.g. BenthicReef with Velocity MRT) stay within WebGPU's 16-input limit.
const instanceMatrixRef = referenceAttribute('instanceMatrix', 'mat4') as unknown as {
  setup: (builder: unknown) => { nodes?: unknown[]; mul?: (v: unknown) => unknown }
}
const instanceCenter = Fn(([]: unknown[], builder: unknown) => {
  const built = instanceMatrixRef.setup(builder)
  return built?.nodes ? built.nodes[3] : (built as any).mul(vec4(0, 0, 0, 1))
})() as any
export function batchCurvePivot(kind?: BatchPivot, model: Pick<typeof modelWorldMatrix, 'mul'> = modelWorldMatrix) {
  if (kind === 'vehicle') return attribute('curvePivot', 'vec3')
  if (kind === 'instance') return (model.mul(instanceCenter) as any).xyz
  return undefined
}

type Hooked = Material & {
  curveBatch?: BatchPivot
  setupPositionView?: (builder: unknown) => unknown
  isSpriteNodeMaterial?: boolean
  positionNode?: unknown
  curved?: boolean
}

/**
 * Bend a material with the planet curve. One call, idempotent. Works for node materials and
 * for classic materials (MeshStandardMaterial and friends): WebGPURenderer converts those by
 * copying their own properties, which carries the hook across. Meshes, instanced meshes and
 * sprites (bent by the sprite's centre, so particles do not shear) are all handled.
 */
export function applyCurve(material: Material, batch?: BatchPivot): void {
  const m = material as Hooked
  if (m.curved) return
  // An own property: it is part of the render object's cache key (so a bent and an unbent
  // material never share a pipeline) and survives the classic-to-node material copy.
  m.curved = true
  m.curveBatch = batch
  m.setupPositionView = function curvedPositionView(this: Hooked, builder: unknown) {
    // Fog requests the view varying during fragment setup. Keep sprite attributes and
    // the planet bend on the vertex side of that varying.
    return outsideShaderStack(() => {
      const base = Object.getPrototypeOf(this).setupPositionView.call(this, builder)
      if (this.isSpriteNodeMaterial) {
        // Sprites return a vec4 in view space; the quad is built round the centre.
        const centre = modelWorldMatrix.mul(vec4(this.positionNode ? vec3(this.positionNode as never) : vec3(0), float(1)))
        return base.add(vec4(viewDrop(centre), 0))
      }
      // positionLocal already includes skinning, morphs, instancing and positionNode here.
      const world = modelWorldMatrix.mul(vec4(positionLocal, 1))
      return base.add(viewDrop(world, batchCurvePivot(this.curveBatch)))
    })
  }
  m.needsUpdate = true
}

/** Selected vehicle looks and the live world must compile identical position shaders. */
export function applyCurveMaterials(material: Material | Material[]): void {
  if (Array.isArray(material)) {
    for (const part of material) applyCurve(part)
  } else applyCurve(material)
}

export interface CurveNodeLike {
  children?: readonly CurveNodeLike[]
  material?: Material | Material[]
  frustumCulled?: boolean
  userData: Record<string, unknown>
  addEventListener?(type: string, listener: () => void): void
}

// A mesh that tests its own bent world-space bound can keep culling on a round planet.
function usesFlatBounds(node: CurveNodeLike): boolean {
  return node.frustumCulled === true && node.userData.curvedBounds !== true
}

/**
 * Mark a subtree that changes at run time but seldom: a vehicle, whose materials change with its
 * shading tier, detail model, gear pose or arrival look, and which gains parts. It is walked in
 * full only when something under it changed, so its materials are bent and its culling set on
 * the frame the change shows, and every other frame only a flat list of its drawn nodes is
 * checked. Nothing has to report a change:
 * - a node added to or removed from it fires three's childadded or childremoved on its parent,
 *   which every node in the subtree listens to after a walk (add, attach, remove and clear all
 *   fire them);
 * - a material swapped on a node, or a culling flag set back, is seen by comparing each drawn
 *   node with what the last walk left (an array of materials element by element).
 */
export function markWatchedCurveTree(root: { userData: Record<string, unknown> }): void {
  root.userData.watchedCurveTree = true
}

interface CurveWatch {
  /** Every node with a material, as the last walk left it, and that material (a copy for an array). */
  nodes: CurveNodeLike[]
  materials: (Material | Material[] | undefined)[]
  round: boolean
  dirty: boolean
  readonly markDirty: () => void
}
const watches = new WeakMap<object, CurveWatch>()
const listening = new WeakSet<object>()
/** For tests and diagnostics: full walks of watched subtrees, and frames one was found unchanged. */
export const curveWatchCounts = { walks: 0, skips: 0 }

/** Whether a watched subtree is exactly as its last walk left it, for this `round`. */
function watchSteady(w: CurveWatch, round: boolean): boolean {
  if (w.dirty || w.round !== round) return false
  const nodes = w.nodes, materials = w.materials
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i], m = n.material, was = materials[i]
    if (m !== was) {
      if (!Array.isArray(m) || !Array.isArray(was) || m.length !== was.length) return false
      for (let k = 0; k < m.length; k++) if (m[k] !== was[k]) return false
    }
    // The walk turns culling off on a round world and back on a flat one; anything that undid it needs another.
    if (round ? usesFlatBounds(n) : n.userData.flatCulled === true) return false
  }
  return true
}

/** The per-node work of walkCurve, which also records the subtree for its watch. */
function walkWatched(node: CurveNodeLike, round: boolean, skip: ((node: unknown) => boolean) | undefined, w: CurveWatch): number {
  if (skip?.(node)) return 0
  if (!listening.has(node) && node.addEventListener) {
    listening.add(node)
    node.addEventListener('childadded', w.markDirty)
    node.addEventListener('childremoved', w.markDirty)
  }
  let visited = 1
  const u = node.userData, m = node.material
  if (m) {
    if (round) {
      if (Array.isArray(m)) {
        for (let i = 0; i < m.length; i++) applyCurve(m[i])
      } else {
        applyCurve(m)
      }
    }
    if (round && usesFlatBounds(node)) { u.flatCulled = true; node.frustumCulled = false }
    else if (!round && u.flatCulled) { u.flatCulled = false; node.frustumCulled = true }
    w.nodes.push(node)
    w.materials.push(Array.isArray(m) ? m.slice() : m)
  }
  const children = node.children
  if (children) {
    for (let i = 0; i < children.length; i++) visited += walkWatched(children[i], round, skip, w)
  }
  return visited
}

/**
 * Mark a static scenery/terrain subtree whose meshes already share curved materials, bumping its
 * version so `syncCurveObject` walks it once after construction or rebuild and skips it every
 * steady frame thereafter.
 */
export function markStaticCurveTree(group: { userData: Record<string, unknown> }): void {
  const u = group.userData
  u.staticCurveTree = true
  u.curveVersion = (typeof u.curveVersion === 'number' ? u.curveVersion : 0) + 1
}

function walkCurve(node: CurveNodeLike, round: boolean, skip?: (node: unknown) => boolean): number {
  if (skip?.(node)) return 0
  const u = node.userData
  if (u.watchedCurveTree === true) {
    let w = watches.get(node)
    if (w && watchSteady(w, round)) { curveWatchCounts.skips++; return 0 }
    if (!w) {
      const watch: CurveWatch = { nodes: [], materials: [], round, dirty: false, markDirty: () => { watch.dirty = true } }
      watches.set(node, w = watch)
    }
    w.nodes.length = 0; w.materials.length = 0; w.dirty = false; w.round = round
    curveWatchCounts.walks++
    return walkWatched(node, round, skip, w)
  }
  const ver = typeof u.curveVersion === 'number' ? u.curveVersion : 0
  if (u.staticCurveTree === true && u.curveSyncedRound === round && u.curveSyncedVersion === ver) {
    return 0
  }
  let visited = 1
  const m = node.material
  if (m) {
    if (round) applyCurveMaterials(m)
    if (round && usesFlatBounds(node)) { u.flatCulled = true; node.frustumCulled = false }
    else if (!round && u.flatCulled) { u.flatCulled = false; node.frustumCulled = true }
  }
  const children = node.children
  if (children) {
    for (let i = 0; i < children.length; i++) visited += walkCurve(children[i], round, skip)
  }
  if (u.staticCurveTree === true) {
    u.curveSyncedRound = round
    u.curveSyncedVersion = ver
  }
  return visited
}

/**
 * Synchronise planet-curve shader hooks and frustum-culling flags across a scene graph without
 * re-walking static subtrees already synced for the current `round` and `curveVersion`.
 * Returns the number of visited nodes.
 */
export function syncCurveObject(
  root: CurveNodeLike,
  round: boolean,
  skip?: (node: unknown) => boolean,
): number {
  return walkCurve(root, round, skip)
}

// Debug handle for tools/terrainlab/curve-shots.mjs: bend materials owned by other lanes at
// run time without editing them.
if (typeof window !== 'undefined') {
  Object.assign(window, { __miraCurve: { applyCurve, updateCurve, curveRadius, planetRadius, curveFactor, curveDrop, curveOffset, param: curveParam } })
}

/** The `world.curve` slider under the name the interface stub used. */
export const worldCurve = curveParam
