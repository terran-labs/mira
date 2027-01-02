/**
 * Shared Warm Martian Sandstone, Alabaster Titanium, Emerald Canopy & Amber/Teal Night Glow
 * palette and pure procedural TSL material factories for the Mars Metropolis (#2086).
 *
 * Invariants held here:
 *  - Zero bitmap textures and zero extra samplers (`tests/ops/no-bitmaps.test.ts`).
 *  - Every material bends with the round planet (`applyCurve` from `../../curve`).
 *  - Every material keeps `material.fog = true` so shared atmosphere fog (`atmosphere.ts`) runs once per segment.
 *  - Night lighting derives cleanly from `nightLevel` (`../baseNight`) via shared uniforms (zero mid-play shader builds).
 *  - Transparent glazing & canal surfaces provide tracked `registerAcrossWater` / `unregisterAcrossWater` helpers
 *    (`tests/water/transparent-water-sort-736.test.ts`).
 */
import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  clamp,
  cos,
  dot,
  float,
  mix,
  mx_noise_float,
  normalLocal,
  normalView,
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl'
import { applyCurve } from '../../curve'
import { registerAcrossWater, unregisterAcrossWater, type AcrossWaterMode } from '../../water/acrossSurface'
import { WINDOW_WARMTH, nightLevel } from '../baseNight'
import type { MetropolisPalette, MetropolisSharedMaterials } from './types'

export { nightLevel }

/**
 * Locked Owner Palette A:
 * Warm Martian Sandstone + Alabaster Titanium + Sintered Basalt + Emerald Flora + Amber/Teal Night Glow.
 */
export const MARS_METROPOLIS_PALETTE: MetropolisPalette = {
  id: 'helios-grand-synthesis',
  label: 'Warm Martian Sandstone & Alabaster Titanium',
  warmSandstone: 0xc67e54,
  sandstoneShadow: 0x8a4d32,
  alabasterTitanium: 0xeee8de,
  titaniumTrim: 0xd6c7b2,
  sinteredBasalt: 0x3b3330,
  emeraldCanopy: 0x3e8c4b,
  emeraldShade: 0x225a35,
  emeraldHighlight: 0x6ca853,
  warmAmberGlow: 0xffba5c,
  restrainedCyanRail: 0x56d8e6,
  conservatoryGlass: 0xb6e2e8,
  solarCollector: 0x20354e,
  canalWater: 0x2c8a84,
} as const

/**
 * Encoded material finish roles written into vertex attribute `aSurface.w` (0..1 normalized or integer role).
 * Keeps the entire multi-zone Metropolis within a tiny handful of shared GPU pipelines.
 */
export const METROPOLIS_ROLE = {
  sandstone: 0.0,
  alabaster: 1.0,
  basalt: 2.0,
  emerald: 3.0,
  amberGlow: 4.0,
  cyanGlow: 5.0,
  solar: 6.0,
  titaniumTrim: 7.0,
} as const

export type MetropolisRoleId = (typeof METROPOLIS_ROLE)[keyof typeof METROPOLIS_ROLE]

/** Convert a 24-bit hex colour into linear RGB `[r, g, b]` matching Three.js vertex colour math. */
const _tmpColor = new THREE.Color()
export function hexToLinearRgb(hex: number): readonly [number, number, number] {
  _tmpColor.setHex(hex)
  return [_tmpColor.r, _tmpColor.g, _tmpColor.b] as const
}

/** Pack per-vertex surface properties `(roughness, metalness, emissiveGain, roleId)` for `aSurface`. */
export function packMetropolisSurface(
  roughness: number,
  metalness: number,
  emissiveGain: number,
  role: MetropolisRoleId,
): readonly [number, number, number, number] {
  return [roughness, metalness, emissiveGain, role] as const
}

/** Convert world daylight (`0` night .. `1` noon) into Metropolis night factor (`0` day .. `1` night). */
export function metropolisNightFromDaylight(daylight: number): number {
  return nightLevel(daylight)
}

/**
 * Create the shared procedural TSL materials for Lanes 1–5.
 * Zero textures, zero samplers, curved onto the round planet, fogged with shared atmosphere.
 */
