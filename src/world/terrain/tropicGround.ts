/**
 * Kauai / Nā Pali procedural volcanic basalt, mineral seepage, emerald moss & tropical loam
 * ground shader for Tropic (`look === 3`, #2095).
 *
 * Compiled strictly when `biomeTropic` is active in `src/world/terrain/material.ts`, adding zero
 * textures, zero samplers, and zero varyings. Serves both as the complete procedural ground when
 * `?pbrRocks=0` (or while the Tropic KTX2 pack is loading) and as the geological macro/mid-scale
 * foundation beneath the 8-layer Tropic KTX2 PBR terrain pack (`pbrLayeredGround.ts`).
 *
 * Key geological features:
 *  - Multi-scale vertical rain-carved volcanic basalt fluting (broad 8-11 m Nā Pali buttress ribs
 *    and medium 2.2-3.4 m erosion chutes, footprint-filtered against aliasing, curving organically
 *    with the shared world fields so zero straight stripes appear).
 *  - Damp dark mineral water-seepage streaks running down steep fluted troughs with subtle wet
 *    roughness contrast catching low morning and midday sunlight.
 *  - Velvet emerald moss and fern creep spilling over cliff ledges, benches, fluted shoulders,
 *    and damp crevices above the beach line.
 *  - Multi-scale dark volcanic jungle humus/loam interwoven with varied lush emerald turf on
 *    gentle slopes, keeping close micro-contrast crisp without distant tiling.
 */
import { Fn, If, abs, color, float, mix, pow, sin, smoothstep, vec4 } from 'three/tsl'
import type { GroundNode } from './material'

/** Grounded linear/sRGB palette anchors for Kauai volcanic basalt, seepage, moss, and jungle loam. */
export const TROPIC_KAUAI_COLORS = {
  /** Sunlit weathered charcoal-olive basalt rib crest. */
  basaltRib: 0x555c50,
  /** Deep shadowed basalt rain chute / gully wall. */
  basaltChute: 0x202520,
  /** Subtle warm volcanic iron-oxide laterite weathering on dry upper cliff crests. */
  lateriteHint: 0x513f31,
  /** Dark damp mineral water-seepage streak tint. */
  seepDark: 0x161b18,
  /** Deep shaded velvet emerald moss on cliff crevices and overhangs. */
  mossDeep: 0x19451c,
  /** Lush sunlit emerald fern-moss draping ledges and shoulders. */
  mossBright: 0x3b7223,
  /** Rich dark volcanic jungle humus / loam in damp hollows and slope breaks. */
  jungleLoam: 0x2b2218,
  /** Warm damp volcanic topsoil transition. */
  jungleLoamWarm: 0x413222,
  /** Deep tropical forest floor turf. */
  turfDeep: 0x1e4a1e,
  /** Sunlit lush Hawaiian meadow grass. */
  turfLush: 0x4d7c2b,
} as const

/** Tuning constants shared by the TSL shader and CPU parity helpers. */
export const TROPIC_KAUAI = {
  /** Broad Nā Pali buttress flute frequency (cycles/m ~ 1 / 9.5 m). */
  broadFluteFreq: 0.105,
  /** Medium rain-carved erosion rib frequency (cycles/m ~ 1 / 2.6 m). */
  midFluteFreq: 0.385,
  /** Fine basalt vertical striation frequency (cycles/m ~ 1 / 0.95 m). */
  fineFluteFreq: 1.05,
  /** Broad flute relief amplitude in metres (visible 20..420 m). */
  broadFluteAmp: 0.44,
  /** Medium flute relief amplitude in metres (visible 4..160 m). */
  midFluteAmp: 0.16,
  /** Fine vertical cleavage relief amplitude in metres (visible < 48 m). */
  fineFluteAmp: 0.045,
  /** Distance reach for broad fluting (m). */
  broadReach: 440,
  /** Distance reach for medium fluting (m). */
  midReach: 170,
  /** Height over sea (m) where moss and jungle loam clear the sandy shore. */
  inlandLo: 1.8,
  inlandHi: 5.0,
  /** Wet mineral seepage roughness on steep damp chutes. */
  seepRoughness: 0.36,
  /** Matte velvety emerald moss roughness. */
  mossRoughness: 0.91,
  /** Weathered volcanic basalt roughness baseline. */
  basaltRoughness: 0.80,
  /** Jungle humus/loam roughness baseline. */
  loamRoughness: 0.88,
} as const

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0)
const hermiteCpu = (lo: number, hi: number, x: number): number => {
  const u = clamp01((x - lo) / (hi - lo))
  return u * u * (3 - 2 * u)
}

