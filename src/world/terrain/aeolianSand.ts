/**
 * Analytical footprint-filtered aeolian sand ripples and wind-exposure powder vs crust shading
 * for Desert dunes (#1430, #1374, #1322).
 *
 * Purely analytical (zero extra textures, zero extra samplers, zero extra noise lookups):
 *  - Computes macro wind-exposure from surface normal, prevailing trade wind, baked cavity, and
 *    already-evaluated terrain `big`/`mid` fields so sheltered lee troughs read as soft matte
 *    powder (`roughness ~0.92..0.96`) while wind-scoured crests carry crisp asymmetric ripples
 *    and firmer packed-sand roughness (`~0.75..0.82`).
 *  - Keeps sand roughness strictly above `matteDielectricSpecular`'s 0.72 cutoff (#1322) so
 *    twilight and night dune slopes never pick up silver-grey sky Fresnel sheen, while also
 *    eliminating flat white midday specular blowouts on Desert noon slopes (#1374).
 *  - Attenuates ripples cleanly by pixel footprint (`1 - smoothstep(0.42, 1.36, footprint)`) so
 *    distant dunes stay calm and never shimmer or moire.
 */
import { Fn, If, cos, dot, float, max, mix, renderGroup, sin, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { flashSwitches } from '../../core/flashSwitches'
import type { GroundNode } from './material'

/** Desert palette look index (`PALETTES[1]` / `LOOK_NAMES[1] === 'desert'`). */
export const LOOK_DESERT_SAND = 1

/** Prevailing Desert trade-wind unit vector `(wx, wz)` and orthogonal cross-wind vector. */
export const DESERT_WIND: readonly [number, number] = [0.8192, 0.5736]
export const DESERT_CROSS: readonly [number, number] = [-0.5736, 0.8192]

/** Primary fine aeolian ripple frequency (~0.38 m wavelength) and secondary dune-wave frequency (~1.35 m). */
export const DESERT_RIPPLE_FREQ = 2.65
export const DESERT_WAVE_FREQ = 0.74

/** Analytical peak normal slopes (`dh/d(along)`) for fine ripples and broader dune waves. */
export const DESERT_RIPPLE_SLOPE = 0.62
export const DESERT_WAVE_SLOPE = 0.36

/** Exact #1430 pixel-footprint Nyquist fade band (cycles per pixel): 1 below 0.42, 0 past 1.36. */
export const RIPPLE_FOOTPRINT_LO = 0.42
export const RIPPLE_FOOTPRINT_HI = 1.36

/** Distance fade bounds (metres) for fine ripples and broader dune waves. */
export const DESERT_RIPPLE_FADE_START = 14
export const DESERT_RIPPLE_FADE_END = 56
export const DESERT_WAVE_FADE_START = 38
export const DESERT_WAVE_FADE_END = 128

/**
 * Powder vs wind-scoured crust roughness bounds.
 * Stays strictly above `matteDielectricSpecular`'s 0.72 cutoff (#1322) so twilight/night dunes
 * stay free of silver sky sheen while preventing midday flat white glare (#1374).
 */
export const SAND_CRUST_ROUGHNESS = 0.76
export const SAND_POWDER_ROUGHNESS = 0.95
export const SAND_ROUGHNESS_MIN = 0.73
export const SAND_ROUGHNESS_MAX = 0.96

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const smoothCpu = (lo: number, hi: number, x: number): number => {
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/** True unless the `?sandCraft=0` diagnostic fallback switch is active. */
export function sandCraftEnabled(): boolean {
  return !flashSwitches.sandCraft0
}

/** Live uniform (1 active, 0 when `?sandCraft=0` diagnostic fallback is set). */
export const uSandCraft: GroundNode = uniform(sandCraftEnabled() ? 1 : 0)
  .setGroup(renderGroup)
  .onRenderUpdate(() => (sandCraftEnabled() ? 1 : 0))

/**
 * Pure CPU mirror of the `#1430` analytical footprint filter:
 * `rippleConfidence = 1 - smoothstep(0.42, 1.36, worldFoot * frequency)`.
 */
export function aeolianRippleConfidence(worldFoot: number, frequency = DESERT_RIPPLE_FREQ): number {
  if (!Number.isFinite(worldFoot) || !Number.isFinite(frequency) || worldFoot < 0 || frequency <= 0) return 0
  return 1 - smoothCpu(RIPPLE_FOOTPRINT_LO, RIPPLE_FOOTPRINT_HI, worldFoot * frequency)
}

/**
 * Pure CPU mirror of the asymmetric aeolian ripple profile in `[0, 1]`:
 * gentle windward climb, crisp crest, steeper leeward slip-face. Smooth and C-infinity.
 */
export function aeolianWaveCrest(phase: number): number {
  if (!Number.isFinite(phase)) return 0.5
  const skewed = Math.sin(phase - 0.36 * Math.sin(phase))
  const u = clamp01(skewed * 0.5 + 0.5)
  return u * Math.sqrt(u)
}

/**
 * Exact analytical phase derivative `d(crest)/d(phase)` of `aeolianWaveCrest(phase)`:
 * gentle positive slope on the windward climb (~+0.34), steeper negative slip-face on
 * the leeward side (~-0.63).
 */
export function aeolianWaveSlope(phase: number): number {
  if (!Number.isFinite(phase)) return 0
  const inner = phase - 0.36 * Math.sin(phase)
  const u = clamp01(Math.sin(inner) * 0.5 + 0.5)
  return 0.75 * Math.sqrt(u) * Math.cos(inner) * (1 - 0.36 * Math.cos(phase))
}

/**
 * Pure CPU mirror of analytical macro wind exposure in `[0, 1]`:
 * `1` on exposed windward crests and ridges, `0` in sheltered leeward troughs and hollows.
 * Powder share is `1 - windExposure`.
 */
export function sandWindExposure(nx: number, nz: number, bakedCavity: number, big: number, mid: number): number {
  if (!Number.isFinite(nx + nz + bakedCavity + big + mid)) return 0.5
  const windFace = nx * DESERT_WIND[0] + nz * DESERT_WIND[1]
  const ridgeBias = -bakedCavity * 0.55
  const scourNoise = big * 0.18 + mid * 0.12
  return smoothCpu(-0.32, 0.42, windFace * 0.85 + ridgeBias + scourNoise)
}

/**
 * Pure CPU mirror of the powder vs wind-scoured crust roughness split in
 * `[SAND_ROUGHNESS_MIN, SAND_ROUGHNESS_MAX]`.
 */
export function sandPowderCrustRoughness(windExposure: number, rippleCrestSigned = 0): number {
  if (!Number.isFinite(windExposure + rippleCrestSigned)) return SAND_POWDER_ROUGHNESS
  const exp = clamp01(windExposure)
  const powder = 1 - exp
  const crestDrop = Math.max(0, rippleCrestSigned) * 0.04 * exp
  const r = SAND_CRUST_ROUGHNESS + (SAND_POWDER_ROUGHNESS - SAND_CRUST_ROUGHNESS) * powder - crestDrop
  return Math.max(SAND_ROUGHNESS_MIN, Math.min(SAND_ROUGHNESS_MAX, r))
}

export interface AeolianSandInputs {
  pN: GroundNode
  surfaceNormal: GroundNode
  bakedCavity: GroundNode
  big: GroundNode
  mid: GroundNode
  camDist: GroundNode
  worldFoot: GroundNode
  cliff: GroundNode
  rockAmount: GroundNode
  paved: GroundNode
  shoreWet: GroundNode
  /** 1 on rich/desktop, 0 on lean tiers (keeps ripples cheap on phones while retaining roughness craft). */
  richRipples: boolean
}

const aeolianWaveSample = (phase: GroundNode): { crest: GroundNode; slope: GroundNode } => {
  const sp = sin(phase)
  const cp = cos(phase)
  const inner = phase.sub(sp.mul(0.36))
  const u = sin(inner).mul(0.5).add(0.5).clamp(0, 1)
  const su = u.sqrt()
  return {
    crest: u.mul(su),
    slope: su.mul(0.75).mul(cos(inner)).mul(float(1).sub(cp.mul(0.36))),
  }
}

/**
 * Compute Desert analytical aeolian sand signal once per fragment (`vec4`):
 *  - `x`: footprint-filtered analytical aeolian ripple slope `dh/d(along)` along `DESERT_WIND`
 *  - `y`: signed crest/trough albedo contrast (`-0.5..0.5`)
 *  - `z`: wind exposure (`0` sheltered matte powder trough .. `1` wind-scoured ripple crest)
 *  - `w`: dry off-road loose sand mask (`0..1`), `0` when `?sandCraft=0`
 */
export function makeAeolianSandSignal(inp: AeolianSandInputs): GroundNode {
  return Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(uSandCraft.greaterThan(0.5), () => {
      const dryMask = float(1).sub(inp.cliff)
        .mul(float(1).sub(inp.rockAmount))
        .mul(float(1).sub(inp.paved))
        .mul(float(1).sub(inp.shoreWet))
        .clamp(0, 1).toVar()
      If(dryMask.greaterThan(0.002), () => {
        const windFace = inp.surfaceNormal.x.mul(DESERT_WIND[0]).add(inp.surfaceNormal.z.mul(DESERT_WIND[1]))
        const ridgeBias = inp.bakedCavity.negate().mul(0.55)
        const scourNoise = inp.big.mul(0.18).add(inp.mid.mul(0.12))
        const exposure = smoothstep(-0.32, 0.42, windFace.mul(0.85).add(ridgeBias).add(scourNoise)).toVar()
        const rippleSlope = float(0).toVar()
        const crestTone = float(0).toVar()
        const dCam = inp.camDist.toVar()
        If(dCam.lessThan(DESERT_WAVE_FADE_END), () => {
          const along = inp.pN.x.mul(DESERT_WIND[0]).add(inp.pN.z.mul(DESERT_WIND[1])).toVar()
          const across = inp.pN.x.mul(DESERT_CROSS[0]).add(inp.pN.z.mul(DESERT_CROSS[1])).toVar()
          const warp = inp.big.mul(0.8).add(inp.mid.mul(0.45)).toVar()
          const scourScale = float(0.28).add(exposure.mul(0.72)).toVar()

          // Broader wind-carved dune wave (~1.35 m spacing), visible out to mid-distance without shimmer.
          const waveFoot = inp.worldFoot.mul(DESERT_WAVE_FREQ)
          const waveConf = float(1).sub(smoothstep(RIPPLE_FOOTPRINT_LO, RIPPLE_FOOTPRINT_HI, waveFoot))
            .mul(float(1).sub(smoothstep(DESERT_WAVE_FADE_START, DESERT_WAVE_FADE_END, dCam))).toVar()
          If(waveConf.greaterThan(0.002), () => {
            const waveBif = sin(across.mul(0.16).add(inp.big.mul(2.4))).mul(1.55)
            const wave = aeolianWaveSample(along.mul(Math.PI * 2 * DESERT_WAVE_FREQ).add(warp.mul(4.8)).add(waveBif))
            const weightW = waveConf.mul(scourScale)
            rippleSlope.addAssign(wave.slope.mul(DESERT_WAVE_SLOPE).mul(weightW))
            crestTone.addAssign(wave.crest.sub(0.42).mul(weightW).mul(0.65))
          })

          // Fine close-up aeolian sand ripples (~0.38 m spacing), bifurcating cross-wind.
          if (inp.richRipples) {
            If(dCam.lessThan(DESERT_RIPPLE_FADE_END), () => {
              const fineFoot = inp.worldFoot.mul(DESERT_RIPPLE_FREQ)
              const fineConf = float(1).sub(smoothstep(RIPPLE_FOOTPRINT_LO, RIPPLE_FOOTPRINT_HI, fineFoot))
                .mul(float(1).sub(smoothstep(DESERT_RIPPLE_FADE_START, DESERT_RIPPLE_FADE_END, dCam))).toVar()
              If(fineConf.greaterThan(0.002), () => {
                const fineBif = sin(across.mul(0.42).add(inp.mid.mul(3.1))).mul(1.15)
                const fineAlong = along.mul(0.97).add(across.mul(0.24))
                const fine = aeolianWaveSample(fineAlong.mul(Math.PI * 2 * DESERT_RIPPLE_FREQ).add(warp.mul(3.2)).add(fineBif))
                const weightF = fineConf.mul(scourScale)
                rippleSlope.addAssign(fine.slope.mul(DESERT_RIPPLE_SLOPE).mul(weightF))
                crestTone.addAssign(fine.crest.sub(0.42).mul(weightF).mul(0.85))
              })
            })
          }
        })
        out.assign(vec4(rippleSlope.mul(dryMask), crestTone.mul(dryMask), exposure, dryMask))
      })
    })
    return out
  })().toVar()
}

