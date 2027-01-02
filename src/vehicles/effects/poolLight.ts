/**
 * Shared headlight-pool lighting (#1179, #1233): one source of truth for how much light falls
 * on a world spot from the player's fallback headlight pool on tiers where real-time SpotLights
 * are off (phone Low/Medium/High and desktop Low/Medium).
 *
 * Used by:
 *   - GroundPools (pools.ts): shares the beam colour, spot intensity, peak scaling and core
 *     constants so the ground patch and everything standing in it agree;
 *   - PlantLighting & MattePlantLighting (vegBlend.ts): lights grass blades and flowers in the
 *     headlight cone with the same Lambert + wrapped tip lighting as HeadlightSpot;
 *   - LampLitLighting (coatLight.ts, #1233): lights every animal with `asPainted: true`, so animals
 *     standing in a meadow are lit like the grass around them and their eyes and noses stay dark.
 *
 * Uses three renderGroup vec4 uniforms (zero texture samplers, zero runtime shader builds when
 * lamps come on at dusk). When real SpotLights are active or lamps are off, `intensity` is 0
 * and a single uniform branch skips the entire evaluation.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, cameraViewMatrix, clamp, diffuseColor, dot, float, inverseSqrt, max, min, mix,
  normalView, positionWorld, renderGroup, select, smoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import { fromLightBar } from './lightBar'
import { BEAM_COLOUR } from './lamps'
import { LAMP_DARK_GAIN_MAX, headlightDarkGround, lampGroundGain } from './lampDarkGround'
import {
  RIDE_FAR_SPAN_MIN, RIDE_FAR_SPAN_MULT, RIDE_LAMP_OFF, rideDistanceEnvelope, rideGrazingIncidence,
} from './rideLamp'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** The beam's own colour, as the player's real spot lights have it. */
export const POOL_BEAM_COLOUR = BEAM_COLOUR

/**
 * Combined radiant intensity of the vehicle's headlight pair at pool strength 1:
 * 1600 * SPOT_MATCH (1/8) = 200 (effects/index.ts). Matches HeadlightSpot on the same ground.
 */
export const POOL_LIGHT_INTENSITY = 200

/** The spot equation's value (spread fall times ground facing lamp over distance) at ~3 m ahead. */
export const POOL_REFERENCE = 0.067

/**
 * Light added at POOL_REFERENCE at strength 1, times the ground's colour:
 * POOL_LIGHT_INTENSITY * POOL_REFERENCE / pi (~4.265), matching real SpotLight Lambertian diffuse.
 */
export const POOL_PEAK = (POOL_LIGHT_INTENSITY * POOL_REFERENCE) / Math.PI

/**
 * Un-tinted warm-white core added on top of the ground's colour. Zero keeps the middle of the
 * pool in the ground's own colour, matching HeadlightSpot (#1179).
 */
export const POOL_CORE = 0
export const POOL_CORE_POWER = 2

/** Upper bound on `shape` in GroundPools (matches HeadlightSpot down to ~2 m ahead of the bumper). */
export const POOL_MAX_SHAPE = 2.5

/** Maximum 1/distance factor (caps singular brightness within 0.5 m of the lamp). */
export const POOL_INV_DIST_MAX = 2

export interface PoolLightState {
  bar?: T.Vector3
  lampX: number
  lampY: number
  lampZ: number
  cosSpread: number
  axisX: number
  axisY: number
  axisZ: number
  invReachSq: number
  /** Combined intensity in SpotLight units (POOL_LIGHT_INTENSITY * strength); 0 when inactive. */
  intensity: number
  invConeSpan: number
  /** Ride-camera near fade start/end distances (both negative when off so smoothstep === 1). */
  near0: number
  near1: number
  /** Ride-camera far-beam ratio beyond near1 and rough-ground grazing lift (#912). */
  farRatio: number
  graze: number
}

export interface PoolLightSample {
  /** Scalar irradiance in SpotLight units before beam colour and surface reflectance. */
  irradiance: number
  /** Incident light colour (beam colour * irradiance), before dark-ground gain. */
  lightR: number
  lightG: number
  lightB: number
  /** Unit world-space direction from the shaded point toward the lamp. */
  dirX: number
  dirY: number
  dirZ: number
}

