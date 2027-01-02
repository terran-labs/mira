/**
 * Where the Chime's ash plates stand (issue 1095). Kept apart from the drawing so the terrain, the
 * bots' obstacle lists and the Fire plants can read the places without pulling in a material.
 *
 * The places are a reading of the generated world and nothing else: level obsidian glass, dry, a
 * short way off a road where a driver will pass, clear of every structure, cave, crater and lava
 * the world was made with, and away from its seam. No setting that can change while a room is open
 * is read, so every player finds the same plates whenever they arrive. In particular the lava is
 * taken at the level the world was generated at (0), not where it stands now: a host who raises it
 * floods the plates where they are, as it floods the bases and the arches.
 *
 * In a world somebody has shaped they are still read from the world as it was made (#542). Searched
 * again on the ground as it now is, one spoiled row would deal the others and the singer's home
 * afresh. So a stroke never moves a word: each row is only asked whether its ground still takes it.
 */
import { VISIT_FAR } from '../../../shared/creatureEvents'
import { wrapCoord } from '../../../shared/wrap'
import { drain, type SliceStep } from '../../core/sliced'
import type { TerrainStaticObstacle } from '../Terrain'
import { nearCavern } from '../terrain/caves/cavernLayout'
import type { TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { builtOn, keepPlants } from '../terrain/madeGround'
import { length2D } from '../terrain/noise'
import { bearing, COMPASS, glassZone, PARKING, RIM, surveyDistance, surveyYaw } from './survey'
import { HeightSampler } from '../terrain/sampler'
import { materializationPointOf } from '../terrain/spawn'
import { classifySurface, sampleGrid } from '../terrain/surface'
import { CHIME_RADIUS, CHIME_STEP, CHIME_STRIDES, chimeOccupancy, singerOn, singerSearch, type SingerPlace } from './singer'

/** The Fire world's look index (regionalGeology.ts LOOK_KALRAITH). */
const LOOK_FIRE = 0
/** Half the plate's width in metres. */
export const PLATE_HALF = 1.2
/** Sites a world holds at most, and the least distance between two. */
export const SITES_MOST = 3, SITE_SPACING = 250
/** Plates a site: three notes and the word. */
export const SITE_PLATES = 4
/** Metres between neighbouring plates in a row, and the wider gap before the last: three notes, then the word they make. */
export const ROW_STEP = 3.3, WORD_GAP = 0.9
/** Metres a site keeps from the world's seam, so its colliders never need re-seating. */
const SEAM_MARGIN = 160
/** The lava's level when a world is generated: heights are metres above it (generate.ts). */
const LAVA_LEVEL = 0

interface Point { x: number; y: number; z: number }
export interface Drum extends Point { radius: number }
export interface Stone extends Drum { height: number; fork: boolean }
export interface ChoirSeat extends Point { yaw: number; age: 'adult' | 'elder' | 'child' }
/** One word. `plates` is empty where shaped ground no longer takes the row: it keeps its place in the list, which says what it writes. */
export interface ChimeSite extends Point {
  yaw: number
  plates: Drum[]
  sanctuary?: { stones: Stone[]; choir: ChoirSeat[] }
}
/** Metres round the middle of a row, and round the singer's home, inside which the ground decides whether they stand. */
const ROW_REACH = 18, SINGER_REACH = 10
/** The most one end of a row may stand above the other, metres. */
const ROW_FALL = 1.2
/** The same round the middle of a court, and how much its ground may bend, metres: its stones stand as deep in it as that and more. */
export const COURT_REACH = 20
const COURT_GIVE = 0.25
const FORKS = [[7.2,7.5,8,1],[13.8,6.1,3.3,0],[13.8,-6.1,4.4,0],[7.2,-7.5,7,1],[2.6,-15.3,5.1,0]] as const

/** Radius that covers a plate's rounded corners, for steering close by. */
const PLATE_REACH = 1.5
export const TABLE_HEIGHT = .77
export const SKIRT_DEPTH = 2
/** What planning a route adds to that, so a bot gives the row room. */
const ROUTE_ROOM = 1.3

/**
 * Every plate as an obstacle. Bots read two lists: `route` for the planner's coarse map, and the
 * solid shapes themselves for steering close by, where the bot adds its own width.
 */
export function chimeObstacles(data: TerrainData, use: 'route' | 'steer'): TerrainStaticObstacle[] {
  const pad = use === 'route' ? ROUTE_ROOM : 0
  return chimeSites(data).flatMap(site => [
    ...site.plates.map(p => ({ x: p.x, z: p.z, radius: p.radius + pad, topY: p.y + TABLE_HEIGHT })),
    ...(site.sanctuary?.stones ?? []).map(p => ({ x: p.x, z: p.z, radius: p.radius + pad, topY: p.y + p.height })),
  ])
}

/**
 * The plants of a finished layout that leave the plates clear. Asked after the layout is done, so
 * every other plant in the world stands exactly where it did.
 */
export function clearOfPlates<P extends { x: number; z: number }>(data: TerrainData, plants: P[], reach: (plant: P) => number): P[] {
  const plates = plateClearings(data)
  if (!plates.length) return plants
  return plants.filter(p => !plates.some(at => surveyDistance(p.x, p.z, at.x, at.z, data.size) < at.radius + reach(p)))
}

/** Leave the courtyard and its entrance open to drivers. */
export function plateClearings(data: TerrainData): { x: number; z: number; radius: number }[] {
  return chimeSites(data).flatMap(site => site.sanctuary
    ? [{ x: site.x, z: site.z, radius: 17 }, { ...site.sanctuary.choir[0], radius: 17 }]
    : site.plates.map(p => ({ x: p.x, z: p.z, radius: 3.2 })))
}

/** One search a world: the drawing, the obstacle lists and every kind of plant ask. */
interface Plan { sites: ChimeSite[]; home?: SingerPlace }
const found = new WeakMap<TerrainData, Plan>()

function seeded(seed: number): () => number {
  let a = (Math.floor(seed + .5) ^ 0x1095c41e) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function chimePlan(data: TerrainData | undefined): Plan | undefined {
  if (!data || data.settings.look !== LOOK_FIRE) return
  if (!found.has(data)) drain(chimeSearchSteps(data))
  return found.get(data)
}

/** The search, a few tries at a time (#866), before anything asks for its result. */
export function* chimeSearchSteps(data: TerrainData): Generator<SliceStep, void> {
  if (data.settings.look !== LOOK_FIRE || found.has(data)) return
  const laid = data.made && chimePlan(data.made), plan = laid ? onShaped(laid, data, data.made!) : yield* search(data)
  adoptChimePlan(data, plan, !!laid)
}

/** A court found in the worker needs the same building exclusions on the page. */
export function adoptChimePlan(data: TerrainData, plan: Plan, laid = false): void {
  if (found.has(data)) return
  found.set(data, plan)
  // A player's piece that reaches any of it has the world made again, for the row to be put away (#542).
  if (!laid) keepPlants(data, 'chime', [...plan.sites.flatMap(roomOf), ...lanesOf(plan.home)], at => at.radius)
}

/** Where this world's words stand. Empty on any world but Fire, and on a Fire world with no level glass. */
export function chimeSites(data: TerrainData | undefined): readonly ChimeSite[] {
  return chimePlan(data)?.sites ?? []
}

export function singerPlace(data: TerrainData): SingerPlace | undefined {
  return chimePlan(data)?.home
}

/** One disc encloses each path, from home to the last planted foot. */
export function singerClearings(data: TerrainData) {
  return lanesOf(singerPlace(data))
}

/** What a word needs free of a player's pieces: each plate, and of a court its stones and where its choir sits. */
const roomOf = ({ plates, sanctuary }: ChimeSite): { x: number; z: number; radius: number }[] => [
  ...plates.map(({ x, z, radius }) => ({ x, z, radius: Math.max(PLATE_REACH, radius) })),
  ...(sanctuary?.stones ?? []).map(({ x, z, radius }) => ({ x, z, radius })),
  ...(sanctuary?.choir ?? []).map(({ x, z }) => ({ x, z, radius: CHIME_RADIUS })),
]

function lanesOf(place: SingerPlace | undefined): { x: number; z: number; radius: number }[] {
  if (!place) return []
  const { x, z, yaw } = place
  const half = CHIME_STEP * CHIME_STRIDES
  const { c, s } = bearing(yaw)
  const dx = half * c, dz = half * s
  const radius = half + CHIME_RADIUS
  return [{ x: x+dx, z: z-dz, radius }, { x: x+dz, z: z+dx, radius }]
}

/**
 * Everything the world was made with that a plate must not stand in or against. Not `data.trees`:
 * the terrain empties it on Fire, whose own plants give way to the plates instead (clearOfPlates).
 */
function taken(data: TerrainData, arrival: { x: number; z: number }): (x: number, z: number) => boolean {
  const occupied = chimeOccupancy(data)
  const reserve = (p: { x: number; z: number }, radius: number): void =>
    occupied.register({ x: p.x, z: p.z, radius, category: 'Chime clearance', clearance: 0 })
  reserve(arrival, 38)
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [data.layout.volcano, ...data.layout.cones]) reserve(cone, cone.calderaRadius + 12)
  for (const vent of data.vents) reserve(vent, 8)
  return (x, z) => occupied.overlaps(x, z, PLATE_REACH, 2) || nearCavern(data, x, z, 8 + PLATE_REACH)
}

/** What a row asks of the ground, in the world as it was made and as somebody has since shaped it. */
function reading(data: TerrainData, sampler: HeightSampler) {
  const normal = { x: 0, y: 1, z: 0 }
  const lava = (x: number, z: number): number => lavaSurfaceAt(data.lava, x, z, LAVA_LEVEL)
  const roadDistance = (x: number, z: number): number => sampleGrid(data, data.roadDist, x, z)
  // The game's own rule for obsidian underfoot, on the world as it was generated.
  const isGlass = (x: number, z: number): boolean => {
    const obsidianZone = glassZone(x, z, data.size)
    if (!(obsidianZone > 0.55)) return false
    const height = sampler.heightAndNormalAt(x, z, normal)
    return classifySurface({
      look: LOOK_FIRE, slope: 1 - normal.y, height, sea: LAVA_LEVEL, lavaSea: true, snowHeight: 1e6,
      volcanic: sampleGrid(data, data.volcanic, x, z), roadDist: roadDistance(x, z), madeRoad: false, obsidianZone,
    }) === 'glass'
  }
  /** The ground a plate stands on, or undefined where none can. */
  function seat(px: number, pz: number): number | undefined {
    const py = sampler.heightAt(px, pz)
    if (!Number.isFinite(py) || !isGlass(px, pz) || roadDistance(px, pz) < 9) return
    // Level under the whole plate, and dry: no lava under it or lapping its foot.
    for (let k = 0; k < 8; k++) {
      const { c, s } = COMPASS[2 * k]
      const sx = px + c * PLATE_HALF * 1.3, sz = pz + s * PLATE_HALF * 1.3, sy = sampler.heightAt(sx, sz)
      if (!Number.isFinite(sy) || Math.abs(sy - py) > 0.3 || lava(sx, sz) > sy - 1) return
    }
    return py
  }
  /** Whether anything molten lies within a few plates' width of a row. */
  function molten(x: number, z: number): boolean {
    for (let k = 0; k < 16; k++) {
      const { c, s } = COMPASS[k], r = k % 2 ? 9 : 14, sx = x + c * r, sz = z + s * r
      if (lava(sx, sz) > sampler.heightAt(sx, sz) - 0.4) return true
    }
    return false
  }
  return { lava, roadDistance, isGlass, seat, molten }
}

/** Whether the ground within `reach` metres of a place, or its way to a road, is not as the world was made. No row stands near the seam. */
function shapedNear(data: TerrainData, made: TerrainData, x: number, z: number, reach: number): boolean {
  const n = data.resolution, half = data.size / 2, at = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v + half) / data.cell + .5)))
  for (let j = at(z - reach); j <= at(z + reach); j++) for (let i = at(x - reach); i <= at(x + reach); i++) {
    const k = j * n + i
    if (data.heights[k] !== made.heights[k] || data.roadDist[k] !== made.roadDist[k] || data.volcanic[k] !== made.volcanic[k]) return true
  }
  return false
}

