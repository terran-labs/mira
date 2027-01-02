import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { currentTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'

const REPO_ROOT = resolve(__dirname, '../..')

const LAZY_FLORA_SPECIFIERS = [
  './fireFlora/FireFlora',
  './fireHistory',
  './obsidianBlades/field',
  './starBloom/StarBlooms',
  './goatTrails/GoatTrails',
  '../moonAlienBase',
  './MoonMarker',
  './tropicFlora/TropicFlora',
  './ArchipelagoFerns',
  './glacialFlora/GlacialFlora',
  './biomeFlora/BiomeFloraSystem',
  './MarsRocks',
  './MarsPebbles',
  './LakeFloorScenery',
  './BenthicReef',
  './SeabedLife',
  './SunkenStructureSystem',
  './NaturalArches',
  './MonumentSystem',
  './Grottos',
  './trees',
  '../architecture/SpaceBaseSystem',
] as const

function settingsFor(overrides: Partial<TerrainSettings>): TerrainSettings {
  return { ...currentTerrainSettings(), ...overrides }
}

describe('Biome-conditional terrain flora dynamic loader (Moonshot 4 Batch C)', () => {
  it('ProceduralTerrain.ts keeps all 22 biome flora/prop systems off its static runtime import graph', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'src/world/terrain/ProceduralTerrain.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, '')

    const runtimeSpecifiers = new Set<string>()
    const re = /(?:^|\n)\s*import\s+(?!type\b)([\s\S]*?)\bfrom\s+['"]([^'"]+)['"]/g
    for (const match of src.matchAll(re)) {
      const clause = match[1].trim()
      const spec = match[2]
      const brace = clause.match(/^\{([^}]*)\}$/)
      if (brace) {
        const items = brace[1].split(',').map(s => s.trim()).filter(Boolean)
        if (items.length > 0 && items.every(item => /^type\s+/.test(item))) continue
      }
      runtimeSpecifiers.add(spec)
    }

    for (const forbidden of LAZY_FLORA_SPECIFIERS) {
      expect(runtimeSpecifiers.has(forbidden), `ProceduralTerrain.ts must not statically import ${forbidden}`).toBe(false)
    }
  })

  it('registers all extracted biome flora params at boot before any dynamic chunk loads', async () => {
    await import('../../src/world/terrain/biomeFloraLoader')
    await import('../../src/world/terrain/sunkenLayout')
    const expectedIds = [
      'water.reefBend',
      'water.reefSpring',
      'water.kelpDetail',
      'water.kelpFade',
      'water.frondBend',
      'world.grottoSeed',
      'world.grottoDensity',
      'grotto.glow',
      'flora.glacialLightGain',
      'terrain.goatTrails',
      'lod.lunarCourt',
      'trees.coniferHeroReach',
      'trees.riparianShare',
      'world.sunkenGateBoost',
      'world.sunkenGlow',
    ]
    for (const id of expectedIds) {
      expect(params.get(id), `param ${id} must be registered at boot`).toBeDefined()
    }
  })

  it('prefetchBiomeFloraForSettings loads only Moon modules for dry Moon worlds', async () => {
    vi.resetModules()
    const loader = await import('../../src/world/terrain/biomeFloraLoader')
    await loader.prefetchBiomeFloraForSettings(settingsFor({ look: 7, dry: 1, treeCover: 0 }))
    const loaded = new Set(loader.loadedBiomeFloraKeys())

    expect(loaded.has('moonMarker')).toBe(true)
    expect(loaded.has('moonAlienBase')).toBe(true)
    expect(loaded.has('tropicFlora')).toBe(false)
    expect(loaded.has('archipelagoFerns')).toBe(false)
    expect(loaded.has('glacialFlora')).toBe(false)
    expect(loaded.has('biomeFlora')).toBe(false)
    expect(loaded.has('fireFlora')).toBe(false)
    expect(loaded.has('starBlooms')).toBe(false)
    expect(loaded.has('benthicReef')).toBe(false)
    expect(loaded.has('seabedLife')).toBe(false)
    expect(loaded.has('sunkenStructures')).toBe(false)
    expect(loaded.has('lakeFloor')).toBe(false)
    expect(loaded.has('marsPebbles')).toBe(false)
  })

  it('prefetchBiomeFloraForSettings loads Desert flora without unrelated biome chunks', async () => {
    vi.resetModules()
    const loader = await import('../../src/world/terrain/biomeFloraLoader')
    await loader.prefetchBiomeFloraForSettings(settingsFor({ look: 1, dry: 1, treeCover: 0 }))
    const loaded = new Set(loader.loadedBiomeFloraKeys())

    expect(loaded.has('biomeFlora')).toBe(true)
    expect(loaded.has('tropicFlora')).toBe(false)
    expect(loaded.has('glacialFlora')).toBe(false)
    expect(loaded.has('fireFlora')).toBe(false)
    expect(loaded.has('moonMarker')).toBe(false)
    expect(loaded.has('moonAlienBase')).toBe(false)
    expect(loaded.has('marsPebbles')).toBe(false)
    expect(loaded.has('starBlooms')).toBe(false)
  })

  it('prefetchBiomeFloraForSettings loads Volcanic fire/obsidian modules without Glacial or Tropic chunks', async () => {
    vi.resetModules()
    const loader = await import('../../src/world/terrain/biomeFloraLoader')
    await loader.prefetchBiomeFloraForSettings(settingsFor({ look: 0, dry: 0, treeCover: 0 }))
    const loaded = new Set(loader.loadedBiomeFloraKeys())

    expect(loaded.has('fireFlora')).toBe(true)
    expect(loaded.has('obsidianField')).toBe(true)
    expect(loaded.has('tropicFlora')).toBe(false)
    expect(loaded.has('glacialFlora')).toBe(false)
    expect(loaded.has('biomeFlora')).toBe(false)
    expect(loaded.has('moonMarker')).toBe(false)
    expect(loaded.has('marsPebbles')).toBe(false)
  })
})
