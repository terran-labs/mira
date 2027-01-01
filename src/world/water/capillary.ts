/**
 * Capillary wind ripples (#762, the owner's reference frame): the fine, crisp wavelets a breeze
 * raises on calm water, about 0.18, 0.45 and 1.1 m from crest to crest. They are what break a
 * lake's reflection into hundreds of thin horizontal slivers; without them calm water reads as
 * glossy swells. Three octaves of sines, each a little off the wind (so their crests cross, as
 * a breeze's do), its phase bent by slow sines so no crest runs straight. Foreshortening at a low
 * sight line stretches them along the view into the slivers. Each octave fades out before one
 * pixel spans a quarter of its wavelength, so far water never shimmers.
 *
 * Calm water gets them whole; rivers some; the open sea less as its wind rises, keeping its swell.
 * Mobile oceans share the desktop wavelengths and reuse the foam noise to bend the crests.
 */
import { Fn, cos, dot, float, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { defineParam } from '../../../shared/params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const waterCapillary = defineParam<number>({
  id: 'water.capillary', label: 'Capillary wind ripples', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})

/** Wavelength (m), slope amplitude and turn off the wind (radians) of each octave. */
export interface CapillaryOctave { wavelength: number; slope: number; turn: number }
/**
 * Pass 2 (#762): stronger and closer to across the wind than pass 1 (slopes 0.05 to 0.075, turns
 * up to 0.41 rad), so the foreground's open water and its reflected trees break into dense
 * horizontal streaks as the reference's do.
 */
export const CAPILLARY_OCTAVES: readonly CapillaryOctave[] = [
  { wavelength: 0.18, slope: 0.085, turn: 0.18 },
  { wavelength: 0.45, slope: 0.1, turn: -0.24 },
  { wavelength: 1.1, slope: 0.11, turn: 0.08 },
]
/**
 * Calm lakes on phones (mobileSea.ts): two gentle wave trains crossing obliquely at an irrational
 * wavelength ratio, so they cross-hatch into broken shimmer. A single octave is regular, and the
 * calm lake's reflection normal amplifies its slope about twofold: alone (1.1 m, then 0.45 m at
 * 0.1 and at 0.04) it drew evenly spaced horizontal bars across the lake on Phone Medium.
 */
export const MOBILE_CAPILLARY_OCTAVES: readonly CapillaryOctave[] = [
  { wavelength: 0.41, slope: 0.032, turn: 0.42 },
  { wavelength: 0.73, slope: 0.028, turn: -0.54 },
]

// Pack the three desktop trains along and across the wind at shader construction.
// Round coefficients before emitting WGSL to keep the phone shader compact.
const pack = (value: (o: CapillaryOctave, k: number) => number) => {
  const lane = (o: CapillaryOctave) => Number(value(o, 2 * Math.PI / o.wavelength).toFixed(4))
  return vec3(lane(CAPILLARY_OCTAVES[0]), lane(CAPILLARY_OCTAVES[1]), lane(CAPILLARY_OCTAVES[2]))
}
const MIN_PIXELS = 4
export const MOBILE_CAPILLARY_MAX_FOOTPRINT = Math.max(...CAPILLARY_OCTAVES.map(o => o.wavelength)) / MIN_PIXELS

// Deep-water dispersion with surface tension shared by both surface paths.
const angularFrequency = (k: number) => Math.sqrt(9.81 * k + (0.074 / 1000) * k * k * k)

/** Ocean slopes in wind coordinates. Only the near, air-facing surface evaluates these. */
export function mobileOceanSlope(
  along: Node<'float'>, across: Node<'float'>, clock: Node<'float'>,
  noise: Node<'float'>, invFootprint: Node<'float'>, gain: Node<'float'>,
) {
  const phase = pack((o, k) => k * Math.cos(o.turn)).mul(along)
    .add(pack((o, k) => k * Math.sin(o.turn)).mul(across))
    .sub(pack((_, k) => angularFrequency(k)).mul(clock))
    .add(vec3(10, -8, 5).mul(noise))
  const keep = smoothstep(vec3(MIN_PIXELS), vec3(8), pack(o => o.wavelength).mul(invFootprint))
  const wave = cos(phase).mul(keep).mul(gain).toConst()
  return vec2(dot(wave, pack(o => o.slope * Math.cos(o.turn))), dot(wave, pack(o => o.slope * Math.sin(o.turn))))
}

/**
 * The capillary slope (d height / dx, d height / dz) at world `xz`, for a wind toward `wind`
 * (unit, xz), at `time` seconds, on a pixel `footprint` metres across, scaled by `calm` (0 none,
 * 1 a calm lake's whole set) and `gain` (water.capillary).
 */
export function capillarySlope(xz: N, wind: N, time: N, footprint: N, calm: N, gain: N,
  octaves: readonly CapillaryOctave[] = CAPILLARY_OCTAVES): N {
  // Inside Fn: toVar and addAssign need a stack, and a caller may build this outside one
  // (surface.ts at material setup logged "No stack defined for assign operation").
  return Fn(() => {
  const out = vec2(0).toVar()
  for (const { wavelength, slope, turn } of octaves) {
    const c = Math.cos(turn), s = Math.sin(turn)
    const dir = vec2(wind.x.mul(c).sub(wind.y.mul(s)), wind.x.mul(s).add(wind.y.mul(c))).toVar()
    const k = (2 * Math.PI) / wavelength
    const omega = angularFrequency(k)
    const along = xz.x.mul(dir.x).add(xz.y.mul(dir.y))
    const across = xz.y.mul(dir.x).sub(xz.x.mul(dir.y))
    const bend = sin(across.mul(k * 0.13).add(along.mul(k * 0.021))).mul(2.3)
      .add(sin(across.mul(k * 0.047).sub(along.mul(k * 0.011)).add(1.7)).mul(3.1))
    const phase = along.mul(k).add(bend).sub(float(time).mul(omega))
    const resolved = float(1).sub(smoothstep(0.12, 0.25, footprint.mul(1 / wavelength)))
    out.addAssign(dir.mul(cos(phase).mul(slope).mul(resolved)))
  }
  return out.mul(calm).mul(gain)
  })()
}
