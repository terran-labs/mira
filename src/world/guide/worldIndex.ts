/**
 * What Search can find in the world the player is in (#1155): every animal, cave, mountain, base,
 * lake, wreck, drifting ice slab and way out, by name and by kind, nearest first.
 *
 * Animals come from the wildlife registry, so a new one is found as soon as it registers itself;
 * the whale sharks and the deep sea's mantas and jellyfish have their own sources (creatures.ts). Places
 * come from the terrain, and the bots driving about from the room. Hidden things stay hidden: a
 * grotto's sanctum (`Terrain.mapSanctum`) and the finds inside a cave are never asked for here,
 * only the cave's own mouth.
 *
 * Pure: no renderer and no DOM.
 */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { GatheringSite, Terrain, TerrainLandmark } from '../Terrain'
import { HELD } from '../terrain/floes/plan'
import { floeInside } from '../terrain/floes/shape'
import { LEAD_KIND, leadEdgeAt } from '../terrain/seaLeads'
import type { FamilyMark, WildlifeSource } from '../wildlifeRegistry'
import type { GeographyKind } from './geography'

export type FindGroup = 'gathering' | 'creature' | 'driver' | 'cave' | 'peak' | 'base' | 'water' | 'landmark' | 'exit'

/** Live wildlife IDs whose members can leave their round and travel with Rey. */
const FRIENDS = new Map([
  ['arctic-foxes', { name: 'Arctic Foxes', hint: 'Wave or sit as Rey' }],
  ['rust-tumbler-scout', { name: 'Rust Tumbler Scout', hint: 'Wave or sit as Rey' }],
])

export interface WorldFind {
  friend?: boolean
  /** Stable while the world stands, so a pinned row knows itself. */
  id: string
  name: string
  /** What it is, when the name does not say: "Mountain", "Space base". */
  kind: string
  group: FindGroup
  /** A meeting place that also belongs in its original map category. */
  gathering?: boolean
  /** Everything it answers to, lower case, besides its name. */
  words: string
  x: number
  y: number
  z: number
  /** Metres at which it counts as reached. */
  radius: number
  /** Reached by being on or over it, at any height. */
  over?: boolean
  /** Whether a driver within `radius` has truly got there, where being that near is not enough: on an ice slab, not on the sea bed under it. */
  there?: (at: { x: number; y: number; z: number }) => boolean
  /** What to follow live: an animal's registry id, one bot (`botKey`), or an ice slab (`SLAB_KEY`). */
  live?: string
  /** A sighting can change while its search result stays open. */
  activity?: () => string
  /** Follow the same member as the family's single minimap mark. */
  familyMark?: FamilyMark
  /** It can go for good, as a bot does: the marker lets go of it then, and does not wait. Of slabs, only when no large one is left. */
  leaves?: boolean
}

/** The quick filters under an empty Find. */
export const FIND_CHIPS: readonly { id: string; label: string; groups: readonly FindGroup[] }[] = [
  { id: 'gatherings', label: 'Gatherings', groups: ['gathering'] },
  { id: 'exit', label: 'Way out', groups: ['exit'] },
  { id: 'friends', label: 'Friends', groups: ['creature'] },
  { id: 'creatures', label: 'Creatures', groups: ['creature'] },
  { id: 'caves', label: 'Caves', groups: ['cave'] },
  { id: 'peaks', label: 'Peaks', groups: ['peak'] },
  { id: 'bases', label: 'Bases', groups: ['base'] },
  { id: 'landmarks', label: 'Landmarks', groups: ['landmark'] },
  { id: 'water', label: 'Water', groups: ['water'] },
]

/** One herd is one result: animals of a kind this close together (as the minimap groups them). */
export const HERD = 36
/** The nearest few of a kind, so a beach of crabs does not bury everything else. */
export const HERDS_EACH = 3
/** Metres from an animal that count as having reached it, or from the middle of anything bigger than that. */
const REACHED = 11

/** What every animal answers to besides its own name. */
const CREATURE_WORDS = 'creature animal wildlife fauna critter beast being living life mob npc character resident friend'