/**
 * Pure CPU mirror of the Kauai vertical basalt flute, seepage, and ledge-moss fields for
 * regression tests (finite math, smooth non-stepping relief, zero beach/road leaks).
 */
export function tropicKauaiFieldsCpu(
  x: number,
  y: number,
  z: number,
  ny: number,
  cliff: number,
  aboveSea: number,
  big: number,
  mid: number,
  fine: number,
  paved = 0,
  camDist = 30,
  worldFoot = 0.05,
): { fluteHeight: number; rib: number; seepage: number; moss: number; loam: number } {
  if (!Number.isFinite(x + y + z + ny + cliff + aboveSea + big + mid + fine + paved + camDist + worldFoot)) {
    return { fluteHeight: 0, rib: 0.5, seepage: 0, moss: 0, loam: 0 }
  }
  const natural = clamp01(1 - paved)
  const cliffW = clamp01(cliff) * natural
  const inland = hermiteCpu(TROPIC_KAUAI.inlandLo, TROPIC_KAUAI.inlandHi, aboveSea)
  const res = (freq: number) => 1 - hermiteCpu(0.25, 0.75, worldFoot * freq)

  // Two oblique horizontal axes so vertical flutes wrap cleanly around any cliff azimuth without dead zones.
  const uA = x * 0.8387 + z * 0.5446
  const uB = -x * 0.5446 + z * 0.8387
  const warpBroad = big * 3.6 + mid * 1.35 + y * 0.042
  const warpMid = mid * 1.85 + fine * 0.52 - y * 0.028

  const phBroadA = uA * (Math.PI * 2 * TROPIC_KAUAI.broadFluteFreq) + warpBroad
  const phBroadB = uB * (Math.PI * 2 * TROPIC_KAUAI.broadFluteFreq * 1.13) - warpBroad * 0.85
  const ribA = Math.pow(1 - Math.abs(Math.sin(phBroadA)), 1.55)
  const ribB = Math.pow(1 - Math.abs(Math.sin(phBroadB)), 1.55)
  const broadRib = ribA * 0.58 + ribB * 0.42

  const phMidA = uA * (Math.PI * 2 * TROPIC_KAUAI.midFluteFreq) + warpMid
  const phMidB = uB * (Math.PI * 2 * TROPIC_KAUAI.midFluteFreq * 0.91) + warpMid * 0.78
  const midRib = Math.pow(1 - Math.abs(Math.sin(phMidA)), 1.45) * 0.55 + Math.pow(1 - Math.abs(Math.sin(phMidB)), 1.45) * 0.45

  const broadVis = res(TROPIC_KAUAI.broadFluteFreq * 1.4) * (1 - hermiteCpu(140, TROPIC_KAUAI.broadReach, camDist))
  const midVis = res(TROPIC_KAUAI.midFluteFreq * 1.5) * (1 - hermiteCpu(45, TROPIC_KAUAI.midReach, camDist))
  const fineVis = res(TROPIC_KAUAI.fineFluteFreq * 1.5) * (1 - hermiteCpu(14, 48, camDist))
  const fineWave = Math.sin(uA * (Math.PI * 2 * TROPIC_KAUAI.fineFluteFreq) + fine * 2.4 + y * 0.14) * 0.5 + 0.5

  const fluteRaw = cliffW * (
    (broadRib - 0.45) * TROPIC_KAUAI.broadFluteAmp * broadVis
    + (midRib - 0.45) * TROPIC_KAUAI.midFluteAmp * midVis
    + (fineWave - 0.5) * TROPIC_KAUAI.fineFluteAmp * fineVis
  )
  const fluteHeight = fluteRaw === 0 ? 0 : fluteRaw
  const rib = clamp01(broadRib * 0.62 + midRib * 0.38)

  // Damp dark mineral seepage streaks down concave rain gullies on steep cliffs.
  const gully = clamp01(1 - rib)
  const streakBand = hermiteCpu(0.18, 0.78, Math.sin(uA * 0.19 + big * 2.8) * 0.5 + 0.5)
    * hermiteCpu(0.12, 0.72, Math.sin(uB * 0.27 - mid * 2.2) * 0.5 + 0.5)
  const steepWall = hermiteCpu(0.18, 0.72, cliff) * (1 - hermiteCpu(0.42, 0.78, ny))
  const seepage = clamp01(gully * gully * (0.38 + 0.62 * streakBand) * steepWall * natural)

  // Velvet emerald moss & fern creep on cliff ledges, benches, ridge shoulders, and damp crevices.
  const ledgeSlope = hermiteCpu(0.14, 0.58, ny)
  const shoulder = hermiteCpu(0.32, 0.80, rib + mid * 0.22) * hermiteCpu(0.05, 0.38, ny)
  const creepPatch = hermiteCpu(-0.32, 0.48, big * 0.45 + mid * 0.65 + fine * 0.30)
  const moss = clamp01((ledgeSlope * 0.82 + shoulder * 0.48) * (0.35 + 0.65 * creepPatch) * cliffW * inland * (1 - seepage * 0.65))

  // Rich volcanic jungle humus/loam on gentle inland ground.
  const flatGround = (1 - cliff) * inland * natural
  const loamPatch = hermiteCpu(0.08, 0.68, -big * 0.35 - mid * 0.55 + fine * 0.35)
  const loam = clamp01(flatGround * loamPatch * 0.52)

  return { fluteHeight, rib, seepage, moss, loam }
}

