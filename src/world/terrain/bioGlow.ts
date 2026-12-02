/**
 * Shared procedural GPU light-language for underwater bioluminescence:
 * slow seabed-wide colony breathing waves, traveling comb-jelly ribbons,
 * intermittent cuttlefish/siphonophore strobe packets, iridescent crest shifts,
 * and automatic nighttime underwater bloom.
 *
 * Pure TSL node helpers with zero derivatives inside branches and zero pow() calls.
 */
import { float, min, mix, renderGroup, sin, smoothstep, time, uniform, vec3 } from 'three/tsl'
import { liquidDaylightNode } from '../water/daylight'
import { waterBioPulse, waterNightGlow } from '../water/params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Global animation scale (`water.bioPulse`), shared per frame across render group. */
export const bioPulseNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2, waterBioPulse.value)))

/** Nighttime bioluminescent bloom multiplier (`water.nightGlow`). */
export const nightGlowNode = uniform(1.25).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2.5, waterNightGlow.value)))

/** Smooth 0 (bright daylight) -> 1 (dusk/night) underwater darkness visibility factor. */
export const nightVisNode = smoothstep(float(0.65), float(0.08), liquidDaylightNode)

export interface BioEmissiveOptions {
  dayMotion?: number
  waveFreq?: number
  waveSpeed?: number
  strobeFreq?: number
  strobeSpeed?: number
  strobeGain?: number
  baseFloor?: number
  extraBoost?: N
}

/**
 * Evaluate organic multi-scale bioluminescent emission with iridescent crest shimmer,
 * slow colony waves, traveling comb-jelly bands, and rhythmic cuttlefish strobe trains.
 */
export function bioEmissive(
  baseColor: N,
  mask: N,
  worldPos: N,
  travelCoord: N,
  phaseSeed: N,
  opts: BioEmissiveOptions = {},
): N {
  const motionAmt = bioPulseNode.mul(mix(float(opts.dayMotion ?? 0.48), float(1.0), nightVisNode))

  // Slow reef-wide breathing swell drifting across the seabed.
  const colonyWave = sin(worldPos.x.mul(0.042).add(worldPos.z.mul(0.031)).sub(time.mul(0.75))).mul(0.5).add(0.5)

  // Comb-jelly ciliary wave rolling smoothly along stalks, caps, and coral rims.
  const band = sin(travelCoord.mul(opts.waveFreq ?? 4.6).sub(time.mul(opts.waveSpeed ?? 2.4)).add(phaseSeed)).mul(0.5).add(0.5)
  const ctenoCrest = band.mul(band).mul(band)

  // Intermittent cuttlefish / siphonophore artistic strobe packet: quiet pauses punctuated by crisp running pulses.
  const gateWave = sin(time.mul(0.58).add(phaseSeed.mul(1.73)).add(worldPos.x.mul(0.08).sub(worldPos.z.mul(0.07))))
  const gate = smoothstep(float(0.38), float(0.94), gateWave)
  const train = sin(travelCoord.mul(opts.strobeFreq ?? 9.5).sub(time.mul(opts.strobeSpeed ?? 6.2)).add(phaseSeed.mul(2.1))).mul(0.5).add(0.5)
  const t2 = train.mul(train)
  const strobePulse = gate.mul(t2.mul(t2))

  const nightBloom = float(1.0).add(nightVisNode.mul(nightGlowNode))
  const animatedMod = float(opts.baseFloor ?? 0.42)
    .add(colonyWave.mul(0.28))
    .add(ctenoCrest.mul(0.54))
    .add(strobePulse.mul(opts.strobeGain ?? 1.05))
  const pulse = mix(float(1.0), animatedMod, min(float(1.6), motionAmt))

  // Subtle iridescent spectral shift on bright traveling crests.
  const irid = vec3(
    baseColor.z.mul(0.55).add(baseColor.x.mul(0.45)),
    baseColor.x.mul(0.28).add(baseColor.y.mul(0.74)).add(0.08),
    baseColor.y.mul(0.52).add(baseColor.z.mul(0.52)).add(0.1),
  )
  const colorMix = min(float(0.68), strobePulse.mul(0.55).add(ctenoCrest.mul(0.18))).mul(min(float(1.0), motionAmt))
  const shifted = mix(baseColor, irid, colorMix)
  const totalMod = opts.extraBoost ? pulse.add(opts.extraBoost) : pulse

  return shifted.mul(mask).mul(totalMod).mul(nightBloom)
}
