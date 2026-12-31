import { describe, expect, it } from 'vitest'
import { previewFixture } from '../core/previewFixture'
import { defineParam, params, worldSeed } from '../../shared/params'
import { PLANETS, applyPlanet, currentPlanet, decodeWorld, encodeWorld, planetName, worldLinkIsNewer } from '../../src/world/planets'
import { forgetNewerWorld, newerWorldSeen } from '../../src/core/newerLink'
import { currentLinkVersion } from '../../shared/worldLinkVersion'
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
      // Flat spawn pads above the sea. Tropic lands on a coastal beach (#1251), so keep ground
      // strictly above the highest gale wave crest (`water.waveHeight / 2`) plus 2 m drop height.
      const sea = Number(params.get('world.lavaAltitude')!.value)
      const maxCrest = Number(params.get('water.waveHeight')!.value) / 2
      const minPadY = p.id === 'archipelago' ? sea + maxCrest + 2 : 5
      for (let i = 0; i < 8; i++) {
        const sp = spawnPointAt(s, i)
        expect(s.normalAt(sp.x, sp.z, n).y, `${p.id} ${seed} pad ${i}`).toBeGreaterThan(0.99)
        expect(s.heightAt(sp.x, sp.z), `${p.id} ${seed} pad ${i} ground above max wave crest`).toBeGreaterThan(sea + maxCrest)
        expect(sp.y).toBeGreaterThan(minPadY)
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
    expect(params.get('world.gravity')!.value).toBe(3.72)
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

describe('compact Sierra Alpine share links (#793, #762)', () => {
  it('encodes default rev-2 Sierra Alpine compactly so public and private invites fit inside QR v10', async () => {
    const { ALPINE_SIERRA_SETTINGS } = await import('../../shared/alpineSierra')
    const { canonicalNameSeed, canonicalSeed } = await import('../../shared/publicWorldIdentity')
    const { inviteAddress } = await import('../../src/ui/LobbyAddress')
    const { encodeQr } = await import('../../src/ui/QrCode')
    const { planetDayLength } = await import('../../src/world/sky/dayCycle')

    const seed = canonicalSeed('alpine')
    const nameSeed = canonicalNameSeed('alpine')
    applyPlanet('alpine', seed, { fresh: true, nameSeed, source: 'preset' })
    params.set('sun.dayLength', planetDayLength('alpine'), 'preset')
    params.set('world.spaceBases', 2, 'preset')
    const encoded = encodeWorld()
    expect(encoded).toContain('terrain.alpineRevision=2')
    expect(encoded).not.toContain('terrain.alpineRelief=')
    expect(encoded).not.toContain('weather.alpineValleyMist=')

    const publicInvite = inviteAddress(new URL('https://beta.mira.cc/'), 'public-alpine#1', encoded)
    const privateInvite = inviteAddress(new URL('https://beta.mira.cc/'), 'party-1797808586863', encoded)
    expect(new TextEncoder().encode(publicInvite).length).toBeLessThanOrEqual(216)
    expect(new TextEncoder().encode(privateInvite).length).toBeLessThanOrEqual(216)
    expect(() => encodeQr(publicInvite)).not.toThrow()
    expect(() => encodeQr(privateInvite)).not.toThrow()

    const before = params.snapshot('world')
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(decodeWorld(encoded)).toBe(true)
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(seed)
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
      expect(params.get(id)?.value, id).toBe(value)
    }
    expect(params.snapshot('world')).toEqual(before)
  })

  it('round-trips custom rev-1 Alpine overrides, including edits back to base Alpine defaults', async () => {
    const { ALPINE_SIERRA_SETTINGS } = await import('../../shared/alpineSierra')
    const alpine = PLANETS.find(p => p.id === 'alpine')!
    applyPlanet('alpine', 373048, { fresh: true, nameSeed: 12345, source: 'preset' })
    // Override Sierra settings back toward base Alpine defaults and custom values.
    const baseSnowLine = alpine.values['terrain.snowLine'] as number
    params.set('terrain.snowLine', baseSnowLine)
    params.set('terrain.treeCover', 0)
    params.set('terrain.alpineRelief', 3)
    params.set('world.gravity', 4.2)
    params.set('world.atmosphere', 0.32)

    const encoded = encodeWorld()
    expect(encoded).toContain('terrain.alpineRevision=2')
    expect(encoded).toContain(`terrain.snowLine=${baseSnowLine}`)
    expect(encoded).toContain('terrain.treeCover=0')
    expect(encoded).toContain('terrain.alpineRelief=3')
    expect(encoded).toContain('world.gravity=4.2')
    expect(encoded).toContain('world.atmosphere=0.32')

    const expected = params.snapshot('world')
    applyPlanet('desert', 77, { source: 'preset' })
    expect(decodeWorld(encoded)).toBe(true)
    expect(params.snapshot('world')).toEqual(expected)
    expect(params.get('terrain.snowLine')?.value).toBe(baseSnowLine)
    expect(params.get('terrain.treeCover')?.value).toBe(0)
    expect(params.get('terrain.alpineRelief')?.value).toBe(3)
    expect(params.get('world.gravity')?.value).toBe(4.2)
    expect(params.get('world.atmosphere')?.value).toBe(0.32)
    // Unedited Sierra settings still restore cleanly from the rev-1 baseline.
    expect(params.get('weather.alpineValleyMist')?.value).toBe(ALPINE_SIERRA_SETTINGS['weather.alpineValleyMist'])
    expect(params.get('water.clarity')?.value).toBe(ALPINE_SIERRA_SETTINGS['water.clarity'])
  })

  it('keeps legacy verbose rev-1 Alpine links and rev-0 classic Alpine links bit-for-bit compatible', async () => {
    const { ALPINE_SIERRA_SETTINGS } = await import('../../shared/alpineSierra')
    const alpine = PLANETS.find(p => p.id === 'alpine')!

    // A compact rev-1 share link from v26.12.2011 carries no link version (#827), so it opens with the
    // ground-shaping Sierra values of v26.12.2307 and every later row at its legacy value. That
    // ground has the eroded ranges (alpineGeomorph 1) even for links made before #807 shipped,
    // which cannot be told apart: the owner, 23 December 2026, "Open the new eroded ranges".
    const { LINK_VERSIONS } = await import('../../shared/worldLinkVersion')
    const { TERRAIN_PARAM_IDS } = await import('../../src/world/terrain/settings')
    const V0_SIERRA_GROUND: Record<string, number> = {
      'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4, 'terrain.alpineGeomorph': 1, 'terrain.treeCover': 0.7, 'terrain.snowLine': 0.64,
    }
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(decodeWorld('alpine.373048~terrain.alpineRevision=1')).toBe(true)
    expect(params.get('terrain.alpineRevision')?.value).toBe(1)
    for (const [id, value] of Object.entries(V0_SIERRA_GROUND)) expect(params.get(id)?.value, id).toBe(value)
    for (const row of LINK_VERSIONS) if (!row.recipes || row.recipes.includes('alpine')) expect(params.get(row.id)?.value, row.id).toBe(row.legacy)
    // A ground-shaping key in the Sierra stamp is one of three things. It was there at version 0. Or it is
    // a matter of taste, with a row, so older links keep what they had. Or it is an improvement for every
    // world (the owner, 24 December 2026, worldLinkVersion.ts): then it is the registry's default too, so
    // an old save that says nothing about it gets it as an old link does. Bug this catches: an improvement
    // that reaches new worlds and old links but leaves the same world, saved, on the old ground.
    for (const id of Object.keys(ALPINE_SIERRA_SETTINGS)) {
      if (!TERRAIN_PARAM_IDS.has(id) || id === 'terrain.alpineRevision') continue
      const improvesEveryWorld = params.get(id)?.def.default === ALPINE_SIERRA_SETTINGS[id]
      expect(id in V0_SIERRA_GROUND || LINK_VERSIONS.some(row => row.id === id) || improvesEveryWorld,
        `${id}: better ground for every world is also its registry default; a matter of taste needs a LINK_VERSIONS row`).toBe(true)
    }
    // Shared again, it opens the same world.
    const reshared = encodeWorld(), opened = params.snapshot('world')
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(decodeWorld(reshared)).toBe(true)
    expect(params.snapshot('world')).toEqual(opened)

    // Legacy verbose rev-1 link spelling out all Sierra params plus a custom override.
    const verbosePairs = Object.entries({ ...ALPINE_SIERRA_SETTINGS, 'terrain.alpineRevision': 1, 'water.clarity': 14 })
      .map(([id, value]) => `${id}=${value}`)
      .join(',')
    const verboseLink = `alpine.373048~${verbosePairs}`
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(decodeWorld(verboseLink)).toBe(true)
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
      const expected = id === 'water.clarity' ? 14 : id === 'terrain.alpineRevision' ? 1 : value
      expect(params.get(id)?.value, id).toBe(expected)
    }

    // Rev-0 classic Alpine (absent revision) must NOT inherit rev-1 Sierra overrides.
    applyPlanet('alpine', 82341, { fresh: true, source: 'preset' })
    expect(decodeWorld('alpine.82341')).toBe(true)
    expect(params.get('terrain.alpineRevision')?.value).toBe(0)
    expect(params.get('terrain.alpineRelief')?.value).toBe(0)
    expect(params.get('terrain.treeCover')?.value).toBe(0)
    expect(params.get('terrain.snowLine')?.value).toBe(alpine.values['terrain.snowLine'])
    expect(encodeWorld()).toBe('alpine.82341')

    // Explicit rev-0 Alpine link with partial Ascent relief stays rev-0.
    expect(decodeWorld('alpine.82341~terrain.alpineAscent=1,terrain.alpineRelief=2,terrain.alpineRevision=0')).toBe(true)
    expect(params.get('terrain.alpineRevision')?.value).toBe(0)
    expect(params.get('terrain.alpineRelief')?.value).toBe(2)
    expect(params.get('terrain.treeCover')?.value).toBe(0)
    applyPlanet('volcanic', 1, { source: 'preset' })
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

describe('world link versions (#827)', () => {
  it('gives a link each versioned setting at the value its version had', async () => {
    const { linkVersionValues, parseLinkVersion, currentLinkVersion } = await import('../../shared/worldLinkVersion')
    const rows = [
      { version: 1, id: 'terrain.alpineShelves', value: 1, legacy: 0, recipes: ['alpine'], sierra: true },
      { version: 2, id: 'terrain.springRevision', value: 1, legacy: 0 },
    ]
    expect(currentLinkVersion(rows)).toBe(2)
    expect(linkVersionValues('alpine', true, 0, rows)).toEqual({ 'terrain.alpineShelves': 0, 'terrain.springRevision': 0 })
    expect(linkVersionValues('alpine', true, 1, rows)).toEqual({ 'terrain.alpineShelves': 1, 'terrain.springRevision': 0 })
    expect(linkVersionValues('alpine', true, 2, rows)).toEqual({ 'terrain.alpineShelves': 1, 'terrain.springRevision': 1 })
    // A row for the Sierra preset leaves classic Alpine and other biomes alone; an all-biome row reaches them.
    expect(linkVersionValues('alpine', false, 2, rows)).toEqual({ 'terrain.springRevision': 1 })
    expect(linkVersionValues('ice', true, 0, rows)).toEqual({ 'terrain.springRevision': 0 })
    for (const raw of ['', 'x', '-1', '1.5', '1e9']) expect(parseLinkVersion(raw), raw).toBe(0)
    // The version written: only versions where an applicable row changes. An old Ice world matches
    // versions 0 and 1 alike (the Alpine row does not reach it) and writes no marker.
    const { matchingLinkVersion } = await import('../../shared/worldLinkVersion')
    const old = (id: string) => ({ 'terrain.alpineShelves': 0, 'terrain.springRevision': 0 } as Record<string, number>)[id]
    const fresh = (id: string) => ({ 'terrain.alpineShelves': 1, 'terrain.springRevision': 1 } as Record<string, number>)[id]
    expect(matchingLinkVersion('ice', false, old, rows)).toBe(0)
    expect(matchingLinkVersion('ice', false, fresh, rows)).toBe(2)
    expect(matchingLinkVersion('alpine', true, old, rows)).toBe(0)
    expect(matchingLinkVersion('alpine', true, (id: string) => id === 'terrain.alpineShelves' ? 1 : 0, rows)).toBe(1)
    expect(matchingLinkVersion('alpine', true, fresh, rows)).toBe(2)
    // Shelves on by hand on an old world matches no version: the link names it outright.
    expect(matchingLinkVersion('alpine', true, (id: string) => id === 'terrain.springRevision' ? 1 : 0, rows)).toBe(null)
    expect(parseLinkVersion('3')).toBe(3)
  })

  it('writes the version a world matches, so an old world shared now keeps a short link', async () => {
    const { LINK_VERSIONS } = await import('../../shared/worldLinkVersion')
    const alpineRows = LINK_VERSIONS.filter(row => !row.recipes || row.recipes.includes('alpine'))
    applyPlanet('alpine', 373048, { fresh: true, nameSeed: 0, source: 'preset' })
    // Back to the values every row had before it: an old world. Its link carries no marker and names no row.
    for (const row of alpineRows) params.set(row.id, row.legacy, 'preset')
    const code = encodeWorld()
    expect(code).not.toMatch(/(?:~|,)v=/)
    for (const row of alpineRows) expect(code).not.toContain(`${row.id}=`)
    const opened = params.snapshot('world')
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(decodeWorld(code)).toBe(true)
    expect(params.snapshot('world')).toEqual(opened)
    applyPlanet('volcanic', 1, { source: 'preset' })
  })

  it('reads a marker it knows without treating it as a setting', () => {
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(decodeWorld(`desert.77~v=${currentLinkVersion()}`)).toBe(true)
    expect(currentPlanet().id).toBe('desert')
    applyPlanet('volcanic', 1, { source: 'preset' })
  })

  // #1036. The bug: a link written by a newer Mira names settings this build drops or lowers, so it
  // opened on different ground from the sender's, without a word.
  it('does not open a link from a newer version, changes nothing and says so', () => {
    applyPlanet('volcanic', 1, { source: 'preset' })
    forgetNewerWorld()
    const before = params.snapshot('world')
    const newer = `alpine.373048~terrain.alpineRevision=2,v=${currentLinkVersion() + 1}`
    expect(worldLinkIsNewer(newer)).toBe(true)
    expect(decodeWorld(newer)).toBe(false)
    expect(currentPlanet().id).toBe('volcanic')
    expect(params.snapshot('world')).toEqual(before)
    expect(newerWorldSeen()).toBe(true)
    // The marker alone decides: the same link at this build's version opens.
    forgetNewerWorld()
    expect(worldLinkIsNewer(`alpine.373048~terrain.alpineRevision=2,v=${currentLinkVersion()}`)).toBe(false)
    expect(worldLinkIsNewer('alpine.373048')).toBe(false)
    expect(decodeWorld(`alpine.373048~terrain.alpineRevision=2,v=${currentLinkVersion()}`)).toBe(true)
    expect(newerWorldSeen()).toBe(false)
    applyPlanet('volcanic', 1, { source: 'preset' })
  })

  it('fits every biome\'s public and private invite, and a six-digit Alpine seed, in the QR code', async () => {
    const { canonicalNameSeed, canonicalSeed } = await import('../../shared/publicWorldIdentity')
    const { inviteAddress } = await import('../../src/ui/LobbyAddress')
    const { encodeQr } = await import('../../src/ui/QrCode')
    const { planetDayLength } = await import('../../src/world/sky/dayCycle')
    const base = new URL('https://beta.mira.cc/')
    const worlds: [string, number, number][] = PLANETS.map(p => [p.id, canonicalSeed(p.id), canonicalNameSeed(p.id)])
    worlds.push(['alpine', 894493, 412345])
    const faults: string[] = []
    for (const [id, seed, nameSeed] of worlds) {
      applyPlanet(id, seed, { fresh: true, nameSeed, source: 'preset' })
      params.set('sun.dayLength', planetDayLength(id), 'preset')
      params.set('world.spaceBases', 2, 'preset')
      const code = encodeWorld()
      for (const room of [`public-${id}#1`, 'party-1797808586863']) {
        const url = inviteAddress(base, room, code)
        try { encodeQr(url) } catch { faults.push(`${id} ${seed} in ${room}: ${new TextEncoder().encode(url).length} bytes`) }
      }
    }
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(faults, faults.join('\n')).toEqual([])
  })
})

describe('the glass country of Fire (#1093)', () => {
  it('opens with as many plants as its link says, though the file that draws them has not loaded', () => {
    applyPlanet('volcanic', 1, { source: 'preset' })
    expect(decodeWorld('volcanic.7~flora.obsidianDensity=0.5')).toBe(true)
    expect(params.get('flora.obsidianDensity')?.value).toBe(0.5)
    expect(encodeWorld()).toContain('flora.obsidianDensity=0.5')
    params.set('flora.obsidianDensity', 1)
    applyPlanet('volcanic', 1, { source: 'preset' })
  })
})
