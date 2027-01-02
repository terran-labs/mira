/**
 * Search in the world and the marker it sets (#1155). Each case is a way a player would be sent
 * to the wrong place, told of something meant to stay hidden, or stuck with a marker.
 */
import { describe, expect, it } from 'vitest'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import { geographyOf, type GeographyPlace } from '../../src/world/guide/geography'
import { LOST_AFTER, Waypoint, followFind, type CreatureTracker } from '../../src/world/guide/waypoint'
import {
  HERDS_EACH, asksCreature, asksWayOut, botFinds, compassPoint, creatureFinds, findRank, nearestFirst, nearestSea, placeFinds, searchFinds, wayOut,
  type FindTerrain, type WorldFind,
} from '../../src/world/guide/worldIndex'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { LEAD_WATER_EPS, emptyLeadPlan, iceTopAt, iceTopGrid, planLeads } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainLandmark } from '../../src/world/Terrain'
import { mapPlayers, mapShow } from '../../shared/mapParams'
import { BOT_ID_BASE } from '../../shared/protocol'
import { NetClient } from '../../src/net'
import { registerWildlifeSource, type WildlifeSource } from '../../src/world/wildlifeRegistry'
import { CREATURE_SOURCES } from '../../src/world/guide/creatures'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { sharedTerrain } from './sharedTerrain'

const SIZE = 2048
const herd = (label: string, id: string, at: [number, number, number][]): WildlifeSource => visit => at.forEach(([x, y, z], i) => visit(x, y, z, 1, i, id, label, undefined, 0))
const find = (over: Partial<WorldFind>): WorldFind => ({ id: 'a', name: 'Cave', kind: 'Cave', group: 'cave', words: '', x: 0, y: 0, z: 0, radius: 10, ...over })
const flat = (over: Partial<FindTerrain> = {}): FindTerrain => ({ size: SIZE, heightAt: () => 5, ...over })

