import { describe, expect, it } from 'vitest'
import { previewFixture } from '../core/previewFixture'
import { defineParam, params, worldSeed } from '../../shared/params'
import { PLANETS, applyPlanet, currentPlanet, decodeWorld, encodeWorld, planetName } from '../../src/world/planets'
import { sharedTerrain } from './sharedTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, hasMarsOceans, KIND_VOLCANIC, worldSeaKind } from '../../src/world/terrain/settings'
import { spawnPointAt } from '../../src/world/terrain/spawn'

defineParam<number>(previewFixture)

// With unified beta and production defaults (#680), an untouched planet link carries only recipe and seed.
function defaultLink(recipe: string, seed: number): string {
  return `${recipe}.${seed}`
}

describe('planet recipes', () => {
  it('every recipe only sets parameters that exist, within their ranges', () => {
    for (const p of PLANETS) {
      for (const id in p.values) {
        const param = params.get(id)
        expect(param, `${p.id}: ${id}`).toBeTruthy()
        const def = param!.def as { min?: number; max?: number }
        const v = p.values[id]
        if (typeof v === 'number' && def.min !== undefined) {
          expect(v, `${p.id}: ${id}`).toBeGreaterThanOrEqual(def.min)
          expect(v, `${p.id}: ${id}`).toBeLessThanOrEqual(def.max!)
        }
      }
    }
  })

  it.each(PLANETS)('$id generates a drivable island on several seeds', (p) => {
    const n = { x: 0, y: 0, z: 0 }
    for (const seed of [1, 7, 4242]) {
      applyPlanet(p.id, seed)
      expect(currentPlanet().id).toBe(p.id)
      const settings = currentTerrainSettings()
      const d = sharedTerrain(seed, settings)
      const s = new HeightSampler(d)
      // Flat spawn pads above the sea.
      for (let i = 0; i < 8; i++) {
        const sp = spawnPointAt(s, i)
        expect(s.normalAt(sp.x, sp.z, n).y, `${p.id} ${seed} pad ${i}`).toBeGreaterThan(0.99)
        expect(sp.y).toBeGreaterThan(5)
      }
      // A road from pad 0 to the summit, inside the grade cap.
      const road = d.roads.find((r) => r.kind === 'volcano')!
      const end = road.points[road.points.length - 1]
      expect(Math.abs(end.y - d.layout.summitHeight), `${p.id} ${seed} road end`).toBeLessThan(6)
      let worst = 0
      for (let i = 1; i < road.points.length; i++) {
        const a = road.points[i - 1], b = road.points[i]
        const ds = Math.hypot(b.x - a.x, b.z - a.z)
        if (ds > 0.5) worst = Math.max(worst, Math.abs(b.y - a.y) / ds)
      }
      expect(worst, `${p.id} ${seed} grade`).toBeLessThan(0.21)
      // Mars fills low basins with sea water while keeping its inland terrain dry.
      const inlandDry = settings.dry > 0 || hasMarsOceans(settings)
      expect(d.vents.length > 0).toBe(settings.kind === KIND_VOLCANIC && !inlandDry)
      expect(d.trees.length > 0).toBe((p.values['terrain.treeCover'] as number) > 0)
      expect(d.lava.lake === null).toBe(inlandDry)
    }
    applyPlanet('volcanic', 1)
  })

  it('the Desert is a dry world: at least four fifths land on every seed, with somewhere to drive to', () => {
    const desert = PLANETS.find(p => p.id === 'desert')!
    applyPlanet('desert', 1)
    for (const seed of [1, 7, 4242, 90210]) {
      const data = sharedTerrain(seed, currentTerrainSettings(), { resolution: 129 })
      const land = data.heights.filter(h => h > 0).length / data.heights.length
      expect(land, `seed ${seed}`).toBeGreaterThanOrEqual(0.8)
      expect(data.roads.length, `seed ${seed}: roads`).toBeGreaterThan(0)
    }
    expect(desert.values['terrain.landShare']).toBeGreaterThanOrEqual(0.8)
  })
  it('a default volcanic invite carries only the seed and settings that vary by channel', () => {
    // Registered defaults must agree with the volcanic recipe, or every invite link for a
    // fresh world would carry needless overrides.
    for (const id in PLANETS[0].values) {
      if (id.startsWith('terrain.') || id.startsWith('world.')) {
        expect(params.get(id)!.def.default, id).toBe(PLANETS[0].values[id])
      }
    }
    for (const p of params.all()) if (p.def.scope === 'world') params.set(p.def.id, p.def.default)
    params.applySnapshot(PLANETS[0].values, 'preset')
    expect(encodeWorld()).toBe(defaultLink('volcanic', worldSeed.value))
  })

  it('picking a planet resets what the last planet moved', () => {
    applyPlanet('moon', 5)
    expect(params.get('world.gravity')!.value).toBe(1.62)
    expect(params.get('terrain.dry')!.value).toBe(1)
    expect(params.get('world.lavaAltitude')!.value).toBe(-80)
    applyPlanet('archipelago', 5)
    expect(params.get('terrain.isles')!.value).toBeGreaterThan(0)
    applyPlanet('alpine', 5)
    expect(params.get('world.gravity')!.value).toBe(9.81)
    expect(params.get('terrain.dry')!.value).toBe(0)
    expect(params.get('terrain.craters')!.value).toBe(0)
    expect(params.get('terrain.isles')!.value).toBe(params.get('terrain.isles')!.def.default)
    expect(params.get('terrain.snowLine')!.value).toBe(0.36)
    expect(params.get('world.lavaAltitude')!.value).toBe(0)
    applyPlanet('volcanic', 1)
    expect(params.get('terrain.snowLine')!.value).toBe(2)
  })

  it('every planet has its own look, so a world can be named from its sliders', () => {
    const looks = PLANETS.map((p) => p.values['terrain.look'])
    expect(new Set(looks).size).toBe(PLANETS.length)
  })

  it('names are pronounceable, stable and varied', () => {
    expect(planetName(4821)).toBe(planetName(4821))
    const names = new Set(Array.from({ length: 500 }, (_, i) => planetName(i + 1)))
    expect(names.size).toBeGreaterThan(300)
    for (const name of names) expect(name).toMatch(/^[A-Z][a-z]+( [IVX]+)?$/)
  })

  it('a share string restores the kind, the seed and the sliders the host moved', () => {
    applyPlanet('alpine', 90210)
    params.set('world.lavaAltitude', 12)
    params.set('terrain.islandRadius', 520)
    const text = encodeWorld()
    expect(text.startsWith('alpine.90210~')).toBe(true)
    applyPlanet('volcanic', 1)
    expect(decodeWorld(text)).toBe(true)
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(90210)
    expect(params.get('world.lavaAltitude')!.value).toBe(12)
    expect(params.get('terrain.islandRadius')!.value).toBe(520)
    expect(worldSeaKind.value).toBe(1)
    // An untouched planet only needs its channel-dependent settings.
    applyPlanet('desert', 77)
    expect(encodeWorld()).toBe(defaultLink('desert', 77))
    expect(decodeWorld('not a world')).toBe(false)
    applyPlanet('volcanic', 1)
    for (const id of ['world.lavaAltitude', 'terrain.islandRadius']) params.set(id, params.get(id)!.def.default)
  })
})

describe('biome names', () => {
  it('are one vocabulary: every recipe is labelled by its look in BIOME_NAMES', async () => {
    const { BIOME_NAMES, recipeIdForLook } = await import('../../shared/recipes')
    for (const recipe of PLANETS) {
      const look = recipe.values['terrain.look'] as number
      expect(recipe.label).toBe(BIOME_NAMES[look])
      expect(recipeIdForLook(look)).toBe(recipe.id)
    }
  })
})
