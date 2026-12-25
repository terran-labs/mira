/**
 * Where the Moon's one marker stands (#1100): a single plain stone, set by the seed on open
 * ground with its cut face square to Alpine. Pure, so everyone in a room gets the same stone.
 *
 * The Moon stays lifeless. This is the only thing the marker adds: no base, light, track or
 * label, and nothing here may say who stood it there.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { archFootprintRadius } from '../arch/archClearing'
import { parentDirection } from '../sky/parentSky'
import { solarCoordinates } from '../sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../sky/skyParams'
import { ROAD_DIST_CAP, SPAWN_FLAT_RADIUS, type TerrainData } from './generate'
import { rng, subSeed } from './noise'
import { HeightSampler } from './sampler'
import { orbitsAlpine } from './worldTraits'

/** The stone, metres: taller than anything that drives, and sunk well below the lowest ground it meets. */
export const MARKER = { width: 3.2, depth: 1.1, height: 8.8, sunk: 2.5, chamfer: 0.05 } as const

export interface MoonMarkerSite {
  x: number
  y: number
  z: number
  /** The way the cut face looks: level, toward Alpine. */
  dirX: number
  dirZ: number
}

/**
 * Alpine is near, so an eye on the Moon's surface sees it lower than the Moon's centre would.
 * The share is the Moon's radius over its distance (ephemeris.ts, projectAt).
 */
const EYE_DROP = 0.255
/** How high Alpine should hang over the stone: over its top from a few vehicle lengths behind. */
const ALPINE_HEIGHT = Math.sin(27 * Math.PI / 180)
/** Metres of empty ground wanted between the stone and the edge of anything made. */
const ALONE = 220
/** How far below Alpine's middle the hills toward it must stay, as a slope: the whole disc shows, and a little sky. */
const CLEAR_VIEW = 0.2
const RING = Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4), Math.sin(i * Math.PI / 4)] as const)
const TRIES = 1600

/** The marker's place on this world, or null on every world but the Moon. */
export function moonMarkerSite(data: TerrainData): MoonMarkerSite | null {
  if (!orbitsAlpine(data)) return null
  const random = rng(subSeed(data.seed, 1100)), ground = new HeightSampler(data)
  const made = madeThings(data)
  const at = { longitude: 0, latitude: 0 }, toward: [number, number, number] = [0, 0, 0]
  // The sky's own defaults, never a room's sliders: a stone does not turn when someone moves the Sun.
  const scale = sunSpatialScale.def.default, tilt = sunTilt.def.default, azimuth = sunAzimuth.def.default
  let best: MoonMarkerSite | null = null, least = Infinity
  for (let i = 0; i < TRIES; i++) {
    // The quarter of the Moon west of the ground Alpine stands over, where it hangs in the east.
    const x = -data.size * (0.05 + 0.15 * random()), z = data.size * (random() - 0.5)
    solarCoordinates(x, z, data.size, scale, tilt, at)
    parentDirection(at.longitude, at.latitude * 180 / Math.PI, azimuth, toward)
    toward[1] -= EYE_DROP
    const off = Math.abs(toward[1] / Math.hypot(...toward) - ALPINE_HEIGHT)
    if (off > 0.14) continue
    const y = ground.heightAt(x, z)
    let low = y, high = y, relief = 0
    for (const [cx, cz] of RING) {
      for (const r of [5, 14]) {
        const h = ground.heightAt(x + cx * r, z + cz * r)
        low = Math.min(low, h); high = Math.max(high, h)
      }
      relief = Math.max(relief, Math.abs(ground.heightAt(x + cx * 38, z + cz * 38) - y))
    }
    // Level enough to drive round, open around that, up out of the basins and far from anything made.
    let cost = (high - low) * 2 + relief * 0.4 + off * 30 + Math.max(0, -y) * 0.3
    for (const m of made) cost += Math.max(0, ALONE + m.radius - Math.hypot(wrapDelta(x, m.x, data.size), wrapDelta(z, m.z, data.size))) * 0.15
    cost += (ROAD_DIST_CAP - roadDistance(data, x, z)) * 0.3
    if (!(cost < least)) continue
    const level = 1 / Math.hypot(toward[0], toward[2])
    // No hill in front of Alpine. Only a spot that would win is looked at, and a clear view costs nothing.
    cost += Math.max(0, skyline(ground, x, y, z, toward[0] * level, toward[2] * level) - toward[1] * level + CLEAR_VIEW) * 200
    if (!(cost < least)) continue
    least = cost
    best = { x, y, z, dirX: toward[0] * level, dirZ: toward[2] * level }
  }
  return best
}

/** The steepest slope up to the ground that way, from a driver's eye at the stone. */
function skyline(ground: HeightSampler, x: number, y: number, z: number, dirX: number, dirZ: number): number {
  let steepest = -Infinity
  for (let r = 16; r < 640; r += 4) steepest = Math.max(steepest, (ground.heightAt(x + dirX * r, z + dirZ * r) - y - 2) / r)
  return steepest
}

/** Everything somebody built on this world, and its cave mouths, as discs. */
function madeThings(data: TerrainData): { x: number; z: number; radius: number }[] {
  return [
    ...(data.monument ? [data.monument] : []),
    ...data.layout.spawns.map(p => ({ x: p.x, z: p.z, radius: SPAWN_FLAT_RADIUS })),
    ...(data.architectures ?? []).map(a => ({ x: a.x, z: a.z, radius: a.radius * a.scale })),
    ...(data.spaceBases ?? []).map(b => ({ x: b.x, z: b.z, radius: Math.max(b.footprintRadius, b.gradeRadius ?? 0) })),
    ...(data.arches ?? []).map(a => ({ x: a.x, z: a.z, radius: a.halfSpan })),
    ...(data.caverns ?? []).map(c => ({ x: c.centreX, z: c.centreZ, radius: c.clearRadius })),
    ...(data.caves ?? []).map(c => ({ x: c.x, z: c.z, radius: c.clearRadius })),
    ...(data.worldArch ? [{ x: data.worldArch.pose.p[0], z: data.worldArch.pose.p[2], radius: archFootprintRadius(data.worldArch) }] : []),
  ]
}

function roadDistance(data: TerrainData, x: number, z: number): number {
  const cell = (v: number) => Math.max(0, Math.min(data.resolution - 1, Math.round((wrapCoord(v, data.size) + data.size / 2) / data.cell)))
  return data.roadDist[cell(z) * data.resolution + cell(x)]
}
