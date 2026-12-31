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
import { fireRegionGroveDensity, fireRegionWeightsAt } from '../../src/world/terrain/fireFlora/fireRegionWeights'
import { fireBaseGround, fireRadius, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { FLORA, type Ground, type Plant } from '../../src/world/terrain/flora'
import { grow, species } from '../../src/world/terrain/fireFlora/plants'
import { CRETACEOUS_FIRE_INK, CRETACEOUS_FIRE_LIGHT, fireSurface } from '../../src/world/terrain/fireFlora/surface'
import { createObsidianGrove } from '../../src/world/terrain/obsidianFlora/grove'
import { CRETACEOUS_GLASS_INK, growPlant } from '../../src/world/terrain/obsidianFlora/plants'
import { OBSIDIAN_KINDS, obsidianPlantSites } from '../../src/world/terrain/obsidianFlora/sites'
import { obsidianSurface } from '../../src/world/terrain/obsidianFlora/surface'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { FIRE_DRAWN_SOIL, fireSoilAt, permitsRoot } from '../../src/world/terrain/surface'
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
        // Drawn soil under BOTH f32 and f16 shader noise paths (zero trunks or cycads on obsidian plates, #1396, #1700).
        expect(fireSoilAt(sampler, s.x, s.z, false, s.y), `fire f32 soil ${s.kind}`).toBeGreaterThanOrEqual(FIRE_DRAWN_SOIL)
        expect(fireSoilAt(sampler, s.x, s.z, true, s.y), `fire f16 soil ${s.kind}`).toBeGreaterThanOrEqual(FIRE_DRAWN_SOIL)
        expect(sampler.normalAt(s.x, s.z, normal).y).toBeGreaterThanOrEqual(0.849)
      }
      for (const s of glass) {
        expect(permitsRoot(sampler, s.x, s.z), `obsidian ${s.kind} at ${s.x.toFixed(1)},${s.z.toFixed(1)}`).toBe(true)
        expect(fireSoilAt(sampler, s.x, s.z, false, s.y), `obsidian f32 soil ${s.kind}`).toBeGreaterThanOrEqual(FIRE_DRAWN_SOIL)
        expect(fireSoilAt(sampler, s.x, s.z, true, s.y), `obsidian f16 soil ${s.kind}`).toBeGreaterThanOrEqual(FIRE_DRAWN_SOIL)
        expect(sampler.normalAt(s.x, s.z, normal).y).toBeGreaterThanOrEqual(0.819)
      }
      firstPositions.push(`${forest[0].x.toFixed(2)},${forest[0].z.toFixed(2)}`)
    }
    // Placement responds dynamically to terrain rules rather than hardcoded coordinates.
    expect(firstPositions[0]).not.toBe(firstPositions[1])
  }, 60_000)

  it('uses grounded multi-species deep olive and moss greens with golden-amber rims (no daytime mint wash)', () => {
    const dayFoliageHexes = [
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
    ]
    for (const hex of dayFoliageHexes) {
      const c = new THREE.Color(hex).convertLinearToSRGB()
      // Grounded earthy prehistoric olive/moss: green leads red AND blue stays well below green (no mint/cyan wash).
      expect(c.g, `0x${hex.toString(16)} g>r`).toBeGreaterThan(c.r * 1.05)
      expect(c.b, `0x${hex.toString(16)} non-cyan`).toBeLessThan(c.g * 0.85)
    }

    // Distinct species greens across umbrella tree (pine), volcanic palm/fern, and broad low palm (cycad).
    expect(CRETACEOUS_FIRE_INK.midPine).not.toBe(CRETACEOUS_FIRE_INK.midTeal)
    expect(CRETACEOUS_FIRE_INK.midTeal).not.toBe(CRETACEOUS_FIRE_INK.midCycad)
    expect(CRETACEOUS_FIRE_INK.midPine).not.toBe(CRETACEOUS_FIRE_INK.midCycad)

    // Warm golden-amber sunlit leaf transmission by day; turquoise reserved strictly for night bioluminescence.
    const [tr, tg, tb] = CRETACEOUS_FIRE_LIGHT.transmission
    expect(tr).toBeGreaterThan(tb * 2)
    expect(tg).toBeGreaterThan(tb * 2)
    const [br, bg, bb] = CRETACEOUS_FIRE_LIGHT.bioCyan
    expect(bb).toBeGreaterThan(br * 4)
    expect(bg).toBeGreaterThan(br * 4)

    // Artboard B silhouettes: umbrella-canopy prehistoric tree has widest canopy in upper half (not lower Christmas cone),
    // and Fire globe grows clustered round pale silvery-sage seed heads inside OBSIDIAN_SHAPE.globe.
    const umbrella = grow('araucaria', 0, 802)
    const upPos = umbrella.getAttribute('position')
    let lowMaxR = 0, highMaxR = 0
    for (let i = 0; i < upPos.count; i++) {
      const y = upPos.getY(i), r = Math.hypot(upPos.getX(i), upPos.getZ(i))
      if (y > 2.5 && y < 5.2) lowMaxR = Math.max(lowMaxR, r)
      if (y >= 6.0) highMaxR = Math.max(highMaxR, r)
    }
    expect(highMaxR, 'umbrella upper canopy wider than lower trunk').toBeGreaterThan(lowMaxR * 2)
    umbrella.dispose()

    // Cycad foot sinks below y = -0.20 m and flares into surface roots (> 0.65 m radius near ground) instead of a flat pot.
    const cycad = grow('cycad', 0, 802)
    const cPos = cycad.getAttribute('position')
    let cycadMinY = Infinity, cycadFootR = 0
    for (let i = 0; i < cPos.count; i++) {
      const y = cPos.getY(i), r = Math.hypot(cPos.getX(i), cPos.getZ(i))
      if (y < cycadMinY) cycadMinY = y
      if (y <= 0.15) cycadFootR = Math.max(cycadFootR, r)
    }
    expect(cycadMinY, 'cycad sunk foot').toBeLessThan(-0.20)
    expect(cycadFootR, 'cycad surface roots').toBeGreaterThan(0.65)
    cycad.dispose()

    for (const kind of OBSIDIAN_KINDS) {
      for (const tier of [0, 1, 2] as const) {
        const geo = growPlant(kind, tier, true)
        const pigment = geo.getAttribute('pigment')
        let maxGOverR = 0
        for (let i = 0; i < pigment.count; i++) {
          const r = pigment.getX(i), g = pigment.getY(i)
          if (g > 0.02) maxGOverR = Math.max(maxGOverR, g / Math.max(r, 1e-4))
        }
        expect(maxGOverR, `${kind} tier ${tier} olive/moss green`).toBeGreaterThan(1.15)
        geo.dispose()
      }
    }
  })

  it('gathers Fire undergrowth densely within 4 m of tall trunks and thins glass plains to 0.2x via fireRegionAt', () => {
    const sampler = fireSampler(397952)
    const ground = fireBaseGround(sampler)
    const forest = fireSites(sampler, ground.liquid, ground.banks)
    const tall = forest.filter(s => s.kind === 'araucaria' || s.kind === 'fern')
    const under = forest.filter(s => s.kind === 'cycad' || s.kind === 'rosette')
    expect(tall.length).toBeGreaterThan(10)
    expect(under.length).toBeGreaterThan(10)
    let nearTrunk4m = 0
    for (const u of under) {
      if (tall.some(t => Math.hypot(u.x - t.x, u.z - t.z) <= 4.5)) nearTrunk4m++
    }
    expect(nearTrunk4m / under.length, 'share of cycads/rosettes packed within 4.5 m of tall trunks').toBeGreaterThan(0.55)

    // Without fireRegions (legacy Kalraith / look 5), weights default to ridge=1 and density=1.
    const legacyData = { ...sampler.data, fireRegions: undefined } as never
    const legacyW = fireRegionWeightsAt(legacyData, 0, 0)
    expect(legacyW).toEqual({ ridge: 1, canyon: 0, plains: 0 })
    expect(fireRegionGroveDensity(legacyData, 0, 0)).toBe(1)

    // With #1699 fireRegions attached, ridge & canyon keep 1.0x density while glass plains thin to 0.20x.
    const side = 5
    const ridgeMap = { side, valley: new Float32Array(side * side).fill(-120), coast: new Float32Array(side * side).fill(-120) }
    const canyonMap = { side, valley: new Float32Array(side * side).fill(120), coast: new Float32Array(side * side).fill(120) }
    const plainsMap = { side, valley: new Float32Array(side * side).fill(-120), coast: new Float32Array(side * side).fill(120) }
    expect(fireRegionGroveDensity({ ...sampler.data, fireRegions: ridgeMap } as never, 0, 0)).toBeCloseTo(1, 5)
    expect(fireRegionGroveDensity({ ...sampler.data, fireRegions: canyonMap } as never, 0, 0)).toBeCloseTo(1, 5)
    expect(fireRegionGroveDensity({ ...sampler.data, fireRegions: plainsMap } as never, 0, 0)).toBeCloseTo(0.2, 5)
  }, 60_000)

  it('keeps Fire moss < 10 cm, globes pale-green ribbed, spire slender, and zero orange grass confetti in moss hollows', () => {
    // Moss mats on Fire stay strictly < 10 cm high across all LOD tiers.
    for (const tier of [0, 1, 2] as const) {
      const m = growPlant('moss', tier, true)
      expect(m.boundingBox!.max.y, `Fire moss tier ${tier} < 10 cm`).toBeLessThan(0.10)
      m.dispose()
    }
    // Pale-green seed heads (never white/grey balloons: green leads red and blue stays below green).
    const pale = new THREE.Color(CRETACEOUS_GLASS_INK.seedPale).convertLinearToSRGB()
    expect(pale.g).toBeGreaterThan(pale.r * 1.1)
    expect(pale.b).toBeLessThan(pale.g * 0.75)

    // Slender Fire flowering spire is substantially narrower than legacy Obsidian spire above the basal rosette.
    const fireSpire = growPlant('spire', 0, true), obsSpire = growPlant('spire', 0, false)
    const upperWidth = (geo: THREE.BufferGeometry) => {
      const pos = geo.getAttribute('position')
      let maxR = 0
      for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) > 1.2) maxR = Math.max(maxR, Math.hypot(pos.getX(i), pos.getZ(i)))
      }
      return maxR
    }
    expect(upperWidth(fireSpire), 'Fire spire slender raceme').toBeLessThan(upperWidth(obsSpire) * 0.85)
    fireSpire.dispose()
    obsSpire.dispose()

    // Orange copper grass / anemones / tubes (FLORA[0]) produce ZERO tufts in moss hollows (flow=0, even over volcanic rock),
    // while still growing strictly along lava banks and hot flow edges (flow=0.85).
    const [grass, anemones, tubes] = FLORA[0].layers(100)
    const sampleCell = (layer: typeof grass, g: Partial<Ground>) => {
      let grown = 0
      const base: Ground = { x: 0, z: 0, y: 12, patch: 0.9, region: 0.8, rock: 0.2, flow: 0, clumpD: 0.2, clump: 0.5, outX: 1, outZ: 0, treeLine: 100, pocket: 0.5, ...g }
      for (let i = 0; i < 256; i++) {
        const out: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }
        layer.grow(base, Math.imul(i + 1, 2654435761) >>> 0, out)
        if (out.scale > 0) grown++
      }
      return grown
    }
    for (const layer of [grass, anemones, tubes]) {
      expect(sampleCell(layer, { flow: 0, rock: 0.25 }), 'zero orange tufts in moss hollow').toBe(0)
      expect(sampleCell(layer, { flow: 0, rock: 0.72 }), 'zero orange tufts on dry volcanic hollow').toBe(0)
      expect(sampleCell(layer, { flow: 0.85, rock: 0.25 }), 'grows strictly on lava bank').toBeGreaterThan(0)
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
