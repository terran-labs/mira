/**
 * The whales' sky floor (issue #1089): where on a world's seabed the floor lies.
 *
 * One floor per world, found by computation from the bed, never placed by hand: the most level
 * clear disc of open sea bed with enough water over it for a grown whale to hang above it, as
 * near the home island and as little deeper than that as such ground comes, clear of the solar equator.
 * Nothing here reshapes the bed, so a saved world needs nothing.
 *
 * Where that is, measured on archipelago seeds 3, 7 and 17 (24 December 2026): the Tropic's bed
 * falls steeply from its shoals to a plain about 60 m down. Between 26 and 46 m no disc this wide
 * had less than 17 m of relief, so the floor lies on the deep plain. Daylight still reaches it
 * there (captured the same day); after dark it is read by its own soft light (SkyFloor.ts).
 *
 * Every input is the room's: the generated world, its settled sea, its sun's tilt and the planets'
 * canonical orbits. Every client finds the same place, and it does not move with the clock.
 */
import { solarCoordinates } from '../../sky/skyMath'
import { sunSpatialScale, sunTilt } from '../../sky/skyParams'
import type { TerrainData } from '../../terrain/generate'
import { HeightSampler } from '../../terrain/sampler'
import { hasMarsOceans } from '../../terrain/settings'
import { hasMarineEcosystem } from '../../terrain/worldTraits'
import type { WhaleSharkWorld } from '../../water/whaleSharks/plan'
import { planetDeclinations } from './declinations'

export interface SkyFloorSite {
  x: number
  z: number
  /** Bed height at the centre. */
  y: number
  /** Water over the centre, metres. */
  depth: number
  /** Highest less lowest bed across the floor, metres. */
  relief: number
  /** How many of the places sampled across the floor have something standing on the bed (a reef head, a vent, a wreck). 0 is a bare floor. */
  crowded: number
}

/** The Tropic look (terrain.look): the whales' world. */
export const TROPIC_LOOK = 3
/** Least water over any part of the floor, metres. */
const DEPTH_LEAST = 26
/** Bed relief across the floor above which a place is not a floor at all, metres. */
const RELIEF_MOST = 6
/** A metre of water beyond the least costs as much as this many metres of distance. */
const DEPTH_WEIGHT = 6
/** Scan step, metres. */
const STEP = 24
/** A metre of relief costs as much as this many metres of distance from the home island. */
const RELIEF_WEIGHT = 120
/**
 * A sampled place with something standing on it costs as much as this many metres of distance.
 * A cost, not a bar: on archipelago seed 3 no disc of the plain this wide is wholly bare
 * (measured 24 December 2026), and a floor with a reef head at its edge is still a floor. A cave
 * bore or inland water under any part of it is a bar.
 */
const CROWD_WEIGHT = 400

const RING_POINTS = 12
/**
 * How far from the solar equator the floor should lie, as a share of the way to the world's
 * highest latitude (skyMath.ts, solarCoordinates): 0.95 is 28 degrees at the default tilt. Where a
 * world passes straight overhead its stone whips round the centre stone, and where it passes
 * straight underfoot its stone races half way round the ring. The planet's axis leans 22
 * degrees (Galaxy.ts, TILT) and the orbits lean a little more, so that happens well away from the
 * equator too. Over 24 hours of the room clock (measured every 3 degrees, 25 December 2026) the
 * fastest stone ran at up to 36 m/s within 21 degrees of the equator. From 24 to 30 degrees it ran at
 * 2.6 down to 1.8 m/s in the south, and at 10.7 down to 3.6 m/s in the north.
 * A cost of this many metres for lying on the equator, falling to none at the share, not a bar.
 */
const LATITUDE_SHARE = 0.95, LATITUDE_WEIGHT = 4000
/** 0 where the floor may lie, 1 on the solar equator. */
const equatorial = (z: number, size: number): number =>
  Math.max(0, 1 - Math.abs(Math.sin(2 * Math.PI * Math.round(sunSpatialScale.value) * z / size)) / LATITUDE_SHARE)

