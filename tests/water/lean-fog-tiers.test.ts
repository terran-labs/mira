import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import type RAPIER from '@dimforge/rapier3d-compat'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Underwater } from '../../src/world/water/underwater'
import {
  fogSourceRgb,
  hazeDepth,
  hazeTintAmount,
  hazeTintB,
  hazeTintG,
  hazeTintR,
  heightFog,
  leanAirTransmittance,
  tintFogColor,
  weatherFog,
} from '../../src/world/weather/fog'
import { HORIZON_BALANCED_A } from '../../src/world/weather/horizonBlend'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { createFallMaterial } from '../../src/world/water/falls'
import { createOpaqueStoneMaterial } from '../../src/world/terrain/BenthicReef'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { generateTerrain } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { CrabBurrows } from '../../src/world/terrain/CrabBurrows'
import { BURROW_BANK, BURROW_EARTH } from '../../src/world/terrain/burrowShade'
import { Grottos } from '../../src/world/terrain/Grottos'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { MarsPebbles } from '../../src/world/terrain/MarsPebbles'
import { LavaBankRocks } from '../../src/world/terrain/LavaBankRocks'
import { caveRockGeometry, createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createArchitecturalSolidMaterial } from '../../src/world/terrain/MonumentSystem'
import { createGeodesicGlassMaterial, createSpaceBaseSolidMaterial } from '../../src/world/architecture/biosphereFx'
import { headlampMaterial } from '../../src/vehicles/effects/headlampOptics'
import { applyShowroom } from '../../src/vehicles/skins/showroom'
import { params } from '../../shared/params'
import { qualityProfile, vehicleShading } from '../../src/core/quality'
import { shaderScopeErrors } from '../lib/shaderScope'

describe('distance fog source blending', () => {
  class Channel {
    constructor(readonly value: number) {}
    mul(other: Channel | number): Channel {
      return new Channel(this.value * (typeof other === 'number' ? other : other.value))
    }
    add(other: Channel): Channel { return new Channel(this.value + other.value) }
  }

  it('adds the air once for the coverage replaced by each blend mode', () => {
    const air = { transmit: new Channel(0.5), inscatter: new Channel(0.2) }
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true })
    const coverage = 0.25
    const clearSource = 0.8
    const source = { rgb: new Channel(clearSource), a: coverage }
    const background = 0.4 * 0.5 + 0.2
    const mixedInAir = (clearSource * coverage + 0.4 * (1 - coverage)) * 0.5 + 0.2
    const straight = fogSourceRgb(source, air, material).value * coverage + background * (1 - coverage)
    expect(straight).toBeCloseTo(mixedInAir)

    material.blending = THREE.CustomBlending
    material.blendSrc = THREE.OneFactor
    material.blendDst = THREE.OneMinusSrcAlphaFactor
    const covered = fogSourceRgb({ rgb: new Channel(clearSource * coverage), a: coverage }, air, material).value
    expect(covered + background * (1 - coverage)).toBeCloseTo(mixedInAir)
    expect(fogSourceRgb({ rgb: new Channel(0), a: 0 }, air, material).value).toBe(0)

    material.blending = THREE.AdditiveBlending
    const additive = fogSourceRgb(source, air, material).value * coverage + background
    expect(additive).toBeCloseTo((0.4 + clearSource * coverage) * 0.5 + 0.2)
    material.dispose()
  })
})

function buildWithFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
  liquid: 'water' | null = 'water',
): { vertex: string; fragment: string; usesFogBankMap: boolean } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  const terrain = {
    size: 2048,
    heightAt: () => -20,
    liquidKindAt: () => liquid,
    liquidHeightAt: () => (liquid ? 0 : -1000),
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogBankTexture = banks.input.map.value as THREE.Texture
  const fogColor = uniform(new THREE.Color(0x6ea0cc))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.0002),
    {
      direction: () => sunDir,
      color: () => sunCol,
      sky: () => sky.color,
      fxColor: fogColor,
    },
    banks.input,
  )
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const underwater = new Underwater(game, terrain)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      fogNode: unknown
      build(): void
      getBindings(): Array<{ bindings: Array<{ texture?: THREE.Texture }> }>
      vertexShader: string
      fragmentShader: string
    }
    // Instanced draws ask the backend for the minimum WebGPU binding size.
    Object.assign(b, { getUniformBufferLimit: () => 65536 })
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = scene.fogNode
    b.build()
    const usesFogBankMap = b.getBindings().some(group =>
      group.bindings.some(binding => binding.texture === fogBankTexture))
    return { vertex: b.vertexShader, fragment: b.fragmentShader, usesFogBankMap }
  } finally {
    scene.remove(mesh)
    underwater.dispose()
    banks.dispose()
  }
}