/**
 * A court on shaped ground rides with it in one piece, for its vault spans two of its stones. Undefined, and all of it put
 * away, where the ground under it no longer lies as it did, or a road or lava comes too near.
 */
function courtOn(site: ChimeSite, sampler: HeightSampler, made: HeightSampler, { lava, roadDistance }: ReturnType<typeof reading>): ChimeSite | undefined {
  const { stones, choir } = site.sanctuary!, risen = (x: number, z: number) => sampler.heightAt(x, z) - made.heightAt(x, z)
  const lift = risen(site.x, site.z)
  const stands = ({ x, z }: Point, radius: number): boolean => {
    if (roadDistance(x, z) < 8) return false
    for (let k = 0; k < 9; k++) {
      const { c, s } = COMPASS[2 * (k % 8)], r = k < 8 ? radius : 0, px = x + c * r, pz = z + s * r
      if (!(Math.abs(risen(px, pz) - lift) <= COURT_GIVE) || lava(px, pz) > sampler.heightAt(px, pz) - 1) return false
    }
    return true
  }
  if (![...site.plates, ...stones].every(p => stands(p, p.radius)) || !choir.every(p => stands(p, CHIME_RADIUS))) return
  if (lift === 0) return site
  const up = <T extends Point>(p: T): T => ({ ...p, y: p.y + lift })
  return { ...up(site), plates: site.plates.map(up), sanctuary: { stones: stones.map(up), choir: choir.map(up) } }
}