const activeBar = new T.Vector3()
const activeState: PoolLightState = {
  bar: activeBar,
  lampX: 0,
  lampY: 0,
  lampZ: 0,
  cosSpread: 1,
  axisX: 0,
  axisY: 0,
  axisZ: -1,
  invReachSq: 0,
  intensity: 0,
  invConeSpan: 1,
  near0: RIDE_LAMP_OFF.near0,
  near1: RIDE_LAMP_OFF.near1,
  farRatio: RIDE_LAMP_OFF.farRatio,
  graze: RIDE_LAMP_OFF.graze,
}

/** Read-only view of the current frame's active local fallback pool light (for tests and diagnostics). */
export function getActivePoolLight(): Readonly<PoolLightState> {
  return activeState
}

/**
 * Update the shared fallback headlight pool for this frame. Called when the player's vehicle uses
 * a ground pool instead of real-time SpotLights.
 */
export function setActivePoolLight(
  lampX: number,
  lampY: number,
  lampZ: number,
  cosSpread: number,
  axisX: number,
  axisY: number,
  axisZ: number,
  reach: number,
  strength: number,
  near0: number = RIDE_LAMP_OFF.near0,
  near1: number = RIDE_LAMP_OFF.near1,
  farRatio: number = RIDE_LAMP_OFF.farRatio,
  graze: number = RIDE_LAMP_OFF.graze,
  bar?: T.Vector3,
): void {
  if (!(strength > 0.002) || !(reach > 0) || !Number.isFinite(strength + reach + lampX + lampY + lampZ)) {
    clearActivePoolLight()
    return
  }
  if (bar) activeBar.copy(bar)
  else activeBar.setScalar(0)
  activeState.lampX = lampX
  activeState.lampY = lampY
  activeState.lampZ = lampZ
  activeState.cosSpread = cosSpread
  activeState.axisX = axisX
  activeState.axisY = axisY
  activeState.axisZ = axisZ
  activeState.invReachSq = 1 / Math.max(reach * reach, 1e-6)
  activeState.intensity = POOL_LIGHT_INTENSITY * strength
  activeState.invConeSpan = 1 / Math.max(1 - cosSpread, 1e-4)
  if (near1 > near0 && near1 > 0) {
    activeState.near0 = near0
    activeState.near1 = near1
    activeState.farRatio = Number.isFinite(farRatio) && farRatio > 1 ? farRatio : 1
  } else {
    activeState.near0 = RIDE_LAMP_OFF.near0
    activeState.near1 = RIDE_LAMP_OFF.near1
    activeState.farRatio = 1
  }
  activeState.graze = Number.isFinite(graze) && graze > 0 ? Math.min(1, graze) : 0
}

/** Clear the active fallback pool light (daytime, real SpotLights active, zorbed, or disposed). */
export function clearActivePoolLight(): void {
  activeState.intensity = 0
}

// Three render-group vec4 uniforms (48 bytes total, zero samplers) shared across every plant/animal shader.
const lampVec = new T.Vector4(0, 0, 0, 1)
const axisVec = new T.Vector4(0, 0, -1, 0)
const paramsVec = new T.Vector4(0, 1, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1)

export const uPoolBar = uniform(activeBar).setGroup(renderGroup)
const uPoolLamp: N = uniform(lampVec).setGroup(renderGroup).onRenderUpdate(() =>
  lampVec.set(activeState.lampX, activeState.lampY, activeState.lampZ, activeState.cosSpread))
const uPoolAxis: N = uniform(axisVec).setGroup(renderGroup).onRenderUpdate(() =>
  axisVec.set(activeState.axisX, activeState.axisY, activeState.axisZ, activeState.invReachSq))
const uPoolParams: N = uniform(paramsVec).setGroup(renderGroup).onRenderUpdate(() =>
  paramsVec.set(activeState.intensity, activeState.invConeSpan, activeState.near0, activeState.near1))
