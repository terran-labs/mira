/**
 * Search in the world and the marker it sets (#1155). Each case is a way a player would be sent
 * to the wrong place, told of something meant to stay hidden, or stuck with a marker.
 */
import { describe, expect, it } from 'vitest'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import { geographyOf, type GeographyPlace } from '../../src/world/guide/geography'
import { LOST_AFTER, Waypoint, followFind, type CreatureTracker } from '../../src/world/guide/waypoint'
import {
  HERDS_EACH, asksWayOut, compassPoint, creatureFinds, findRank, nearestFirst, nearestSea, placeFinds, searchFinds, wayOut,
  type FindTerrain, type WorldFind,
} from '../../src/world/guide/worldIndex'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainLandmark } from '../../src/world/Terrain'
import type { WildlifeSource } from '../../src/world/wildlifeRegistry'
import { applyPlanet } from '../../src/world/planets'
import { sharedTerrain } from './sharedTerrain'

const SIZE = 2048
const herd = (label: string, id: string, at: [number, number, number][]): WildlifeSource => visit => at.forEach(([x, y, z], i) => visit(x, y, z, 1, i, id, label))
const find = (over: Partial<WorldFind>): WorldFind => ({ id: 'a', name: 'Cave', kind: 'Cave', group: 'cave', words: '', x: 0, y: 0, z: 0, radius: 10, ...over })
const flat = (over: Partial<FindTerrain> = {}): FindTerrain => ({ size: SIZE, heightAt: () => 5, ...over })

describe('what Search finds', () => {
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
