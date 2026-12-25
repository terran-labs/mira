/**
 * What Search can find in the world the player is in (#1155): every animal, cave, mountain, base,
 * lake, wreck and way out, by name and by kind, nearest first.
 *
 * Animals come from the wildlife registry, so a new one is found as soon as it registers itself;
 * the whale sharks and the deep sea's mantas and jellyfish have their own sources (creatures.ts). Places
 * come from the terrain. Hidden things stay hidden: a grotto's sanctum (`Terrain.mapSanctum`) and
 * the finds inside a cave are never asked for here, only the cave's own mouth.
 *
 * Pure: no renderer and no DOM.
 */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { Terrain, TerrainLandmark } from '../Terrain'
import type { WildlifeSource } from '../wildlifeRegistry'
import type { GeographyKind } from './geography'

export type FindGroup = 'creature' | 'cave' | 'peak' | 'base' | 'water' | 'landmark' | 'exit'

export interface WorldFind {
  /** Stable while the world stands, so a pinned row knows itself. */
  id: string
  name: string
  /** What it is, when the name does not say: "Mountain", "Space base". */
  kind: string
  group: FindGroup
  /** Everything it answers to, lower case, besides its name. */
  words: string
  x: number
  y: number
  z: number
  /** Metres at which it counts as reached. */
  radius: number
  /** Reached by being on or over it, at any height. */
  over?: boolean
  /** The registry id of an animal to follow live. */
  live?: string
}

/** The quick filters under an empty Search. */
export const FIND_CHIPS: readonly { id: string; label: string; groups: readonly FindGroup[] }[] = [
  { id: 'exit', label: 'Way out', groups: ['exit'] },
  { id: 'creatures', label: 'Creatures', groups: ['creature'] },
  { id: 'caves', label: 'Caves', groups: ['cave'] },
  { id: 'peaks', label: 'Peaks', groups: ['peak'] },
  { id: 'bases', label: 'Bases', groups: ['base'] },
  { id: 'water', label: 'Water', groups: ['water'] },
]

/** One herd is one result: animals of a kind this close together (as the minimap groups them). */
export const HERD = 36
/** The nearest few of a kind, so a beach of crabs does not bury everything else. */
export const HERDS_EACH = 3

const ALSO: readonly (readonly [RegExp, string])[] = [
  [/cottontail/, 'rabbit bunny hare'],
  [/chipmunk/, 'squirrel'],
  [/beaver/, 'lodge dam'],
  [/deer/, 'buck doe fawn stag herd'],
  [/loon/, 'bird duck'],
  [/turtle/, 'tortoise'],
  [/whale shark/, 'whale shark fish'],
  [/manta/, 'ray stingray'],
  [/jelly/, 'jellyfish jellies glowing'],
  [/crab/, 'crustacean shell'],
]

/** "a swimming beaver" as a title: "Swimming beaver". */
export function creatureName(label: string): string {
  const bare = label.trim().replace(/^(an?|the)\s+/i, '')
  return bare ? bare[0].toUpperCase() + bare.slice(1) : ''
}

export function creatureFinds(sources: readonly WildlifeSource[], from: { x: number; z: number }, size: number): WorldFind[] {
  interface Herd { live: string; name: string; x: number; y: number; z: number; d: number }
  const kinds = new Map<string, Herd[]>()
  for (const source of sources) source((x, y, z, _radius, _buffer, id, label) => {
    const name = creatureName(label ?? id ?? '')
    if (!name || !Number.isFinite(x + y + z)) return
    const d = wrapDistance(from.x, from.z, x, z, size)
    let herds = kinds.get(name)
    if (!herds) kinds.set(name, herds = [])
    // A herd stands where its nearest animal does, so the marker is always on one.
    const near = herds.find(h => wrapDistance(h.x, h.z, x, z, size) < HERD)
    if (!near) herds.push({ live: id ?? label!, name, x, y, z, d })
    else if (d < near.d) { near.live = id ?? label!; near.x = x; near.y = y; near.z = z; near.d = d }
  })
  const out: WorldFind[] = []
  for (const [name, herds] of kinds) {
    const lower = name.toLowerCase()
    const also = ALSO.filter(([test]) => test.test(lower)).map(([, words]) => words).join(' ')
    herds.sort((a, b) => a.d - b.d).slice(0, HERDS_EACH).forEach((h, i) => out.push({
      id: `creature:${lower}:${i}`, name, kind: 'Creature', group: 'creature', words: `creature animal wildlife ${also}`,
      x: h.x, y: h.y, z: h.z, radius: 11, live: h.live,
    }))
  }
  return out
}