/** The same words and singer on ground somebody has shaped or built on. A row rides up or down with it, and is put away where it no longer stands. */
function onShaped(plan: Plan, data: TerrainData, made: TerrainData): Plan {
  const sampler = new HeightSampler(data), before = new HeightSampler(made), ground = reading(data, sampler)
  const builtIn = (at: { x: number; z: number; radius: number }): boolean => builtOn(data, at.x, at.z, at.radius)
  const sites = plan.sites.map((site): ChimeSite => {
    if (roomOf(site).some(builtIn)) return { ...site, plates: [], sanctuary: undefined }
    if (!shapedNear(data, made, site.x, site.z, site.sanctuary ? COURT_REACH : ROW_REACH)) return site
    if (site.sanctuary) return courtOn(site, sampler, before, ground) ?? { ...site, plates: [], sanctuary: undefined }
    const plates = site.plates.flatMap(plate => {
      const y = ground.seat(plate.x, plate.z)
      return y === undefined ? [] : [{ ...plate, y }]
    })
    const heights = plates.map(p => p.y), high = Math.max(...heights)
    if (plates.length < site.plates.length || high - Math.min(...heights) > ROW_FALL || ground.molten(site.x, site.z)) return { ...site, plates: [] }
    return { ...site, y: high, plates }
  })
  const { home } = plan
  if (!home || !sites[home.site].plates.length || lanesOf(home).some(builtIn)) return { sites }
  return { sites, home: shapedNear(data, made, home.x, home.z, SINGER_REACH) ? singerOn(data, sampler, home) : home }
}