export interface TropicGroundInputs {
  pN: GroundNode
  surfaceNormal: GroundNode
  bakedCavity: GroundNode
  big: GroundNode
  mid: GroundNode
  fine: GroundNode
  cliff: GroundNode
  aboveSea: GroundNode
  paved: GroundNode
  camDist: GroundNode
  resolved: (frequency: number) => GroundNode
  rich: boolean
}

/**
 * Evaluate the shared Kauai Tropic cliff & ground signal once per pixel:
 *   vec4(fluteHeight, rib, seepage, moss)
 * Zero textures, zero samplers, zero varyings.
 */
export function makeTropicSignal(input: TropicGroundInputs): GroundNode {
  const { pN, surfaceNormal, bakedCavity, big, mid, fine, cliff, aboveSea, paved, camDist, resolved, rich } = input
  return Fn(() => {
    const out = vec4(0, 0.5, 0, 0).toVar()
    const natural = float(1).sub(paved).clamp(0, 1).toVar()
    const cliffW = cliff.mul(natural).toVar()
    const inland = smoothstep(TROPIC_KAUAI.inlandLo, TROPIC_KAUAI.inlandHi, aboveSea).toVar()
    const ny = surfaceNormal.y.toVar()

    // Only compute vertical fluting, seepage, and cliff moss where slope exposes cliff rock.
    If(cliffW.greaterThan(0.004), () => {
      const uA = pN.x.mul(0.8387).add(pN.z.mul(0.5446)).toVar()
      const uB = pN.x.mul(-0.5446).add(pN.z.mul(0.8387)).toVar()
      const warpBroad = big.mul(3.6).add(mid.mul(1.35)).add(pN.y.mul(0.042)).toVar()
      const warpMid = mid.mul(1.85).add(fine.mul(0.52)).sub(pN.y.mul(0.028)).toVar()

      // Broad Kauai Nā Pali buttress ribs (~9.5 m spacing, legible out to 440 m).
      const phBroadA = float(uA.mul(Math.PI * 2 * TROPIC_KAUAI.broadFluteFreq).add(warpBroad))
      const phBroadB = float(uB.mul(Math.PI * 2 * TROPIC_KAUAI.broadFluteFreq * 1.13).sub(warpBroad.mul(0.85)))
      const ribA = pow(float(1).sub(abs(sin(phBroadA))).max(0.001), float(1.55))
      const ribB = pow(float(1).sub(abs(sin(phBroadB))).max(0.001), float(1.55))
      const broadRib: GroundNode = ribA.mul(0.58).add(ribB.mul(0.42)).toVar()

      // Medium rain-carved volcanic flutes (~2.6 m spacing).
      const phMidA = float(uA.mul(Math.PI * 2 * TROPIC_KAUAI.midFluteFreq).add(warpMid))
      const phMidB = float(uB.mul(Math.PI * 2 * TROPIC_KAUAI.midFluteFreq * 0.91).add(warpMid.mul(0.78)))
      const midRib: GroundNode = pow(float(1).sub(abs(sin(phMidA))).max(0.001), float(1.45)).mul(0.55)
        .add(pow(float(1).sub(abs(sin(phMidB))).max(0.001), float(1.45)).mul(0.45)).toVar()

      const broadVis = resolved(TROPIC_KAUAI.broadFluteFreq * 1.4).mul(float(1).sub(smoothstep(140, TROPIC_KAUAI.broadReach, camDist)))
      const midVis = resolved(TROPIC_KAUAI.midFluteFreq * 1.5).mul(float(1).sub(smoothstep(45, TROPIC_KAUAI.midReach, camDist)))
      const fluteH: GroundNode = broadRib.sub(0.45).mul(TROPIC_KAUAI.broadFluteAmp).mul(broadVis)
        .add(midRib.sub(0.45).mul(TROPIC_KAUAI.midFluteAmp).mul(midVis)).toVar()

      if (rich) {
        const fineVis = resolved(TROPIC_KAUAI.fineFluteFreq * 1.5).mul(float(1).sub(smoothstep(14, 48, camDist))).toVar()
        If(fineVis.greaterThan(0.002), () => {
          const fineWave = sin(float(uA.mul(Math.PI * 2 * TROPIC_KAUAI.fineFluteFreq).add(fine.mul(2.4)).add(pN.y.mul(0.14)))).mul(0.5).add(0.5)
          fluteH.addAssign(fineWave.sub(0.5).mul(TROPIC_KAUAI.fineFluteAmp).mul(fineVis))
        })
      }

      const rib: GroundNode = broadRib.mul(0.62).add(midRib.mul(0.38)).clamp(0, 1).toVar()
      const gully: GroundNode = float(1).sub(rib).toVar()

      // Damp vertical dark mineral seepage streaks down concave rain gullies.
      const streakBand = smoothstep(0.18, 0.78, sin(float(uA.mul(0.19).add(big.mul(2.8)))).mul(0.5).add(0.5))
        .mul(smoothstep(0.12, 0.72, sin(float(uB.mul(0.27).sub(mid.mul(2.2)))).mul(0.5).add(0.5)))
      const steepWall = smoothstep(0.18, 0.72, cliff).mul(float(1).sub(smoothstep(0.42, 0.78, ny)))
      const cavDamp = bakedCavity.max(0).mul(0.45).add(0.75).clamp(0.75, 1.15)
      const seepage: GroundNode = gully.mul(gully).mul(streakBand.mul(0.62).add(0.38)).mul(steepWall).mul(cavDamp).mul(natural).clamp(0, 1).toVar()

      // Velvet emerald moss & fern creep spilling over ledges, benches, fluted shoulders & damp crevices.
      const ledgeSlope = smoothstep(0.14, 0.58, ny)
      const shoulder = smoothstep(0.32, 0.80, rib.add(mid.mul(0.22))).mul(smoothstep(0.05, 0.38, ny))
      const cavMoss = bakedCavity.max(0).mul(0.35)
      const creepPatch = smoothstep(-0.32, 0.48, big.mul(0.45).add(mid.mul(0.65)).add(fine.mul(0.30)).add(cavMoss))
      const moss: GroundNode = ledgeSlope.mul(0.82).add(shoulder.mul(0.48))
        .mul(creepPatch.mul(0.65).add(0.35))
        .mul(cliffW).mul(inland).mul(float(1).sub(seepage.mul(0.65))).clamp(0, 1)

      out.assign(vec4(float(fluteH.mul(cliffW)), float(rib), float(seepage), float(moss)))
    })
    return out
  })().toVar()
}