/** What an animal answers to besides its name, by a word in the name. An entry may be here before its animal is. */
const ALSO: readonly (readonly [RegExp, string])[] = [
  [/\b(bigfoot|sasquatch)/, 'sasquatch big foot forest alpine yeti abominable snowman'],
  [/\byeti/, 'abominable snowman sasquatch bigfoot tribe family camp'],
  [/\bbear/, 'cub ursine'], [/\bpolar bear/, 'ice white'],
  [/\bseal/, 'sealion pinniped pup'], [/\bpenguin/, 'bird waddle colony'],
  [/\bbeluga/, 'white whale pod bubble rings spyhop ice'],
  [/\bgolden trout/, 'fish shoal freshwater lake river stream sunset'],
  [/\bwalrus/, 'seal tusk pinniped tusks whiskers calf ice glacial'],
  [/\borca/, 'killer whale dolphin pod'], [/\bnarwhal/, 'whale unicorn tusk pod'], [/\bdolphin/, 'porpoise pod'],
  [/^great whale$/, 'giant stargazer constellation sky watcher'],
  [/\btumbler/, 'mars ares rust shell rolling ball herd'],
  [/^sea angel$/, 'clione winged snail polar arctic ice lead amber glow'],
  [/^silver cod$/, 'arctic polar boreogadus fish school shoal ice lead'],
  [/\bmurmur/, 'the flock birds bird swarm murmuration starling'],
  [/\bwhale shark/, 'fish'], [/\bmanta/, 'ray stingray'], [/\bjelly(fish)?/, 'jellyfish jellies glowing'],
  [/\boctopus/, 'squid tentacle cephalopod'], [/\bpuffer(fish)?/, 'fish blowfish'],
  [/\bcrab/, 'crustacean shell claw pincers'], [/\b(turtle|tortoise)/, 'turtle tortoise shell reptile'],
  [/\belk/, 'moose stag antler deer wapiti bull herd'], [/\bmoose/, 'elk antler bull'], [/\bdeer/, 'buck doe fawn stag antler herd'],
  [/\bgoat/, 'ibex sheep ram kid horn herd'], [/\b(sheep|bighorn)/, 'goat ram lamb horn herd'],
  [/\bfox/, 'vixen cub'], [/\bwol[fv]/, 'dog howl pack'], [/\botter/, 'weasel'], [/\bbeaver/, 'lodge dam'],
  [/\b(cottontail|rabbit|hare)/, 'rabbit bunny hare'], [/\bchipmunk/, 'squirrel'], [/\bjerboa/, 'mouse rodent hopping'],
  [/\bprairie dog/, 'gopher marmot meerkat burrow'], [/\bcapybara/, 'rodent guinea pig'], [/\bfrog/, 'toad amphibian'],
  [/\b(gecko|lizard|iguana|skink)/, 'gecko lizard reptile'],
  [/\b(eel|trout|salmon|carp|bass|koi)/, 'fish freshwater'],
  [/\b(beluga|humpback)/, 'whale cetacean pod'], [/\bwhale\b(?! shark)/, 'cetacean pod'],
  [/\b(newt|salamander)/, 'amphibian'], [/\b(bat|bats)\b/, 'flying cave'],
  [/\bchime/, 'glass singer bell song obsidian sanctuary tribe choir cymatics ash tables'],
  [/\bmanatee/, 'sea cow sirenian calf mire'],
  [/\bflamingo/, 'pink bird salt pool flock dance wader wing desert'],
  [/\bglow shrimp/, 'glass shrimp prawn lamp lights lily mire'],
  [/\barcherfish/, 'archer fish silver water blossom lily mire'],
  [/\bglasswing/, 'bird glider wing glass obsidian flock fire'],
  [/\bemberling/, 'bird feather crest ember lava bank fire obsidian'],
  [/\bwaft/, 'mushroom gardener mycelium spore cap'],
  [/\bdew carrier/, 'desert people fan shell jewel dune dawn sunrise'],
  [/\b(eagle|hawk|falcon|peregrine|osprey)/, 'bird raptor eagle hawk falcon flying wing'], [/\bowl/, 'bird raptor wing'],
  [/\braven/, 'bird crow flock wing'], [/\b(heron|flamingo)/, 'bird wader crane stork wing'],
  [/\b(booby|boobies|tern|gull|puffin|albatross|frigatebird|tropicbird|pelican)/, 'bird seabird seagull flock wing'],
  [/\b(loon|duck|goose|geese)/, 'bird duck waterfowl'], [/\bbird/, 'flock wing'], [/\b(moth|butterfly|butterflies)/, 'moth butterfly insect bug wing'],
]

/** "a swimming beaver" as a title: "Swimming beaver". */
export function creatureName(label: string): string {
  const bare = label.trim().replace(/^(an?|the)\s+/i, '')
  return bare ? bare[0].toUpperCase() + bare.slice(1) : ''
}