function* search(data: TerrainData): Generator<SliceStep, Plan> {
  const sites: ChimeSite[] = []
  const size = data.size, half = size * 0.5 - SEAM_MARGIN
  if (!(half > 0)) return { sites }
  const sampler = new HeightSampler(data), from = materializationPointOf(sampler)
  yield
  const blocked = taken(data, from), next = seeded(data.seed)
  yield
  const { lava, roadDistance, isGlass, seat, molten } = reading(data, sampler)
  // One inhabited court. The three outer drums teach the notes. The broad
  // centre drum plays their sum. Keep the east drum next to the original
  // singer so that shared encounter links still see a sign beside its face.
  function court(end: { x: number; z: number }, home: SingerPlace): ChimeSite | undefined {
    const { yaw } = home
    const { c, s } = bearing(yaw)
    const point = (u: number, v: number) => {
      const x = end.x + (u - 8.5)*c + v*s, z = end.z - (u - 8.5)*s + v*c
      return { x, y: sampler.heightAt(x, z), z }
    }
    const centre = point(0, 0)
    if (roadDistance(centre.x, centre.z) < 20) return
    const clear = ({ x, y, z }: Point) => Number.isFinite(y) && Math.abs(y - centre.y) < 3 &&
      roadDistance(x, z) >= 8 && lava(x, z) < y - 1 && !blocked(x, z)
    const plates: Drum[] = []
    for (const [u, v, radius, tier] of [[-8.5,0,1.45,.18],[0,-8.5,1.4,.38],[8.5,0,1.2,0],[0,0,2.42,.26]]) {
      const at = point(u, v)
      if (!clear(at) || !isGlass(at.x, at.z)) return
      let min = at.y, max = at.y
      for (const rim of RIM) {
        const p = point(u + radius*rim.c, v + radius*rim.s)
        if (!clear(p)) return
        min = Math.min(min, p.y)
        max = Math.max(max, p.y)
      }
      if (max + tier - min > SKIRT_DEPTH - .3) return
      plates.push({ ...at, y: max + tier, radius })
    }
    // The two front forks carry a vault. Leave the east side open for
    // the singer's two walks and a clear lane straight through the gate.
    const stones: Stone[] = []
    // Keep the eastern pair of forks inside the caller's parking arc.
    // A fork on the arc costs two friends their places within earshot.
    for (const side of [-1, 1]) {
      for (const [u, v, height, fork] of FORKS) {
        const p = point(side*u, v)
        if (!clear(p)) return
        stones.push({ ...p, height, radius: fork ? 1 : .73, fork: !!fork })
      }
    }
    const choir: ChoirSeat[] = [{ ...home, age: 'adult' }]
    for (const [u, v, age] of [[-4.6,-1.3,'elder'],[-1.9,-4.6,'adult'],[1.8,-4.6,'child'],[4.45,-1.4,'child']] as const) {
      const p = point(u,v)
      if (!clear(p)) return
      choir.push({ ...p, age, yaw: yaw + surveyYaw(v, -u) })
    }
    return { ...centre, yaw, plates, sanctuary: { stones, choir } }
  }
  function row(x: number, z: number, spin: number): ChimeSite | undefined {
    // Face the road if one is near: toward where its distance falls fastest.
    let fx = roadDistance(x - 8, z) - roadDistance(x + 8, z), fz = roadDistance(x, z - 8) - roadDistance(x, z + 8)
    if (length2D(fx, fz) < 0.5) {
      const { c, s } = bearing(spin)
      fx = s; fz = c
    }
    const fl = length2D(fx, fz)
    fx /= fl; fz /= fl
    // The row runs across the way the plates face.
    const rx = fz, rz = -fx
    const plates: ChimeSite['plates'] = []
    let low = Infinity, high = -Infinity
    for (let i = 0; i < SITE_PLATES; i++) {
      const off = (i - (SITE_PLATES - 1) / 2) * ROW_STEP + (i === SITE_PLATES - 1 ? 0.5 : -0.5) * WORD_GAP
      const px = x + rx * off, pz = z + rz * off, py = seat(px, pz)
      if (py === undefined || blocked(px, pz)) return
      low = Math.min(low, py); high = Math.max(high, py)
      plates.push({ x: px, y: py, z: pz, radius: PLATE_HALF })
    }
    if (high - low > ROW_FALL || molten(x, z)) return
    return { x, y: high, z, yaw: surveyYaw(fx, fz), plates }
  }
  const beside = singerSearch(data, sampler)
  // On folded Fire the four drums can fit a shelf even when a straight
  // teaching row cannot. Turn both walks with the court on a two metre grid.
  // If the shelves are narrow, try the centres of its squares as well.
  let resident: SingerPlace | undefined
  if (data.fireRegions) {
    const cx = Math.floor(from.x / 4 + .5) * 4, cz = Math.floor(from.z / 4 + .5) * 4
    const sides = [[1, 0], [0, 1], [-1, 0], [0, -1]]
    // A shelf can hold the choir but end at a lip under the visitors.
    // Prefer room for seven vehicles across the arc in hearing range.
    // Use the same 20 degree slope and three metre reach as meet's footing.
    const up = { x: 0, y: 1, z: 0 }, reach = VISIT_FAR - .7
    const minUp = .9396926207859084, rise = 1.291910702798607
    function parking(home: SingerPlace): number {
      const { c, s } = bearing(home.yaw)
      let count = 0
      for (const p of PARKING) {
        const x = home.x + reach * (p.c * c + p.s * s), z = home.z + reach * (p.s * c - p.c * s)
        const y = sampler.heightAndNormalAt(x, z, up)
        if (up.y < minUp || lava(x, z) > y || blocked(x, z)) continue
        if (sides.every(([u, v]) => {
          const a = x + 3 * u, b = z + 3 * v, h = sampler.heightAt(a, b)
          return Math.abs(h - y) < rise && lava(a, b) <= h
        })) count++
      }
      return count
    }
    let tried = 0, best = -1, stop = Infinity, firstOffset = 0
    rings: for (const offset of [0, 1]) for (let r = 100; r <= size / 2; r += 2) {
      if (resident && (offset !== firstOffset || r > stop)) break rings
      for (const [u, v] of sides) for (let t = -r; t < r; t += 2) {
        if (++tried % 128 === 0) yield
        const x = wrapCoord(cx + offset + r * u - t * v, size)
        const z = wrapCoord(cz + offset + r * v + t * u, size)
        if (Math.abs(x) > half || Math.abs(z) > half || roadDistance(x, z) < 20) continue
        // The singer stands within 12 m of the centre (8.5 + 2.65
        // along the row and at most 1.5 across). No turn here can reach 145 m.
        if (surveyDistance(x, z, from.x, from.z, size) < 145 - 12) continue
        // The centre drum cannot stand below the glass line or span a step
        // deeper than its skirt. Check its two diameters before reading veins.
        const y = sampler.heightAt(x, z)
        if (y < 5 || Math.abs(sampler.heightAt(x + 2.42, z) - sampler.heightAt(x - 2.42, z)) > SKIRT_DEPTH ||
            Math.abs(sampler.heightAt(x, z + 2.42) - sampler.heightAt(x, z - 2.42)) > SKIRT_DEPTH ||
            !isGlass(x, z) || blocked(x, z)) continue
        turn: for (const { yaw, c, s } of COMPASS) {
          const dx = 8.5 * c, dz = -8.5 * s
          const end = { x: x + dx, z: z + dz }
          if (Math.abs(sampler.heightAt(end.x, end.z) - y) >= 3 ||
              Math.abs(sampler.heightAt(x - dx, z - dz) - y) >= 3) continue
          // Check the outer stones before surveying both walks. Use the
          // exact order of operations in court(), even for its centre.
          const centre = sampler.heightAt(end.x - dx, end.z - dz)
          for (let i = FORKS.length - 1; i >= 0; i--) {
            const [u, v] = FORKS[i]
            for (const side of [-1, 1]) {
              const d = side*u - 8.5
              if (Math.abs(sampler.heightAt(end.x + d*c + v*s, end.z - d*s + v*c) - centre) >= 3) continue turn
            }
          }
          if (!isGlass(end.x, end.z) || !isGlass(x - dx, z - dz)) continue
          const p = beside(end, yaw, 0)
          if (!p || surveyDistance(p.x, p.z, from.x, from.z, size) < 145) continue
          const candidate = court(end, p)
          if (!candidate) continue
          const room = parking(p)
          if (room <= best) continue
          // Look up to one court farther, keeping the best even on narrow shelves.
          if (!resident) { stop = r + COURT_REACH; firstOffset = offset }
          best = room
          resident = p
          sites[0] = candidate
          if (room === PARKING.length) break rings
        }
      }
    }
  }

  /**
   * Site satellite cymatics arrays intentionally near the keystone species' Chime Sanctuary (#1702)
   * rather than stranding bare rows across the desert. Keeps clear of the sanctuary court, its
   * front approach lane, and any existing sanctuary/satellite footprint using cross-engine
   * deterministic survey helpers (#1699).
   */
  function* clusterSatellitesNearSanctuary(sanctuary: ChimeSite, sanctuaryIndex: number): Generator<SliceStep, number> {
    const golden = Math.PI * (3 - Math.sqrt(5))
    const baseAngle = next() * Math.PI * 2
    // Keep clear of the front 40 m approach point used by visitors and build-mode clearance checks.
    const { c: sc, s: ss } = bearing(sanctuary.yaw)
    const frontX = wrapCoord(sanctuary.x + ss * 40, size)
    const frontZ = wrapCoord(sanctuary.z + sc * 40, size)
    const placed: ChimeSite[] = []
    const want = SITES_MOST - 1
    const rings: readonly [number, number, number, number, number][] = [
      // Primary ring (80..240 m) keeps a 60 m sculpt around a satellite clear of the sanctuary court.
      [80, 160, 2400, 80, 72],
      // Fallback inner ring (56..80 m) on tight obsidian shelves.
      [56, 24, 480, 52, 48],
    ]
    let stepOffset = 0
    for (const [rMin, rSpan, maxTries, minSanctuary, minSep] of rings) {
      for (let k = 0; k < maxTries && placed.length < want; k++) {
        if ((stepOffset + k) % 128 === 0) yield
        const r = rMin + (k / maxTries) * rSpan
        const a = baseAngle + (stepOffset + k) * golden
        const { c, s } = bearing(a)
        const x = wrapCoord(sanctuary.x + c * r, size)
        const z = wrapCoord(sanctuary.z + s * r, size)
        if (Math.abs(x) > half || Math.abs(z) > half) continue
        if (roadDistance(x, z) < 12 || !isGlass(x, z)) continue
        if (surveyDistance(x, z, sanctuary.x, sanctuary.z, size) < minSanctuary) continue
        if (surveyDistance(x, z, frontX, frontZ, size) < 26) continue
        if (placed.some(p => surveyDistance(x, z, p.x, p.z, size) < minSep)) continue
        // Orient the satellite array gently toward the sanctuary if no closer road dictates facing.
        const toSanctuary = surveyYaw(sanctuary.x - x, sanctuary.z - z)
        const candidate = row(x, z, toSanctuary)
        if (candidate) placed.push(candidate)
      }
      stepOffset += maxTries
    }
    if (!placed.length) return sanctuaryIndex
    const nextSites: ChimeSite[] = []
    let p = 0
    let newSanctuaryIndex = 0
    for (let i = 0; i < sites.length; i++) {
      if (i === sanctuaryIndex) {
        newSanctuaryIndex = nextSites.length
        nextSites.push(sanctuary)
      } else if (p < placed.length) {
        nextSites.push(placed[p++])
      }
    }
    while (nextSites.length < SITES_MOST && p < placed.length) nextSites.push(placed[p++])
    sites.length = 0
    for (const s of nextSites) sites.push(s)
    return newSanctuaryIndex
  }

  if (resident) {
    yield* clusterSatellitesNearSanctuary(sites[0], 0)
    if (sites.length > 1) return { sites, home: resident }
  }

  // Two passes: first beside a road, where a driver will pass; then anywhere the glass is level.
  for (let pass = 0; pass < 2 && sites.length < SITES_MOST; pass++) {
    // On broken glass look longer for the first separate teaching row.
    const extra = resident && pass === 1
    for (let tries = 0; sites.length < SITES_MOST && tries < (extra && sites.length === 1 ? 25000 : 5000); tries++) {
      if (tries % 256 === 0) yield
      const x = (next() * 2 - 1) * half, z = (next() * 2 - 1) * half, spin = next() * Math.PI * 2
      const road = roadDistance(x, z)
      if (road < 12 || (pass === 0 && road > 45) || !isGlass(x, z)) continue
      if (sites.some(s => surveyDistance(x, z, s.x, s.z, size) < SITE_SPACING)) continue
      const site = row(x, z, spin)
      if (site) sites.push(site)
    }
  }

  if (resident) return { sites, home: resident }

  // Only the closest suitable site grows into a sanctuary.
  const distance = (p: { x: number; z: number }) => surveyDistance(from.x, from.z, p.x, p.z, size)
  yield
  // A row and its caller fit more places than the full ring of stones.
  let fallback: { site: ChimeSite; singer: SingerPlace } | undefined
  let home: SingerPlace | undefined, chosen: ChimeSite | undefined
  for (const [i, site] of sites.entries()) {
    const p = beside(site.plates.at(-1), site.yaw, i)
    if (!p || (home && distance(p) >= distance(home))) continue
    if (!fallback || distance(p) < distance(fallback.singer)) fallback = { site, singer: p }
    const candidate = court(site.plates.at(-1)!, p)
    if (candidate) { home = p; chosen = candidate }
  }
  // Commit the court only after the spiral has had its chance. Otherwise
  // a nearer replacement in a different slot leaves an empty second court.
  function* finish(): Generator<SliceStep, Plan> {
    if (home && chosen) {
      sites[home.site] = chosen
      const slot = yield* clusterSatellitesNearSanctuary(chosen, home.site)
      if (slot !== home.site) home = { ...home, site: slot }
    } else if (fallback) {
      home = fallback.singer
      sites[home.site] = fallback.site
    }
    return { sites, home }
  }
  const original = home ? distance(home) : Infinity
  if (original <= 400) return yield* finish()

  // Spiral out from the base. The end of a row plus its singer is at
  // most ten metres from its centre. Start just past the longest preset
  // view of the singer (144 m). Keep the two other word indices intact.
  const offset = next() * Math.PI * 2
  // Try 1,024 points inside 400 m. On bare slopes allow half as many
  // more beyond that, stopping as soon as the old home is closer.
  const step = (390 - 155) / 1024, goldenAngle = Math.PI * (3 - Math.sqrt(5))
  const farthest = sites.reduce((i, p, j) => distance(p) > distance(sites[i]) ? j : i, 0)
  for (let k = 0; k < 1536; k++) {
    if (k % 128 === 0) yield
    const radius = 155 + step * k, angle = offset + k * goldenAngle
    if (radius - 10 >= original) break
    const { c, s } = bearing(angle)
    const x = wrapCoord(from.x + radius * c, size)
    const z = wrapCoord(from.z + radius * s, size)
    if (Math.abs(x) > half || Math.abs(z) > half || roadDistance(x, z) < 12 || !isGlass(x, z)) continue
    const close = sites.findIndex(p => surveyDistance(x, z, p.x, p.z, size) < SITE_SPACING)
    const index = close >= 0 ? close : sites.length < SITES_MOST ? sites.length : farthest
    if (sites.some((p, i) => i !== index && surveyDistance(x, z, p.x, p.z, size) < SITE_SPACING)) continue
    const site = row(x, z, angle)
    if (!site) continue
    const near = beside(site.plates.at(-1), site.yaw, index)
    if (!near || distance(near) < 145 || distance(near) >= original) continue
    if (!fallback || distance(near) < distance(fallback.singer)) fallback = { site, singer: near }
    const candidate = court(site.plates.at(-1)!, near)
    if (!candidate) continue
    sites[index] = candidate
    const slot = yield* clusterSatellitesNearSanctuary(candidate, index)
    return { sites, home: slot === near.site ? near : { ...near, site: slot } }
  }
  return yield* finish()
}