/**
 * Apply Desert aeolian sand albedo refinement: warm shadow depth in leeward ripple troughs,
 * subtle warm ochre richness in sheltered matte powder basins, and restrained crest lift that
 * preserves golden sand hue under bright midday sun (#1374).
 */
export function applyAeolianSandColor(baseColor: GroundNode, sig: GroundNode): GroundNode {
  return Fn(() => {
    const col = vec3(baseColor).toVar()
    const mask = sig.w.toVar()
    If(mask.greaterThan(0.002), () => {
      const crest = sig.y
      const powder = float(1).sub(sig.z)
      // Leeward ripple trough deepens into warm burnt ochre so wind-sculpted ripples read crisply
      // even under overhead noon sun (#1374); crests stay warm gold without blowing out white.
      const troughShade = crest.negate().max(0).mul(0.26).clamp(0, 0.24)
      const crestLift = crest.max(0).mul(0.085).clamp(0, 0.08)
      col.mulAssign(mix(vec3(1), vec3(0.76, 0.67, 0.56), troughShade))
      col.mulAssign(float(1).add(crestLift))
      // Sheltered leeward powder basins read slightly deeper and warmer than wind-scoured crests.
      col.assign(mix(col, col.mul(vec3(1.01, 0.94, 0.85)), powder.mul(mask).mul(0.26)))
    })
    return col
  })()
}