export function creatureFinds(sources: readonly WildlifeSource[], from: { x: number; z: number }, size: number): WorldFind[] {
  interface Herd { live: string; name: string; x: number; y: number; z: number; d: number; reach: number; familyMark?: FamilyMark; activity?: () => string }
  const kinds = new Map<string, Herd[]>()
  for (const source of sources) source((x, y, z, radius, _buffer, id, label, _admirable, _notices, familyMark, activity) => {
    const friend = FRIENDS.get(id ?? '')
    const name = friend?.name ?? creatureName(label ?? id ?? '')
    if (!name || !Number.isFinite(x + y + z)) return
    if (friend) activity ??= () => friend.hint
    let herds = kinds.get(name)
    if (!herds) kinds.set(name, herds = [])
    if (familyMark) {
      if (herds.some(h => h.familyMark === familyMark)) return
      const p = familyMark(from.x, from.z)
      if (p) { x = wrapCoord(p.x, size); y = p.y; z = wrapCoord(p.z, size) }
    }
    const d = wrapDistance(from.x, from.z, x, z, size)
    // A herd stands where its nearest animal does, so the marker is always on one.
    const near = herds.find(h => wrapDistance(h.x, h.z, x, z, size) < HERD)
    if (!near) herds.push({ live: id ?? label!, name, x, y, z, d, reach: Math.max(REACHED, radius || 0), familyMark, activity })
    else if (d < near.d) { near.live = id ?? label!; near.activity = activity; near.x = x; near.y = y; near.z = z; near.d = d; near.reach = Math.max(REACHED, radius || 0) }
  })
  const out: WorldFind[] = []
  for (const [name, herds] of kinds) {
    const lower = name.toLowerCase()
    const also = ALSO.filter(([test]) => test.test(lower)).map(([, words]) => words).join(' ')
    herds.sort((a, b) => a.d - b.d).slice(0, HERDS_EACH).forEach((h, i) => out.push({
      id: `creature:${lower}:${i}`, name, kind: 'Creature', activity: h.activity, group: 'creature', words: `${CREATURE_WORDS} ${also}`,
      friend: FRIENDS.has(h.live), x: h.x, y: h.y, z: h.z, radius: h.reach, live: h.live, familyMark: h.familyMark,
    }))
  }
  return out
}

/** Visits each bot driving in this world, wherever it is being simulated. */
export type BotSource = (visit: (id: number, name: string, x: number, y: number, z: number) => void) => void
/** What the marker follows one bot by. A bot is one driver, never any of its kind. */
export const botKey = (id: number): string => `bot:${id}`

export function botFinds(source: BotSource): WorldFind[] {
  const out: WorldFind[] = []
  source((id, name, x, y, z) => {
    if (!name || !Number.isFinite(x + y + z)) return
    out.push({ id: botKey(id), name, kind: 'Driver', group: 'driver', words: 'driver npc bot robot computer ai character racer racing', x, y, z, radius: 20, live: botKey(id), leaves: true })
  })
  return out
}

const CAVES: Record<string, readonly [string, string]> = {
  inland: ['Cave', 'cavern'], sea: ['Sea cave', 'cavern grotto underwater'], grotto: ['Coastal grotto', 'cave cavern'],
  'through-tunnel': ['Tunnel', 'cave cavern through passage'],
  'volcano-chamber': ['Volcano chamber', 'cave cavern magma lava'],
  'mountain-chamber': ['Mountain chamber', 'cave cavern vault rock'],
  'lava-tube': ['Lava tube', 'cave cavern tunnel'],
  'rock-tube': ['Rock passage', 'cave cavern tunnel passage'],
  burrow: ['Burrow', 'cave cavern den lair nest'],
}

/**
 * Search feature tag for a cavern placement (#1296 P1): cold mountain chambers and tubes with zero
 * volcanic glow and no magma pool keep their rock passages without carrying magma/lava keywords.
 */
export type CavernSearchKey = keyof typeof CAVES

/**
 * Search feature tag for a cavern placement or landmark (#1296 P1): cold mountain chambers and
 * tubes with zero volcanic glow and no magma pool keep their rock passages without carrying
 * magma/lava keywords.
 */