const uPoolFarRatio: N = uniform(1).setGroup(renderGroup).onRenderUpdate(() => activeState.farRatio)
const uLeastReflectance: N = uniform(headlightDarkGround.value).setGroup(renderGroup).onRenderUpdate(() =>
  Math.max(0, headlightDarkGround.value))

/** Uniform boolean true only while a fallback headlight pool is active this frame. */
export const poolLightActiveNode: N = uPoolParams.x.greaterThan(1e-5)

// Pure typed TSL function compiled once per shader and shared across consumers.
// Kept in f32 because world coordinates and squared reach (~2500) overflow f16.
// Pass renderGroup uniforms as explicit parameters so WGSLNodeBuilder binds them in
// main()'s render struct rather than referencing an undeclared member in a helper Fn.
// Returns vec4(lightDirWorld.xyz, scalarIrradiance).
const evalPoolLightFn = Fn(([worldPos, lamp, axis, params, farRatio, bar]: [N, N, N, N, N, N]) => {
  const out = vec4(0, 1, 0, 0).toVar()
  const toLamp = fromLightBar(lamp.xyz.sub(worldPos), bar).toVar()
  const distSq = dot(toLamp, toLamp).toVar()
  const dRatio2 = distSq.mul(axis.w).toVar()
  If(dRatio2.lessThan(float(1)), () => {
    const invDist = inverseSqrt(max(distSq, float(1e-10))).toVar()
    const l = toLamp.mul(invDist).toVar()
    const cosAng = dot(l.negate(), axis.xyz).toVar()
    If(cosAng.greaterThan(lamp.w), () => {
      const spotT = clamp(cosAng.sub(lamp.w).mul(params.y), 0, 1).toVar()
      const spot = spotT.mul(spotT).mul(float(3).sub(spotT.mul(2)))
      const cutBase = float(1).sub(dRatio2.mul(dRatio2)).toVar()
      const cutoff = cutBase.mul(cutBase)
      const dist = distSq.mul(invDist)
      const nearFade = smoothstep(params.z, params.w, dist)
      const farSpan = max(params.w.mul(RIDE_FAR_SPAN_MULT), float(RIDE_FAR_SPAN_MIN))
      const farRamp = smoothstep(params.w, params.w.add(farSpan), dist)
      const rideEnv = select(params.w.greaterThan(0), nearFade.mul(mix(float(1), farRatio, farRamp)), float(1))
      const atten = spot.mul(cutoff).mul(min(invDist, float(POOL_INV_DIST_MAX))).mul(rideEnv)
      out.assign(vec4(l, params.x.mul(atten)))
    })
  })
  return out
}, {
  worldPos: 'vec3',
  lamp: 'vec4',
  axis: 'vec4',
  params: 'vec4',
  farRatio: 'float',
  bar: 'vec3',
  return: 'vec4',
})

/** Convert scalar pool irradiance into incident direct light RGB (with optional dark-ground lift). */
export function poolLightColorNode(irradiance: N, albedoRgb: N = diffuseColor.rgb, asPainted = false): N {
  const beam = vec3(POOL_BEAM_COLOUR.r, POOL_BEAM_COLOUR.g, POOL_BEAM_COLOUR.b).mul(irradiance)
  if (asPainted) return beam
  const albedo = dot(albedoRgb, vec3(0.2126, 0.7152, 0.0722)).max(1e-4)
  const darkGain = uLeastReflectance.div(albedo).clamp(1, LAMP_DARK_GAIN_MAX)
  return beam.mul(darkGain)
}

export interface PoolHeadlightOptions {
  /** Unbent world position to sample (defaults to `positionWorld`). */
  worldPos?: N
  /** Surface linear albedo for dark-ground gain (defaults to `diffuseColor.rgb`). */
  albedo?: N
  /** Set true on animals and non-ground surfaces (`lampsAsPainted`, #1065 / #1233) to skip dark-ground lift. */
  asPainted?: boolean
}

/**
 * Evaluate the active fallback headlight pool at `worldPos` and run `apply(lightDirView, lightColor)`
 * only when the pool is active and illuminates this fragment.
 *
 * Shared entry point for grass/flowers (`vegBlend.ts`, #1179) and animals (`coatLight.ts`, #1233).
 */
