/**
 * One fog for land, sea and sky: phase 1 of the unified fog (issue 389).
 *
 * The scene fog (fog.ts heightFog) has two layers. The haze, which the sky draws too, by its own
 * column sums (haze.ts skyHazeDepth); and the fog banks (fogMap.ts), which the sky did not draw
 * at all. Standing in a bank, the land a hundred metres off was grey with mist and the sky
 * beside it was clear to the horizon: a line round every hill.
 *
 * Here the sky's pixels take the banks, in a pass over the depth buffer in the post chain:
 *
 *  - The mist a sight line crosses is worked out by the one builder the land uses
 *    (FogLayers.openBank, fog.ts): the same height profile, the same lit colour, and the
 *    density the camera stands in, which is what the land's own sums start from. The map is
 *    not read along the sky's line: that drew the map's cells across the sky.
 *  - A sky pixel is one at the far plane with no sea in the way (water/seaShield.ts). The open
 *    ocean past the seabed's horizon is at the far plane too and is fogged by its own material.
 *  - The sight line is `OPEN_BANK_REACH` long: the mist within that distance of the camera,
 *    which is the mist the land beside the sky is seen through. A line that climbs leaves the
 *    bank where the bank's height profile says, so the sky overhead is as clear as the bank is
 *    shallow, and a camera above the banks sees none on the sky.
 *  - A line below the level of the eye (the horizon dips on a small round planet) is taken as
 *    level: it runs along the planet's curve at about the camera's own height.
 *
 * What is not here yet, and why (the owner chose a single pass over every pixel; this is the
 * first step of it): land, sea, vehicles and everything transparent keep the fog their own
 * materials draw, which is the same function. A pass knows only the depth behind a transparent
 * thing, so moving them needs the froxel volume of phase 2 (issue 403).
 *
 * Costs nothing with no banks out: one uniform test per sky pixel.
 */
import { Fn, If, exp, float, max, renderGroup, sqrt, uniform, vec2 } from 'three/tsl'
import { weatherUnifiedFog } from '../../../shared/previewParams'
import type { FogLayers } from './fog'
import { FOG_BANK_TAU_MAX } from './fogMap'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Metres of an open sight line the banks are summed over. */
export const OPEN_BANK_REACH = 1200

/** Where an open sight line of unit direction (dx, dy, dz) from the camera ends: flat place, height, length. */
export function openBankRay(camX: number, camY: number, camZ: number, dx: number, dy: number, dz: number, out = { x: 0, y: 0, z: 0, length: OPEN_BANK_REACH }) {
  out.x = camX + dx * OPEN_BANK_REACH
  out.z = camZ + dz * OPEN_BANK_REACH
  // Below the level of the eye the line follows the planet's curve: level.
  out.y = camY + Math.max(dy, 0) * OPEN_BANK_REACH
  out.length = OPEN_BANK_REACH
  return out
}

/**
 * fog.ts's bank profile on the CPU: the mean, along a sight line whose height runs from `a` to
 * `b`, of a bank that is whole below `top` and thins as exp(-(y - top) / soft) above it.
 */
export function bankProfile(a: number, b: number, top: number, soft: number): number {
  const lo = Math.min(a, b), hi = Math.max(a, b)
  if (!(hi > top)) return 1
  const span = Math.max(hi - lo, 1e-3)
  const below = Math.min(1, Math.max(0, (top - lo) / span))
  const aLo = Math.max(lo - top, 0) / soft, aHi = Math.max(hi - top, 0) / soft
  const d = aHi - aLo
  const mean = Math.abs(d) < 1e-3 ? Math.exp(-aLo) * (1 - d * 0.5) : (Math.exp(-aLo) - Math.exp(-aHi)) / d
  return below + (1 - below) * mean
}

/** One place on the fog map: its coastal and valley density (already weighted) and its valley fog top over the sea. */
export interface BankPlace { coast: number; valley: number; top: number }

/**
 * Altitude-bounded active span for a rising surface ray through fog banks (#683).
 * Matches `fog.ts` `bankDepthFor` so distant dry summits sample the foreground fog bank rather
 * than empty inland air far above the bank ceiling.
 */