export function createMetropolisMaterials(
  palette: MetropolisPalette = MARS_METROPOLIS_PALETTE,
): MetropolisSharedMaterials {
  const nightUniform = uniform(0)
  const clockUniform = uniform(0)
  const trackedTransparent = new Set<THREE.Object3D>()

  // 1. Shared opaque architectural solid material (Sandstone, Alabaster Titanium, Basalt, Windows, Solar)
  const solid = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
  })
  solid.name = 'mars-metropolis-solid'
  solid.fog = true
  solid.vertexColors = false
  solid.shadowSide = THREE.FrontSide

  const sColor = attribute('color', 'vec3')
  const sSurf = attribute('aSurface', 'vec4') // x=roughness, y=metalness, z=emissiveGain, w=roleId
  const sRole = sSurf.w

  // Procedural world-space mineral stratification & micro-grain (zero textures).
  const wp = positionWorld
  const strataWave = sin(wp.y.mul(1.85).add(mx_noise_float(wp.mul(0.085)).mul(2.4))).mul(0.5).add(0.5)
  const fineGrain = mx_noise_float(wp.mul(0.62)).mul(0.08)
  const isSandstone = smoothstep(0.5, 0.0, abs(sRole.sub(METROPOLIS_ROLE.sandstone)))
  const isBasalt = smoothstep(0.5, 0.0, abs(sRole.sub(METROPOLIS_ROLE.basalt)))
  const isAmber = smoothstep(0.5, 0.0, abs(sRole.sub(METROPOLIS_ROLE.amberGlow)))
  const isCyan = smoothstep(0.5, 0.0, abs(sRole.sub(METROPOLIS_ROLE.cyanGlow)))
  const isSolar = smoothstep(0.5, 0.0, abs(sRole.sub(METROPOLIS_ROLE.solar)))

  // Warm sandstone carries gentle horizontal Martian sediment banding; basalt carries subtle matte grit.
  const sandstoneTone = sColor.mul(mix(float(0.88), float(1.09), strataWave).add(fineGrain))
  const basaltTone = sColor.mul(float(1.0).add(fineGrain.mul(1.15)))
  const solarGrid = sin(positionLocal.x.mul(3.2)).mul(sin(positionLocal.z.mul(3.2))).abs()
  const solarTone = sColor.mul(mix(float(0.84), float(1.14), smoothstep(0.1, 0.9, solarGrid)))

  let solidColor = mix(sColor, sandstoneTone, isSandstone)
  solidColor = mix(solidColor, basaltTone, isBasalt)
  solidColor = mix(solidColor, solarTone, isSolar)

  // Subtle architectural bevel rim highlight on crisp edges & alabaster titanium ribs.
  const ndvSolid = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const edgeSheen = pow(float(1.0).sub(ndvSolid), 3.0)
  const isAlabaster = smoothstep(0.5, 0.0, abs(sRole.sub(METROPOLIS_ROLE.alabaster)))
  solid.colorNode = solidColor.add(vec3(0.055, 0.052, 0.048).mul(edgeSheen).mul(isAlabaster))

  const roughVar = sSurf.x.add(fineGrain.mul(isSandstone.add(isBasalt).mul(0.5)))
  solid.roughnessNode = clamp(roughVar, 0.14, 0.96)
  solid.metalnessNode = clamp(sSurf.y, 0.0, 0.92)

  // Night-gated warm amber windows & restrained cyan guide strips (calm by day, rich after dusk).
  const slowPulse = sin(clockUniform.mul(0.75).add(wp.x.mul(0.04)).add(wp.z.mul(0.04))).mul(0.08).add(0.92)
  const dayGlow = float(0.18)
  const nightBoost = mix(dayGlow, float(1.55), nightUniform)
  const amberEmit = sColor.mul(isAmber).mul(sSurf.z).mul(nightBoost).mul(slowPulse)
  const cyanEmit = sColor.mul(isCyan).mul(sSurf.z).mul(mix(float(0.22), float(1.25), nightUniform))
  const generalEmit = sColor.mul(sSurf.z).mul(float(1.0).sub(isAmber).sub(isCyan).max(0.0)).mul(mix(float(0.15), float(1.1), nightUniform))
  solid.emissiveNode = amberEmit.add(cyanEmit).add(generalEmit)
  applyCurve(solid)

  // 2. Shared Calatrava Gateway Arch & Sculpted Canyon Tunnel Vault material
  const arch = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
  })
  arch.name = 'mars-metropolis-arch'
  arch.fog = true
  arch.vertexColors = false
  arch.shadowSide = THREE.FrontSide

  const aColor = attribute('color', 'vec3')
  const aSurf = attribute('aSurface', 'vec4')
  const aRole = aSurf.w

  const aSandstone = smoothstep(0.5, 0.0, abs(aRole.sub(METROPOLIS_ROLE.sandstone)))
  const aAlabaster = smoothstep(0.5, 0.0, abs(aRole.sub(METROPOLIS_ROLE.alabaster)))
  const aBasalt = smoothstep(0.5, 0.0, abs(aRole.sub(METROPOLIS_ROLE.basalt)))
  const aAmber = smoothstep(0.5, 0.0, abs(aRole.sub(METROPOLIS_ROLE.amberGlow)))
  const aCyan = smoothstep(0.5, 0.0, abs(aRole.sub(METROPOLIS_ROLE.cyanGlow)))

  // Warm layered sandstone striations on canyon abutments + machined panel seam sheen on titanium ribs.
  const archStrata = sin(wp.y.mul(2.1).add(mx_noise_float(wp.mul(0.07)).mul(2.8))).mul(0.5).add(0.5)
  const archGrain = mx_noise_float(wp.mul(0.55)).mul(0.065)
  const ndvArch = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const archFresnel = pow(float(1.0).sub(ndvArch), 2.8)

  let archColor = aColor
  archColor = mix(archColor, aColor.mul(mix(float(0.86), float(1.10), archStrata).add(archGrain)), aSandstone)
  archColor = mix(archColor, aColor.mul(float(1.0).add(archGrain)), aBasalt)
  archColor = archColor.add(vec3(0.07, 0.066, 0.06).mul(archFresnel).mul(aAlabaster))

  arch.colorNode = archColor
  arch.roughnessNode = clamp(aSurf.x.add(archGrain.mul(aSandstone.add(aBasalt).mul(0.6))), 0.18, 0.94)
  arch.metalnessNode = clamp(aSurf.y, 0.0, 0.85)

  // Illuminated vault soffit strips & arch accent channels glow warmly at dusk/night, never harsh at noon.
  const archAmberEmit = aColor.mul(aAmber).mul(aSurf.z).mul(mix(float(0.16), float(1.45), nightUniform))
  const archCyanEmit = aColor.mul(aCyan).mul(aSurf.z).mul(mix(float(0.20), float(1.20), nightUniform))
  arch.emissiveNode = archAmberEmit.add(archCyanEmit)
  applyCurve(arch)

  // 3. Shared Conservatory & Arch Skylight Crystalline Glazing (transparent, registered via acrossSurface)
  const glass = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  glass.name = 'mars-metropolis-glass'
  glass.fog = true
  glass.vertexColors = false
  glass.forceSinglePass = true

  const glassBase = new THREE.Color(palette.conservatoryGlass)
  const glassTint = vec3(glassBase.r, glassBase.g, glassBase.b)
  const ndvGlass = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const glassFresnel = pow(float(1.0).sub(ndvGlass), 2.35)
  const interiorVary = sin(wp.x.mul(0.18).add(wp.z.mul(0.15)).add(wp.y.mul(0.26))).mul(0.22).add(0.78)
  const glassWarmth = nightUniform.mul(interiorVary)

  const dayGlassColor = mix(glassTint.mul(0.86), vec3(0.97, 0.99, 1.0), glassFresnel.mul(0.42))
  glass.colorNode = mix(dayGlassColor, WINDOW_WARMTH, glassWarmth.mul(0.48))
  glass.roughnessNode = float(0.16)
  glass.metalnessNode = float(0.08)
  glass.emissiveNode = glassTint.mul(glassFresnel.mul(0.15).add(0.03))
    .add(WINDOW_WARMTH.mul(glassWarmth.mul(0.58)))
  glass.opacityNode = clamp(glassFresnel.mul(0.46).add(0.14).add(glassWarmth.mul(0.10)), 0.12, 0.74)
  applyCurve(glass)

  // 4. Shared Emerald Solarpunk Canopy Foliage material
  const foliage = new THREE.MeshStandardNodeMaterial({
    side: THREE.DoubleSide,
  })
  foliage.name = 'mars-metropolis-foliage'
  foliage.fog = true
  foliage.vertexColors = false
  foliage.shadowSide = THREE.FrontSide

  const fColor = attribute('color', 'vec3')
  const leafPatch = mx_noise_float(wp.mul(0.32)).mul(0.14)
  const crownLift = smoothstep(-0.2, 0.85, normalLocal.y).mul(0.12)
  foliage.colorNode = fColor.mul(float(0.94).add(leafPatch).add(crownLift))
  foliage.roughnessNode = float(0.78)
  foliage.metalnessNode = float(0.0)
  // Very subtle warm architectural uplighting on garden canopies after dusk so terraces never turn pitch black.
  foliage.emissiveNode = fColor.mul(vec3(0.14, 0.11, 0.06)).mul(nightUniform)
  applyCurve(foliage)

  // 5. Shared Emerald-Teal Bio-Canal Water material (transparent, registered via acrossSurface)
  const water = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  })
  water.name = 'mars-metropolis-canal-water'
  water.fog = true
  water.vertexColors = false
  water.forceSinglePass = true

  const canalBase = new THREE.Color(palette.canalWater)
  const canalTint = vec3(canalBase.r, canalBase.g, canalBase.b)
  const rippleA = sin(wp.x.mul(1.15).add(wp.z.mul(0.85)).add(clockUniform.mul(1.35)))
  const rippleB = cos(wp.x.mul(0.78).sub(wp.z.mul(1.22)).sub(clockUniform.mul(1.05)))
  const shimmer = rippleA.mul(rippleB).mul(0.5).add(0.5)
  const ndvWater = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const waterFresnel = pow(float(1.0).sub(ndvWater), 2.6)

  water.colorNode = mix(canalTint.mul(0.82), vec3(0.78, 0.94, 0.92), clamp(waterFresnel.mul(0.45).add(shimmer.mul(0.16)), 0.0, 1.0))
  water.roughnessNode = float(0.11)
  water.metalnessNode = float(0.05)
  water.emissiveNode = canalTint.mul(shimmer.mul(0.08).add(0.02))
    .add(WINDOW_WARMTH.mul(shimmer.mul(0.14).mul(nightUniform)))
  water.opacityNode = clamp(waterFresnel.mul(0.32).add(0.56), 0.50, 0.88)
  applyCurve(water)

  const registerTransparent = (mesh: THREE.Object3D, mode: AcrossWaterMode = 'above'): void => {
    trackedTransparent.add(mesh)
    registerAcrossWater(mesh, mode)
  }

  const unregisterTransparent = (mesh: THREE.Object3D): void => {
    trackedTransparent.delete(mesh)
    unregisterAcrossWater(mesh)
  }

  const update = (dt: number, night: number, roomTimeSec: number): void => {
    const safeNight = Number.isFinite(night) ? Math.max(0, Math.min(1, night)) : 0
    nightUniform.value = safeNight
    if (Number.isFinite(roomTimeSec) && roomTimeSec >= 0) {
      clockUniform.value = roomTimeSec
    } else if (Number.isFinite(dt) && dt > 0) {
      clockUniform.value += dt
    }
  }

  const dispose = (): void => {
    for (const mesh of trackedTransparent) unregisterAcrossWater(mesh)
    trackedTransparent.clear()
    solid.dispose()
    arch.dispose()
    glass.dispose()
    foliage.dispose()
    water.dispose()
  }

  return {
    palette,
    solid,
    arch,
    glass,
    foliage,
    water,
    nightUniform,
    clockUniform,
    registerTransparent,
    unregisterTransparent,
    update,
    dispose,
  }
}
