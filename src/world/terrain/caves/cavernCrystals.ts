/**
 * The shared procedural material of the grotto and sea cave sanctums (#705, #724).
 *
 * One pipeline serves both crystalline sanctums (`crystalAttr.w = 0`) and the coastal grotto
 * Glow-Worm Sky (`crystalAttr.w = 1`: hanging luminous silk threads and constellation beads that
 * dim to ~15% under vehicle headlights and bloom to 100% when lamps are switched off).
 *
 * The cave's own mineral finds live in caveFinds.ts (#724).
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraPosition, float, instanceColor, max, mix, normalView, positionViewDirection,
  positionWorld, pow, renderGroup, sin, smoothstep, time, uniform, vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { headlightCones } from '../../../vehicles/effects/cones'
import { headlightBrightness, headlightsEnabled } from '../../../vehicles/effects/headlights'
import { applyCurve } from '../../curve'
import { caveSurfaceMinimumAt } from '../../sky/terminatorNodes'
import { bioSwell, nightVisNode } from '../bioGlow'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import { waterSeaCaveGlow } from './seaCaveLayout'

/** Dimming floor while vehicle lamps are on (~15%); full 1.0 bloom when lamps are switched off. */
export const GLOW_WORM_DIM_FACTOR = 0.15

/** 0 while vehicle headlights/beams are on, 1 when lamps are switched off. */
export function glowWormLampsTarget(): number {
  const lampsActive = (headlightsEnabled.value || headlightCones.value > 0) && headlightBrightness.value > 0
  return lampsActive ? 0 : 1
}

let lampsOffEased = glowWormLampsTarget()
let lampsOffLastMs = NaN

/** Advance the glow-worm sky's smooth headlight-dimming / lamps-off bloom envelope. */
export function stepGlowWormLampsOff(dtSeconds?: number): number {
  const target = glowWormLampsTarget()
  if (!Number.isFinite(lampsOffEased)) lampsOffEased = target
  const dt = dtSeconds !== undefined
    ? (Number.isFinite(dtSeconds) ? Math.max(0, Math.min(0.25, dtSeconds)) : 0)
    : (() => {
        const now = typeof performance !== 'undefined' ? performance.now() : 0
        const raw = Number.isFinite(lampsOffLastMs) ? (now - lampsOffLastMs) * 0.001 : 1 / 60
        lampsOffLastMs = now
        return Number.isFinite(raw) ? Math.max(0, Math.min(0.1, raw)) : 0
      })()
  const k = 1 - Math.exp(-dt * 1.8)
  lampsOffEased += (target - lampsOffEased) * k
  if (Math.abs(target - lampsOffEased) < 1e-4) lampsOffEased = target
  glowWormLampsOffUniform.value = lampsOffEased
  return lampsOffEased
}

/** Reset the glow-worm lamps-off envelope (used in tests for deterministic checks). */
export function resetGlowWormLampsOff(value = glowWormLampsTarget()): void {
  const safe = Number.isFinite(value) ? value : glowWormLampsTarget()
  lampsOffEased = Math.max(0, Math.min(1, safe))
  lampsOffLastMs = NaN
  glowWormLampsOffUniform.value = lampsOffEased
}

/** Shared render-group uniform: 0 with lamps on (dimmed ~15%), 1 with lamps off (full bloom). */
export const glowWormLampsOffUniform = uniform(lampsOffEased).setGroup(renderGroup).onRenderUpdate((): number =>
  stepGlowWormLampsOff(),
)

/**
 * Shared procedural TSL material for all instanced grotto sanctums in a world (1 pipeline total).
 * Crisp low-roughness faceted surfaces sparkle under vehicle headlights and cave bounce light,
 * while Glow-Worm Sky strands (`crystalAttr.w = 1`) glow with slow organic bioluminescence that
 * answers vehicle headlights.
 */