const CAVES: Record<string, readonly [string, string]> = {
  inland: ['Cave', 'cavern'], sea: ['Sea cave', 'cavern underwater'], grotto: ['Coastal grotto', 'cave cavern'],
  'spring-cave': ['Spring cave', 'cavern'], 'through-tunnel': ['Tunnel', 'cave cavern through'],
  'spring-outlet': ['Spring outlet', 'cave cavern'], 'volcano-chamber': ['Volcano chamber', 'cave cavern magma'],
  'lava-tube': ['Lava tube', 'cave cavern tunnel'], burrow: ['Burrow', 'cave cavern den'],
}
const LANDMARKS: Record<Exclude<NonNullable<TerrainLandmark['kind']>, 'cavern'>, readonly [string, FindGroup, string, number]> = {
  base: ['Space base', 'base', 'station spire dome city building', 45],
  sanctuary: ['Desert sanctuary', 'base', 'base oasis palace dome minaret spire', 45],
  shipwreck: ['Sunken wreck', 'landmark', 'shipwreck ship starship wreckage underwater', 25],
  monument: ['Monument', 'landmark', 'monolith spire obelisk tower landmark', 25],
  grove: ['Elder grove', 'landmark', 'mushroom forest trees', 25],
  spring: ['Hot spring', 'water', 'pool geothermal', 18],
  ramp: ['Launch ramp', 'landmark', 'jump kicker stunt', 18],
  minor: ['Overlook', 'landmark', 'monolith arcade viewpoint', 18],
  worldArch: ['World arch', 'landmark', 'ring gateway portal another world planet', 25],
}
const GEOGRAPHY: Record<GeographyKind, readonly [string, FindGroup, string]> = {
  range: ['Mountain range', 'peak', 'mountains peaks'], summit: ['Mountain', 'peak', 'peak summit top'],
  volcano: ['Volcano', 'peak', 'mountain peak summit'], peak: ['Mountain', 'peak', 'summit horn spire'],
  mesa: ['Mesa', 'peak', 'mountain plateau butte'], crater: ['Crater', 'peak', 'mountain'],
  lake: ['Lake', 'water', 'tarn pond swim'], 'lava-lake': ['Lava lake', 'landmark', 'volcano crater magma'],
  isle: ['Island', 'landmark', 'beach shore land'], waterfall: ['Waterfall', 'water', 'cascade river'],
  lavafall: ['Lavafall', 'landmark', 'waterfall cascade river lava'],
}

export type FindTerrain = Pick<Terrain, 'size' | 'heightAt'> & Partial<Pick<Terrain, 'wrapSize' | 'landmarks' | 'geography' | 'liquidLevelAt' | 'liquidKindAt' | 'liquidBodyAt' | 'isInsideEnclosureAt'>>

/** The fixed places of a world. Call again when the terrain regenerates. */
export function placeFinds(terrain: FindTerrain): WorldFind[] {
  const out: WorldFind[] = []
  for (const g of terrain.geography?.() ?? []) {
    const [kind, group, words] = GEOGRAPHY[g.kind]
    out.push({ id: `place:${g.kind}:${Math.round(g.x)}:${Math.round(g.z)}`, name: g.name, kind, group, words, x: g.x, y: g.y, z: g.z, radius: g.radius, over: g.kind !== 'waterfall' && g.kind !== 'lavafall' })
  }
  for (const l of terrain.landmarks?.() ?? []) {
    const y = l.passage?.y ?? terrain.heightAt(l.x, l.z)
    if (!Number.isFinite(l.x + y + l.z)) continue
    let name: string, group: FindGroup, words: string, radius: number
    if (l.feature === 'arch') { name = 'Natural arch'; group = 'landmark'; words = 'stone bridge'; radius = 20 }
    else if (l.kind === 'cavern') {
      const cave = CAVES[l.feature ?? 'inland'] ?? CAVES.inland
      name = cave[0]; words = `${cave[1]} underground`; group = 'cave'; radius = 14
    } else [name, group, words, radius] = LANDMARKS[l.kind ?? 'monument']
    out.push({ id: `mark:${l.kind}:${Math.round(l.x)}:${Math.round(l.z)}`, name, kind: name, group, words, x: l.x, y, z: l.z, radius })
  }
  return out
}

/** Directions and steps tried when feeling for the nearest shore or open water. */
const SPOKES = 24, STRIDE = 12, STRIDES = 60

const OPEN_GROUND = { kind: 'Open ground', group: 'exit' as const, words: 'surface exit out outside open ground land shore escape' }
/** Is the player asking for the way out by typing? Answered in words when there is nothing to get out of. */
export function asksWayOut(query: string): boolean {
  return query.trim().length > 3 && findRank({ name: 'Way out', kind: OPEN_GROUND.kind, words: OPEN_GROUND.words }, query) >= 0
}

/**
 * The way back to open ground: a cave's nearest mouth when underground, the nearest shore when
 * in or on deep water. Nothing on dry open ground, where there is nothing to get out of.
 */