export function withPoolHeadlight(
  apply: (lightDirView: N, lightColor: N) => void,
  options?: PoolHeadlightOptions,
): void {
  const worldPos = options?.worldPos ?? positionWorld
  const albedo = options?.albedo ?? diffuseColor.rgb
  const asPainted = options?.asPainted ?? false
  If(poolLightActiveNode, () => {
    const hit = evalPoolLightFn(worldPos, uPoolLamp, uPoolAxis, uPoolParams, uPoolFarRatio, uPoolBar).toVar()
    If(hit.w.greaterThan(1e-5), () => {
      const lightDir = cameraViewMatrix.mul(vec4(hit.xyz, 0)).xyz.normalize().toVar()
      const lightCol = poolLightColorNode(hit.w, albedo, asPainted).toVar()
      apply(lightDir, lightCol)
    })
  })
}

/**
 * Add Lambertian diffuse light from the active local fallback headlight pool (#1433) into
 * `reflectedLight.directDiffuse`. Uses the shared renderGroup uniforms (zero extra texture
 * samplers; skipped in one uniform branch by day, when lamps are off, or when real-time
 * SpotLights are active).
 */
export function addPoolHeadlightDiffuse(
  builder: T.NodeBuilder,
  options?: PoolHeadlightOptions,
): void {
  const { reflectedLight } = (builder as unknown as { context: { reflectedLight: { directDiffuse: N } } }).context
  const mat = (builder as unknown as { material?: { lampsAsPainted?: boolean } }).material
  const asPainted = options?.asPainted ?? Boolean(mat?.lampsAsPainted)
  withPoolHeadlight((lightDir, lightCol) => {
    const nl = dot(normalView, lightDir).clamp()
    reflectedLight.directDiffuse.addAssign(lightCol.mul(diffuseColor.rgb).mul(nl.mul(1 / Math.PI)))
  }, { ...options, asPainted })
}

// ---------------------------------------------------------------------------------------
// Pure JS twin of the shader math, for invariant tests and parity checks
// ---------------------------------------------------------------------------------------

