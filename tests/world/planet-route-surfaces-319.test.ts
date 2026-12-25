/**
 * Issue #319: Multi-biome procedural per-route road surfaces across every active planet.
 *
 * Verifies:
 *  - Every planet recipe in PLANETS resolves a distinct, complete, finite RoadSurfacePalette
 *    in PLANET_ROAD_SURFACES with valid roughness and blend parameters.
 *  - Alpine preserves its exact signed-off granite/causeway road palette and route assignments.
 *  - Every other planet shows its second kind of road, flagstone: on the rim road, or where the
 *    summit road ends below the rim, on the place it ends at and the last of the way in (#1009).
 *  - Terrain shaders compile cleanly on Mobile L2 (WGSL f16) and Desktop L4 (WGSL f32) across
 *    newly wired biomes with zero shader scope errors and zero extra sampled textures.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { PLANET_ROAD_SURFACES, rasterCauseway, roadSurfacePaletteFor } from '../../src/world/terrain/routeSurface'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'

describe('Multi-biome procedural planet road surfaces (#319)', () => {
  const savedProfile = qualityProfile.value
  const savedLevel = qualityLevel.value

  afterEach(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(qualityLevel.def.id, savedLevel)
  })

  it('registers a distinct, finite procedural road surface configuration for every planet biome', () => {
    const signatures = new Set<string>()
    for (const planet of PLANETS) {
      const look = Number(planet.values['terrain.look'])
      const cfg = PLANET_ROAD_SURFACES[look]
      expect(cfg, `${planet.id} (look ${look}) must be wired in PLANET_ROAD_SURFACES`).toBeDefined()
      expect(cfg!.network).toBe('granite')
      if (look === 2) {
        expect(cfg!.monument).toBe('causeway')
      } else {
        expect(cfg!.routes?.rim).toBe('causeway')
        expect(cfg!.monument).toBeUndefined()
      }

      const pal = roadSurfacePaletteFor(look)
      expect(pal).toBe(cfg!.palette)
      for (const hex of [
        pal.stoneDark, pal.stoneLight, pal.stoneWarm, pal.accentDark, pal.accentLight,
        pal.kerbDark, pal.kerbLight, pal.joint, pal.passDark, pal.passLight,
        pal.bedrockDark, pal.bedrockLight, pal.cobbleDark, pal.cobbleLight,
        pal.vergeSoil, pal.vergeCast, pal.vergeGrowthDark, pal.vergeGrowthLight,
      ]) {
        expect(Number.isInteger(hex) && hex >= 0 && hex <= 0xffffff, `${planet.id} hex ${hex}`).toBe(true)
      }
      for (const r of pal.roughness) {
        expect(Number.isFinite(r) && r >= 0.2 && r <= 1.0, `${planet.id} roughness ${r}`).toBe(true)
      }
      expect(pal.passStrength).toBeGreaterThanOrEqual(0.5)
      expect(pal.passStrength).toBeLessThanOrEqual(1.0)
      expect(pal.vergeGrowthStrength).toBeGreaterThanOrEqual(0)
      expect(pal.vergeGrowthStrength).toBeLessThanOrEqual(1.5)

      const sig = `${pal.stoneDark}:${pal.passDark}:${pal.bedrockLight}:${pal.roughness.join(',')}`
      expect(signatures.has(sig), `${planet.id} should have a distinct biome road palette`).toBe(false)
      signatures.add(sig)
    }

    // Alpine keeps its exact signed-off palette and network/monument assignment
    const alpinePal = roadSurfacePaletteFor(LOOK_ALPINE)
    expect(alpinePal.stoneDark).toBe(0x57534c)
    expect(alpinePal.passDark).toBe(0x564f42)
    expect(alpinePal.vergeGrowthStrength).toBe(1.0)
    expect(alpinePal.passStrength).toBe(1.0)
  })

  it.each(PLANETS.filter(p => p.id !== 'alpine').map(p => p.id))(
    'shows both kinds of road on %s',
    planetId => {
      const recipe = PLANETS.find(p => p.id === planetId)!
      const settings = settingsForRecipe(recipe)
      const data = generateTerrain(12, { ...settings, planetRouteStyles: 1 })
      expect(data.roads.length).toBeGreaterThan(0)
      const networkRoads = data.roads.filter(r => r.kind !== 'ramp')
      expect(networkRoads.length).toBeGreaterThan(0)
      for (const road of networkRoads) {
        expect(road.surface === 'granite' || road.surface === 'causeway', `${planetId} road ${road.kind}`).toBe(true)
      }
      expect(networkRoads.some(r => r.surface === 'granite')).toBe(true)

      // As the ground's own map holds it: flagstone at the rim road, or at the summit's turnaround.
      const n = 256, weights = new Uint8Array(n * n)
      rasterCauseway(data.roads, data.size, n, weights, data.roadTurnouts)
      const rim = networkRoads.find(r => r.kind === 'rim')
      const at = rim ? rim.points[rim.points.length >> 1] : data.roadSummit
      expect(at, `${planetId} has a rim road or a summit place`).toBeTruthy()
      const cell = (v: number) => Math.round((v / data.size + 0.5) * (n - 1))
      expect(weights[cell(at!.z) * n + cell(at!.x)], `${planetId} flagstone at its ${rim ? 'rim road' : 'summit turnaround'}`).toBeGreaterThan(127)
    },
  )

  it('preserves non-Alpine terrain heightfields identically while tagging per-route surfaces', () => {
    const desert = settingsForRecipe(PLANETS.find(p => p.id === 'desert')!)
    const off = generateTerrain(4, { ...desert, planetRouteStyles: 0 })
    const on = generateTerrain(4, { ...desert, planetRouteStyles: 1 })
    expect(Buffer.from(on.heights.buffer).equals(Buffer.from(off.heights.buffer))).toBe(true)
    expect(on.roads.length).toBe(off.roads.length)
  })

  it('compiles cleanly on Mobile Medium (L2) and Desktop Very High (L4) for newly wired biomes', () => {
    const geo = new THREE.PlaneGeometry(4, 4)
    const count = geo.attributes.position.count
    for (const name of ['volcanic', 'road', 'cavity']) {
      geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count).fill(name === 'road' ? 4 : 0), 1))
    }
    try {
      for (const [profile, level] of [[1, 2], [2, 4]] as const) {
        params.set(qualityProfile.def.id, profile)
        params.set(qualityLevel.def.id, level)
        for (const look of [0, 1, 3, 4, 7, 8]) {
          const tm = createTerrainMaterial()
          try {
            tm.setLook(look, look === 0, look === 0, look === 4 ? 1e6 : 120)
            const mesh = new THREE.Mesh(geo, tm.material)
            expect(validateShaderMesh(mesh), `look=${look} prof=${profile} lvl=${level}`).toEqual([])
            if (profile === 1 && level <= 3) {
              const { fragment } = buildStages(mesh, THREE.WGSLNodeBuilder)
              // Mobile <= High must stay free of Voronoi cells() loops in the road-look branch
              expect((fragment.match(/\bfor\s*\(|\bloop\b/g) ?? []).length, `look=${look} mobile loops`).toBe(0)
            }
          } finally {
            tm.dispose()
          }
        }
      }
    } finally {
      geo.dispose()
    }
  })
})