/**
 * Paint Kauai fluted volcanic basalt, wet mineral seepage, velvet emerald moss drapery, and
 * rich tropical jungle loam & multi-tone lush turf over the base Tropic ground colour.
 */
export function applyTropicKauaiColour(
  out: GroundNode,
  tropicSig: GroundNode,
  cliff: GroundNode,
  aboveSea: GroundNode,
  paved: GroundNode,
  bakedCavity: GroundNode,
  big: GroundNode,
  mid: GroundNode,
  fine: GroundNode,
  closeGrainY: GroundNode,
): void {
  const ts = tropicSig.toVar()
  const natural = float(1).sub(paved).clamp(0, 1).toVar()
  const inland = smoothstep(TROPIC_KAUAI.inlandLo, TROPIC_KAUAI.inlandHi, aboveSea).toVar()
  const cliffW = cliff.mul(natural).toVar()
  const flatW = float(1).sub(cliff).mul(inland).mul(natural).toVar()

  // 1. Rich tropical jungle loam & multi-scale lush grass turf on gentle inland slopes.
  If(flatW.greaterThan(0.004), () => {
    const turfTone = smoothstep(-0.65, 0.65, big.mul(0.55).add(mid.mul(0.45)).add(fine.mul(0.18)))
    const turfCol = mix(color(TROPIC_KAUAI_COLORS.turfDeep), color(TROPIC_KAUAI_COLORS.turfLush), turfTone)
    const loamMask = smoothstep(0.05, 0.68, big.mul(-0.32).sub(mid.mul(0.52)).add(fine.mul(0.35)).add(bakedCavity.max(0).mul(0.55)))
    const loamCol = mix(color(TROPIC_KAUAI_COLORS.jungleLoam), color(TROPIC_KAUAI_COLORS.jungleLoamWarm), fine.mul(0.5).add(0.5))
    const groundMix = mix(turfCol, loamCol, loamMask.mul(0.48))
      .mul(float(1).add(closeGrainY.mul(0.16)).add(fine.mul(0.06)))
    out.assign(mix(out, groundMix, flatW.mul(0.78)))
  })

  // 2. Vertical rain-carved volcanic basalt fluting, damp seepage streaks, and velvet emerald moss on cliffs.
  If(cliffW.greaterThan(0.004), () => {
    const rib = ts.y
    const seepage = ts.z
    const moss = ts.w

    // Weathered basalt ribs vs deep chutes + subtle warm volcanic iron-oxide laterite hints on dry upper ribs.
    const basaltBase = mix(color(TROPIC_KAUAI_COLORS.basaltChute), color(TROPIC_KAUAI_COLORS.basaltRib), smoothstep(0.12, 0.88, rib))
    const lateriteMask = smoothstep(0.30, 0.85, rib).mul(smoothstep(0.15, 0.75, big.mul(0.6).add(mid.mul(0.4)))).mul(float(1).sub(seepage)).mul(0.28)
    const basalt = mix(basaltBase, color(TROPIC_KAUAI_COLORS.lateriteHint), lateriteMask)
      .mul(float(0.92).add(fine.mul(0.12)).add(closeGrainY.mul(0.14)))

    // Blend onto existing rock (preserving bed tone and cavity shading underneath).
    const cliffRock = mix(out.mul(0.55).add(basalt.mul(0.45)), basalt, cliffW.mul(0.72)).toVar()

    // Damp dark mineral water-seepage streaks down steep chutes.
    cliffRock.assign(mix(cliffRock, color(TROPIC_KAUAI_COLORS.seepDark), seepage.mul(0.52)))

    // Velvet emerald moss & fern creep spilling over ledges, benches, and damp shoulders.
    const mossTone = smoothstep(-0.55, 0.65, mid.mul(0.55).add(fine.mul(0.45)).add(rib.mul(0.25)))
    const mossCol = mix(color(TROPIC_KAUAI_COLORS.mossDeep), color(TROPIC_KAUAI_COLORS.mossBright), mossTone)
      .mul(float(0.94).add(closeGrainY.mul(0.12)))
    cliffRock.assign(mix(cliffRock, mossCol, moss))

    out.assign(mix(out, cliffRock, cliffW))
  })
}