export const smooth01 = (x: number): number => {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

/** Pure JS twin of `evalPoolLightFn`: incident light at unbent world point (px, py, pz). */
export function evalPoolLightAt(
  px: number,
  py: number,
  pz: number,
  state: Readonly<PoolLightState> = activeState,
): PoolLightSample {
  if (!(state.intensity > 1e-5)) {
    return { irradiance: 0, lightR: 0, lightG: 0, lightB: 0, dirX: 0, dirY: 1, dirZ: 0 }
  }
  let dx = state.lampX - px, dy = state.lampY - py, dz = state.lampZ - pz
  const bar = state.bar
  if (bar && bar.lengthSq() > 0) {
    const t = T.MathUtils.clamp((dx * bar.x + dy * bar.y + dz * bar.z) / bar.lengthSq(), -1, 1)
    dx -= t * bar.x; dy -= t * bar.y; dz -= t * bar.z
  }
  const distSq = dx * dx + dy * dy + dz * dz
  const dRatio2 = distSq * state.invReachSq
  if (!(dRatio2 < 1)) {
    return { irradiance: 0, lightR: 0, lightG: 0, lightB: 0, dirX: 0, dirY: 1, dirZ: 0 }
  }
  const invDist = 1 / Math.sqrt(Math.max(distSq, 1e-10))
  const lx = dx * invDist
  const ly = dy * invDist
  const lz = dz * invDist
  const cosAng = -(lx * state.axisX + ly * state.axisY + lz * state.axisZ)
  if (!(cosAng > state.cosSpread)) {
    return { irradiance: 0, lightR: 0, lightG: 0, lightB: 0, dirX: lx, dirY: ly, dirZ: lz }
  }
  const spot = smooth01((cosAng - state.cosSpread) * state.invConeSpan)
  const cutBase = 1 - dRatio2 * dRatio2
  const cutoff = cutBase * cutBase
  const dist = distSq * invDist
  const rideEnv = rideDistanceEnvelope(dist, state.near0, state.near1, state.farRatio)
  const atten = spot * cutoff * Math.min(invDist, POOL_INV_DIST_MAX) * rideEnv
  const irradiance = state.intensity * atten
  return {
    irradiance,
    lightR: POOL_BEAM_COLOUR.r * irradiance,
    lightG: POOL_BEAM_COLOUR.g * irradiance,
    lightB: POOL_BEAM_COLOUR.b * irradiance,
    dirX: lx,
    dirY: ly,
    dirZ: lz,
  }
}

/** Pure JS twin of `poolLightColorNode`: incident light RGB including dark-ground lift when `asPainted` is false. */
export function evalPoolLightColor(
  irradiance: number,
  albedoR: number,
  albedoG: number,
  albedoB: number,
  asPainted = false,
  darkGround: number = headlightDarkGround.value,
): [number, number, number] {
  if (!(irradiance > 0)) return [0, 0, 0]
  const lum = 0.2126 * albedoR + 0.7152 * albedoG + 0.0722 * albedoB
  const gain = asPainted ? 1 : lampGroundGain(lum, darkGround)
  const scale = irradiance * gain
  return [POOL_BEAM_COLOUR.r * scale, POOL_BEAM_COLOUR.g * scale, POOL_BEAM_COLOUR.b * scale]
}

/** Pure JS twin of `addPoolHeadlightDiffuse`: Lambertian diffuse radiance added to a plant surface. */
export function evalPoolDiffuseRadiance(
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  albedoR: number,
  albedoG: number,
  albedoB: number,
  state: Readonly<PoolLightState> = activeState,
  asPainted = false,
  darkGround: number = headlightDarkGround.value,
): [number, number, number] {
  const sample = evalPoolLightAt(px, py, pz, state)
  if (!(sample.irradiance > 0)) return [0, 0, 0]
  const nLen = Math.hypot(nx, ny, nz) || 1
  const nl = Math.max(0, (sample.dirX * nx + sample.dirY * ny + sample.dirZ * nz) / nLen)
  if (!(nl > 0)) return [0, 0, 0]
  const [lr, lg, lb] = evalPoolLightColor(sample.irradiance, albedoR, albedoG, albedoB, asPainted, darkGround)
  const k = nl / Math.PI
  return [albedoR * lr * k, albedoG * lg * k, albedoB * lb * k]
}

/** Pure JS twin of `GroundPools` ground patch radiance at a world point with normal (nx, ny, nz). */
export function evalPoolGroundRadiance(
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  groundR: number,
  groundG: number,
  groundB: number,
  state: Readonly<PoolLightState> = activeState,
  darkGround: number = headlightDarkGround.value,
): [number, number, number] {
  const sample = evalPoolLightAt(px, py, pz, state)
  if (!(sample.irradiance > 0)) return [0, 0, 0]
  const nLen = Math.hypot(nx, ny, nz) || 1
  const facing = (sample.dirX * nx + sample.dirY * ny + sample.dirZ * nz) / nLen
  if (!(facing > 0)) return [0, 0, 0]
  const dist = Math.hypot(state.lampX - px, state.lampY - py, state.lampZ - pz)
  const effFacing = state.graze > 0 ? rideGrazingIncidence(facing, dist, state.near1, state.graze) : facing
  const strength = state.intensity / POOL_LIGHT_INTENSITY
  const rawShape = (sample.irradiance / state.intensity) * effFacing / POOL_REFERENCE
  const shape = Math.min(POOL_MAX_SHAPE, Math.max(0, rawShape))
  const lum = 0.2126 * groundR + 0.7152 * groundG + 0.0722 * groundB
  const gain = lampGroundGain(lum, darkGround)
  const st = strength * POOL_PEAK
  const core = shape * shape * POOL_CORE
  return [
    (POOL_BEAM_COLOUR.r * groundR * gain * shape + POOL_BEAM_COLOUR.r * core) * st,
    (POOL_BEAM_COLOUR.g * groundG * gain * shape + POOL_BEAM_COLOUR.g * core) * st,
    (POOL_BEAM_COLOUR.b * groundB * gain * shape + POOL_BEAM_COLOUR.b * core) * st,
  ]
}