/**
 * A planet that stands D degrees north of the equator passes straight underfoot at latitude -D, and
 * its stone then races round the shelf, the longest way there is. A cost of this many metres for
 * lying right there, falling to none this many degrees away. Most planets stand south of the
 * Tropic's equator, so without it the floors that fell in the north had the quickest stones.
 */
const UNDERFOOT_WEIGHT = 2000, UNDERFOOT_DEGREES = 10
const spot = { longitude: 0, latitude: 0 }
/** 1 where a planet passes straight underfoot, 0 well clear of every such latitude. */
function underfoot(z: number, size: number, declinations: readonly number[]): number {
  solarCoordinates(0, z, size, sunSpatialScale.value, sunTilt.value, spot)
  const latitude = spot.latitude * 180 / Math.PI
  let nearest = Infinity
  for (const d of declinations) nearest = Math.min(nearest, Math.abs(latitude + d))
  return Math.max(0, 1 - nearest / UNDERFOOT_DEGREES)
}

/** True where the whales live: the Tropic's liquid water sea. */
export function hasSkyFloor(data: TerrainData, sea: number, seaKind: number, frozen: boolean): boolean {
  return Math.round(data.settings.look) === TROPIC_LOOK && data.settings.dry <= 0 && hasMarineEcosystem(data)
    && !hasMarsOceans(data.settings) && seaKind === 1 && !frozen && Number.isFinite(sea)
}

/**
 * The floor's site, or null when the sea holds no such ground. `reach` is the floor's whole
 * footprint (its horizon ring and the shelf outside it). `recipe` is the world in play. `open`,
 * when given, is the whale shark planner's view of the same sea (whaleSharks/world.ts): its depth
 * counts reefs, wrecks, vents and cave bores as bed and inland water as none, so a floor is never
 * laid through one.
 */
export function findSkyFloorSite(data: TerrainData, sea: number, reach: number, recipe: string, open?: Pick<WhaleSharkWorld, 'oceanDepthAt'>): SkyFloorSite | null {
  const sampler = new HeightSampler(data)
  const half = data.size / 2
  const edge = reach + 24 // Keep the whole floor on one copy of the tile.
  let best: SkyFloorSite | null = null, bestScore = Infinity
  const declinations = planetDeclinations(recipe)
  for (let z = -half + edge; z <= half - edge; z += STEP) {
    const sky = equatorial(z, data.size) * LATITUDE_WEIGHT + underfoot(z, data.size, declinations) * UNDERFOOT_WEIGHT
    for (let x = -half + edge; x <= half - edge; x += STEP) {
      const y = sampler.heightAt(x, z)
      const depth = sea - y
      if (!(depth >= DEPTH_LEAST)) continue
      let low = y, high = y, clear = true, crowded = 0
      for (let ring = 1; ring <= 3 && clear; ring++) {
        const r = reach * ring / 3
        for (let k = 0; k < RING_POINTS; k++) {
          const a = (k + ring * 0.5) / RING_POINTS * 2 * Math.PI
          const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r
          const h = sampler.heightAt(px, pz)
          if (h < low) low = h
          if (h > high) high = h
          if (sea - h < DEPTH_LEAST || high - low > RELIEF_MOST) { clear = false; break }
          if (open) {
            const water = open.oceanDepthAt(px, pz)
            // Not the open sea at all (a cave's bore, inland water): no floor here.
            if (!(water > 0)) { clear = false; break }
            // Something stands on the bed here.
            if (water < sea - h - 0.75) crowded++
          }
        }
      }
      if (!clear) continue
      // The centre stone's own place is bare.
      if (open && open.oceanDepthAt(x, z) < depth - 0.75) continue
      const relief = high - low
      const score = relief * RELIEF_WEIGHT + crowded * CROWD_WEIGHT + (depth - DEPTH_LEAST) * DEPTH_WEIGHT + sky + Math.hypot(x, z)
      if (score < bestScore) { bestScore = score; best = { x, z, y, depth, relief, crowded } }
    }
  }
  return best
}
