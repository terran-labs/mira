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
 * Every input is the generated world and its settled sea, so every client finds the same place.
 */
import { wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { sunSpatialScale } from '../../sky/skyParams'
import { BENTHIC_STRIDE, worldReefLayout } from '../../terrain/benthic'
import type { TerrainData } from '../../terrain/generate'
import { HeightSampler } from '../../terrain/sampler'
import { reefCatalog } from '../../terrain/sceneryCatalog'
import { buildSunkenLayout } from '../../terrain/sunkenStructures'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import type { WhaleSharkWorld } from '../../water/whaleSharks/plan'

export interface SkyFloorSite {
  x: number
  z: number
  /** Bed height at the centre. */
  y: number
  /** Water over the centre, metres. */
  depth: number
  /** Highest less lowest bed across the floor, metres. */
  relief: number
  /** How many formations (reef heads, arches, boulders, vents, wrecks) reach onto the floor. 0 is a bare floor. */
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
 * A formation reaching onto the floor costs as much as this many metres of distance. A cost, not a
 * bar: a floor with a reef head at its edge is still a floor. A cave bore or inland water under any
 * part of it is a bar.
 * Counted from each formation's own footprint, because the stones move and would pass through it.
 * Places sampled on the whale shark planner's 16 m map were tried first: on seeds 43 to 126
 * (25 December 2026) moving stones still passed through a coral arch or a boulder cluster on 9
 * floors of 84. Counted this way, every floor of seeds 1 to 126 was bare.
 */
const CROWD_WEIGHT = 1200
/** Round a vent's chimney, metres. */
const VENT_RADIUS = 2

const RING_POINTS = 12
/**
 * The cost of lying on the solar equator, in metres of distance, falling to none at the world's
 * highest latitude (skyMath.ts, solarCoordinates: 30 degrees at the default tilt). Where a world
 * passes close to straight overhead or straight underfoot, its stone races round the floor, and
 * the worlds pass that way over most of the Tropic. Measured 25 December 2026 with the lobby's
 * planets, over one Tropic day at 1 s steps and at x = 0, the fastest stone ran at 4.8 to 73 m/s
 * nearer the equator than 23 degrees, and slowed steadily beyond: 2.9 m/s at 24 degrees south, 2.1
 * at 27 and 1.7 at 30, and in the north 3.8 at 25, 2.9 at 27 and 2.1 at 30. Latitude is not all of
 * it: the whole sky turns faster while it is night at x = 0 (sun.nightShare), so how fast a stone
 * swings past also depends on the floor's x.
 * At this weight the fastest stone on any floor of seeds 1 to 126 ran at 2.3 m/s. A cost, not a bar.
 */
const LATITUDE_WEIGHT = 8000
/** 0 at the highest latitude, 1 on the solar equator. */
const equatorial = (z: number, size: number): number =>
  1 - Math.abs(Math.sin(2 * Math.PI * Math.round(sunSpatialScale.value) * z / size))

/** True where the whales live: the Tropic's liquid water sea. */
export function hasSkyFloor(data: TerrainData, sea: number, seaKind: number, frozen: boolean): boolean {
  return isFeaturePermitted(
    resolveBiomeContext({ settings: data.settings, sea, seaKind, seaFrozen: frozen }),
    'geology:sky-floor',
  )
}

/** Everything standing on the bed, as x, z and footprint radius, one after another: the layouts it is drawn from. */
function formations(data: TerrainData, sea: number, open: Pick<WhaleSharkWorld, 'sites'>): number[] {
  const out: number[] = [], reef = worldReefLayout(data, sea).instances
  for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) out.push(reef[i], reef[i + 2], reefCatalog[reef[i + 5]].radius * reef[i + 6])
  for (const w of buildSunkenLayout(data, sea)) out.push(w.x, w.z, w.radius)
  // From the planner's list: laying the vents out again would walk the whole world a second time.
  for (const v of open.sites) if (v.kind === 'vent') out.push(v.x, v.z, VENT_RADIUS)
  return out
}

/**
 * The floor's site, or null when the sea holds no such ground. `reach` is the floor's whole
 * footprint (its horizon ring and the shelf outside it). `open` is the whale shark planner's view
 * of the same sea (whaleSharks/world.ts): its depth is none in a cave bore or inland water, so a
 * floor is never laid through one.
 */
export function findSkyFloorSite(data: TerrainData, sea: number, reach: number, open: Pick<WhaleSharkWorld, 'oceanDepthAt' | 'sites'>): SkyFloorSite | null {
  return drain(findSkyFloorSiteSteps(data, sea, reach, open))
}

/** `findSkyFloorSite`, a row of the sea at a time. */
export function* findSkyFloorSiteSteps(data: TerrainData, sea: number, reach: number, open: Pick<WhaleSharkWorld, 'oceanDepthAt' | 'sites'>): Generator<SliceStep, SkyFloorSite | null> {
  const sampler = new HeightSampler(data)
  const half = data.size / 2
  const edge = reach + 24 // Keep the whole floor on one copy of the tile.
  const things = formations(data, sea, open)
  yield
  let best: SkyFloorSite | null = null, bestScore = Infinity
  for (let z = -half + edge; z <= half - edge; z += STEP) {
    for (let x = -half + edge; x <= half - edge; x += STEP) {
      const y = sampler.heightAt(x, z)
      const depth = sea - y
      if (!(depth >= DEPTH_LEAST)) continue
      let low = y, high = y, clear = true
      for (let ring = 1; ring <= 3 && clear; ring++) {
        const r = reach * ring / 3
        for (let k = 0; k < RING_POINTS; k++) {
          const a = (k + ring * 0.5) / RING_POINTS * 2 * Math.PI
          const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r
          const h = sampler.heightAt(px, pz)
          if (h < low) low = h
          if (h > high) high = h
          if (sea - h < DEPTH_LEAST || high - low > RELIEF_MOST) { clear = false; break }
          // Not the open sea at all (a cave's bore, inland water): no floor here.
          if (!(open.oceanDepthAt(px, pz) > 0)) { clear = false; break }
        }
      }
      if (!clear) continue
      // The centre stone's own place is bare.
      if (open.oceanDepthAt(x, z) < depth - 0.75) continue
      const relief = high - low
      let score = relief * RELIEF_WEIGHT + (depth - DEPTH_LEAST) * DEPTH_WEIGHT + equatorial(z, data.size) * LATITUDE_WEIGHT + Math.hypot(x, z)
      if (score >= bestScore) continue // Formations only add to it.
      let crowded = 0
      for (let i = 0; i < things.length; i += 3) {
        const dx = wrapDelta(x, things[i], data.size), dz = wrapDelta(z, things[i + 1], data.size), near = reach + things[i + 2]
        if (dx * dx + dz * dz < near * near) crowded++
      }
      score += crowded * CROWD_WEIGHT
      if (score < bestScore) { bestScore = score; best = { x, z, y, depth, relief, crowded } }
    }
    yield
  }
  return best
}