export function cavernSearchFeature(input: {
  feature?: string
  passage?: object
  submerged?: boolean
  coastalGrotto?: boolean
  kind?: string
  through?: boolean
  volcanicGlow?: number
  magmaPool?: unknown
}): CavernSearchKey {
  const src = (input.passage ?? input) as {
    submerged?: boolean
    coastalGrotto?: boolean
    kind?: string
    through?: boolean
    volcanicGlow?: number
    magmaPool?: unknown
  }
  const raw = input.feature ?? (
    src.submerged ? 'sea'
      : src.coastalGrotto ? 'grotto'
        : src.kind && src.kind !== 'cavern' ? src.kind
          : src.through ? 'through-tunnel'
            : 'inland'
  )
  const hasHeatMeta = 'volcanicGlow' in src || 'magmaPool' in src
  const hot = !hasHeatMeta || (src.volcanicGlow ?? 0) > 0 || Boolean(src.magmaPool)
  if (raw === 'volcano-chamber') return hot ? 'volcano-chamber' : 'mountain-chamber'
  if (raw === 'lava-tube') return hot ? 'lava-tube' : 'rock-tube'
  return raw in CAVES ? (raw as CavernSearchKey) : 'inland'
}
const LANDMARKS: Record<Exclude<NonNullable<TerrainLandmark['kind']>, 'cavern'>, readonly [string, FindGroup, string, number]> = {
  base: ['Space base', 'base', 'spacebase station outpost colony spire dome city building pad launchpad hangar settlement', 45],
  sanctuary: ['Desert sanctuary', 'base', 'base temple oasis palace dome minaret spire', 45],
  shipwreck: ['Sunken wreck', 'landmark', 'shipwreck ship boat starship spaceship wreckage ruin crash underwater', 25],
  // The Tropic whales' chart of the sky (#1089). It answers to "whales".
  skyfloor: ['Sky floor', 'landmark', 'star map chart whales seabed constellation stones underwater', 14],
  monument: ['Monument', 'landmark', 'monolith spire obelisk tower ruin statue landmark', 25],
  grove: ['Elder grove', 'landmark', 'mushroom forest trees woods woodland redwoods', 25],
  spring: ['Hot spring', 'water', 'water pool geothermal bath', 18],
  ramp: ['Launch ramp', 'landmark', 'jump kicker stunt launchpad takeoff ski jump', 18],
  minor: ['Overlook', 'landmark', 'monolith arcade viewpoint lookout ruin', 18],
  worldArch: ['World arch', 'landmark', 'ring gateway portal another world planet', 25],
}
/** A base players built (#542). */
const BUILT: (typeof LANDMARKS)['base'] = ['Homemade base', 'base', 'home my own mine house built build player spacebase dome tower', 45]
const GEOGRAPHY: Record<GeographyKind, readonly [string, FindGroup, string]> = {
  range: ['Mountain range', 'peak', 'mountains peaks ridge hills'], summit: ['Mountain', 'peak', 'peak summit top hill'],
  volcano: ['Volcano', 'peak', 'mountain peak summit lava magma'], peak: ['Mountain', 'peak', 'summit top hill horn spire'],
  mesa: ['Mesa', 'peak', 'mountain plateau butte cliff'], crater: ['Crater', 'peak', 'mountain rim'],
  lake: ['Lake', 'water', 'water tarn pond swim'], 'lava-lake': ['Lava lake', 'landmark', 'volcano crater magma'],
  isle: ['Island', 'landmark', 'beach shore coast land'], waterfall: ['Waterfall', 'water', 'cascade river stream falls'],
  lavafall: ['Lavafall', 'landmark', 'waterfall cascade river lava magma'],
  icefall: ['Icefall', 'water', 'frozen cascade glacier ice falls'],
}

/** What the firm ice of a frozen sea answers to. Never "floating", "floe" or "slab": those are the slabs adrift in its open water (slabFinds). */
const SEA_ICE_WORDS = 'frozen ocean'
/** What a slab adrift answers to besides its name: the owner looks for one by "sheet", "ice sheet" and "glacier" (#1277). */
const SLAB_WORDS = 'sheet glacier pack drift drifting iceberg berg'

export type FindTerrain = Pick<Terrain, 'size' | 'heightAt'> & Partial<Pick<Terrain, 'wrapSize' | 'landmarks' | 'gatheringSites' | 'geckoRaves' | 'yetiHarp' | 'geography' | 'liquidLevelAt' | 'liquidKindAt' | 'liquidBodyAt' | 'isInsideEnclosureAt' | 'materializationPoint' | 'seaLeads' | 'isSeaIceAt' | 'seaFloes' | 'floeTopAt'>>

const GATHERINGS: Record<GatheringSite['kind'], readonly [string, string, string, number]> = {
  hearth: ['Yeti Campfire', 'Village hearth', 'yeti camp family fire', 12],
  town: ['Town Plaza', 'Rift colony', 'town centre hub settlement', 24],
  port: ['Spaceport', 'Rift colony', 'space port landing pad', 30],
  choir: ['Chime Choir', 'Ash court', 'singers sanctuary music glass', 14],
}