describe('what Search finds', () => {
  it('finds the pair once under Friends and excludes other wildlife', () => {
    const from = {x:0, y:0, z:0}
    const finds = creatureFinds([visit => {
      visit(5,0,0,.45,3,'arctic-foxes','an arctic fox',true,10)
      visit(6,0,0,.45,3,'arctic-foxes','an arctic fox',true,10)
      visit(4,0,0,1,3,'seals','a seal',true,10)
    }], from, 2048)
    expect(searchFinds(finds,'friends',from,2048).map(f => f.live)).toEqual(['arctic-foxes'])
  })

  it.each(lobbyOrbitPlanets())('finds the main settlement on $label by its common names', ({ id }) => {
    const site: TerrainLandmark = { x: 700, z: 20, kind: id === 'desert' ? 'sanctuary' : 'base' }
    if (id === 'ares') site.baseKind = 'spoketown'
    if (id === 'moon') site.baseKind = 'alien'
    const finds = placeFinds(flat({ landmarks: () => [site] }))
    const name = id === 'ares' ? 'Spoketown' : id === 'moon' ? 'Alien Base' : id === 'desert' ? 'Desert sanctuary' : 'Space base'
    for (const query of ['space base', 'base', 'colony', 'settlement', 'spaceport']) {
      expect(searchFinds(finds, query, { x: 0, z: 0 }, SIZE)[0], query).toMatchObject({ name, x: site.x, z: site.z })
    }
  })

  it('finds an animal by the name its own source gave it, with nothing listed by hand', () => {
    const finds = creatureFinds([herd('a narwhal', 'narwhal', [[100, -4, 0]])], { x: 0, z: 0 }, SIZE)
    expect(finds).toHaveLength(1)
    expect(finds[0]).toMatchObject({ name: 'Narwhal', group: 'creature', live: 'narwhal', x: 100 })
    expect(searchFinds(finds, 'narwhal', { x: 0, z: 0 }, SIZE)).toHaveLength(1)
    expect(searchFinds(finds, 'creatures', { x: 0, z: 0 }, SIZE)).toHaveLength(1)
  })
  it('lists a herd once, where its nearest animal stands, and only the nearest few herds', () => {
    const at: [number, number, number][] = [[210, 0, 0], [200, 0, 0], [220, 0, 0]]
    for (let i = 0; i < 9; i++) at.push([0, 0, 100 + i * 90])
    const finds = creatureFinds([herd('a deer', 'deer', at)], { x: 0, z: 0 }, SIZE)
    expect(finds).toHaveLength(HERDS_EACH)
    const all = creatureFinds([herd('a deer', 'deer', at.slice(0, 3))], { x: 0, z: 0 }, SIZE)
    expect(all.map(f => f.x)).toEqual([200])
  })
  it('puts the nearest first by the short way round the planet', () => {
    const from = { x: 1000, z: 0 }
    const near = find({ id: 'over the seam', x: -1000 }), far = find({ id: 'this side', x: 800 })
    expect(nearestFirst([far, near], from, SIZE).map(f => f.id)).toEqual(['over the seam', 'this side'])
    expect(searchFinds([far, near], 'cave', from, SIZE)[0].id).toBe('over the seam')
  })
  it('matches whole words from their beginning, plurals and accents, never the middle of a word', () => {
    expect(findRank({ name: 'Space base', kind: 'Space base', words: '' }, 'bases')).toBe(2)
    expect(findRank({ name: 'Whale shark', kind: 'Creature', words: '' }, 'whale sh')).toBe(1)
    expect(findRank({ name: 'Lake Velmora', kind: 'Lake', words: '' }, 'vélmora')).toBe(2)
    expect(findRank({ name: 'Natural arch', kind: 'Natural arch', words: '' }, 'ur')).toBe(-1)
    expect(findRank({ name: 'Cave', kind: 'Cave', words: '' }, '  ')).toBe(-1)
  })
  it('leads with what is named over what merely answers to the word, however near', () => {
    const base = find({ id: 'base', name: 'Space base', kind: 'Space base', group: 'base', words: 'spire', x: 10 })
    const spire = find({ id: 'spire', name: 'Spire', kind: 'Spire', group: 'landmark', x: 900 })
    expect(searchFinds([base, spire], 'spire', { x: 0, z: 0 }, SIZE).map(f => f.id)).toEqual(['spire', 'base'])
    // A burrow is a cave too: it takes its place among them by distance.
    const caves = [find({ id: 'far cave', x: 900 }), find({ id: 'burrow', name: 'Burrow', kind: 'Burrow', words: 'cave den', x: 300 })]
    expect(searchFinds(caves, 'cave', { x: 0, z: 0 }, SIZE).map(f => f.id)).toEqual(['burrow', 'far cave'])
  })
  it('never asks for a grotto\'s hidden chamber or names one', () => {
    let asked = 0
    const cave = { x: 40, z: 60, kind: 'cavern', feature: 'grotto' } as TerrainLandmark
    const terrain = { ...flat({ landmarks: () => [cave] }), mapSanctum: () => { asked++; return { x: 45, z: 70 } } }
    const finds = placeFinds(terrain)
    expect(finds).toHaveLength(1)
    expect(finds[0]).toMatchObject({ name: 'Coastal grotto', x: 40, z: 60 })
    expect(asked).toBe(0)
    expect(JSON.stringify(finds)).not.toMatch(/sanctum|secret|hidden|verse|song/i)
  })
  it('offers a way out only where there is something to get out of', () => {
    const mouth = find({ id: 'mouth', x: 1000, z: 0, y: 12 })
    expect(wayOut(flat(), [mouth], { x: 0, y: 5, z: 0 })).toBeNull()
    expect(['surface', 'way out', 'exit'].map(asksWayOut)).toEqual([true, true, true]); expect(['whale', 'cave', 'w'].map(asksWayOut)).toEqual([false, false, false])
    expect(wayOut(flat({ isInsideEnclosureAt: () => true }), [mouth], { x: -1000, y: 0, z: 0 })).toMatchObject({ x: 1000, y: 12, group: 'exit' })
    // At sea against the seam: the nearest shore is on the other side of it.
    const sea = flat({ heightAt: x => wrapCoord(x, SIZE) < -960 ? 8 : -20, liquidLevelAt: () => 0 })
    const shore = wayOut(sea, [], { x: 1000, y: 0, z: 0 })!
    expect(shore.name).toBe('Nearest shore')
    expect(shore.x).toBeLessThan(-960); expect(shore.x).toBeGreaterThanOrEqual(-SIZE / 2)
    expect(wrapDistance(1000, 0, shore.x, shore.z, SIZE)).toBeLessThan(120)
  })
  it('does not call a frozen sea open water', () => {
    const body = (frozen: boolean) => flat({ heightAt: () => -20, liquidLevelAt: () => 0, liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen }) })
    expect(nearestSea(body(true), { x: 0, z: 0 })).toBeNull()
    expect(nearestSea(body(false), { x: 0, z: 0 })).toMatchObject({ name: 'Open sea' })
  })
  it('names compass points with north at -z and east at +x', () => {
    expect([[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1]].map(([x, z]) => compassPoint(x, z))).toEqual(['N', 'E', 'S', 'W', 'NE'])
  })
})