/**
 * Apply Desert powder vs wind-scoured crust roughness split after base/PBR roughness evaluation.
 * Keeps loose dry Desert sand strictly in `[SAND_ROUGHNESS_MIN, SAND_ROUGHNESS_MAX]` (`0.73..0.96`)
 * so noon slopes never blow out glossy white (#1374) and twilight slopes never pick up silver
 * sky Fresnel sheen (#1322), while preserving close-up round sand glints (`curSpark`, #1430).
 */
export function applyAeolianSandRoughness(baseRoughness: GroundNode, sig: GroundNode, glint?: GroundNode): GroundNode {
  return Fn(() => {
    const r = float(baseRoughness).toVar()
    const mask = sig.w.toVar()
    If(mask.greaterThan(0.002), () => {
      const exp = sig.z
      const powder = float(1).sub(exp)
      const crestDrop = sig.y.max(0).mul(0.04).mul(exp)
      const target = mix(float(SAND_CRUST_ROUGHNESS), float(SAND_POWDER_ROUGHNESS), powder)
        .sub(crestDrop)
        .clamp(SAND_ROUGHNESS_MIN, SAND_ROUGHNESS_MAX)
      // Blend strongly toward the powder/crust target while keeping subtle PBR micro-variation above the 0.73 floor.
      const microVar = r.sub(0.82).mul(0.18).clamp(-0.04, 0.04)
      const refined = target.add(microVar).clamp(SAND_ROUGHNESS_MIN, SAND_ROUGHNESS_MAX)
      const glintKeep = glint ? float(1).sub(glint.mul(2.5).clamp(0, 1)) : float(1)
      r.assign(mix(r, refined, mask.mul(glintKeep)))
    })
    return r
  })()
}

/** Suppress any unused-import lint on `dot`/`max` if optimized out by future refactors. */
export const _AEOLIAN_TSL_REF = { dot, max }