/** The fixed places of a world. Call again when the terrain regenerates. */
export function placeFinds(terrain: FindTerrain): WorldFind[] {
  const out: WorldFind[] = []
  for (const { x, y, z, kind } of terrain.geckoRaves ?? []) {
    if (kind !== 'cave' || !Number.isFinite(x + y + z)) continue
    out.push({ id: 'geckos:' + x + ':' + z, name: 'Gecko Rave', kind: 'Tidal Cathedral',
      group: 'gathering', words: 'gathering tidal cathedral geckos lizard music dj dancing beatbox moss cave rave', x, y, z, radius: 8 })
  }
  for (const { kind: site, x, y, z } of terrain.gatheringSites?.() ?? []) {
    if (!Number.isFinite(x + y + z)) continue
    const [name, kind, words, radius] = GATHERINGS[site]
    out.push({ id: `gathering:${site}:${x}:${z}`, name, kind, group: 'gathering', words: 'gathering ' + words, x, y, z, radius })
  }
  for (const g of terrain.geography?.() ?? []) {
    const [kind, group, words] = GEOGRAPHY[g.kind]
    out.push({ id: `place:${g.kind}:${Math.round(g.x)}:${Math.round(g.z)}`, name: g.name, kind, group, words, x: g.x, y: g.y, z: g.z, radius: g.radius, over: g.kind !== 'waterfall' && g.kind !== 'lavafall' })
  }
  for (const l of terrain.landmarks?.() ?? []) {
    const y = l.passage?.y ?? terrain.heightAt(l.x, l.z)
    if (!Number.isFinite(l.x + y + l.z)) continue
    let name: string, group: FindGroup, words: string, radius: number
    if (l.redwoodHome) { name = "Bigfoot's home"; group = 'landmark'; words = 'sasquatch hollow redwood forest knocking log'; radius = 8 }
    else if (l.feature === 'arch') { name = 'Natural arch'; group = 'landmark'; words = 'stone bridge archway overpass crossing'; radius = 20 }
    else if (l.baseKind === 'spoketown') {
      name = 'Spoketown'; group = 'base'; words = 'spoke town city spiral'; radius = 108
    } else if (l.baseKind === 'alien') {
      name = 'Alien Base'; group = 'base'; words = 'far side far-side anomaly saucer scout manta craft ufo'; radius = 13
    } else if (l.kind === 'cavern') {
      const cave = CAVES[cavernSearchFeature(l)] ?? CAVES.inland
      name = cave[0]; words = `${cave[1]} underground entrance`; group = 'cave'; radius = 14
    } else [name, group, words, radius] = l.built ? BUILT : LANDMARKS[l.kind ?? 'monument']
    if (group === 'base' && !l.built) words += ' space base spacebase settlement colony spaceport'
    const gathering = !!l.redwoodHome || l.kind === 'skyfloor' || l.kind === 'sanctuary'
    if (gathering) words += ' gathering'
    out.push({ id: `mark:${l.kind}:${Math.round(l.x)}:${Math.round(l.z)}`, name, kind: name, group, gathering, words, x: l.x, y, z: l.z, radius })
  }
  const harp = terrain.yetiHarp?.()
  if (harp) out.push({ id: `harp:${Math.round(harp.x)}:${Math.round(harp.z)}`, name: 'Ice harp', kind: 'Yeti camp', group: 'landmark',
    words: 'singing ice music instrument xylophone marimba frost figure yeti tribe family play song', x: harp.x, y: harp.y, z: harp.z, radius: 12 })
  // The frozen sea's firm ice beside its open water (#1277, #1019): each target stands on it
  // (`isSeaIceAt === true`), right by the rim, so driving there ends on ice and not in the water.
  const leads = terrain.seaLeads?.()
  const size = terrain.wrapSize ?? terrain.size
  let edges = 0
  if (leads && leads.count > 0 && Number.isFinite(leads.sea)) {
    const sea = leads.sea
    const firm = (x: number, z: number): boolean => {
      if (leadEdgeAt(leads, x, z) < 4) return false
      if (terrain.liquidKindAt?.(x, z) === 'water') return false
      return terrain.isSeaIceAt ? terrain.isSeaIceAt(x, z, sea) : true
    }
    const shapeCount = Math.max(0, leads.shapes.length - 1)
    const addLeadShape = (s: number, name: string, words: string, tag: string) => {
      const a = leads.shapes[s], b = leads.shapes[s + 1]
      if (!(b > a)) return
      const x0 = leads.caps[a * 5], z0 = leads.caps[a * 5 + 1]
      let sx = 0, sz = 0
      for (let c = a; c < b; c++) {
        const k = c * 5
        sx += wrapDelta(x0, leads.caps[k], size) + wrapDelta(x0, leads.caps[k + 2], size)
        sz += wrapDelta(z0, leads.caps[k + 1], size) + wrapDelta(z0, leads.caps[k + 3], size)
      }
      const cx = wrapCoord(x0 + sx / (2 * (b - a)), size)
      const cz = wrapCoord(z0 + sz / (2 * (b - a)), size)
      let r = 0
      for (let c = a; c < b; c++) {
        const k = c * 5
        r = Math.max(
          r,
          Math.hypot(wrapDelta(cx, leads.caps[k], size), wrapDelta(cz, leads.caps[k + 1], size)) + leads.caps[k + 4],
          Math.hypot(wrapDelta(cx, leads.caps[k + 2], size), wrapDelta(cz, leads.caps[k + 3], size)) + leads.caps[k + 4],
        )
      }
      if (!Number.isFinite(cx + cz + r)) return
      // Step outward from the basin/lead centre to the nearest firm ice
      // with at least 8 m more of it behind, so the player arrives cleanly on drivable ice.
      let bestX = NaN, bestZ = NaN, bestDist = Infinity
      if (firm(cx, cz)) {
        bestX = cx; bestZ = cz; bestDist = 0
      } else {
        const maxD = Math.min(size * 0.45, r + 96)
        for (let ai = 0; ai < 16; ai++) {
          const ang = (ai * Math.PI) / 8, ux = Math.cos(ang), uz = Math.sin(ang)
          for (let d = 8; d <= maxD; d += 8) {
            if (d >= bestDist) break
            const px = wrapCoord(cx + ux * d, size), pz = wrapCoord(cz + uz * d, size)
            if (!firm(px, pz)) continue
            const qx = wrapCoord(cx + ux * (d + 8), size), qz = wrapCoord(cz + uz * (d + 8), size)
            if (!firm(qx, qz)) continue
            bestX = px; bestZ = pz; bestDist = d
            break
          }
        }
      }
      if (!Number.isFinite(bestX + bestZ)) return
      out.push({
        id: `sea-ice:${tag}:${Math.round(bestX)}:${Math.round(bestZ)}`,
        name,
        kind: 'Open water',
        group: 'water',
        words: `${SEA_ICE_WORDS} ${words}`,
        x: bestX,
        y: sea,
        z: bestZ,
        radius: 25,
        over: true,
      })
      edges++
    }
    const edge = (s: number) => addLeadShape(s, 'Edge of the sea ice', 'basin', 'basin')
    const crack = (s: number) => addLeadShape(s, 'Crack in the sea ice', 'lead', 'lead')
    for (let s = 0; s < shapeCount; s++) {
      if (leads.kinds[s] === LEAD_KIND.basin) edge(s)
      else if (leads.kinds[s] === LEAD_KIND.great) crack(s)
    }
    if (edges === 0 && shapeCount > 0) (leads.kinds[0] === LEAD_KIND.lead ? crack : edge)(0)
  }
  // Fallback for a frozen sea with leads turned off: sample firm sea ice directly via isSeaIceAt. No slab
  // is adrift there, so it answers to "ice sheet" and "glacier" too.
  if (edges === 0 && terrain.isSeaIceAt) {
    const pad = terrain.materializationPoint?.().position
    const ox = pad?.x ?? 0, oz = pad?.z ?? 0
    const maxR = Math.min(size * 0.48, 960)
    outer: for (let d = 48; d <= maxR; d += 48) {
      for (let ai = 0; ai < 16; ai++) {
        const ang = (ai * Math.PI) / 8
        const px = wrapCoord(ox + Math.cos(ang) * d, size), pz = wrapCoord(oz + Math.sin(ang) * d, size)
        const py = terrain.heightAt(px, pz)
        if (!Number.isFinite(py) || !terrain.isSeaIceAt(px, pz, py) || terrain.liquidKindAt?.(px, pz) === 'water') continue
        out.push({
          id: `sea-ice:sea:${Math.round(px)}:${Math.round(pz)}`,
          name: 'Sea ice',
          kind: 'Sea ice',
          group: 'water',
          words: `${SEA_ICE_WORDS} sheet glacier pack`,
          x: px,
          y: py,
          z: pz,
          radius: 25,
          over: true,
        })
        break outer
      }
    }
  }
  // Where everyone arrives in this world, and the nearest thing it has to a home.
  const pad = terrain.materializationPoint?.().position
  if (pad && Number.isFinite(pad.x + pad.y + pad.z)) out.push({ id: `pad:${Math.round(pad.x)}:${Math.round(pad.z)}`, name: 'Arrival pad', kind: 'Arrival pad', group: 'landmark', words: 'spawn home start landing launchpad materialization', x: pad.x, y: pad.y, z: pad.z, radius: 12 })
  return out
}