describe('the words a player types', () => {
  const HERE = { x: 0, z: 0 }
  const names = (finds: readonly WorldFind[], query: string) => searchFinds(finds, query, HERE, SIZE).map(f => f.name)

  it('finds every animal by any word for one, and a yeti by its own and its other names', () => {
    const gone = [
      registerWildlifeSource(herd('a Yeti family', 'glacial-yeti', [[300, 0, 0]])),
      registerWildlifeSource(herd('polar bears', 'glacial-polar-bear', [[100, 0, 0]])),
    ]
    try {
      const finds = creatureFinds(CREATURE_SOURCES, HERE, SIZE)
      for (const word of ['creature', 'creatures', 'npc', 'npcs', 'NPC', 'animal', 'animals', 'wildlife', 'fauna', 'critters', 'mobs', 'beast', 'character', 'resident', 'friend', 'living', 'life'])
        expect(names(finds, word), word).toEqual(['Polar bears', 'Yeti family'])
      for (const word of ['yeti', 'yetis', 'bigfoot', 'sasquatch', 'abominable snowman', 'tribe']) expect(names(finds, word), word).toEqual(['Yeti family'])
      for (const word of ['bear', 'polar bear', 'bears']) expect(names(finds, word), word).toEqual(['Polar bears'])
      // On the way to "bear", which every "beast" also begins like.
      expect(names(finds, 'bea')).toEqual(['Polar bears'])
    } finally { for (const off of gone) off() }
  })
  it('finds an animal by one, by many and by what else it is called', () => {
    const cast: [string, string[]][] = [
      ['an arctic fox', ['foxes', 'fox']], ['wolves', ['wolf', 'wolves']], ['river otters', ['otter']], ['Elk', ['moose', 'elk', 'antlers']],
      ['mountain goats', ['ibex', 'goat']], ['a Weddell seal', ['seals']], ['Red-footed boobies', ['booby', 'boobies', 'bird', 'birds', 'flock']],
      ['Golden eagle', ['bird', 'hawk']], ['orcas', ['killer whale', 'orca']], ['cottontails', ['rabbit', 'bunnies']], ['beach crabs', ['crab']], ['Jellyfish', ['jellies']],
    ]
    for (const [label, words] of cast) for (const word of words)
      expect(names(creatureFinds([herd(label, 'x', [[50, 0, 0]])], HERE, SIZE), word), `${word} for ${label}`).toHaveLength(1)
  })
  it('finds places by everyday words, and the true thing before the next best', () => {
    const mark = (x: number, kind: string, feature?: string) => ({ x, z: 0, kind, feature }) as TerrainLandmark
    const geo = (x: number, kind: string, name: string) => ({ x, y: 9, z: 0, radius: 20, kind, name })
    const world = (landmarks: TerrainLandmark[]) => placeFinds({ ...flat({ landmarks: () => landmarks }),
      geography: () => [geo(500, 'peak', 'Pyrtarion'), geo(600, 'lake', 'Lake Nym'), geo(700, 'waterfall', 'Nym Falls'), geo(800, 'volcano', 'Mount Oro')] as GeographyPlace[],
      materializationPoint: () => ({ position: { x: 5, y: 5, z: 5 }, heading: 0 }) as unknown as ReturnType<NonNullable<FindTerrain['materializationPoint']>> })
    const plain = world([mark(100, 'cavern', 'inland'), mark(200, 'base'), mark(300, 'shipwreck'), mark(400, 'monument', 'arch')])
    const first: Record<string, string> = {
      cavern: 'Cave', caves: 'Cave', den: 'Cave', tunnel: 'Cave', spacebase: 'Space base', 'space base': 'Space base', station: 'Space base', dome: 'Space base', camp: 'Space base',
      hill: 'Pyrtarion', summit: 'Pyrtarion', cliffs: 'Pyrtarion', mountains: 'Pyrtarion', volcanoes: 'Mount Oro', lava: 'Mount Oro',
      water: 'Lake Nym', pond: 'Lake Nym', stream: 'Nym Falls', waterfalls: 'Nym Falls', ship: 'Sunken wreck', ruins: 'Sunken wreck', bridge: 'Natural arch', arches: 'Natural arch',
      spawn: 'Arrival pad', home: 'Arrival pad',
    }
    for (const [word, name] of Object.entries(first)) expect(names(plain, word)[0], word).toBe(name)
    // With a real tunnel in the world, a nearer cave is not offered as one.
    expect(names([...plain, ...placeFinds(flat({ landmarks: () => [mark(900, 'cavern', 'through-tunnel')] }))], 'tunnel')).toEqual(['Tunnel'])
    expect(names(plain, 'xylophone')).toEqual([])
  })
  it('finds the bots driving about, and follows the one that was picked', () => {
    const bots: [number, string, number][] = [[200, 'Temolin', 90], [201, 'Pippo', 40]]
    const finds = botFinds(visit => bots.forEach(([id, name, x]) => visit(id, name, x, 0, 0)))
    for (const word of ['npc', 'npcs', 'bot', 'bots', 'driver', 'drivers']) expect(names(finds, word), word).toEqual(['Pippo', 'Temolin'])
    expect(finds.map(f => f.live)).toEqual(['bot:200', 'bot:201'])
    // A place of the same name comes first, however near the bot is.
    expect(names([...finds, find({ name: 'Pippo Peak', group: 'peak', x: 900 })], 'pippo')).toEqual(['Pippo Peak', 'Pippo'])
    expect(names(finds, 'creature')).toEqual([])
    // Nor before an animal that only answers to it; and "dr" is on the way to a setting.
    const shark = creatureFinds([herd('Whale shark', 'whale-shark', [[800, 0, 0]])], HERE, SIZE)
    expect(names([...shark, ...botFinds(visit => visit(202, 'Fish', 10, 0, 0))], 'fish')).toEqual(['Whale shark', 'Fish'])
    expect(names(finds, 'dr')).toEqual([])
  })
  it('lists no bot when the host keeps players off the map, or has no map at all', () => {
    const net = { mapLayersScratch: undefined, wrapSize: SIZE, shown: () => true, displayName: () => 'Pippo', bots: null,
      remotes: new Map([1, BOT_ID_BASE].map(id => [id, { vehicle: { object: { position: { x: 1030, y: 2, z: 3 } } } }])) }
    const seen = () => { const out: number[][] = []; NetClient.prototype.eachBot.call(net as unknown as NetClient, (id, _name, x, y, z) => out.push([id, x, y, z])); return out }
    const was = [mapShow.value, mapPlayers.value] as const
    try {
      mapShow.value = true; mapPlayers.value = true
      expect(seen(), 'the bot and never the person').toEqual([[BOT_ID_BASE, -1018, 2, 3]])
      mapPlayers.value = false; expect(seen()).toEqual([])
      mapPlayers.value = true; mapShow.value = false; expect(seen()).toEqual([])
    } finally { [mapShow.value, mapPlayers.value] = was }
  })
  it('knows the arrival pad of one world from that of another, so its marker does not outlive the world', () => {
    const pad = (x: number) => placeFinds({ ...flat(), materializationPoint: () => ({ position: { x, y: 5, z: 5 }, heading: 0 }) as unknown as ReturnType<NonNullable<FindTerrain['materializationPoint']>> })[0].id
    expect(pad(100)).toBe(pad(100)); expect(pad(100)).not.toBe(pad(340))
  })
  it('leads to firm ice beside Glacial\'s open water, and calls none of it floating (#1277, #1019)', () => {
    applyPlanet('ice', 526290)
    const data = sharedTerrain(526290, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const sea = 0
    const leads = planLeads(data, sea, {
      leads: 7, pools: 6, width: 18, length: 240, shelf: 10,
      great: 2, greatLength: 1100, greatWidth: 58, basins: 3, basinSize: 420, ragged: 1,
    })
    const tops = iceTopGrid(data, leads)
    const isSeaIceAt = (x: number, z: number, y?: number) => {
      const top = iceTopAt(data, tops, x, z)
      if (!(top >= sea - LEAD_WATER_EPS)) return false
      if (y !== undefined && Math.abs(y - top) > 1.5) return false
      return sampler.heightAt(x, z) < top
    }
    const glacialTerrain: FindTerrain = {
      size: data.size,
      wrapSize: data.size,
      heightAt: (x, z) => Math.max(sampler.heightAt(x, z), iceTopAt(data, tops, x, z)),
      seaLeads: () => leads,
      isSeaIceAt,
      liquidKindAt: (x, z) => (iceTopAt(data, tops, x, z) < sea - LEAD_WATER_EPS && sampler.heightAt(x, z) < sea ? 'water' : null),
    }
    const finds = placeFinds(glacialTerrain)
    const firm = finds.filter(f => f.id.startsWith('sea-ice:'))
    expect(firm.length).toBeGreaterThan(0)
    for (const s of firm) {
      expect(`${s.name} ${s.kind} ${s.words}`, 'the firm ice was "Floating ice sheet"').not.toMatch(/float|floe|slab|drift/i)
      expect(isSeaIceAt(s.x, s.z, s.y), `${s.id} must land on firm sea ice`).toBe(true)
      expect(glacialTerrain.liquidKindAt!(s.x, s.z), `${s.id} must not land in open water`).toBeNull()
    }
    for (const query of ['sea ice', 'frozen', 'crack', 'cracks', 'lead', 'basin', 'open water']) {
      const hits = searchFinds(finds, query, HERE, data.size)
      expect(hits.length, `query "${query}" should resolve on Glacial`).toBeGreaterThan(0)
      expect(Number.isFinite(hits[0].x + hits[0].y + hits[0].z), query).toBe(true)
      expect(isSeaIceAt(hits[0].x, hits[0].z, hits[0].y), `top hit for "${query}" must sit on solid sea ice`).toBe(true)
    }
    // With no open water the frozen sea is one sheet of ice, and is found as that.
    const whole = placeFinds({ ...glacialTerrain, seaLeads: () => emptyLeadPlan(data.size, -1e6, 10) })
    for (const query of ['sea ice', 'ice sheet', 'glacier']) expect(searchFinds(whole, query, HERE, data.size).map(f => f.name), query).toEqual(['Sea ice'])
    expect(searchFinds(whole, 'floating ice', HERE, data.size)).toEqual([])
    // Non-Glacial worlds with empty lead plans and isSeaIceAt=false have no sea ice at all.
    const empty = placeFinds(flat({ seaLeads: () => emptyLeadPlan(SIZE, -1e6, 10), isSeaIceAt: () => false }))
    expect(searchFinds(empty, 'ice sheet', HERE, SIZE)).toEqual([])
    expect(searchFinds(empty, 'glacier', HERE, SIZE)).toEqual([])
  }, 120_000)
  it('knows a word for an animal when none is here, and not a setting that starts like one', () => {
    for (const word of ['yeti', 'yetis', 'animals', 'npc', 'polar bear', 'wolves', 'jellyfish', 'octopus', 'walrus', 'prairie dog', 'prairie dogs']) expect(asksCreature(word), word).toBe(true)
    for (const word of ['bearing', 'volume', 'sea level', 'owlish', '']) expect(asksCreature(word), word).toBe(false)
  })
})

describe('the names of mountains, lakes and falls', () => {
  it.each(['alpine', 'archipelago', 'volcanic'])('are the same for every player on %s, stand where they say and are never shared', recipe => {
    applyPlanet(recipe, 17)
    const data = sharedTerrain(17, currentTerrainSettings()), sampler = new HeightSampler(data)
    const world = { data, heightAt: (x: number, z: number) => sampler.heightAt(x, z), sea: -Infinity, liquid: 'water' as const }
    const places: GeographyPlace[] = geographyOf(world)
    expect(places.length).toBeGreaterThan(0)
    expect(geographyOf(world)).toEqual(places)
    expect(new Set(places.map(p => p.name)).size).toBe(places.length)
    for (const p of places) {
      expect(Number.isFinite(p.x + p.y + p.z + p.radius) && p.radius > 0, p.name).toBe(true)
      if (['peak', 'mesa', 'crater', 'isle'].includes(p.kind)) expect(Math.abs(p.y - sampler.heightAt(p.x, p.z)), p.name).toBeLessThan(1)
    }
  }, 120_000)
})

describe('the guide marker', () => {
  const run = (w: Waypoint, seconds: number, at = { x: 0, y: 0, z: 0 }) => { for (let t = 0; t < seconds; t += 1 / 60) w.update(1 / 60, at, SIZE) }

  it('follows a moving animal across the seam and stays on that one', () => {
    let x = 990
    const track: CreatureTracker = (_kind, visit) => { visit(((x + 1024) % 2048 + 2048) % 2048 - 1024, 0, 0); visit(700, 0, 0) }
    const w = new Waypoint(track)
    w.toggle(find({ group: 'creature', live: 'deer', x }), SIZE)
    for (let i = 0; i < 60 * 20; i++) { x += 5 / 60; w.update(1 / 60, { x: 400, y: 0, z: 0 }, SIZE) }
    expect(x).toBeGreaterThan(1024)
    expect(Math.abs(wrapDistance(w.at.x, w.at.z, ((x + 1024) % 2048) - 1024, 0, SIZE))).toBeLessThan(3)
    // Its row in the list is known by where it is now, not where it was picked.
    expect(w.isPinned(find({ live: 'deer', x: w.at.x + 4, id: 'another order' }))).toBe(true)
    expect(w.isPinned(find({ live: 'deer', x: 700 }))).toBe(false)
  })
  it('keeps a listed animal\'s row on that animal as it walks, across the seam', () => {
    const row = find({ live: 'deer', x: 1020, z: 0 })
    const track: CreatureTracker = (_kind, visit) => { visit(500, 0, 0); visit(-1016, 3, 2) }
    followFind(row, track, SIZE)
    expect(row).toMatchObject({ x: -1016, y: 3, z: 2 })
    followFind(row, (_kind, visit) => visit(500, 0, 0), SIZE)
    expect(row.x, 'another animal far away is not this one').toBe(-1016)
  })

  it('waits where an animal vanished, then takes the next of its kind', () => {
    let seen: [number, number] | null = [300, 0]
    const w = new Waypoint((_kind, visit) => { if (seen) visit(seen[0], 0, seen[1]) })
    w.toggle(find({ live: 'loon', x: 300 }), SIZE)
    run(w, 1)
    seen = null; run(w, LOST_AFTER + 1)
    expect(w.target).not.toBeNull(); expect(w.at.x).toBeCloseTo(300, 0)
    seen = [-500, 0]; run(w, 3)
    expect(w.at.x).toBeCloseTo(-500, 0)
  })
  it('lets go of a bot that has left', () => {
    let here = true
    const w = new Waypoint((_kind, visit) => { if (here) visit(300, 0, 0) })
    w.toggle(find({ group: 'driver', live: 'bot:200', leaves: true, x: 300 }), SIZE)
    run(w, LOST_AFTER * 2); expect(w.target).not.toBeNull()
    here = false; run(w, 1); expect(w.target, 'it may only be changing hands').not.toBeNull()
    run(w, LOST_AFTER); expect(w.target).toBeNull()
  })
  it('ends by itself once reached, but not for a flyover', () => {
    const why: string[] = [], w = new Waypoint()
    w.onChange = (_t, reason) => why.push(reason)
    w.toggle(find({ x: 100, radius: 10 }), SIZE)
    run(w, 0.3, { x: 95, y: 0, z: 0 }); run(w, 1, { x: 300, y: 0, z: 0 })
    expect(w.arrived).toBe(false); expect(w.shown).toBe(1)
    run(w, 1, { x: 95, y: 0, z: 0 }); expect(w.arrived).toBe(true)
    run(w, 3, { x: 95, y: 0, z: 0 })
    expect(w.target).toBeNull(); expect(why).toEqual(['picked', 'arrived'])
  })
  it('reaches a summit from any height over it, and a cave only at its mouth', () => {
    const summit = new Waypoint(), cave = new Waypoint()
    summit.toggle(find({ over: true, radius: 60, y: 300 }), SIZE); cave.toggle(find({ radius: 14, y: 0 }), SIZE)
    run(summit, 1.5, { x: 20, y: 700, z: 0 }); run(cave, 1.5, { x: 2, y: 80, z: 0 })
    expect(summit.arrived).toBe(true); expect(cave.arrived).toBe(false)
  })
  it('lets go by the clear button and by picking the same thing again', () => {
    const w = new Waypoint(), cave = find({ x: 500 })
    expect(w.toggle(cave, SIZE)).toBe(true); w.clear()
    expect(w.target).toBeNull(); expect(w.shown).toBe(0)
    w.toggle(cave, SIZE)
    expect(w.toggle(cave, SIZE)).toBe(false); expect(w.target).toBeNull()
    // A place reached and still fading can be picked again.
    w.toggle(find({ radius: 10 }), SIZE); run(w, 1); expect(w.arrived).toBe(true)
    expect(w.toggle(find({ radius: 10 }), SIZE)).toBe(true); expect(w.arrived).toBe(false)
  })
  it('never moves the player and survives a broken position', () => {
    const w = new Waypoint((_kind, visit) => visit(NaN, 0, 0)), player = { x: 5, y: 1, z: 5 }
    w.toggle(find({ live: 'crab', x: 200 }), SIZE)
    run(w, 1, player); w.update(NaN, player, SIZE); w.update(1 / 60, { x: NaN, y: 0, z: 0 }, SIZE)
    expect(player).toEqual({ x: 5, y: 1, z: 5 })
    expect(Number.isFinite(w.at.x + w.at.y + w.at.z + w.distance)).toBe(true)
  })
})
