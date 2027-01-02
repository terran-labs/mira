/**
 * Analytical headlight beam cone for cave rock on tiers without real-time SpotLights (#1254).
 *
 * Phones at High and below and desktops at Medium and below disable real-time SpotLights
 * (`light.headlights = false`) and illuminate the ground with `GroundPools` (pools.ts). A flat
 * ground sheet cannot light curved tunnel walls, ribs, or vaulted ceilings, leaving them black
 * behind a ragged floor cutoff.
 *
 * This module publishes the local player's single active headlight beam through three shared
 * `renderGroup` vec4 uniforms read by `cave-rock` (`rockMaterial.ts`) and by what grows on it, the slabs, geodes and
 * crystal clusters (`caveFinds.ts`, #1513). Zero extra draw calls,
 * zero extra dynamic lights, zero extra texture samplers, and zero per-frame allocations.
 *
 * When real-time SpotLights are enabled, in daylight, or when headlights are off, `params.x`
 * (strength) is 0 and `cave-rock` skips the entire cone evaluation on a single uniform branch.
 */
import * as THREE from 'three/webgpu'
import { clamp, diffuseColor, dot, float, If, inverseSqrt, max, min, mix, normalWorld, renderGroup, smoothstep, uniform, vec3 } from 'three/tsl'
import { headlightDarkGround, LAMP_DARK_GAIN_MAX, lampGroundGain } from '../../../vehicles/effects/lampDarkGround'
import { HEADLIGHT_GRAZING_RELIEF_END, grazingHeadlightNormalFactor } from '../../../vehicles/effects/headlightSpot'
import { fromLightBar } from '../../../vehicles/effects/lightBar'
import { POOL_BEAM_COLOUR, POOL_PEAK, POOL_REFERENCE, uPoolBar } from '../../../vehicles/effects/poolLight'
import { MAX_SPREAD } from '../../../vehicles/effects/lamps'
import { RIDE_LAMP_OFF, rideNearFade } from '../../../vehicles/effects/rideLamp'
import type { GroundNode as N } from '../material'

/**
 * The ground patch's own numbers (poolLight.ts), so a tunnel's floor meets the ground outside without a step. They were
 * copies once: the patch lost its white centre in #1179 and the rock kept it, whitening the rock's own colour (#1028).
 */
export const CAVE_HEADLIGHT_PEAK = POOL_PEAK
export const CAVE_HEADLIGHT_REFERENCE = POOL_REFERENCE
/**
 * Where the light on rock levels off. The patch's hard limit of 2.5 is reached 6 m before a wall, and all of the wall
 * inside it was one flat disc with a sharp edge; without any limit one beam for both lamps burns a wall out at 3 m,
 * where the real lamps each light their own half (#1028). This one keeps growing towards the lamp, ever more slowly.
 */
export const CAVE_HEADLIGHT_SOFT_SHAPE = 5
export const CAVE_HEADLIGHT_BEAM_R = POOL_BEAM_COLOUR.r
export const CAVE_HEADLIGHT_BEAM_G = POOL_BEAM_COLOUR.g
export const CAVE_HEADLIGHT_BEAM_B = POOL_BEAM_COLOUR.b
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

/**
 * Adds that beam to `out`, for a surface at `p` in its own colour. Call it inside an `Fn`, after the colour is set. Without a
 * beam it is one branch on a uniform. `smooth`: the rock's normal without its relief, which stands in for the bumped one where
 * the light only grazes, as the real lamps do it on rock (#1278). `where` leaves a part of the surface out of it.
 */
export function addCaveHeadlight(out: N, p: N, smooth: N | null = null, where: N | null = null): void {
  const on = caveHeadlightParams.x.greaterThan(1e-5)
  If(where ? where.and(on) : on, () => {
    const toLamp = fromLightBar(caveHeadlightPos.xyz.sub(p), uPoolBar).toVar()
    const d2 = dot(toLamp, toLamp).toVar()
    const dRatio2 = d2.mul(caveHeadlightAxis.w).toVar()
    If(dRatio2.lessThan(float(1)), () => {
      const invD = inverseSqrt(max(d2, float(1e-6))).toVar()
      const l = toLamp.mul(invD).toVar()
      const cosAng = dot(l.negate(), caveHeadlightAxis.xyz).toVar()
      If(cosAng.greaterThan(caveHeadlightPos.w), () => {
        const light = (facing: N) => If(facing.greaterThan(float(0)), () => {
          const spotT = clamp(cosAng.sub(caveHeadlightPos.w).mul(caveHeadlightParams.y), 0, 1).toVar()
          const spot = spotT.mul(spotT).mul(float(3).sub(spotT.mul(2)))
          const cutBase = float(1).sub(dRatio2.mul(dRatio2)).toVar()
          const distAtten = cutBase.mul(cutBase).mul(min(invD, float(2)))
          const dist = d2.mul(invD)
          const nearFade = smoothstep(caveHeadlightParams.z, caveHeadlightParams.w, dist)
          const strength = spot.mul(facing).mul(distAtten).mul(1 / CAVE_HEADLIGHT_REFERENCE).toVar()
          // Levels off softly, so that relief and the curve of a dripstone's tip still show close to the lamp.
          const shape = strength.mul(inverseSqrt(strength.mul(strength).mul(1 / (CAVE_HEADLIGHT_SOFT_SHAPE * CAVE_HEADLIGHT_SOFT_SHAPE)).add(1)))
          const albedo = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)).max(1e-4)
          const darkGain = caveHeadlightDarkFloor.div(albedo).clamp(1, LAMP_DARK_GAIN_MAX)
          const beam = vec3(CAVE_HEADLIGHT_BEAM_R, CAVE_HEADLIGHT_BEAM_G, CAVE_HEADLIGHT_BEAM_B)
          const lit = beam.mul(diffuseColor.rgb.mul(darkGain)).mul(shape)
          out.addAssign(lit.mul(caveHeadlightParams.x).mul(nearFade))
        })
        if (!smooth) return void light(max(dot(normalWorld, l), float(0)).toVar())
        const gNL = dot(smooth, l).toVar()
        If(gNL.greaterThan(float(0)), () => {
          const bNL = dot(normalWorld, l)
          const reliefShare = smoothstep(float(0), float(HEADLIGHT_GRAZING_RELIEF_END), gNL)
          light(max(mix(gNL, bNL, reliefShare), float(0)).toVar())
        })
      })
    })
  })
}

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
 * Pure JS twin of `addCaveHeadlight` on cave rock (#1254).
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
  const strength = (spot * effNL * distAtten) / CAVE_HEADLIGHT_REFERENCE
  const shape = strength / Math.hypot(1, strength / CAVE_HEADLIGHT_SOFT_SHAPE)
  const albedoLum = 0.2126 * input.albedoR + 0.7152 * input.albedoG + 0.0722 * input.albedoB
  const darkGain = lampGroundGain(albedoLum, input.darkFloor ?? headlightDarkGround.value)
  const gain = st * near * darkGain * shape
  return [
    CAVE_HEADLIGHT_BEAM_R * input.albedoR * gain,
    CAVE_HEADLIGHT_BEAM_G * input.albedoG * gain,
    CAVE_HEADLIGHT_BEAM_B * input.albedoB * gain,
  ]
}

export { HEADLIGHT_GRAZING_RELIEF_END, LAMP_DARK_GAIN_MAX }