/** Directions and steps tried when feeling for the nearest shore or open water. */
const SPOKES = 24, STRIDE = 12, STRIDES = 60

const OPEN_GROUND = { kind: 'Open ground', group: 'exit' as const, words: 'surface exit out outside open ground land shore escape leave' }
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
    return { id: 'sea', name: lava ? 'Lava sea' : 'Open sea', kind: 'Sea', group: 'water', words: 'water ocean dive swim beach coast shore', x: wrapCoord(x, size), y: level, z: wrapCoord(z, size), radius: 20, over: true }
  }
  return null
}

/** What the marker follows a slab by: the one nearest where it last was, which is the same one, since they never touch and drift at a walk. */
export const SLAB_KEY = 'ice-slab'
/** A slab is a large one from this share of the widest in its world: the giants (floes/plan.ts), with room for a car to stop near the middle and stay. */
const SLAB_LARGE = 0.6

/**
 * Visits the slabs in the frozen sea (#1019) that Search leads to: a place on the top of each, as it lies now, and how far
 * from there its ice counts as reached, metres. Those moored to the shore, by the middle of the tongue that anything can
 * drive out on; on a world with none, the large ones adrift, by their own middle.
 */
export function eachLargeSlab(terrain: FindTerrain, visit: (x: number, y: number, z: number, reach: number) => void): void {
  const slabs = terrain.seaFloes?.()
  if (!slabs) return
  const size = terrain.wrapSize ?? terrain.size
  let widest = 0, tongues = false
  for (let i = 0; i < slabs.count; i++) { widest = Math.max(widest, slabs.radius[i]); tongues ||= slabs.held[i] === HELD.tongue }
  for (let i = 0; i < slabs.count; i++) {
    if (tongues ? slabs.held[i] !== HELD.tongue : slabs.radius[i] < SLAB_LARGE * widest) continue
    const x = wrapCoord(slabs.x[i], size), z = wrapCoord(slabs.z[i], size), y = terrain.floeTopAt?.(x, z) ?? NaN
    if (Number.isFinite(x + y + z)) visit(x, y, z, slabs.radius[i] * (tongues ? 1 : floeInside(slabs.shape[i], 0, 0)))
  }
}

