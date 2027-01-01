/**
 * A base after dusk reads as inhabited (#542): landing lights chase inward along the lit inlays
 * of its avenues and decks, a beacon turns on its tallest point, and its glass warms.
 *
 * All of it is emissive work in the shared solid and glass materials (biosphereFx.ts). It adds no
 * light source, mesh, pass, texture or material, and it is compiled with those materials at entry.
 * By day, or with `bases.nightLights` at 0, a fragment pays one comparison.
 *
 * The beacon needs to know where each base's tallest point is: one per-object uniform read from
 * the base root's `userData` (`BEACON_KEY`), as the build-in sweep reads its own (baseArrival.ts).
 */
import * as THREE from 'three/webgpu'
import { Fn, If, cos, float, mix, normalLocal, positionLocal, sin, smoothstep, uniform, vec2, vec3 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { holidayLampEval, type SpaceBaseHolidayUniforms } from './baseHolidayLamps'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Strength of a base's night lighting. The quality table turns it off at the lowest level. */
export const basesNightLights = defineParam({
  id: 'bases.nightLights', label: 'Base night lights', group: 'World', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})

/** Where on a base root's `userData` its beacon is kept: x, y, z of the lamp and its reach (m), base frame. */
export const BEACON_KEY = 'baseBeacon'
/** A base whose tallest point is lower than this above its origin carries no beacon, m. */
export const BEACON_MIN_HEIGHT = 10

const NO_BEACON = new THREE.Vector4(0, -1e6, 0, 0)

/** Metres between one landing light pulse and the next, and how many pass a point each second. */
const CHASE_SPACING = 26
const CHASE_RATE = 0.55
/** Radians a second: one turn of the beacon in about nine seconds. */
const BEACON_RATE = 0.7

/**
 * How far into night a base's lights are, 0 by day to 1 from sunset on. `daylight` is the
 * terrain's own measure: 0 with the sun on the horizon, 1 from about 11 degrees up.
 */
export function nightLevel(daylight: number): number {
  const d = Math.max(0, Math.min(1, Number.isFinite(daylight) ? daylight : 1))
  return (1 - d) ** 1.5
}

/**
 * Light to add to the solid material's emissive. `tone` is the vertex colour and `emissive`
 * the role's own glow strength (its surface's third number): the landing lights are the glow inlays that
 * face up, so no vertex data is added for them.
 */
export function nightSolidGlow(
  clock: N,
  night: N,
  tone: N,
  emissive: N,
  holiday?: SpaceBaseHolidayUniforms,
): N {
  const beacon = uniform(new THREE.Vector4().copy(NO_BEACON))
    .onObjectUpdate(({ object }) => (object?.parent?.userData?.[BEACON_KEY] as THREE.Vector4 | undefined) ?? NO_BEACON)
  return Fn(() => {
    const out = vec3(0).toVar()
    If(night.greaterThan(0.01), () => {
      const p = positionLocal
      // Landing lights. A base's avenues and aprons lead to its middle, so a pulse whose phase
      // falls with distance from the middle runs inward: a bright head, a tail behind it.
      const inlay = smoothstep(0.5, 0.9, emissive).mul(smoothstep(0.85, 0.97, normalLocal.y))
      const phase = p.xz.length().div(CHASE_SPACING).add(clock.mul(CHASE_RATE)).fract()
      const pulse = smoothstep(0, 0.1, phase).mul(float(1).sub(smoothstep(0.1, 0.45, phase)))
      const chaseTone = tone.toVar()
      const lampTone = holiday?.beacon ?? vec3(1, 0.93, 0.78)
      if (holiday) {
        If(holiday.strength.greaterThan(0.01), () => {
          const hl = holidayLampEval(clock, holiday)
          chaseTone.assign(mix(chaseTone, mix(hl.xyz, holiday.glow, 0.35), holiday.strength))
        })
      }
      const chase = chaseTone.mul(inlay.mul(pulse).mul(3))

      // The beacon: a lamp at the tallest point, and the patch its turning beam lays on
      // whatever of the base lies below it.
      const to = p.sub(beacon.xyz)
      const lamp = float(1).sub(smoothstep(0.6, 2.2, to.length())).mul(sin(clock.mul(2.2)).mul(0.35).add(0.65))
      const span = to.xz.length()
      const turn = clock.mul(BEACON_RATE)
      const facing = to.xz.div(span.max(0.001)).dot(vec2(cos(turn), sin(turn))).max(0)
      const reach = beacon.w.max(1)
      // A wide soft lobe that fades from the foot of the spire outward: at a power of 40 and
      // 0.55 it was a hard white wedge, the brightest thing in the frame.
      const patch = facing.pow(10)
        .mul(float(1).sub(smoothstep(reach.mul(0.08), reach.mul(0.85), span)))
        .mul(smoothstep(0, 4, to.y.negate()))
        .mul(beacon.w.greaterThan(0.5).select(1, 0))
      // Light on paint, so it follows the paint: a floor under `tone` turned Kalraith's black
      // blades to beige plaster each time the beam passed.
      const swept = lampTone.mul(tone).mul(patch.mul(0.3))

      out.assign(chase.add(lampTone.mul(lamp.mul(3))).add(swept).mul(night))
    })
    return out
  })()
}

/**
 * How warmly a base's glass is lit from inside, 0 by day: a slow variation across the base so
 * a row of panes is not one flat tone. `pool` is 1 on a pool's water, which stays dark.
 */
export function nightGlassWarmth(night: N, pool: N): N {
  const p = positionLocal
  const vary = sin(p.x.mul(0.21).add(p.z.mul(0.17)).add(p.y.mul(0.33))).mul(0.25).add(0.75)
  return night.mul(vary).mul(float(1).sub(pool))
}

/** The colour of a lit window. */
export const WINDOW_WARMTH = vec3(1, 0.72, 0.42)