export function wayOut(terrain: FindTerrain, places: readonly WorldFind[], from: { x: number; y: number; z: number }): WorldFind | null {
  const size = terrain.wrapSize ?? terrain.size
  if (terrain.isInsideEnclosureAt?.(from.x, from.y, from.z)) {
    const mouth = nearestFirst(places.filter(p => p.group === 'cave'), from, size)[0]
    return mouth ? { ...OPEN_GROUND, id: 'exit', name: 'Way out to the surface', x: mouth.x, y: mouth.y, z: mouth.z, radius: 10 } : null
  }
  const level = (x: number, z: number) => terrain.liquidLevelAt?.(x, z) ?? -Infinity
  if (!(level(from.x, from.z) - terrain.heightAt(from.x, from.z) > 1.5)) return null
  for (let s = 1; s <= STRIDES; s++) for (let a = 0; a < SPOKES; a++) {
    const t = (a / SPOKES) * Math.PI * 2, x = from.x + Math.cos(t) * s * STRIDE, z = from.z + Math.sin(t) * s * STRIDE
    const ground = terrain.heightAt(x, z)
    if (ground > level(x, z) + 0.5) return { ...OPEN_GROUND, id: 'exit', name: 'Nearest shore', x: wrapCoord(x, size), y: ground, z: wrapCoord(z, size), radius: 10 }
  }
  return null
}

/** The nearest sea deep enough to dive in, which has no one place of its own. */
export function nearestSea(terrain: FindTerrain, from: { x: number; z: number }): WorldFind | null {
  if (!terrain.liquidBodyAt || !terrain.liquidLevelAt) return null
  const size = terrain.wrapSize ?? terrain.size
  for (let s = 0; s <= STRIDES; s++) for (let a = 0; a < (s ? SPOKES : 1); a++) {
    const t = (a / SPOKES) * Math.PI * 2, x = from.x + Math.cos(t) * s * STRIDE * 1.5, z = from.z + Math.sin(t) * s * STRIDE * 1.5
    const level = terrain.liquidLevelAt(x, z)
    const body = terrain.liquidBodyAt(x, z)
    if (level - terrain.heightAt(x, z) < 4 || body?.kind !== 'sea' || body.frozen) continue
    const lava = terrain.liquidKindAt?.(x, z) === 'lava'
    return { id: 'sea', name: lava ? 'Lava sea' : 'Open sea', kind: 'Sea', group: 'water', words: 'ocean dive swim beach coast', x: wrapCoord(x, size), y: level, z: wrapCoord(z, size), radius: 20, over: true }
  }
  return null
}

const singular = (word: string) => word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word
const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** 0 exact name, 1 name begins with it, 2 in the name or kind, 3 a word it also answers to, -1 no match. */
export function findRank(find: Pick<WorldFind, 'name' | 'kind' | 'words'>, query: string): number {
  const words = fold(query).match(/[\p{L}\p{N}]+/gu)
  if (!words) return -1
  const name = fold(find.name), title = `${name} ${fold(find.kind)}`, all = `${title} ${find.words}`
  // Every word must begin a word of the find, so "base" is not "Basement" nor "ray" an "array".
  const begins = (text: string) => { const tokens = text.match(/[\p{L}\p{N}]+/gu) ?? []; return words.every(w => tokens.some(t => t.startsWith(singular(w)) || t.startsWith(w))) }
  if (singular(name) === singular(words.join(' '))) return 0
  if (name.startsWith(singular(words.join(' ')))) return 1
  return begins(title) ? 2 : begins(all) ? 3 : -1
}

export function nearestFirst<T extends { x: number; z: number }>(finds: readonly T[], from: { x: number; z: number }, size: number): T[] {
  return finds.map(find => ({ find, d: wrapDistance(from.x, from.z, find.x, find.z, size) }))
    .sort((a, b) => a.d - b.d).map(entry => entry.find)
}

/**
 * The finds a query names, nearest first. A find that merely answers to the word comes after those
 * named by it, unless it is the same sort of place: "spire" leads with a spire and not with a base
 * that has one, while "cave" lists a burrow among the caves by how near it is.
 */
export function searchFinds(finds: readonly WorldFind[], query: string, from: { x: number; z: number }, size: number, limit = 12): WorldFind[] {
  const near = nearestFirst(finds, from, size).map(find => ({ find, rank: findRank(find, query) })).filter(e => e.rank >= 0)
  const named = new Set(near.filter(e => e.rank < 3).map(e => e.find.group))
  const aside = (e: typeof near[number]) => Number(e.rank === 3 && named.size > 0 && !named.has(e.find.group))
  return near.sort((a, b) => aside(a) - aside(b)).slice(0, limit).map(e => e.find)
}

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const
/** The compass point toward an offset: north is -z, east +x. */
export function compassPoint(dx: number, dz: number): string {
  return POINTS[(Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) + 8) % 8]
}

/** Metres to go: along the ground to what is reached at any height, straight to anything else. */
export function toGo(find: Pick<WorldFind, 'over'>, flat: number, rise: number): number {
  return find.over ? flat : Math.hypot(flat, rise)
}

export function offsetTo(from: { x: number; z: number }, to: { x: number; z: number }, size: number): { x: number; z: number; distance: number } {
  const x = wrapDelta(from.x, to.x, size), z = wrapDelta(from.z, to.z, size)
  return { x, z, distance: Math.hypot(x, z) }
}
