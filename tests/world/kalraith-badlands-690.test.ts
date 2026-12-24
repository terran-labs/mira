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
import { paintPlanetMap } from '../../src/world/planetMap'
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
  KALRAITH_OBSIDIAN_COLORS, KALRAITH_SOIL_ROAD_COLORS, badlandsProvinces, kalraithObsidianGeology, kalraithObsidianZone, obsidianCleavageProfile,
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
  it('forms an intricate multi-quadrant coalesced obsidian vein network with balanced coverage and matching surface classification', () => {
    const size = 2048
    let obsidianSamples = 0
    let obsidianMid = 0
    let martianSamples = 0
    let spineSamples = 0
    let junctionSamples = 0
    const steps = 64
    const grid = new Float32Array(steps * steps)
    const quadObs = [0, 0, 0, 0]
    const quadTotal = (steps / 2) * (steps / 2)
    const geoOut = { zone: 0, spine: 0, junction: 0, benchEdge: 0 }

    for (let iz = 0; iz < steps; iz++) {
      const z = -size / 2 + (iz / steps) * size
      for (let ix = 0; ix < steps; ix++) {
        const x = -size / 2 + (ix / steps) * size
        const obs = kalraithObsidianZone(x, z, size)
        kalraithObsidianGeology(x, z, size, geoOut)
        expect(obs).toBeCloseTo(geoOut.zone, 12)
        for (const v of [obs, geoOut.spine, geoOut.junction, geoOut.benchEdge]) {
          expect(Number.isFinite(v)).toBe(true)
          expect(v).toBeGreaterThanOrEqual(0)
          expect(v).toBeLessThanOrEqual(1)
        }
        grid[iz * steps + ix] = obs
        if (obs >= 0.75) obsidianSamples++
        if (obs >= 0.50) {
          obsidianMid++
          const q = (iz >= steps / 2 ? 2 : 0) + (ix >= steps / 2 ? 1 : 0)
          quadObs[q]++
        }
        if (obs <= 0.15) martianSamples++
        if (geoOut.spine >= 0.5) spineSamples++
        if (geoOut.junction >= 0.5) junctionSamples++
      }
    }
    const total = steps * steps
    // Healthy global area balance (~22% to 42% obsidian veins/lobes, abundant volcanic soil).
    const obsShare = obsidianMid / total
    expect(obsShare).toBeGreaterThanOrEqual(0.22)
    expect(obsShare).toBeLessThanOrEqual(0.42)
    expect(obsidianSamples / total).toBeGreaterThan(0.18)
    expect(martianSamples / total).toBeGreaterThan(0.45)
    expect(spineSamples / total).toBeGreaterThan(0.05)
    expect(junctionSamples).toBeGreaterThan(20)

    // Organic distribution across all four quadrants (no blank quadrant, no monochrome stripe).
    for (let q = 0; q < 4; q++) {
      const qShare = quadObs[q] / quadTotal
      expect(qShare, `quadrant ${q} obsidian share`).toBeGreaterThan(0.16)
      expect(qShare, `quadrant ${q} obsidian share`).toBeLessThan(0.48)
    }

    // High dendritic vein-perimeter intricacy: multiple distinct obsidian veins cross every scanline
    // (old single whiteout band averaged ~2.6 crossings/scanline; coalesced vein network averages > 7).
    let crossings = 0
    for (let iz = 0; iz < steps; iz++) {
      for (let ix = 0; ix < steps; ix++) {
        const cur = grid[iz * steps + ix] >= 0.5
        if (cur !== (grid[iz * steps + ((ix + 1) % steps)] >= 0.5)) crossings++
        if (cur !== (grid[((iz + 1) % steps) * steps + ix] >= 0.5)) crossings++
      }
    }
    expect(crossings / (2 * steps)).toBeGreaterThan(7.0)

    const baseSurface = {
      look: 0, slope: 0.04, height: 30, sea: 0, lavaSea: true,
      snowHeight: 1e6, volcanic: 0.1, roadDist: 50, madeRoad: false,
    }
    expect(classifySurface({ ...baseSurface, obsidianZone: 0.85 })).toBe('glass')
    expect(classifySurface({ ...baseSurface, obsidianZone: 0.05 })).toBe('dust')
    expect(classifySurface(baseSurface)).toBe('dust')
  })

  it('generates drivable terrain and paints both dark obsidian and Martian rust regions on the globe', () => {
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

    const map = paintPlanetMap('volcanic', 7, 256, 128, {}, 65)
    let darkObsidianPx = 0
    let rustSoilPx = 0
    for (let i = 0; i < map.data.length; i += 4) {
      const r = map.data[i], g = map.data[i + 1], b = map.data[i + 2]
      if (r < 86 && g < 78 && b < 105 && b >= g && (r + g + b) > 18) darkObsidianPx++
      if (r > 120 && r - b > 55 && g < 120) rustSoilPx++
    }
    expect(darkObsidianPx).toBeGreaterThan(150)
    expect(rustSoilPx).toBeGreaterThan(300)
  })

  it('sculpts Kalraith obsidian hills with sharper faceted cliffs and cleavage benches than volcanic soil hills while keeping open plains smooth', () => {
    // Verify pure obsidian cleavage profile is monotonic, finite, and steeper than linear soil.
    expect(obsidianCleavageProfile(0)).toBe(0)
    expect(obsidianCleavageProfile(1)).toBeCloseTo(1, 6)
    let prev = -1
    for (let i = 0; i <= 40; i++) {
      const v = obsidianCleavageProfile(i / 40)
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(prev - 1e-6)
      prev = v
    }

    applyPlanet('volcanic', 7)
    // The hills as geology made them: caves off, so a cave's carve (which moves when cave placement
    // does, as #720 did) does not shift these statistics.
    const data = generateTerrain(7, { ...currentTerrainSettings(), caves: 0 }, { resolution: 257 })
    const n = data.resolution
    const cell = data.cell
    const half = data.size / 2
    const v = data.layout.volcano
    const vClearSq = (v.radius * 1.15) * (v.radius * 1.15)
    const obsHillSlopes: number[] = []
    const soilHillSlopes: number[] = []
    const obsHillCurv: number[] = []
    const soilHillCurv: number[] = []
    const obsPlainSlopes: number[] = []
    const spineHeights: number[] = []
    const soilLowHeights: number[] = []
    const geoScratch = { zone: 0, spine: 0, junction: 0, benchEdge: 0 }

    for (let iz = 1; iz < n - 1; iz++) {
      const z = -half + iz * cell
      for (let ix = 1; ix < n - 1; ix++) {
        const x = -half + ix * cell
        const idx = iz * n + ix
        const h = data.heights[idx]
        if (!Number.isFinite(h) || h < 6) continue
        if (data.roadDist[idx] < 24) continue
        const dxV = x - v.x, dzV = z - v.z
        if (dxV * dxV + dzV * dzV < vClearSq) continue

        const gx = (data.heights[idx + 1] - data.heights[idx - 1]) / (2 * cell)
        const gz = (data.heights[idx + n] - data.heights[idx - n]) / (2 * cell)
        const slope = Math.hypot(gx, gz)
        const curv = Math.abs(
          data.heights[idx + 1] + data.heights[idx - 1] + data.heights[idx + n] + data.heights[idx - n] - 4 * h,
        ) / (cell * cell)
        kalraithObsidianGeology(x, z, data.size, geoScratch)
        const obs = geoScratch.zone
        if (obs >= 0.8) {
          if (h > 30) { obsHillSlopes.push(slope); obsHillCurv.push(curv) }
          else if (h > 10 && h < 22 && data.volcanic[idx] < 0.15) obsPlainSlopes.push(slope)
          if (geoScratch.spine >= 0.6) spineHeights.push(h)
        } else if (obs <= 0.1) {
          if (h > 30) {
            soilHillSlopes.push(slope)
            soilHillCurv.push(curv)
          } else {
            soilLowHeights.push(h)
          }
        }
      }
    }

    expect(obsHillSlopes.length).toBeGreaterThan(200)
    expect(soilHillSlopes.length).toBeGreaterThan(200)
    expect(obsPlainSlopes.length).toBeGreaterThan(150)
    expect(spineHeights.length).toBeGreaterThan(100)
    expect(soilLowHeights.length).toBeGreaterThan(200)

    const pct = (arr: number[], q: number) => {
      const sorted = [...arr].sort((a, b) => a - b)
      return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
    }
    const obsFacetShare = obsHillSlopes.filter(s => s > 1.0).length / obsHillSlopes.length
    const soilFacetShare = soilHillSlopes.filter(s => s > 1.0).length / soilHillSlopes.length

    // Obsidian hills & fissure dikes carry sharper sheared facets and cleavage curvature than volcanic soil hills.
    expect(obsFacetShare).toBeGreaterThan(soilFacetShare + 0.06)
    expect(pct(obsHillSlopes, 0.9)).toBeGreaterThan(pct(soilHillSlopes, 0.9) + 0.35)
    expect(pct(obsHillCurv, 0.9)).toBeGreaterThan(pct(soilHillCurv, 0.9) * 1.25)
    // Coalesced obsidian vein spines/dikes stand noticeably proud above surrounding volcanic soil plains.
    expect(pct(spineHeights, 0.75)).toBeGreaterThan(pct(soilLowHeights, 0.75) + 4.0)
    // Open obsidian flow interiors outside rock massifs & dike spines stay smooth and drivable.
    expect(pct(obsPlainSlopes, 0.5)).toBeLessThan(0.14)

    // Province-aware road palettes: obsidian roads use cool dark slate-obsidian gravel (never orange soil),
    // and volcanic soil roads use darker compacted earth instead of bright pale tan.
    const rgb = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255] as const
    const [ordR, ordG, ordB] = rgb(KALRAITH_OBSIDIAN_COLORS.roadDark)
    const [orlR, orlG, orlB] = rgb(KALRAITH_OBSIDIAN_COLORS.roadLight)
    expect(ordB).toBeGreaterThan(ordR)
    expect(orlB).toBeGreaterThan(orlR)
    expect(ordG).toBeLessThan(ordB)
    expect(orlG).toBeLessThan(orlB)
    expect(orlR).toBeLessThan(96)
    const [srlR] = rgb(KALRAITH_SOIL_ROAD_COLORS.roadLight)
    expect(srlR).toBeLessThan(136)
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
    expect(paintedDom).toBeGreaterThan(100)
    expect(alkaliDom).toBeGreaterThan(60)
    expect(basaltDom).toBeGreaterThan(60)
    expect(hoodooDom).toBeGreaterThan(60)
  })

  it('keeps Badlands drivable and renders pale alkali, dark basalt, and terracotta regions on the globe', () => {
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

    const map = paintPlanetMap('badlands', 7, 256, 128, {}, 65)
    let alkaliPx = 0
    let basaltPx = 0
    let clayPx = 0
    for (let i = 0; i < map.data.length; i += 4) {
      const r = map.data[i], g = map.data[i + 1], b = map.data[i + 2]
      if (r > 155 && g > 140 && b > 115 && Math.abs(r - b) < 55) alkaliPx++
      if (r < 85 && g < 78 && b < 78 && (r + g + b) > 30) basaltPx++
      if (r > 125 && r - b > 45 && g < 130) clayPx++
    }
    expect(alkaliPx).toBeGreaterThan(100)
    expect(basaltPx).toBeGreaterThan(100)
    expect(clayPx).toBeGreaterThan(250)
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
                // Verify vertex-hoisted vKalraithObs mirrors CPU kalraithObsidianZone vein constants.
                expect(f16.vertex, `${tag} vKalraithObs`).toContain('vKalraithObs')
                expect(f16.vertex, `${tag} vein threshold`).toContain('0.57, 0.75')
                expect(f16.vertex, `${tag} tributary threshold`).toContain('0.68, 0.94')
                expect(f16.vertex, `${tag} corridor threshold`).toContain('0.26, 0.72')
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
          // Zero new cave-rock pipelines: Kalraith and legacy Obsidian share exact -lava cache key.
          expect(kalraithLook.groundBiomeKey).toBe('-lava')
          expect(obsidianLook.groundBiomeKey).toBe('-lava')
          expect(kalCave.material.customProgramCacheKey()).toBe(obsCave.material.customProgramCacheKey())

          // Blocking WebGPU hardware-limit invariant: cave-rock on Volcanic with full shadows + fog
          // must stay strictly within maxInterStageShaderVariables = 16 (max @location <= 15).
          const kalFull = buildCaveRockFullWgsl(kalMesh, prof === 1)
          expect(shaderScopeErrors(kalFull.vertex, kalFull.fragment, 'wgsl'), `kalraith cave full prof=${prof}`).toEqual([])
          const locs = wgslVaryingLocations(kalFull.vertex)
          expect(locs.length, `kalraith cave @location count prof=${prof}`).toBeGreaterThan(0)
          expect(locs.length, `kalraith cave @location count <= 16 prof=${prof}`).toBeLessThanOrEqual(16)
          expect(Math.max(...locs), `kalraith cave max @location <= 15 prof=${prof}`).toBeLessThanOrEqual(15)
          expect(kalFull.vertex).not.toContain('vCaveKalraithObs')

          const kalF16 = buildWgslF16(kalMesh)
          const obsF16 = buildWgslF16(obsMesh)
          const archF16 = buildWgslF16(archMesh)
          expect(shaderScopeErrors(kalF16.vertex, kalF16.fragment, 'wgsl'), `kalraith cave f16 prof=${prof}`).toEqual([])
          expect(shaderScopeErrors(obsF16.vertex, obsF16.fragment, 'wgsl'), `obsidian cave f16 prof=${prof}`).toEqual([])
          expect(shaderScopeErrors(archF16.vertex, archF16.fragment, 'wgsl'), `archipelago cave f16 prof=${prof}`).toEqual([])

          // Kalraith and legacy Obsidian produce byte-identical cave-rock-lava WGSL (runtime uniform gate)
          // mirroring CPU kalraithObsidianZone thresholds (0.57, 0.75) and tributary corridor (0.68, 0.94).
          expect(kalF16.fragment).toContain('0.57, 0.75')
          expect(kalF16.fragment).toContain('0.68, 0.94')
          expect(kalF16.vertex).toBe(obsF16.vertex)
          expect(kalF16.fragment).toBe(obsF16.fragment)

          // Non-lava worlds (Archipelago) omit Kalraith obsidian evaluation completely (zero WGSL overhead).
          expect(archF16.fragment).not.toContain('0.57, 0.75')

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
