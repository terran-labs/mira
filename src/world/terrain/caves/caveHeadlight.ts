/**
 * Analytical headlight beam cone for cave rock on tiers without real-time SpotLights (#1254).
 *
 * Phones at High and below and desktops at Medium and below disable real-time SpotLights
 * (`light.headlights = false`) and illuminate the ground with `GroundPools` (pools.ts). A flat
 * ground sheet cannot light curved tunnel walls, ribs, or vaulted ceilings, leaving them black
 * behind a ragged floor cutoff.
 *
 * This module publishes the local player's single active headlight beam through three shared
 * `renderGroup` vec4 uniforms read by `cave-rock` (`rockMaterial.ts`). Zero extra draw calls,
 * zero extra dynamic lights, zero extra texture samplers, and zero per-frame allocations.
 *
 * When real-time SpotLights are enabled, in daylight, or when headlights are off, `params.x`
 * (strength) is 0 and `cave-rock` skips the entire cone evaluation on a single uniform branch.
 */
import * as THREE from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import { headlightDarkGround, LAMP_DARK_GAIN_MAX, lampGroundGain } from '../../../vehicles/effects/lampDarkGround'
import { HEADLIGHT_GRAZING_RELIEF_END, grazingHeadlightNormalFactor } from '../../../vehicles/effects/headlightSpot'
import { MAX_SPREAD } from '../../../vehicles/effects/lamps'
import { RIDE_LAMP_OFF, rideNearFade } from '../../../vehicles/effects/rideLamp'

/** Same peak, reference, core, and warm-white tint as `GroundPools` (pools.ts) so the tunnel floor meets outside ground seamlessly. */
export const CAVE_HEADLIGHT_PEAK = 5
export const CAVE_HEADLIGHT_REFERENCE = 0.067
export const CAVE_HEADLIGHT_CORE = 0.6
export const CAVE_HEADLIGHT_BEAM_R = 1
export const CAVE_HEADLIGHT_BEAM_G = 0.9965517
export const CAVE_HEADLIGHT_BEAM_B = 0.875
/** Reference distance (m) converting lateral dual-lamp half-spacing into an equivalent outer half-angle widening. */
export const CAVE_HEADLIGHT_DUAL_REF_M = 12

const posValue = new THREE.Vector4(0, 0, 0, 1)
const axisValue = new THREE.Vector4(0, 0, -1, 1)
const paramsValue = new THREE.Vector4(0, 1, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1)

/** (lampX, lampY, lampZ, cosSpread) in unbent world space. */
export const caveHeadlightPos = uniform(posValue).setGroup(renderGroup).onRenderUpdate(() => posValue)
/** (axisX, axisY, axisZ, invReachSq) in unbent world space. */
export const caveHeadlightAxis = uniform(axisValue).setGroup(renderGroup).onRenderUpdate(() => axisValue)
/** (strength * CAVE_HEADLIGHT_PEAK, invOneMinusCosSpread, rideNear0, rideNear1). Zero x skips all cone work. */
export const caveHeadlightParams = uniform(paramsValue).setGroup(renderGroup).onRenderUpdate(() => paramsValue)
/** Dark-ground reflectance floor (`light.headlightDarkGround`) shared by the cave-rock analytical beam. */
export const caveHeadlightDarkFloor = uniform(headlightDarkGround.value)
  .setGroup(renderGroup)
  .onRenderUpdate(() => Math.max(0, headlightDarkGround.value))

/** Disable the analytical cave-rock headlight beam (daytime, zorbed, disposed, or real SpotLights active). */
export function clearCaveHeadlight(): void {
  paramsValue.set(0, 1, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1)
}

/**
 * Effective half-angle for the single combined analytical beam: widens slightly for dual-lamp
 * vehicles so curved side walls and ribs match the lateral coverage of two real SpotLights.
 */
export function caveHeadlightEffectiveSpread(spread: number, lampHalfWidth: number): number {
  const safeSpread = Number.isFinite(spread) ? Math.max(0.05, spread) : Math.PI / 6
  const widen = Number.isFinite(lampHalfWidth) && lampHalfWidth > 0 ? Math.atan(lampHalfWidth / CAVE_HEADLIGHT_DUAL_REF_M) : 0
  return Math.min(MAX_SPREAD, safeSpread + widen)
}

/**
 * Publish the local vehicle's active headlight beam for `cave-rock` without allocating.
 * Pass `strength <= 0` to disable cleanly.
 */
