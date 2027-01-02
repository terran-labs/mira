/**
 * World arch (#993): the far light as it follows the hour.
 *
 * A far world's sky, light and haze are worked out whole for one sun at a time (farAir.ts
 * `farDaySteps`), a new one each time that sun has moved two degrees. Here such a day is laid out
 * as numbers, so that the next can slide in over it: every number goes its own straight way from
 * one to the other, and a driver sees the light move, where it used to change between two frames.
 *
 * Pure numbers. On the main thread only, as farAir.ts is.
 */
import { DataUtils } from 'three/webgpu'
import { emptyFarAir, type FarAirTable, type FarDay } from './farAir'
import { farHill } from './farShade'
import { FAR_SKY_AZ, FAR_SKY_EL } from './farWorld'

/** Seconds the light takes to slide from one day to the next, and land that has just been painted to clear out of the haze. */
export const FAR_FADE_SECONDS = 1.5, FAR_LAND_SECONDS = 0.5
/** A crossing needs its frames for itself: this many seconds before the car is at the opening, and until it is over, no new light is painted and no fade begins. */
export const FAR_QUIET_SECONDS = 2

/** What one day sets besides its tables, and how many numbers each takes. Those in `UNIT` are directions. */
const PARTS = {
  sun: 3, key: 3, bearing: 3, keyLight: 3, sunUp: 1, casts: 1, up: 1, sea: 1, dim: 2, least: 3, night: 4, glass: 2, toward: 3, away: 3, side: 3, fillSky: 3, fillGround: 3, round: 27, below: 3,
  exposure: 1, clouds: 1, cloudLight: 3, cloudSky: 3, stars: 4, starLook: 3, starDay: 3, lamps: 1, shadeDeep: 1, hill: 4,
} as const
const UNIT: readonly FarHourPart[] = ['sun', 'key', 'bearing']
export type FarHourPart = keyof typeof PARTS
const NAMES = Object.keys(PARTS) as FarHourPart[]

export type FarHourNumbers = Record<FarHourPart, number[]>
/** One day: its numbers, its sky by direction (RGB, and what comes through of a star's light), and its haze. */
export interface FarHour { at: FarHourNumbers; sky: Float32Array; air: FarAirTable }

export const emptyFarNumbers = (): FarHourNumbers => Object.fromEntries(NAMES.map(name => [name, new Array<number>(PARTS[name]).fill(0)])) as FarHourNumbers
export const emptyFarHour = (): FarHour => ({ at: emptyFarNumbers(), sky: new Float32Array(FAR_SKY_AZ * FAR_SKY_EL * 4), air: emptyFarAir() })

const smooth = (a: number, b: number, v: number): number => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t) }

/** Lay a day out, its tables copied: they are written over as soon as the next is worked out. */
export function readFarHour(day: FarDay, into: FarHour): void {
  const { sky, air, sea, round } = day, { light, fog, stars, sun } = sky, flat = Math.hypot(sun[0], sun[2]), was = into.at.bearing
  const at: FarHourNumbers = {
    sun: [...sun], key: [...light.key], keyLight: [...light.keyLight], sunUp: [light.sunUp], casts: [light.casts],
    // A sun straight overhead has no bearing of its own: any will do.
    bearing: flat > 1e-5 ? [sun[0] / flat, 0, sun[2] / flat] : was[0] || was[2] ? was : [1, 0, 0],
    // How far the sun is up, as the haze's glow counts it.
    up: [smooth(-0.05, 0.02, sun[1])], sea: [sea], dim: [...light.dim], least: [...light.least], night: [...light.night], glass: [...light.glass],
    toward: [...fog.toward], away: [...fog.away], side: [...fog.side], fillSky: [...light.fillSky], fillGround: [...light.fillGround],
    round: Array.from(round.at), below: [...round.below], exposure: [sky.exposure],
    clouds: [sky.clouds], cloudLight: [...light.cloud.light], cloudSky: [...light.cloud.sky],
    stars: [stars.gain, stars.radius, stars.twinkle, stars.clarity], starLook: [stars.size, stars.milkyWay, stars.boost], starDay: [...stars.byDay, sky.limb],
    // The game's own lamps (SpaceBaseSystem.ts `setDaylight`, meshBuilder.ts' glow): full daylight from a sun a fifth up.
    lamps: [1.05 * (1.45 - 0.83 * Math.min(1, Math.max(0, sun[1] * 5)))],
    shadeDeep: [light.shadeDeep], hill: farHill(light.key, light.casts, light.shadeDeep),
  }
  into.at = at
  for (let i = 0; i < FAR_SKY_AZ * FAR_SKY_EL; i++) {
    for (let c = 0; c < 3; c++) into.sky[i * 4 + c] = sky.dome[i * 3 + c]
    into.sky[i * 4 + 3] = stars.clear[Math.floor(i / FAR_SKY_AZ)]
  }
  into.air.through.set(air.through); into.air.shade.set(air.shade); into.air.glow.set(air.glow)
}

export function copyFarHour(from: FarHour, into: FarHour): void {
  into.at = Object.fromEntries(NAMES.map(name => [name, [...from.at[name]]])) as FarHourNumbers
  into.sky.set(from.sky)
  into.air.through.set(from.air.through); into.air.shade.set(from.air.shade); into.air.glow.set(from.air.glow)
}

/** The numbers `k` of the way from one day to the next: at 1 the next day's own, to the last digit. */
export function slideNumbers(from: FarHourNumbers, to: FarHourNumbers, k: number, into: FarHourNumbers): FarHourNumbers {
  for (const name of NAMES) {
    const a = from[name], b = to[name], out = into[name]
    for (let i = 0; i < out.length; i++) out[i] = k >= 1 ? b[i] : a[i] + (b[i] - a[i]) * k
  }
  if (k > 0 && k < 1) for (const name of UNIT) {
    const out = into[name], long = Math.hypot(...out)
    // Two that point opposite ways have no way between them: the nearer one's end.
    for (let i = 0; i < 3; i++) out[i] = long > 1e-3 ? out[i] / long : (k < 0.5 ? from : to)[name][i]
  }
  return into
}

/** The sky's table `k` of the way, into the half floats a texture holds. */
export function slideSky(from: Float32Array, to: Float32Array, k: number, into: Uint16Array): void {
  const half = DataUtils.toHalfFloat
  for (let i = 0; i < into.length; i++) into[i] = half(k >= 1 ? to[i] : from[i] + (to[i] - from[i]) * k)
}

/**
 * The haze's tables `k` of the way. They are kept as half floats, whose bits taken for whole
 * numbers rise as the numbers they stand for do: slid as they are, thirty-six thousand of them take
 * no time, and each still goes one way from the one day's to the next day's.
 */
export function slideAir(from: FarAirTable, to: FarAirTable, k: number, into: FarAirTable): void {
  for (const part of ['through', 'shade', 'glow'] as const) {
    const a = from[part], b = to[part], out = into[part]
    if (k >= 1) { out.set(b); continue }
    for (let i = 0; i < out.length; i++) {
      const p = a[i], q = b[i]
      if (p === q) { out[i] = p; continue }
      const low = p & 0x8000 ? -(p & 0x7fff) : p, high = q & 0x8000 ? -(q & 0x7fff) : q, at = Math.round(low + (high - low) * k)
      out[i] = at < 0 ? 0x8000 | -at : at
    }
  }
}
