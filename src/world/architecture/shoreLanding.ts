/**
 * A place to land with the sea in front (#1251).
 *
 * The Tropic is a world of islands, and you landed on it with no sea in sight. Turning the car round did not help: the
 * landing stands on a base's own lane, a little back from the beach, and the crest of the sand hides the water. Nor does
 * a lower beach. The planet curves away so soon that from an eye 7 m up the horizon is 100 m off, and what shows of a sea
 * that starts 50 m away is a line. Height is what opens it, so this looks for ground beside the harbour that stands
 * well above the water with a clear way down to it, and levels a terrace there.
 *
 * Pure: every player's machine plans the same one, and the worker that does it loads nothing that draws.
 */
import type { HeightSampler } from '../terrain/sampler'
import { curveParam } from '../curveParam'
import { slotsWithin } from '../terrain/arrivalSlots'
import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { laneDrives, standsLevel, type Standing } from './siteFootprint'
import { gradeSpares, sampleSiteGrade, type SiteGrade } from './siteGrading'

export interface ShoreLanding {
  /** The terrace: graded after the base, whose own ground it leaves alone. */
  readonly grade: SiteGrade
  readonly x: number; readonly y: number; readonly z: number
  /** Away from the sea, as a landing's direction points away from the ramp it faces. */
  readonly dx: number; readonly dz: number
  readonly spots: { x: number; z: number }[]
  /** Degrees of sea in the view ahead, for tools and tests. */
  readonly sea: number
}

/** The level ground, and the bank down from it (m). */
const LEVEL = 21, BANK = 17
/** The first arrival stands this far (m) towards the sea from the terrace's middle. The others stand beside and behind. */
const FORWARD = 9
/** How far from the middle of the court (m): clear of its roads, and near enough to turn round and see it. */
const NEAREST = 48, FARTHEST = 140
/** Height of the terrace over the sea (m), and the most it may stand above or below the ground it is made on. */
const LOWEST = 5, HIGHEST = 17, MOST_MOVED = 5
/** How much higher than the ground to try (m). */
const RISES = [0, 2, 4] as const
/** Bearings looked along: the arrival view's own ring (arrivalView.ts), 7.5 degrees apart, and as many each side as its view is wide. */
const RING = 48, CONE = 3
const DEG = 180 / Math.PI, EYE = 3
/** Water nearer than this is no view (m), nothing may rise this high (degrees) within this far (m), and the base keeps this far aside (m): the arrival view's rules. */
const WATER_FROM = 46, WALL = 11, WALL_REACH = 220, ASIDE = 27
/** The least sea worth moving a landing for (degrees, over the whole width of the view). */
const LEAST_SEA = 3
/** Places looked at closely, best first, and how many of those that pass are asked whether the rest of the world can be reached. */
const CLOSE_LOOKS = 24, FLOODS = 4

type Ground = (x: number, z: number) => number

/**
 * What a driver sees of the sea along a heading: how many degrees of it show, how near it comes, and the highest the
 * ground stands. The ground bends away as it is drawn, so a sea past the horizon does not count.
 */
export function seaAlong(height: Ground, x: number, z: number, eye: number, dx: number, dz: number, sea: number, bend: number, coarse = false):
  { shown: number; shore: number; wall: number } {
  let sky = -90, shown = 0, shore = Infinity, wall = -90
  for (let d = 6; d <= 330; d += coarse ? 7 : Math.max(2.5, d * 0.035)) {
    const ground = height(x + dx * d, z + dz * d), wet = ground < sea - 0.2
    const angle = Math.atan2((wet ? sea : ground) - d * d * bend - eye, d) * DEG
    if (wet && shore === Infinity) shore = d
    if (d <= WALL_REACH && angle > wall) wall = angle
    if (angle > sky) {
      if (wet) shown += angle - Math.max(sky, -40)
      sky = angle
    }
  }
  return { shown, shore, wall }
}

/**
 * `world` is the ground with its base already graded; `standing` is every solid part of it. `free` refuses roads, liquids,
 * structures and the old pad, `joins` asks whether wheels can get from here to the rest of the world. Null when no
 * place shows enough sea: the landing on the base's own lane stays.
 */