describe('opt-in leanFog tiers in Underwater fogNode (#151)', () => {
  it('keeps warm earth under the same bank fog as terrain on both burrow water halves', () => {
    const holes = new CrabBurrows({ value: 1 }, 9)
    try {
      expect(Math.min(...BURROW_EARTH)).toBeGreaterThan(0)
      expect(BURROW_EARTH[0]).toBeGreaterThan(BURROW_EARTH[2])
      expect(BURROW_BANK[1]).toBeGreaterThan(BURROW_EARTH[1])
      const mat = holes.mesh.material as THREE.MeshBasicNodeMaterial
      expect(mat.fog).toBe(true)
      expect(mat.userData.airVolume).toBe(false)
      expect([mat.blending, mat.blendSrc, mat.blendDst]).toEqual([
        THREE.CustomBlending, THREE.OneFactor, THREE.OneMinusSrcAlphaFactor,
      ])
      expect(holes.beyond.material).toBe(mat)
      for (const builder of [THREE.WGSLNodeBuilder, THREE.GLSLNodeBuilder]) {
        for (const f16 of [true, false]) expect(buildWithFog(holes.mesh, builder, f16).usesFogBankMap).toBe(true)
      }
    } finally { holes.dispose() }
  })

  it('uses shared air with the existing liquid branches across WGSL f16/f32 and GLSL', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const make = (tier?: 'fx' | 'underwater' | 'vehicle', physical = false) => {
      const m = physical
        ? new THREE.MeshPhysicalNodeMaterial({ color: 0x336699, roughness: 0.4, clearcoat: 1 })
        : new THREE.MeshStandardNodeMaterial({ color: 0x336699, roughness: 0.7 })
      if (tier) m.userData.leanFog = tier
      return new THREE.Mesh(geo, m)
    }

    const fullMesh = make(undefined)
    const fxMesh = make('fx')
    const underMesh = make('underwater')
    const vehMesh = make('vehicle', true)
    const fullPhysMesh = make(undefined, true)

    try {
      const fullF16 = buildWithFog(fullMesh, THREE.WGSLNodeBuilder, true, 'water')
      const fxF16 = buildWithFog(fxMesh, THREE.WGSLNodeBuilder, true, 'water')
      const underF16 = buildWithFog(underMesh, THREE.WGSLNodeBuilder, true, 'water')
      const vehF16 = buildWithFog(vehMesh, THREE.WGSLNodeBuilder, true, 'water')
      const fullPhysF16 = buildWithFog(fullPhysMesh, THREE.WGSLNodeBuilder, true, 'water')

      const fxF32 = buildWithFog(fxMesh, THREE.WGSLNodeBuilder, false, 'water')
      const underF32 = buildWithFog(underMesh, THREE.WGSLNodeBuilder, false, 'water')
      const vehF32 = buildWithFog(vehMesh, THREE.WGSLNodeBuilder, false, 'water')

      const fxGlsl = buildWithFog(fxMesh, THREE.GLSLNodeBuilder, false, 'water')
      const underGlsl = buildWithFog(underMesh, THREE.GLSLNodeBuilder, false, 'water')
      const vehGlsl = buildWithFog(vehMesh, THREE.GLSLNodeBuilder, false, 'water')

      for (const [label, st, lang] of [
        ['full-f16', fullF16, 'wgsl'],
        ['fx-f16', fxF16, 'wgsl'],
        ['underwater-f16', underF16, 'wgsl'],
        ['vehicle-f16', vehF16, 'wgsl'],
        ['fx-f32', fxF32, 'wgsl'],
        ['underwater-f32', underF32, 'wgsl'],
        ['vehicle-f32', vehF32, 'wgsl'],
        ['fx-glsl', fxGlsl, 'glsl'],
        ['underwater-glsl', underGlsl, 'glsl'],
        ['vehicle-glsl', vehGlsl, 'glsl'],
      ] as const) {
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), label).toEqual([])
        // Tagged materials read their air from the air volume (#771); the volume reads the banks.
        expect(st.usesFogBankMap, label).toBe(label.startsWith('full'))
      }
      // The volume readers carry none of the air graph that slowed a phone's level change (#771).
      for (const st of [vehF16, vehF32, fxF16, fxF32, underF16, underF32]) {
        expect(st.fragment).not.toContain('aerialLightF16')
        expect(st.fragment).not.toContain('hazeTransmittance')
      }
      expect(fullPhysF16.fragment).toContain('aerialLightF16')

      // 'underwater' and 'vehicle' keep underwater seabed caustics + Beer-Lambert extinction; 'fx' omits caustics.
      expect(underF16.fragment).toContain('causticPatternWaves')
      expect(vehF16.fragment).toContain('causticPatternWaves')
      expect(fxF16.fragment).not.toContain('causticPatternWaves')
      expect(underF16.fragment.length).toBeGreaterThan(fxF16.fragment.length)

      // On dry worlds every tag takes the same air as the untagged material, read from the volume.
      for (const mesh of [fullMesh, underMesh, vehMesh, fxMesh]) {
        const dry = buildWithFog(mesh, THREE.WGSLNodeBuilder, true, null)
        expect(shaderScopeErrors(dry.vertex, dry.fragment, "wgsl")).toEqual([])
        expect(dry.usesFogBankMap).toBe(mesh === fullMesh)
      }
    } finally {
      geo.dispose()
      for (const m of [fullMesh, fxMesh, underMesh, vehMesh, fullPhysMesh]) (m.material as THREE.Material).dispose()
    }
  })

  it('tags production materials with the right leanFog tier and gates horizon materials to mobile', () => {
    const prevProfile = qualityProfile.value
    const fallMat = createFallMaterial()
    const stoneMat = createOpaqueStoneMaterial({ name: 'test-stone' })
    const opticsMat = headlampMaterial(uniform(1), uniform(0))
    const terrainLook = createTerrainMaterial()
    const prevShade = params.get(vehicleShading.def.id)!.value
    params.set(vehicleShading.def.id, 2)
    const root = new THREE.Group()
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const paintSrc = new THREE.MeshStandardMaterial({ color: 0x2266cc, name: 'paint' })
    paintSrc.userData.showroom = 'paint'
    const glassSrc = new THREE.MeshStandardMaterial({ color: 0x030508, transparent: true, opacity: 0.86, name: 'glass' })
    glassSrc.userData.showroom = 'trim'
    const paintMesh = new THREE.Mesh(geo, paintSrc)
    const glassMesh = new THREE.Mesh(geo, glassSrc)
    root.add(paintMesh, glassMesh)
    const disposeShowroom = applyShowroom(root, () => {}, true)
    try {
      expect(fallMat.userData.leanFog).toBe('fx')
      expect(opticsMat.userData.leanFog).toBe('fx')
      expect(stoneMat.userData.leanFog).toBe('underwater')
      expect((paintMesh.material as THREE.Material).userData.leanFog).toBe('vehicle')
      expect((glassMesh.material as THREE.Material).userData.leanFog).toBe('fx')
      expect(terrainLook.material.userData.leanFog).toBeUndefined()

      terrainLook.setLook(0, false, false, 1e6)

      // Desktop profile: horizon-spanning / terrain-welded materials stay on full planetary weatherFog.
      params.set(qualityProfile.def.id, 2) // desktop
      const deskCave = createCaveRock(terrainLook)
      const deskArch = createArchitecturalSolidMaterial()
      const deskSbSolid = createSpaceBaseSolidMaterial(uniform(0))
      const deskSbGlass = createGeodesicGlassMaterial(uniform(new THREE.Color(0x88ccff)))
      try {
        expect(deskCave.material.userData.leanFog).toBeUndefined()
        expect(deskArch.name).toBe('architectural-solid')
        expect(deskArch.userData.leanFog).toBeUndefined()
        expect(deskSbSolid.userData.leanFog).toBeUndefined()
        expect(deskSbGlass.userData.leanFog).toBeUndefined()
      } finally {
        deskCave.dispose()
        deskArch.dispose()
        deskSbSolid.dispose()
        deskSbGlass.dispose()
      }

      // Mobile profile: horizon-spanning / terrain-welded props opt into leanFog ('underwater' / 'fx').
      params.set(qualityProfile.def.id, 1) // mobile
      const cave = createCaveRock(terrainLook)
      const archSolid = createArchitecturalSolidMaterial()
      const sbSolid = createSpaceBaseSolidMaterial(uniform(0))
      const sbGlass = createGeodesicGlassMaterial(uniform(new THREE.Color(0x88ccff)))
      const caveGeo = caveRockGeometry('lean-fog-cave', {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
        volcanic: new Float32Array([0, 0, 0]),
        skin: new Float32Array([1, 0.5, 0]),
        light: new Float32Array([1, 1, 1]),
        glow: new Float32Array([0, 0, 0]),
        indices: new Uint32Array([0, 1, 2]),
      })
      const archGeo = new THREE.BoxGeometry(1, 1, 1)
      archGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(archGeo.attributes.position.count * 3), 3))
      archGeo.setAttribute('surf', new THREE.BufferAttribute(new Float32Array(archGeo.attributes.position.count * 3), 3))
      const caveMesh = new THREE.Mesh(caveGeo, cave.material)
      const archMesh = new THREE.Mesh(archGeo, archSolid)
      try {
        expect(cave.material.userData.leanFog).toBe('underwater')
        expect(archSolid.name).toBe('architectural-solid')
        expect(archSolid.userData.leanFog).toBe('underwater')
        expect(sbSolid.userData.leanFog).toBe('underwater')
        expect(sbGlass.userData.leanFog).toBe('fx')

        for (const [label, mesh] of [['cave-rock', caveMesh], ['architectural-solid', archMesh]] as const) {
          const shader = buildWithFog(mesh, THREE.WGSLNodeBuilder, true, 'water')
          expect(shaderScopeErrors(shader.vertex, shader.fragment, 'wgsl'), label).toEqual([])
          // Cave walls keep the per-pixel air; a monument reads the air volume (#771).
          expect(shader.usesFogBankMap, label).toBe(label === 'cave-rock')
          expect(shader.fragment).toContain('causticPatternWaves')
        }
      } finally {
        caveGeo.dispose()
        archGeo.dispose()
        cave.dispose()
        archSolid.dispose()
        sbSolid.dispose()
        sbGlass.dispose()
      }
    } finally {
      disposeShowroom()
      geo.dispose()
      paintSrc.dispose()
      glassSrc.dispose()
      fallMat.dispose()
      stoneMat.dispose()
      opticsMat.dispose()
      terrainLook.dispose()
      params.set(vehicleShading.def.id, prevShade)
      params.set(qualityProfile.def.id, prevProfile)
    }
  })

  it('gates land flora and rock props (Grottos, groundcover, MarsRocks, MarsPebbles, LavaBankRocks) to mobile (#681)', () => {
    const prevProfile = qualityProfile.value
    const prevGrottos = params.get('world.grottos')?.value
    const settings = defaultTerrainSettings()
    settings.look = 2 // Alpine (non-Mars, has groundcover layers)
    const sampler = new HeightSampler(generateTerrain(3, settings))
    const camera = new THREE.PerspectiveCamera()
    const fakeWorld = {} as unknown as RAPIER.World

    const buildAll = () => {
      const scene = new THREE.Scene()
      const grottos = new Grottos(scene, fakeWorld, sampler, camera, () => -10, () => false)
      const cover = new GroundCover(scene, sampler, camera)
      cover.update()
      const marsRocks = new MarsRocks(scene, fakeWorld, sampler, camera, false)
      const marsPebbles = new MarsPebbles(scene, sampler, camera)
      const lavaBankRocks = new LavaBankRocks(scene)
      const grottoMat = (grottos as unknown as { material: THREE.Material }).material
      const coverMats = [...(cover as unknown as { material: Iterable<THREE.Material> }).material]
      const marsRockMat = (marsRocks as unknown as { material: THREE.Material }).material
      const marsPebbleMat = (marsPebbles as unknown as { material: THREE.Material }).material
      const lavaBankMat = (lavaBankRocks as unknown as { material: THREE.Material }).material
      return {
        grottoMat,
        coverMats,
        marsRockMat,
        marsPebbleMat,
        lavaBankMat,
        dispose() {
          grottos.dispose()
          cover.dispose()
          marsRocks.dispose()
          marsPebbles.dispose()
          lavaBankRocks.dispose()
        },
      }
    }

    try {
      if (prevGrottos !== undefined) params.set('world.grottos', 0)

      // Desktop: all five land flora/rock props stay on full heightFog (leanFog undefined) for exact terrain parity.
      params.set(qualityProfile.def.id, 2)
      const desk = buildAll()
      try {
        expect(desk.grottoMat.userData.leanFog).toBeUndefined()
        expect(desk.coverMats.length).toBeGreaterThan(0)
        for (const m of desk.coverMats) expect(m.userData.leanFog).toBeUndefined()
        expect(desk.marsRockMat.userData.leanFog).toBeUndefined()
        expect(desk.marsPebbleMat.userData.leanFog).toBeUndefined()
        expect(desk.lavaBankMat.userData.leanFog).toBeUndefined()
      } finally {
        desk.dispose()
      }

      // Mobile: land flora/rock props opt into height-aware leanFog ('fx' / 'underwater').
      params.set(qualityProfile.def.id, 1)
      const mob = buildAll()
      try {
        expect(mob.grottoMat.userData.leanFog).toBe('fx')
        expect(mob.coverMats.length).toBeGreaterThan(0)
        for (const m of mob.coverMats) expect(m.userData.leanFog).toBe('fx')
        expect(mob.marsRockMat.userData.leanFog).toBe('fx')
        expect(mob.marsPebbleMat.userData.leanFog).toBe('fx')
        expect(mob.lavaBankMat.userData.leanFog).toBe('underwater')
      } finally {
        mob.dispose()
      }
    } finally {
      if (prevGrottos !== undefined) params.set('world.grottos', prevGrottos)
      params.set(qualityProfile.def.id, prevProfile)
    }
  })

  it('matches hazeDepth height falloff, Balanced A damp, planetary thinning, and CPU-tinted fog colour (#681)', () => {
    const mireHaze = { density: 0.0024, height: 25, sea: 0 }

    // 1. Elevated Mire camera (175.7 m -> 20 m, horizontal 250 m): steep downward ray has veilGrazing = 0
    // so Balanced A damp = 0 and leanFog matches exp(-hazeDepth) exactly (~0.950 vs old distance-only ~0.493).
    const elevatedFrom = { x: 0, y: 175.7, z: 0 }
    const mushroomPos = { x: 250, y: 20, z: 0 }
    const expectedElevated = Math.exp(-hazeDepth(mireHaze, elevatedFrom, mushroomPos))
    const leanElevated = leanAirTransmittance(mireHaze, elevatedFrom, mushroomPos, { horizonBlend: 1 })
    expect(leanElevated).toBeCloseTo(expectedElevated, 9)
    expect(leanElevated).toBeGreaterThan(0.94)
    const oldDistanceOnly = Math.exp(-mireHaze.density * Math.hypot(250, 155.7))
    expect(leanElevated - oldDistanceOnly).toBeGreaterThan(0.4)

    // 2. Level Mire camera (20.2 m -> 20 m, horizontal 250 m): near-level ray has veilGrazing = 1
    // so Balanced A foreground damp (0.35) reduces haze factor identically to heightFog.
    const levelFrom = { x: 0, y: 20.2, z: 0 }
    const rawLevelFactor = 1 - Math.exp(-hazeDepth(mireHaze, levelFrom, mushroomPos))
    const expectedLevel = 1 - rawLevelFactor * (1 - HORIZON_BALANCED_A.terrainLowHazeDamp)
    const leanLevel = leanAirTransmittance(mireHaze, levelFrom, mushroomPos, { horizonBlend: 1 })
    expect(leanLevel).toBeCloseTo(expectedLevel, 9)
    // Balanced A damp keeps level sight lines measurably clearer than undamped haze.
    expect(leanLevel).toBeGreaterThan(1 - rawLevelFactor + 0.05)

    // 3. Planetary uniform-fog thinning reduces uniform fog at altitude when planetary is on.
    const highFrom = { x: 0, y: 500, z: 0 }
    const highTo = { x: 400, y: 400, z: 0 }
    const flatUniform = leanAirTransmittance({ density: 0, height: 25, sea: 0 }, highFrom, highTo, {
      uniformDensity: 0.002, planetary: false, aerialHeight: 1600, horizonBlend: 0,
    })
    const planetaryUniform = leanAirTransmittance({ density: 0, height: 25, sea: 0 }, highFrom, highTo, {
      uniformDensity: 0.002, planetary: true, aerialHeight: 1600, horizonBlend: 0,
    })
    expect(planetaryUniform).toBeGreaterThan(flatUniform)

    // 4. fxFog.tintedColor applies hazeTintR/G/B and hazeTintAmount on CPU while preserving luminance.
    const prevR = hazeTintR.value, prevG = hazeTintG.value, prevB = hazeTintB.value, prevAmt = hazeTintAmount.value
    try {
      params.set(hazeTintR.def.id, 0.45)
      params.set(hazeTintG.def.id, 0.65)
      params.set(hazeTintB.def.id, 0.32)
      params.set(hazeTintAmount.def.id, 0.6)

      const base = new THREE.Vector3(0.42, 0.50, 0.64)
      const fogSideU = uniform(base.clone())
      const layers = heightFog(fogSideU, uniform(0.0002), {
        direction: () => new THREE.Vector3(0, 1, 0),
        color: () => new THREE.Color(1, 1, 1),
        fxColor: fogSideU,
        fxColorRead: () => base,
      })
      const tintedNode = layers.fxFog!.tintedColor as { updateBefore?: (f: unknown) => void; update?: (f: unknown) => void; value: THREE.Vector3 }
      tintedNode.update?.({ renderId: 1 })
      const expected = tintFogColor(base)
      expect(tintedNode.value.x).toBeCloseTo(expected.x, 6)
      expect(tintedNode.value.y).toBeCloseTo(expected.y, 6)
      expect(tintedNode.value.z).toBeCloseTo(expected.z, 6)
      // Luminance preserved and hue shifted greener toward Mire tint.
      const baseLum = base.x * 0.2126 + base.y * 0.7152 + base.z * 0.0722
      const tintedLum = tintedNode.value.x * 0.2126 + tintedNode.value.y * 0.7152 + tintedNode.value.z * 0.0722
      expect(tintedLum).toBeCloseTo(baseLum, 6)
      expect(tintedNode.value.y).toBeGreaterThan(base.y)
      expect(tintedNode.value.z).toBeLessThan(base.z)
    } finally {
      params.set(hazeTintR.def.id, prevR)
      params.set(hazeTintG.def.id, prevG)
      params.set(hazeTintB.def.id, prevB)
      params.set(hazeTintAmount.def.id, prevAmt)
    }
  })
})