export function activeBankSpan(
  camY: number, y: number, length: number, sea: number, bankHeight: number, valleySoft: number,
  valleyTopRef: number, hasCoast: boolean, hasValley: boolean,
): { tActive: number; activeLength: number; endY: number } {
  const dy = y - camY
  if (!(dy > 1e-4) || !(length > 0)) return { tActive: 1, activeLength: Math.max(0, length), endY: y }
  const coastCeil = hasCoast ? sea + 3 * bankHeight : -1e9
  const valleyCeil = hasValley ? sea + valleyTopRef + 3 * valleySoft : -1e9
  const rawCeil = Math.max(coastCeil, valleyCeil)
  const ceilSoft = Math.max(hasCoast ? bankHeight : 0, hasValley ? valleySoft : 0, 1)
  const activeCeil = Math.max(rawCeil, camY + ceilSoft)
  const tActive = Math.max(0, Math.min(1, (activeCeil - camY) / dy))
  return { tActive, activeLength: length * tActive, endY: camY + dy * tActive }
}

/**
 * fog.ts's bank optical depth on the CPU, for the tests: a sight line `length` metres long from
 * height `camY` to `endY` over a sea at `sea`, evaluated with piecewise height-weighted quadrature
 * across the camera, midpoint, and end taps (exact for uniform maps, monotonic on rising rays, #683).
 * `summitSpan` is the land's rule (a surface above the banks is faded out of them over that
 * many metres past the top); leave it out for an open sight line.
 */
export function bankDepthCpu(
  camY: number, endY: number, length: number, sea: number, bankHeight: number, valleySoft: number,
  at: { cam: BankPlace; mid: BankPlace; end: BankPlace }, summitSpan?: number, surfaceY = endY,
): number {
  const yMid = 0.5 * (camY + endY)
  const c1 = (at.cam.coast + at.mid.coast) * bankProfile(camY, yMid, sea, bankHeight)
  const c2 = (at.mid.coast + at.end.coast) * bankProfile(yMid, endY, sea, bankHeight)
  const coast = (c1 + c2) * 0.25
  const v1 = at.cam.valley * bankProfile(camY, yMid, sea + at.cam.top, valleySoft)
    + at.mid.valley * bankProfile(camY, yMid, sea + at.mid.top, valleySoft)
  const v2 = at.mid.valley * bankProfile(yMid, endY, sea + at.mid.top, valleySoft)
    + at.end.valley * bankProfile(yMid, endY, sea + at.end.top, valleySoft)
  const valley = (v1 + v2) * 0.25
  const total = coast + valley
  if (!(total > 0) || !Number.isFinite(total)) return 0
  let tau = Math.min(length * total, FOG_BANK_TAU_MAX)
  if (summitSpan !== undefined) {
    const bankTop = sea + Math.max(bankHeight, at.end.top, at.cam.top)
    const st = Math.min(1, Math.max(0, (surfaceY - bankTop) / summitSpan))
    tau *= 1 - st * st * (3 - 2 * st)
  }
  return tau
}

/** 1 while the pass draws the sky's banks (weather.unifiedFog), read once a render. */
export const unifiedFogOn: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (weatherUnifiedFog.value > 0 ? 1 : 0))

/**
 * The share of a sky pixel the fog banks replace, 0 to 1 - exp(-FOG_BANK_TAU_MAX), for a
 * camera at `camPos` looking along the unit world direction `dir`. Null with no banks.
 */
export function skyBankFactor(layers: FogLayers | null | undefined, camPos: N, dir: N): N | null {
  const bank = layers?.openBank
  if (!bank) return null
  return Fn(() => {
    const out = float(0).toVar()
    const weights = bank.input.weights
    If(unifiedFogOn.greaterThan(0.5).and(bank.input.detail.greaterThan(0.5)).and(weights.x.add(weights.y).greaterThan(0)), () => {
      const end = vec2(camPos.x, camPos.z).add(vec2(dir.x, dir.z).mul(OPEN_BANK_REACH))
      // Smooth C-infinity elevation knee instead of a sharp max(dir.y, 0) corner at eye level (#496),
      // preventing a curved horizontal Mach-band fog cutoff across misty open sky.
      const smoothUp = dir.y.add(sqrt(dir.y.mul(dir.y).add(0.12 * 0.12))).mul(0.5)
      const tau = bank.depth({ cam: camPos, pXZ: end, y: camPos.y.add(smoothUp.mul(OPEN_BANK_REACH)), L: float(OPEN_BANK_REACH) }).toVar()
      out.assign(float(1).sub(exp(tau.negate())))
    })
    return out
  })()
}

/**
 * Metres the camera is taken to stand higher when the pass asks where the sea's edge is: enough
 * to lower that edge by about three pixels of a 60 degree view at any height (the edge's dip
 * goes as the square root of the height, so the lift grows with it).
 */
export const skyBankSeaLift = (camY: N): N => max(camY, 0).mul(0.015).add(0.35)
