/**
 * World design invariants for #690:
 * 1. Volfana (volcanic) and Karaith (obsidian) merge into Kalraith in the playable lobby solar
 *    system while preserving 100% backward compatibility for legacy obsidian links, saves, and recipes.
 * 2. Kalraith combines coherent regional obsidian glass fields and Martian Volfana rocky soil on
 *    one planet (elevation/spires, surface classification, and lobby globe).
 * 3. Badlands exhibits four distinct regional geological provinces (painted clay mesas, pale alkali
 *    salt flats, dark basalt caprock/dykes, and ribbed sandstone hoodoos) while keeping spawn pads
 *    flat and roads drivable.
 * 4. All regional fields and generated heightfields preserve exact toroidal wrap continuity.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { cleanRecipeId } from '../../shared/recipes'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldSeed } from '../../shared/params'
import { terrainCliffGeology } from '../../shared/previewParams'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { LOBBY_ORBIT_HIDDEN, PLANETS, applyPlanet, currentPlanet, decodeWorld, lobbyOrbitPlanets, planetById } from '../../src/world/planets'
import { generatedWorldName, worldName } from '../../src/world/worldName'
import { generateTerrain } from '../../src/world/terrain/generate'
import { uniform } from 'three/tsl'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { spawnPointAt } from '../../src/world/terrain/spawn'
import { classifySurface } from '../../src/world/terrain/surface'
import {
  badlandsProvinces, kalraithObsidianGeology, kalraithObsidianZone, obsidianCleavageProfile,
} from '../../src/world/terrain/regionalGeology'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  applyPlanet('volcanic', 1)
})

describe('Kalraith merge and backward compatibility (#690)', () => {
  it('merges Volfana and Karaith into Kalraith in the lobby while keeping legacy obsidian links safe', () => {
    expect(worldName(canonicalNameSeed('volcanic'), canonicalSeed('volcanic'))).toBe('Kalraith')
    expect(generatedWorldName(canonicalNameSeed('volcanic'))).toBe('Kalraith')

    expect(LOBBY_ORBIT_HIDDEN.has('obsidian')).toBe(true)
    const orbitIds = lobbyOrbitPlanets().map(p => p.id)
    expect(orbitIds).toContain('volcanic')
    expect(orbitIds).not.toContain('obsidian')

    // Forward alias: 'kalraith' resolves cleanly to the unified volcanic recipe.
    expect(cleanRecipeId('kalraith')).toBe('volcanic')
    expect(cleanRecipeId('Kalraith')).toBe('volcanic')
    expect(planetById('kalraith')?.id).toBe('volcanic')
    applyPlanet('kalraith', 17)
    expect(currentPlanet().id).toBe('volcanic')

    // Backward compatibility: legacy 'obsidian' links, saves, and RECIPE_IDS remain intact.
    expect(cleanRecipeId('obsidian')).toBe('obsidian')
    expect(PLANETS.some(p => p.id === 'obsidian')).toBe(true)
    expect(planetById('obsidian')?.values['terrain.look']).toBe(5)
    expect(decodeWorld('obsidian.685348')).toBe(true)
    expect(currentPlanet().id).toBe('obsidian')
    expect(worldSeed.value).toBe(685348)
  })
})

describe('Kalraith regional obsidian and Martian soil diversity (#690)', () => {
  it('has both obsidian and soil, in a finite field that the surface rules agree with', () => {
    const size = 2048, steps = 64
    let obsidian = 0, soil = 0
    const geoOut = { zone: 0, spine: 0, junction: 0, benchEdge: 0 }
    for (let iz = 0; iz < steps; iz++) for (let ix = 0; ix < steps; ix++) {
      const x = -size / 2 + (ix / steps) * size, z = -size / 2 + (iz / steps) * size
      const obs = kalraithObsidianZone(x, z, size)
      kalraithObsidianGeology(x, z, size, geoOut)
      expect(obs).toBeCloseTo(geoOut.zone, 12)
      for (const v of [obs, geoOut.spine, geoOut.junction, geoOut.benchEdge]) {
        expect(Number.isFinite(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(1)
      }
      if (obs >= 0.75) obsidian++
      if (obs <= 0.15) soil++
    }
    expect(obsidian).toBeGreaterThan(0)
    expect(soil).toBeGreaterThan(0)

    const baseSurface = {
      look: 0, slope: 0.04, height: 30, sea: 0, lavaSea: true,
      snowHeight: 1e6, volcanic: 0.1, roadDist: 50, madeRoad: false,
    }
    expect(classifySurface({ ...baseSurface, obsidianZone: 0.85 })).toBe('glass')
    expect(classifySurface({ ...baseSurface, obsidianZone: 0.05 })).toBe('dust')
    expect(classifySurface(baseSurface)).toBe('dust')
  })

  it('keeps the arrival pad flat and the volcano road drivable', () => {
    applyPlanet('volcanic', 7)
    const data = generateTerrain(7, currentTerrainSettings(), { resolution: 129 })
    const sampler = new HeightSampler(data)
    const normal = { x: 0, y: 0, z: 0 }
    const sp = spawnPointAt(sampler, 0)
    expect(sampler.normalAt(sp.x, sp.z, normal).y).toBeGreaterThan(0.99)
    expect(sp.y).toBeGreaterThan(5)

    const road = data.roads.find(r => r.kind === 'volcano')!
    let worstGrade = 0
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1], b = road.points[i]
      const ds = Math.hypot(b.x - a.x, b.z - a.z)
      if (ds > 0.5) worstGrade = Math.max(worstGrade, Math.abs(b.y - a.y) / ds)
    }
    expect(worstGrade).toBeLessThan(0.21)
  })

  it('never folds a hill back on itself where obsidian cleaves it', () => {
    expect(obsidianCleavageProfile(0)).toBe(0)
    expect(obsidianCleavageProfile(1)).toBeCloseTo(1, 6)
    let prev = -1
    for (let i = 0; i <= 40; i++) {
      const v = obsidianCleavageProfile(i / 40)
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(prev - 1e-6)
      prev = v
    }
  })
})

describe('Badlands regional geological variety (#690)', () => {
  it('covers all four normalized geological provinces across the tile', () => {
    const size = 2048
    const steps = 40
    let paintedDom = 0, alkaliDom = 0, basaltDom = 0, hoodooDom = 0
    const out = { painted: 0, alkali: 0, basalt: 0, hoodoo: 0 }
    for (let iz = 0; iz < steps; iz++) {
      const z = -size / 2 + (iz / steps) * size
      for (let ix = 0; ix < steps; ix++) {
        const x = -size / 2 + (ix / steps) * size
        badlandsProvinces(x, z, size, out)
        const sum = out.painted + out.alkali + out.basalt + out.hoodoo
        expect(sum).toBeCloseTo(1, 10)
        for (const v of [out.painted, out.alkali, out.basalt, out.hoodoo]) {
          expect(Number.isFinite(v)).toBe(true)
          expect(v).toBeGreaterThanOrEqual(0)
          expect(v).toBeLessThanOrEqual(1)
        }
        if (out.painted > 0.45) paintedDom++
        if (out.alkali > 0.45) alkaliDom++
        if (out.basalt > 0.45) basaltDom++
        if (out.hoodoo > 0.45) hoodooDom++
      }
    }
    for (const count of [paintedDom, alkaliDom, basaltDom, hoodooDom]) expect(count).toBeGreaterThan(0)
  })

  it('keeps the arrival pad flat and the main road drivable', () => {
    applyPlanet('badlands', 7)
    const data = generateTerrain(7, currentTerrainSettings(), { resolution: 129 })
    const sampler = new HeightSampler(data)
    const normal = { x: 0, y: 0, z: 0 }
    const sp = spawnPointAt(sampler, 0)
    expect(sampler.normalAt(sp.x, sp.z, normal).y).toBeGreaterThan(0.99)
    expect(sp.y).toBeGreaterThan(5)

    const road = data.roads.find(r => r.kind === 'volcano')!
    let worstGrade = 0
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1], b = road.points[i]
      const ds = Math.hypot(b.x - a.x, b.z - a.z)
      if (ds > 0.5) worstGrade = Math.max(worstGrade, Math.abs(b.y - a.y) / ds)
    }
    expect(worstGrade).toBeLessThan(0.21)
  })
})

describe('Toroidal tile-wrap continuity (#690)', () => {
  it('wraps regional province fields and generated heightfields seamlessly across tile borders', () => {
    for (const size of [1024, 2048, 4096]) {
      for (const coord of [-size / 2, -size / 3, 0, size / 4, size / 2 - 13]) {
        expect(kalraithObsidianZone(coord + size, coord, size)).toBeCloseTo(kalraithObsidianZone(coord, coord, size), 10)
        expect(kalraithObsidianZone(coord, coord + size, size)).toBeCloseTo(kalraithObsidianZone(coord, coord, size), 10)
        const kg0 = kalraithObsidianGeology(coord, coord, size)
        const kgX = kalraithObsidianGeology(coord + size, coord, size)
        const kgZ = kalraithObsidianGeology(coord, coord + size, size)
        expect(kgX.zone).toBeCloseTo(kg0.zone, 10)
        expect(kgX.spine).toBeCloseTo(kg0.spine, 10)
        expect(kgX.junction).toBeCloseTo(kg0.junction, 10)
        expect(kgX.benchEdge).toBeCloseTo(kg0.benchEdge, 10)
        expect(kgZ.zone).toBeCloseTo(kg0.zone, 10)
        expect(kgZ.spine).toBeCloseTo(kg0.spine, 10)
        expect(kgZ.junction).toBeCloseTo(kg0.junction, 10)
        expect(kgZ.benchEdge).toBeCloseTo(kg0.benchEdge, 10)
        const a = badlandsProvinces(coord, coord, size)
        const bx = badlandsProvinces(coord + size, coord, size)
        const bz = badlandsProvinces(coord, coord + size, size)
        expect(bx.painted).toBeCloseTo(a.painted, 10)
        expect(bx.alkali).toBeCloseTo(a.alkali, 10)
        expect(bx.basalt).toBeCloseTo(a.basalt, 10)
        expect(bx.hoodoo).toBeCloseTo(a.hoodoo, 10)
        expect(bz.painted).toBeCloseTo(a.painted, 10)
        expect(bz.alkali).toBeCloseTo(a.alkali, 10)
        expect(bz.basalt).toBeCloseTo(a.basalt, 10)
        expect(bz.hoodoo).toBeCloseTo(a.hoodoo, 10)
      }
    }

    for (const planet of ['volcanic', 'badlands'] as const) {
      applyPlanet(planet, 7)
      const data = generateTerrain(7, currentTerrainSettings(), { resolution: 129 })
      const correction = sealSeam(data)
      expect(correction, `${planet} pre-seal seam correction`).toBeLessThan(0.25)
      const n = data.resolution
      let maxEdgeDiff = 0
      for (let i = 0; i < n; i++) {
        maxEdgeDiff = Math.max(
          maxEdgeDiff,
          Math.abs(data.heights[i * n] - data.heights[i * n + (n - 1)]),
          Math.abs(data.heights[i] - data.heights[(n - 1) * n + i]),
        )
      }
      expect(maxEdgeDiff, `${planet} post-seal wrap edge diff`).toBe(0)
    }
  })
})

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (f: string) => f === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; build(): void; fragmentShader: string; vertexShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

describe('Terrain shader compilation for Kalraith and Badlands (#690)', () => {
  it('compiles WGSL (f16 + f32) and GLSL with zero shaderScopeErrors across geology and desktop/mobile profiles', () => {
    const prevGeo = terrainCliffGeology.value
    const prevProfile = qualityProfile.value
    const prevQuality = qualityLevel.value
    const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
    const count = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(count), 1))
    geo.setAttribute('road', new THREE.BufferAttribute(new Float32Array(count).fill(64), 1))

    const cases = [
      { name: 'Kalraith', look: 0, lavaSea: true, lavaLake: true, banks: true },
      { name: 'Badlands', look: 6, lavaSea: false, lavaLake: false, banks: false },
    ] as const
    // The test tool prints 0.57 as .57, or as it stands in the file: read it either way.
    const driven = kalraithObsidianGeology.toString().replace(/(?<![\w.])\.(?=\d)/g, '0.')
    const profiles = [
      { name: 'desktop', profile: 2, quality: 3 },
      { name: 'mobile', profile: 1, quality: 3 },
    ] as const

    try {
      for (const geology of [1, 0] as const) {
        params.set(terrainCliffGeology.def.id, geology)
        for (const prof of profiles) {
          params.set(qualityProfile.def.id, prof.profile)
          params.set(qualityLevel.def.id, prof.quality)
          for (const c of cases) {
            const terrainMat = createTerrainMaterial()
            const mesh = new THREE.Mesh(geo, terrainMat.material)
            try {
              terrainMat.setLook(c.look, c.lavaSea, c.lavaLake, 1e6)
              if (c.banks) terrainMat.setLavaBanks()
              const tag = `${c.name} geo=${geology} ${prof.name}`

              const f16 = buildWgslF16(mesh)
              expect(f16.vertex.length, `${tag} wgsl-f16 vertex`).toBeGreaterThan(0)
              expect(f16.fragment.length, `${tag} wgsl-f16 fragment`).toBeGreaterThan(0)
              expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${tag} wgsl-f16`).toEqual([])
              if (c.look === 0) {
                // The picture and the wheel each hold their own copy of where obsidian lies. When
                // they part, a car slides on ground that looks like rock, so both must carry the
                // same edges: the vein, its side veins and the band those follow.
                for (const edge of ['0.57, 0.75', '0.68, 0.94', '0.26, 0.72']) {
                  expect(f16.vertex, `${tag} drawn edge`).toContain(edge)
                  expect(driven, 'driven edge').toContain(edge)
                }
              }

              const f32 = buildStages(mesh, THREE.WGSLNodeBuilder)
              expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${tag} wgsl-f32`).toEqual([])

              const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
              expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${tag} glsl`).toEqual([])
            } finally {
              terrainMat.dispose()
            }
          }
        }
      }
    } finally {
      geo.dispose()
      params.set(terrainCliffGeology.def.id, prevGeo)
      params.set(qualityProfile.def.id, prevProfile)
      params.set(qualityLevel.def.id, prevQuality)
    }
  }, 60_000)

function buildCaveRockFullWgsl(mesh: THREE.Mesh, f16: boolean): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (f: string) => f16 && f === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const fogCol = uniform(new THREE.Color(0x6ea0cc))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  scene.fogNode = weatherFog(heightFog(fogCol, uniform(0.0002), {
    direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogCol,
  }))
  scene.add(mesh, sky, sun)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown; build(): void; fragmentShader: string; vertexShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky, sun]); b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

function wgslVaryingLocations(vertexWgsl: string): number[] {
  const m = vertexWgsl.match(/struct\s+VaryingsStruct\s*\{([\s\S]*?)\}/)
  if (!m) return []
  return Array.from(m[1].matchAll(/@location\(\s*(\d+)\s*\)/g), x => Number(x[1]))
}

  it('applies Kalraith obsidian tint to cavern ground/rock via groundColourPair within WebGPU <= 16 inter-stage outputs and zero new pipelines', () => {
    const prevProfile = qualityProfile.value
    const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
    const count = geo.getAttribute('position').count
    geo.setAttribute('cavernData', new THREE.BufferAttribute(new Float32Array(count * 4).fill(0), 4))
    geo.setAttribute('caveFill', new THREE.BufferAttribute(new Float32Array(count), 1))
    geo.setAttribute('caveMouth', new THREE.BufferAttribute(new Float32Array(count), 1))

    try {
      for (const prof of [2, 1] as const) {
        params.set(qualityProfile.def.id, prof)
        const kalraithLook = createTerrainMaterial()
        const obsidianLook = createTerrainMaterial()
        const archLook = createTerrainMaterial()
        kalraithLook.setLook(0, true, true, 1e6)
        obsidianLook.setLook(5, true, true, 1e6)
        archLook.setLook(3, false, false, 1e6)
        const kalCave = createCaveRock(kalraithLook)
        const obsCave = createCaveRock(obsidianLook)
        const archCave = createCaveRock(archLook)
        const kalMesh = new THREE.Mesh(geo, kalCave.material)
        const obsMesh = new THREE.Mesh(geo, obsCave.material)
        const archMesh = new THREE.Mesh(geo, archCave.material)
        kalMesh.receiveShadow = prof === 2
        obsMesh.receiveShadow = prof === 2
        archMesh.receiveShadow = prof === 2
        try {
          // Kalraith and legacy Obsidian share one cave-rock build: a second one would be a freeze in play.
          expect(kalraithLook.groundBiomeKey).toBe(obsidianLook.groundBiomeKey)
          expect(kalCave.material.customProgramCacheKey()).toBe(obsCave.material.customProgramCacheKey())

          // Blocking WebGPU hardware-limit invariant: cave-rock on Volcanic with full shadows + fog
          // must stay strictly within maxInterStageShaderVariables = 16 (max @location <= 15).
          const kalFull = buildCaveRockFullWgsl(kalMesh, prof === 1)
          expect(shaderScopeErrors(kalFull.vertex, kalFull.fragment, 'wgsl'), `kalraith cave full prof=${prof}`).toEqual([])
          const locs = wgslVaryingLocations(kalFull.vertex)
          expect(locs.length, `kalraith cave @location count prof=${prof}`).toBeGreaterThan(0)
          expect(locs.length, `kalraith cave @location count <= 16 prof=${prof}`).toBeLessThanOrEqual(16)
          expect(Math.max(...locs), `kalraith cave max @location <= 15 prof=${prof}`).toBeLessThanOrEqual(15)

          const kalF16 = buildWgslF16(kalMesh)
          const obsF16 = buildWgslF16(obsMesh)
          const archF16 = buildWgslF16(archMesh)
          expect(shaderScopeErrors(kalF16.vertex, kalF16.fragment, 'wgsl'), `kalraith cave f16 prof=${prof}`).toEqual([])
          expect(shaderScopeErrors(obsF16.vertex, obsF16.fragment, 'wgsl'), `obsidian cave f16 prof=${prof}`).toEqual([])
          expect(shaderScopeErrors(archF16.vertex, archF16.fragment, 'wgsl'), `archipelago cave f16 prof=${prof}`).toEqual([])

          // Kalraith and legacy Obsidian produce byte-identical cave rock (runtime uniform gate).
          expect(kalF16.vertex).toBe(obsF16.vertex)
          expect(kalF16.fragment).toBe(obsF16.fragment)

          const kalF32 = buildStages(kalMesh, THREE.WGSLNodeBuilder)
          const kalGlsl = buildStages(kalMesh, THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(kalF32.vertex, kalF32.fragment, 'wgsl'), `kalraith cave f32 prof=${prof}`).toEqual([])
          expect(shaderScopeErrors(kalGlsl.vertex, kalGlsl.fragment, 'glsl'), `kalraith cave glsl prof=${prof}`).toEqual([])
        } finally {
          kalCave.dispose()
          obsCave.dispose()
          archCave.dispose()
          kalraithLook.dispose()
          obsidianLook.dispose()
          archLook.dispose()
        }
      }
    } finally {
      geo.dispose()
      params.set(qualityProfile.def.id, prevProfile)
    }
  }, 60_000)
})