export function createCavernCrystalMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.14, metalness: 0.12 })
  mat.name = 'cavern-crystals'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.90)

  const vShade = attribute('color', 'vec3')
  const instCol = vec3(instanceColor)
  // Crystal sanctums: (heightAlongSpire, facetVar, isCollar, 0).
  // Glow-Worm Sky:    (emissiveAmount, swellPhase, isSilk, 1).
  const cryAttr = attribute('crystalAttr', 'vec4')
  const isGlowWorm = cryAttr.w.clamp(0, 1)
  const isCrystal = float(1).sub(cryAttr.z).clamp(0, 1)

  // Safe Fresnel (clamped base >= 1e-5 so pow never yields NaN on WebGL 2 or WGSL).
  const ndotv = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const fresnel = pow(max(float(1).sub(ndotv), float(1e-5)), float(3))

  mat.colorNode = skipInNormalsPrePass(Fn(() => {
    // No instanceColor here: three 0.187's NodeMaterial multiplies the diffuse colour by an
    // InstancedMesh's instanceColor itself (setupDiffuseColor), so reading it here too tinted the
    // faces twice (#728, #724). The emissive below is not multiplied for us and reads it once.
    const mineralCol = vShade.mul(float(0.95).add(cryAttr.y.mul(0.60)).add(fresnel.mul(0.55)))
    const crystalCol = mix(vShade, mineralCol, isCrystal)
    return mix(crystalCol, vShade, isGlowWorm)
  })(), vec3(0.5))

  mat.roughnessNode = skipInNormalsPrePass(Fn(() => {
    const crystalRough = mix(float(0.20), float(0.06), cryAttr.x).clamp(0.06, 0.28)
    const sanctumRough = mix(float(0.88), crystalRough, isCrystal)
    return mix(sanctumRough, float(0.4), isGlowWorm)
  })(), float(0.8))

  mat.metalnessNode = skipInNormalsPrePass(Fn(() => {
    return mix(float(0.12), float(0), isGlowWorm)
  })(), float(0))

  const seaGlow = uniform(1).onObjectUpdate(({ object }) => (object?.userData.isSeaCave ? waterSeaCaveGlow.value : 1))

  // Subtle jewel-like inner mineral refraction glow for crystal sanctums, or slow bioluminescent
  // ceiling constellation glow for Glow-Worm Sky (dimming to ~15% under headlights, blooming to
  // 100% when lamps turn off). Both read `instCol` strictly once (#728) and keep `#715` least light.
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const dCam = positionWorld.sub(cameraPosition)
    const dSq = dCam.dot(dCam)
    const distFade = float(1).sub(smoothstep(160 * 160, 260 * 260, dSq))
    const coreGrad = smoothstep(0.14, 0.96, cryAttr.x)
    const pulse = sin(time.mul(0.55).add(positionWorld.x.mul(0.31)).add(positionWorld.z.mul(0.27))).mul(0.14).add(0.92)
    const rim = fresnel.mul(0.62).add(coreGrad.mul(0.38)).add(cryAttr.y.mul(0.22))
    const crystalLevel = rim.mul(pulse).mul(isCrystal).mul(distFade).mul(seaGlow).mul(1.05)

    // Glow-Worm Sky: faint by day, alive from dusk; each bead swells on its own seeded rhythm;
    // dims to ~15% under vehicle headlights and blooms to 100% when lamps are switched off.
    const gwNight = mix(float(0.3), float(1), nightVisNode)
    const gwSwell = bioSwell(cryAttr.y).mul(0.7).add(0.3)
    const gwFade = float(1).sub(smoothstep(40 * 40, 90 * 90, dSq))
    const gwLamps = mix(float(GLOW_WORM_DIM_FACTOR), float(1), glowWormLampsOffUniform)
    const gwLevel = cryAttr.x.mul(gwSwell).mul(gwLamps).mul(gwNight).mul(gwFade).mul(seaGlow).min(1.2)

    const level = mix(crystalLevel, gwLevel, isGlowWorm)
    // Never fully black in the dark (#715): the same least light as the rock round it.
    return instCol.mul(level).add(caveSurfaceMinimumAt(positionWorld))
  })(), vec3(0))

  applyCurve(mat)
  return mat
}