export function setCaveHeadlight(
  lx: number,
  ly: number,
  lz: number,
  ax: number,
  ay: number,
  az: number,
  spread: number,
  reach: number,
  strength: number,
  lampHalfWidth = 0,
  near0 = RIDE_LAMP_OFF.near0,
  near1 = RIDE_LAMP_OFF.near1,
): void {
  if (
    !(strength > 0.0001) ||
    !(reach > 0.1) ||
    !Number.isFinite(lx + ly + lz + ax + ay + az + spread + reach + strength)
  ) {
    clearCaveHeadlight()
    return
  }
  const effSpread = caveHeadlightEffectiveSpread(spread, lampHalfWidth)
  const cosSpread = Math.cos(effSpread)
  const invOneMinusCos = 1 / Math.max(1 - cosSpread, 1e-4)
  const invReachSq = 1 / (reach * reach)
  posValue.set(lx, ly, lz, cosSpread)
  axisValue.set(ax, ay, az, invReachSq)
  paramsValue.set(
    strength * CAVE_HEADLIGHT_PEAK,
    invOneMinusCos,
    Number.isFinite(near0) ? near0 : RIDE_LAMP_OFF.near0,
    Number.isFinite(near1) ? near1 : RIDE_LAMP_OFF.near1,
  )
}

/** Read-only snapshot of the live cave headlight uniforms for tests. */
export function caveHeadlightSnapshot(): {
  readonly pos: THREE.Vector4
  readonly axis: THREE.Vector4
  readonly params: THREE.Vector4
} {
  return { pos: posValue, axis: axisValue, params: paramsValue }
}

export interface CaveHeadlightEvalInput {
  readonly px: number
  readonly py: number
  readonly pz: number
  readonly geomNx: number
  readonly geomNy: number
  readonly geomNz: number
  readonly bumpNx: number
  readonly bumpNy: number
  readonly bumpNz: number
  readonly albedoR: number
  readonly albedoG: number
  readonly albedoB: number
  readonly darkFloor?: number
}

/**
 * Pure JS twin of the analytical cave-rock headlight TSL evaluation in `rockMaterial.ts` (#1254).
 * Returns linear HDR RGB contribution `[r, g, b]` matching the shader branch-for-branch.
 */
export function evalCaveHeadlightCpu(
  input: CaveHeadlightEvalInput,
  pos: THREE.Vector4 = posValue,
  axis: THREE.Vector4 = axisValue,
  params: THREE.Vector4 = paramsValue,
): [number, number, number] {
  const st = params.x
  if (!(st > 1e-5)) return [0, 0, 0]
  const tx = pos.x - input.px
  const ty = pos.y - input.py
  const tz = pos.z - input.pz
  const d2 = tx * tx + ty * ty + tz * tz
  const dRatio2 = d2 * axis.w
  if (!(dRatio2 < 1)) return [0, 0, 0]
  const invD = 1 / Math.sqrt(Math.max(d2, 1e-6))
  const lx = tx * invD
  const ly = ty * invD
  const lz = tz * invD
  const cosAng = -(lx * axis.x + ly * axis.y + lz * axis.z)
  if (!(cosAng > pos.w)) return [0, 0, 0]
  const gNL = input.geomNx * lx + input.geomNy * ly + input.geomNz * lz
  if (!(gNL > 0)) return [0, 0, 0]
  const bNL = input.bumpNx * lx + input.bumpNy * ly + input.bumpNz * lz
  const effNL = grazingHeadlightNormalFactor(gNL, bNL)
  if (!(effNL > 0)) return [0, 0, 0]
  const spotT = Math.min(1, Math.max(0, (cosAng - pos.w) * params.y))
  const spot = spotT * spotT * (3 - 2 * spotT)
  const cutBase = 1 - dRatio2 * dRatio2
  const distAtten = cutBase * cutBase * Math.min(invD, 2)
  const dist = d2 * invD
  const near = rideNearFade(dist, params.z, params.w)
  const shape = Math.min(1.5, Math.max(0, (spot * effNL * distAtten) / CAVE_HEADLIGHT_REFERENCE))
  const albedoLum = 0.2126 * input.albedoR + 0.7152 * input.albedoG + 0.0722 * input.albedoB
  const darkGain = lampGroundGain(albedoLum, input.darkFloor ?? headlightDarkGround.value)
  const core = shape * shape * CAVE_HEADLIGHT_CORE
  const gain = st * near
  return [
    (CAVE_HEADLIGHT_BEAM_R * input.albedoR * darkGain * shape + CAVE_HEADLIGHT_BEAM_R * core) * gain,
    (CAVE_HEADLIGHT_BEAM_G * input.albedoG * darkGain * shape + CAVE_HEADLIGHT_BEAM_G * core) * gain,
    (CAVE_HEADLIGHT_BEAM_B * input.albedoB * darkGain * shape + CAVE_HEADLIGHT_BEAM_B * core) * gain,
  ]
}

export { HEADLIGHT_GRAZING_RELIEF_END, LAMP_DARK_GAIN_MAX }