/** A driver this far under a slab's top is below the ice, metres: one on it is above its top, even on its roof, and one beneath it is lower by the ice's own 2.2 m. */
const SLAB_UNDER = 1

/** The nearest of those slabs. They may drift, so ask again for each search; the marker follows one by SLAB_KEY. */
export function slabFinds(terrain: FindTerrain, from: { x: number; z: number }): WorldFind[] {
  const out: WorldFind[] = []
  // Asked of the ice where the driver is: a leaning slab has its low side metres under its middle.
  const there: WorldFind['there'] = at => { const top = terrain.floeTopAt?.(at.x, at.z) ?? -Infinity; return top > -Infinity && at.y > top - SLAB_UNDER }
  eachLargeSlab(terrain, (x, y, z, reach) => out.push({
    id: '', name: 'Floating ice slab', kind: 'Ice floe', group: 'water', words: SLAB_WORDS,
    x, y, z, radius: reach, over: true, there, live: SLAB_KEY, leaves: true,
  }))
  return nearestFirst(out, from, terrain.wrapSize ?? terrain.size).slice(0, HERDS_EACH).map((find, i) => ({ ...find, id: `${SLAB_KEY}:${i}` }))
}

const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const tokens = (text: string): string[] => fold(text).match(/[\p{L}\p{N}]+/gu) ?? []
/** One of them: "foxes" a fox, "berries" a berry, "wolves" a wolf, "caves" a cave. */
export function singular(word: string): string {
  if (word.length <= 3 || !word.endsWith('s') || word.endsWith('ss')) return word
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (word.endsWith('lves')) return `${word.slice(0, -3)}f`
  return word.slice(0, /(ss|us|x|z|ch|sh|o)es$/.test(word) ? -2 : -1)
}
/** Does `text` have a word that is `word`, or begins with it once `prefix` letters are typed? */
const says = (text: readonly string[], word: string, prefix: number) => {
  const one = singular(word)
  return text.some(t => t === word || singular(t) === one || (word.length >= prefix && (t.startsWith(word) || t.startsWith(one))))
}
/** Letters before the start of a word finds what merely answers to it, so "bea" is a beaver and not every beast. */
const ASIDE_LETTERS = 4

/** 0 exact name, 1 name begins with it, 2 in the name or kind, 3 a word it also answers to, -1 no match. */
export function findRank(find: Pick<WorldFind, 'name' | 'kind' | 'words'> & Partial<Pick<WorldFind, 'group' | 'friend'>>, query: string): number {
  const words = tokens(query)
  if (!words.length) return -1
  const name = fold(find.name), typed = words.join(' ')
  if (singular(name) === singular(typed)) return 0
  if (typed.length < 3 && typed !== 'ai' && typed !== 'dj') return -1
  if (name.startsWith(singular(typed))) return 1
  // Every word must begin a word of the find, so "base" is not "Basement" nor "ray" an "array".
  // A bot's kind is not part of its name: "dr" is on the way to a setting more often than to a driver.
  const title = tokens(find.group === 'driver' ? name : `${name} ${find.kind}`)
  if (words.every(w => says(title, w, 1))) return 2
  // "friends" calls the visitors. Keep the singular "friend" for nearby wildlife
  // without filling that command's results with every herd in the world.
  if (typed === 'friends' && find.group === 'creature') return find.friend ? 0 : -1
  const also = tokens(find.words)
  return words.every(w => says(title, w, 1) || says(also, w, ASIDE_LETTERS)) ? 3 : -1
}