export function planShoreLanding(
  world: HeightSampler, court: { x: number; z: number }, standing: readonly Standing[], sea: number,
  free: (x: number, z: number) => boolean, joins: (landing: ShoreLanding) => boolean, working?: () => void,
): ShoreLanding | null {
  const bend = curveParam.def.default * Math.sqrt(Math.PI) / world.data.size
  const natural = (x: number, z: number) => world.heightAt(x, z)
  /** The ground with a terrace on it. */
  const terraced = (cx: number, cz: number, y: number): Ground => (x, z) => {
    const h = natural(x, z), d = Math.hypot(x - cx, z - cz)
    if (d >= LEVEL + BANK) return h
    const t = Math.min(1, Math.max(0, (d - LEVEL) / BANK))
    return y + (h - y) * t * t * (3 - 2 * t)
  }
  const ways = Array.from({ length: RING }, (_, i) => ({ dx: -Math.sin(i * 2 * Math.PI / RING), dz: -Math.cos(i * 2 * Math.PI / RING) }))
  const places: { cx: number; cz: number; y: number; way: number; sea: number }[] = []
  for (let out = NEAREST; out <= FARTHEST; out += 8) {
    working?.()
    const around = Math.round(2 * Math.PI * out / 10)
    for (let k = 0; k < around; k++) {
      const a = k * 2 * Math.PI / around, cx = court.x + out * Math.cos(a), cz = court.z + out * Math.sin(a), h = natural(cx, cz)
      if (h < sea + LOWEST - RISES[RISES.length - 1] || h > sea + HIGHEST || !free(cx, cz)) continue
      let low = h, high = h
      for (let i = 0; i < 12; i++) {
        const g = natural(cx + LEVEL * Math.cos(i * Math.PI / 6), cz + LEVEL * Math.sin(i * Math.PI / 6))
        low = Math.min(low, g)
        high = Math.max(high, g)
      }
      if (high - low > 2 * MOST_MOVED || standing.some(p => (p.x - cx) ** 2 + (p.z - cz) ** 2 < (LEVEL + 5) ** 2)) continue
      for (const rise of RISES) {
        const y = h + rise
        if (y < sea + LOWEST || y - low > MOST_MOVED || high - y > MOST_MOVED) continue
        const ground = terraced(cx, cz, y)
        for (let way = 0; way < RING; way += 2) {
          const { dx, dz } = ways[way], x = cx + dx * FORWARD, z = cz + dz * FORWARD
          const { shown, shore, wall } = seaAlong(ground, x, z, y + EYE, dx, dz, sea, bend, true)
          if (shown >= LEAST_SEA && shore >= WATER_FROM && wall < WALL) places.push({ cx, cz, y, way, sea: shown })
        }
      }
    }
  }
  // What a place is worth: sea, up to 7 degrees of it, then the less ground moved and the nearer the base the better.
  // To the thousandth: browsers may differ in the last digit of a cosine, and everyone in a room must land in one place.
  const worth = (p: typeof places[number], shown: number) =>
    Math.round((Math.min(shown, 7) - 0.35 * Math.abs(p.y - natural(p.cx, p.cz)) - 0.012 * Math.hypot(p.cx - court.x, p.cz - court.z)) * 1000)
  places.sort((a, b) => worth(b, b.sea) - worth(a, a.sea))
  const found: { landing: ShoreLanding; worth: number }[] = []
  for (const p of places.slice(0, CLOSE_LOOKS)) {
    working?.()
    const { cx, cz, y, way } = p, { dx, dz } = ways[way], x = cx + dx * FORWARD, z = cz + dz * FORWARD
    const grade: SiteGrade = { cx, cz, y, plinthRadius: LEVEL, plinthTaper: BANK, lanes: [], terraces: [], cuts: [], radius: LEVEL + BANK }
    if (!gradeSpares(world.data, grade, free)) continue
    // On the triangles the grade will leave, not on the round terrace that was asked for.
    const ground = sampleSiteGrade(world, grade)
    let shown = 0, open = true
    for (let k = -CONE; k <= CONE && open; k++) {
      const w = ways[(way + k + RING) % RING], view = seaAlong(ground, x, z, y + EYE, w.dx, w.dz, sea, bend)
      open = view.wall < WALL && view.shore >= WATER_FROM
      shown += view.shown / (2 * CONE + 1)
    }
    if (!open || shown < LEAST_SEA) continue
    // The base stands to one side or behind: nothing of it in the view, or near the line of sight.
    if (standing.some(s => {
      const u = s.x - x, v = s.z - z, ahead = u * dx + v * dz
      return ahead > 0 && ahead < WALL_REACH && Math.abs(u * dz - v * dx) < Math.max(ASIDE, ahead * Math.tan(27 / DEG))
    })) continue
    if (!laneDrives(ground, { x, z }, -dx, -dz, WATER_FROM)) continue
    // Beside and behind the first, never in front of it.
    const spots = slotsWithin(LEVEL + FORWARD).filter(slot => slot.z >= 0)
      .map(slot => ({ x: x - slot.x * dz - slot.z * dx, z: z + slot.x * dx - slot.z * dz }))
      .filter(spot => Math.hypot(spot.x - cx, spot.z - cz) < LEVEL - 3.5 && free(spot.x, spot.z) && standsLevel(ground, spot, y))
    if (spots.length < MAX_WORLD_VEHICLES || spots[0].x !== x || spots[0].z !== z) continue
    found.push({ landing: { grade, x, y, z, dx: -dx, dz: -dz, spots, sea: shown }, worth: worth(p, shown) })
  }
  found.sort((a, b) => b.worth - a.worth)
  for (const { landing } of found.slice(0, FLOODS)) {
    working?.()
    if (joins(landing)) return landing
  }
  return null
}
