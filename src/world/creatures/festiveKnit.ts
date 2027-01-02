/**
 * Zero-sampler procedural TSL knitwear & multicultural fair-isle pattern shader (#1264).
 *
 * Renders chunky hand-knitted wool stitches (anti-aliased via fwidth so distant clothes
 * never shimmer) and crisp cultural fair-isle bands (Solstice snow stars & peaks, Lunar
 * New Year / Obon cloud-wave fretwork, Diwali / Holi marigold rosettes, Eid geometric
 * star lattice, Vesak / Nowruz lotus-blossom bands, Midsummer sunbursts, Dia de los
 * Muertos cempasuchil diamonds) using pure TSL arithmetic:
 *   - 0 textures
 *   - 0 fragment samplers (respects the 16/16 WebGPU/WebGL2 sampler ceiling from #1262)
 *   - 1 shared shader pipeline across all celebrations (driven live by uniforms)
 */
import * as THREE from 'three/webgpu'
import { abs, attribute, float, floor, fract, max, min, mix, sin, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'
import { useAnimalLight } from './worldFauna/coatLight'
import { scenery } from './worldFauna/sculpt'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { MOTIF_INDEX, type CelebrationCycle } from './celebrations'

export interface FestiveKnitMaterialHandle {
  readonly material: THREE.MeshStandardNodeMaterial
  applyCelebration(cycle: CelebrationCycle): void
  setFade?(fade: number): void
  dispose(): void
}

const PI = Math.PI

/**
 * Create a procedural zero-sampler knit material driven by the active CelebrationCycle.
 * Vertex `color` carries each garment/parcel's base yarn colour; uniforms supply the
 * contrasting celebration trim, accent, secondary, and motif index.
 *
 * When `bakedGlow` is true, vertices also carry a scalar `lit` attribute (used for warm
 * interior bounce on the compact present hut and festive tents — zero dynamic lights).
 */
export function createFestiveKnitMaterial(
  mobile: boolean,
  cycle: CelebrationCycle,
  options: { bakedGlow?: boolean } = {},
): FestiveKnitMaterialHandle {
  const uPrimary = uniform(new THREE.Color(cycle.palette.primary))
  const uSecondary = uniform(new THREE.Color(cycle.palette.secondary))
  const uAccent = uniform(new THREE.Color(cycle.palette.accent))
  const uTrim = uniform(new THREE.Color(cycle.palette.trim))
  const uGlow = uniform(new THREE.Color(cycle.palette.glow))
  const uMotif = uniform(MOTIF_INDEX[cycle.motif])

  const material = scenery(new THREE.MeshStandardNodeMaterial({
    name: options.bakedGlow ? 'Festive camp knit' : 'Festive Yeti knit',
    roughness: .93,
    metalness: 0,
    side: THREE.DoubleSide,
  }), mobile)
  useAnimalLight(material)

  const coord = uv()
  // 16 stitches per horizontal repeat, 22 knitted rows vertically (matching handcrafted knit scale).
  const sU = coord.x.mul(16)
  const sV = coord.y.mul(22)

  // V-shaped hand-knitted stitch relief, smoothly faded via fwidth at distance (zero moire).
  const cellX = fract(sU).sub(.5).abs().mul(2)
  const cellY = fract(sV.add(cellX.mul(.44)))
  const stitchY = sin(cellY.mul(PI)).max(0).pow(.55)
  const stitchX = sin(cellX.mul(.86).add(.07).mul(PI)).max(0).pow(.45)
  const strand = stitchY.mul(stitchX)
  const span = vec2(sU, sV).fwidth()
  const footprint = span.x.max(span.y)
  const detailFade = float(1).sub(smoothstep(.35, 1.05, footprint))
  const knitLight = mix(float(.93), strand.mul(.44).add(.72), detailFade)

  // Quantised stitch-grid coordinates give crisp hand-knitted stair-step edges to every motif.
  const qU = floor(sU).add(.5).div(16)
  const qV = floor(sV).add(.5).div(22)

  const baseCol = attribute('color', 'vec3')
  // Choose contrasting yarn colours automatically when a garment's base colour is pale/cream.
  const baseLuma = baseCol.x.mul(.299).add(baseCol.y.mul(.587)).add(baseCol.z.mul(.114))
  const paleBase = smoothstep(.46, .66, baseLuma)
  const contrastLight = mix(uTrim, uPrimary, paleBase)
  const contrastBright = mix(uAccent, uSecondary, paleBase.mul(.45))

  // Ribbed hem & collar borders (v < 0.13 or v > 0.87).
  const inRib = smoothstep(.145, .115, qV).max(smoothstep(.855, .885, qV))
  const ribStripe = smoothstep(.25, .75, fract(floor(sU).mul(.5)))
  const ribMask = inRib.mul(ribStripe).mul(.72)

  // Crisp horizontal Fair Isle framing lines just inside hem & collar.
  const frameLine = smoothstep(.038, .016, abs(qV.sub(.175)))
    .max(smoothstep(.038, .016, abs(qV.sub(.825))))

  // Upper & lower dotted bead rows (v ≈ 0.25 and v ≈ 0.75).
  const inBeadRow = smoothstep(.045, .02, abs(qV.sub(.255)))
    .max(smoothstep(.045, .02, abs(qV.sub(.745))))
  const beadCol = smoothstep(.32, .18, abs(fract(qU.mul(4)).sub(.5)))
  const beadMask = inBeadRow.mul(beadCol)

  // Central cultural motif band (v ∈ [0.30, 0.70]).
  const cu = fract(qU).sub(.5).mul(2)
  const cv = qV.sub(.5).div(.22)
  const inBand = smoothstep(1.12, .92, abs(cv))
  const dDiamond = abs(cu).add(abs(cv))
  const dSquare = max(abs(cu), abs(cv))
  const dCross = min(abs(cu), abs(cv))

  // Pattern A: 8-point snow star / geometric star & stepped mountain chevron (Solstice, Hanukkah, Eid).
  const starArms = smoothstep(.26, .14, dCross).mul(smoothstep(.82, .62, dSquare))
  const starDiag = smoothstep(.18, .08, abs(abs(cu).sub(abs(cv)))).mul(smoothstep(.95, .72, dDiamond))
  const peaks = smoothstep(.18, .08, abs(cv.add(.35).sub(abs(cu).mul(.85))))
  const patternStar = starArms.max(starDiag.mul(.85)).max(peaks.mul(.7))

  // Pattern B: Flowing aurora / lantern cloud wave + fret diamonds (Lunar New Year, Obon, Mid-Autumn).
  const waveCenter = sin(qU.mul(PI * 2)).mul(.42).add(sin(qU.mul(PI * 4).add(1.1)).mul(.18))
  const waveRibbon = smoothstep(.26, .12, abs(cv.sub(waveCenter)))
  const lanternDiamond = smoothstep(.16, .06, abs(dDiamond.sub(.72)))
  const patternWave = waveRibbon.max(lanternDiamond)

  // Pattern C: Marigold / lotus / sunburst medallion rosette (Diwali, Holi, Vesak, Nowruz, Midsummer, Dia de los Muertos).
  const rosetteRing = smoothstep(.18, .07, abs(dDiamond.sub(.78)))
  const rosetteCore = smoothstep(.38, .22, dDiamond)
  const petalWave = smoothstep(.22, .10, abs(cv.sub(sin(qU.mul(PI * 4)).mul(.45))))
  const patternRosette = rosetteRing.max(petalWave.mul(.85))

  // Smoothly select cultural motif family from uMotif (0=solstice, 1=lantern, 2=marigold, 3=bloom, 4=crescent, 5=lotus, 6=sunburst, 7=cempasuchil).
  const isWave = smoothstep(.5, .9, uMotif).mul(smoothstep(1.9, 1.1, uMotif))
  const isRosette = smoothstep(1.5, 2.1, uMotif).mul(smoothstep(3.9, 3.1, uMotif))
    .max(smoothstep(4.5, 5.1, uMotif))
  const centralPrimary = mix(mix(patternStar, patternWave, isWave), patternRosette, isRosette).mul(inBand)
  const centralAccent = mix(
    smoothstep(.34, .18, dDiamond),
    rosetteCore.max(smoothstep(.22, .10, abs(cv.sub(waveCenter.negate())))),
    isWave.max(isRosette),
  ).mul(inBand)

  const lightMask = frameLine.max(centralPrimary).max(ribMask.mul(.65)).clamp()
  const brightMask = beadMask.max(centralAccent).max(ribMask.mul(.35)).clamp()

  const knitted = mix(mix(baseCol, contrastLight, lightMask), contrastBright, brightMask).mul(knitLight)
  material.colorNode = knitted

  const uFade = options.bakedGlow ? uniform(1) : null
  if (uFade) {
    // Cheap warm interior emissive bounce driven by a per-vertex `lit` scalar (zero dynamic lights).
    material.emissiveNode = knitted.mul(uGlow).mul(attribute('lit', 'float')).mul(1.85).mul(uFade)
    material.maskNode = lodDitherKeep(uFade)
  }

  function applyCelebration(next: CelebrationCycle): void {
    uPrimary.value.setHex(next.palette.primary)
    uSecondary.value.setHex(next.palette.secondary)
    uAccent.value.setHex(next.palette.accent)
    uTrim.value.setHex(next.palette.trim)
    uGlow.value.setHex(next.palette.glow)
    uMotif.value = MOTIF_INDEX[next.motif]
  }

  return {
    material,
    applyCelebration,
    setFade(fade: number) { if (uFade) uFade.value = THREE.MathUtils.clamp(fade, 0, 1) },
    dispose() { material.dispose() },
  }
}
