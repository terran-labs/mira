import * as THREE from 'three/webgpu'
import { attribute } from 'three/tsl'
import { afterAll, describe, expect, it } from 'vitest'
import { obsidianFloraBudget, obsidianFloraDensity, obsidianFloraReach } from '../../shared/obsidianFloraParams'
import { params } from '../../shared/params'
import { presetFor } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { shadowQuality } from '../../src/world/sky/skyParams'
import { impostorGeometry, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import { lodDitherKeep } from '../../src/world/lod/lodFadeNode'
import { lodLevelMesh } from '../../src/world/lod/lodInstances'
import { fireImpostorMaterial } from '../../src/world/terrain/fireFlora/fireImpostor'
import { fireBaseGround, fireRadius, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { grow, species } from '../../src/world/terrain/fireFlora/plants'
import { CRETACEOUS_FIRE_INK, CRETACEOUS_FIRE_LIGHT, fireSurface } from '../../src/world/terrain/fireFlora/surface'
import { createObsidianGrove } from '../../src/world/terrain/obsidianFlora/grove'
import { CRETACEOUS_GLASS_INK, growPlant } from '../../src/world/terrain/obsidianFlora/plants'
import { OBSIDIAN_KINDS, obsidianPlantSites } from '../../src/world/terrain/obsidianFlora/sites'
import { obsidianSurface } from '../../src/world/terrain/obsidianFlora/surface'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { permitsRoot } from '../../src/world/terrain/surface'
import { validateShaderMesh } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

const FIRE_SEEDS = [397952, 504515] as const

function fireSampler(seed: number): HeightSampler {
  applyPlanet('volcanic', seed)
  params.set(obsidianFloraDensity.def.id, 1)
  snapSeaLevel()
  return new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
}

afterAll(() => {
  for (const p of [obsidianFloraDensity, obsidianFloraReach, obsidianFloraBudget, shadowQuality]) {
    params.set(p.def.id, p.def.default)
  }
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('Cretaceous primordial Fire flora overhaul (#1700)', () => {
  it('enforces #1396 soil-only rule-based placement across Veslanis seeds with zero bare obsidian roots', () => {
    const firstPositions: string[] = []
    for (const seed of FIRE_SEEDS) {
      const sampler = fireSampler(seed)
      const ground = fireBaseGround(sampler)
      const forest = fireSites(sampler, ground.liquid, ground.banks)
      const standing = forest.map(p => ({ x: p.x, z: p.z, radius: fireRadius(p.kind, p.scale) }))
      const glass = obsidianPlantSites(sampler.data, sampler, [], standing)

      expect(forest.length, `seed ${seed} fireSites`).toBeGreaterThan(20)
      expect(glass.length, `seed ${seed} obsidianPlantSites`).toBeGreaterThan(20)
      expect(new Set(forest.map(s => s.kind))).toEqual(new Set(species))
      expect(new Set(glass.map(s => s.kind)).size).toBeGreaterThanOrEqual(4)

      const normal = new THREE.Vector3()
      for (const s of forest) {
        expect(permitsRoot(sampler, s.x, s.z), `fire ${s.kind} at ${s.x.toFixed(1)},${s.z.toFixed(1)}`).toBe(true)
        expect(sampler.normalAt(s.x, s.z, normal).y).toBeGreaterThanOrEqual(0.849)
      }
      for (const s of glass) {
        expect(permitsRoot(sampler, s.x, s.z), `obsidian ${s.kind} at ${s.x.toFixed(1)},${s.z.toFixed(1)}`).toBe(true)
        expect(sampler.normalAt(s.x, s.z, normal).y).toBeGreaterThanOrEqual(0.819)
      }
      firstPositions.push(`${forest[0].x.toFixed(2)},${forest[0].z.toFixed(2)}`)
    }
    // Placement responds dynamically to terrain rules rather than hardcoded coordinates.
    expect(firstPositions[0]).not.toBe(firstPositions[1])
  }, 60_000)

  it('uses vibrant emerald, jade, and blue-teal chlorophyll pigments with zero muddy brown foliage', () => {
    const foliageHexes = [
      CRETACEOUS_FIRE_INK.deepPine,
      CRETACEOUS_FIRE_INK.midPine,
      CRETACEOUS_FIRE_INK.brightPine,
      CRETACEOUS_FIRE_INK.sunEmerald,
      CRETACEOUS_FIRE_INK.deepTeal,
      CRETACEOUS_FIRE_INK.midTeal,
      CRETACEOUS_FIRE_INK.vividTeal,
      CRETACEOUS_FIRE_INK.sunTeal,
      CRETACEOUS_FIRE_INK.deepCycad,
      CRETACEOUS_FIRE_INK.midCycad,
      CRETACEOUS_FIRE_INK.brightCycad,
      CRETACEOUS_FIRE_INK.aquaTip,
      CRETACEOUS_GLASS_INK.deepForest,
      CRETACEOUS_GLASS_INK.emerald,
      CRETACEOUS_GLASS_INK.brightEmerald,
      CRETACEOUS_GLASS_INK.deepTeal,
      CRETACEOUS_GLASS_INK.jadeTeal,
      CRETACEOUS_GLASS_INK.vividTeal,
      CRETACEOUS_GLASS_INK.brightJade,
      CRETACEOUS_GLASS_INK.bioCyan,
    ]
    for (const hex of foliageHexes) {
      const c = new THREE.Color(hex).convertLinearToSRGB()
      // True chlorophyll green or blue-teal: green channel dominates red, never rust/umber/brown.
      expect(c.g, `0x${hex.toString(16)}`).toBeGreaterThan(c.r * 1.25)
    }

    // Backlit leaf transmission scatters emerald-jade light rather than rusty orange.
    const [tr, tg, tb] = CRETACEOUS_FIRE_LIGHT.transmission
    expect(tg).toBeGreaterThan(tr * 1.8)
    expect(tb).toBeGreaterThan(tr * 1.3)

    // Every Fire understory species carries vibrant green/teal peak pigments across all three LODs.
    for (const kind of OBSIDIAN_KINDS) {
      for (const tier of [0, 1, 2] as const) {
        const geo = growPlant(kind, tier, true)
        const pigment = geo.getAttribute('pigment')
        let maxGOverR = 0
        for (let i = 0; i < pigment.count; i++) {
          const r = pigment.getX(i), g = pigment.getY(i)
          if (g > 0.04) maxGOverR = Math.max(maxGOverR, g / Math.max(r, 1e-4))
        }
        expect(maxGOverR, `${kind} tier ${tier} emerald/teal richness`).toBeGreaterThan(1.5)
        geo.dispose()
      }
    }
  })

  it('keeps Fire flora shaders compiling cleanly on desktop and mobile with zero extra buffers', () => {
    const map = new THREE.DataTexture(new Uint8Array([40, 210, 165, 255]), 1, 1)
    for (const mobile of [false, true]) {
      const { material, flatLight } = fireSurface(map, mobile, new THREE.Vector3(0.4, 0.7, 0.5).normalize())
      for (const kind of species) {
        const g = grow(kind, 1, 802)
        const { mesh } = lodLevelMesh(g, material, 1, kind, { tinted: false })
        mesh.count = 1
        expect(validateShaderMesh(mesh), `${kind} mobile=${mobile}`).toEqual([])
        g.dispose()
      }
      const baked = {
        color: map,
        normal: map,
        variants: [{ radius: 1, halfWidth: 1, centerY: 1, col: 0, row: 0 }],
        cols: 1,
        rows: 1,
        frame: 48,
      } as unknown as ImpostorAtlas
      const farGeo = lodLevelMesh(impostorGeometry(1), material, 1, 'far', { tinted: false }).mesh.geometry
      const uniforms = { near: { value: 0 }, band: { value: 1 }, worldSize: { value: 0 }, far: { value: 900 } }
      const keep = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
      const farMat = fireImpostorMaterial(baked, uniforms, mobile ? 2 : 3, keep, flatLight)
      expect(validateShaderMesh(new THREE.Mesh(farGeo, farMat)), `impostor mobile=${mobile}`).toEqual([])
      farMat.dispose()
      farGeo.dispose()
      material.dispose()
    }
    const glassSkin = obsidianSurface(2048, true)
    const mossGeo = growPlant('moss', 2, true)
    const glassMesh = new THREE.InstancedMesh(mossGeo, glassSkin.material, 1)
    glassMesh.setMatrixAt(0, new THREE.Matrix4())
    glassMesh.setColorAt(0, new THREE.Color(1, 1, 1))
    expect(validateShaderMesh(glassMesh), 'obsidianSurface onFire=true').toEqual([])
    glassMesh.dispose()
    mossGeo.dispose()
    glassSkin.material.dispose()
    map.dispose()
  })

  it('respects desktop and mobile flora.obsidianBudget and draw limits on Veslanis seed 397952', () => {
    const sampler = fireSampler(397952)
    const ground = fireBaseGround(sampler)
    const scene = new THREE.Scene()
    const grove = createObsidianGrove(scene, sampler, [], ground)!
    const anchor = grove.sites.find(s => s.kind === 'spire') ?? grove.sites[0]
    expect(anchor).toBeDefined()
    for (const [level, profile, maxTris] of [[3, 'desktop', 90_000], [2, 'mobile', 25_000]] as const) {
      const preset = presetFor(level, profile)
      for (const p of [obsidianFloraReach, obsidianFloraBudget, shadowQuality]) {
        params.set(p.def.id, preset[p.def.id] as number)
      }
      const camera = new THREE.PerspectiveCamera(60, profile === 'mobile' ? 9 / 19 : 16 / 9, 0.1, 3000)
      camera.position.set(anchor.x, anchor.y + 3, anchor.z + 12)
      camera.lookAt(anchor.x, anchor.y + 1, anchor.z)
      camera.updateMatrixWorld()
      grove.update(1 / 60, camera)
      const drawn = grove.stats()
      expect(drawn.triangles, `${profile} tris`).toBeGreaterThan(0)
      expect(drawn.triangles, `${profile} tris cap`).toBeLessThanOrEqual(maxTris)
      expect(drawn.draws, `${profile} draws cap`).toBeLessThanOrEqual(OBSIDIAN_KINDS.length * 3)
    }
    grove.dispose()
  }, 60_000)
})