/** The next best thing, for a word nothing here truly answers to: a world with no tunnel still has caves. */
const NEAR_ENOUGH: Partial<Record<FindGroup, string>> = {
  cave: 'tunnel grotto den burrow lair passage', peak: 'mountain hill ridge summit peak cliff',
  base: 'home camp village town house', water: 'water lake pond sea ocean river stream beach shore coast',
}

/** Is this an animal, or the word for one? Answered in words when this world has none. */
export function asksCreature(query: string): boolean {
  const words = tokens(query), typed = words.join(' ')
  // The whole word: a "bearing" among the settings is not a bear. As typed too: an octopus is one already.
  return [typed, singular(typed), ...words, ...words.map(singular)].some(w => w !== ''
    && (['creature', 'animal', 'wildlife', 'fauna', 'critter', 'npc', 'whale', 'shark', 'fish'].includes(w) || ALSO.some(([test]) => test.exec(w)?.[0] === w)))
}

export function nearestFirst<T extends { x: number; y?: number; z: number; over?: boolean }>(
  finds: readonly T[],
  from: { x: number; y?: number; z: number },
  size: number,
): T[] {
  const hasFromY = typeof from.y === 'number' && Number.isFinite(from.y)
  return finds.map(find => {
    const flat = wrapDistance(from.x, from.z, find.x, find.z, size)
    const d = hasFromY && typeof find.y === 'number' && Number.isFinite(find.y)
      ? toGo(find, flat, find.y - from.y!)
      : flat
    return { find, d }
  }).sort((a, b) => a.d - b.d).map(entry => entry.find)
}

/**
 * The finds a query names, nearest first. A find that merely answers to the word comes after those
 * named by it, unless it is the same sort of place: "spire" leads with a spire and not with a base
 * that has one, while "cave" lists a burrow among the caves by how near it is. A bot's name is
 * made up, so one found by its name comes after anything else that answers to the word.
 */
export function searchFinds(finds: readonly WorldFind[], query: string, from: { x: number; y?: number; z: number }, size: number, limit = 12): WorldFind[] {
  const all = nearestFirst(finds, from, size), near = all.map(find => ({ find, rank: findRank(find, query) })).filter(e => e.rank >= 0)
  if (!near.length) {
    const words = tokens(query)
    return !words.length ? [] : all.filter(find => { const also = tokens(NEAR_ENOUGH[find.group] ?? ''); return words.every(w => says(also, w, ASIDE_LETTERS)) }).slice(0, limit)
  }
  const named = new Set(near.filter(e => e.rank < 3 && e.find.group !== 'driver').map(e => e.find.group))
  const aside = (e: typeof near[number]) => Number(e.rank === 3 ? named.size > 0 && !named.has(e.find.group) : e.find.group === 'driver')
  // Preserve nearest-first category searches (including burrows among caves).
  // A species named directly beats a nearer animal sharing a nickname.
  const species = (e: typeof near[number]) => e.find.group === 'creature' && e.rank === 3 ? 1 : 0
  // A crowd of nearby geckos must never push the named venue out of the modal's six results.
  const venue = (e: typeof near[number]) => Number(e.find.group === 'gathering' && e.rank <= 1)
  return near.sort((a, b) => venue(b) - venue(a) || aside(a) - aside(b) || species(a) - species(b)).slice(0, limit).map(e => e.find)
}

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const
/** The compass point toward an offset: north is -z, east +x. */
export function compassPoint(dx: number, dz: number): string {
  return POINTS[(Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) + 8) % 8]
}

/**
 * Whether a place is below rather than off to a side: a boat over a dive (#1089). The word and every
 * arrow ask this, so none can point another way. `was`, the last answer, holds on a little longer than
 * it takes to begin, so nothing flips back and forth at the edge. A place overhead keeps its bearing:
 * a driver at the foot of a cliff cannot go up, and has to find the way round.
 */
export function isBelow(find: Pick<WorldFind, 'over'>, flat: number, rise: number, was = false): boolean {
  return !find.over && -rise > (was ? 7 : 8) && -rise > (was ? 1.2 : 1.5) * flat
}
/** The compass point toward an offset, or "below". */
export const whereWord = (below: boolean, x: number, z: number): string => below ? 'below' : compassPoint(x, z)

/** Metres to go: along the ground to what is reached at any height, straight to anything else. */
export function toGo(find: Pick<WorldFind, 'over'>, flat: number, rise: number): number {
  return find.over ? flat : Math.hypot(flat, rise)
}

export function offsetTo(from: { x: number; z: number }, to: { x: number; z: number }, size: number): { x: number; z: number; distance: number } {
  const x = wrapDelta(from.x, to.x, size), z = wrapDelta(from.z, to.z, size)
  return { x, z, distance: Math.hypot(x, z) }
}