/**
 * Roughness modulation for Kauai Tropic basalt, wet mineral seepage streaks, velvet emerald moss,
 * and damp jungle loam.
 */
export function applyTropicKauaiRoughness(
  rNode: GroundNode,
  tropicSig: GroundNode,
  cliff: GroundNode,
  aboveSea: GroundNode,
  paved: GroundNode,
  fine: GroundNode,
): GroundNode {
  return Fn(() => {
    const r = float(rNode).toVar()
    const ts = tropicSig.toVar()
    const natural = float(1).sub(paved).clamp(0, 1)
    const cliffW = cliff.mul(natural).toVar()
    const inland = smoothstep(TROPIC_KAUAI.inlandLo, TROPIC_KAUAI.inlandHi, aboveSea)
    const flatW = float(1).sub(cliff).mul(inland).mul(natural)

    // Gentle jungle loam & turf: natural matte finish with subtle organic micro-variation.
    r.assign(mix(r, float(TROPIC_KAUAI.loamRoughness).add(fine.mul(0.05)), flatW.mul(0.45)))

    If(cliffW.greaterThan(0.004), () => {
      const rib = ts.y
      const seepage = ts.z
      const moss = ts.w
      // Basalt ribs slightly firmer than porous chutes; wet mineral seepage carries subtle sheen; moss stays velvety matte.
      const basaltR = float(TROPIC_KAUAI.basaltRoughness).sub(rib.mul(0.08)).add(fine.mul(0.05))
      const wetR = mix(basaltR, float(TROPIC_KAUAI.seepRoughness), seepage.mul(0.85))
      const finalCliffR = mix(wetR, float(TROPIC_KAUAI.mossRoughness), moss)
      r.assign(mix(r, finalCliffR, cliffW))
    })
    return r.clamp(0.18, 0.98)
  })()
}
