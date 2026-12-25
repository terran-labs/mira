/**
 * The whales' sky floor (issue #1089): which stones the floor holds and where each lies now.
 *
 * One stone for every other world, from the game's own ephemeris (src/world/sky/ephemeris.ts),
 * for the floor's own place on the planet and the room clock, so it is the same for everyone in
 * a room and matches the sky a diver sees from over it.
 *
 * Two classes (the coordinator, 24 December 2026). A world the sky draws gets a large stone that
 * glows softly while its light is above the horizon. A world the sky does not draw gets a small
 * unlit stone at its true place: the whales have worked out more than an eye can see. A moon of
 * another world is a pebble against its parent's stone. The Sun has a stone, and the two Trojan
 * companions and any small moons the sky shows are pebbles. This world is the centre stone.
 *
 * A stone's place is a plain function of the room clock: nothing is integrated, so a carrier can
 * be given the same course later (the canon lead, 24 December 2026).
 */
import { PLANETS, planetById } from '../../planetRecipes'
import { currentHour, dayNow } from '../../sky/dayCycle'
import { surfaceSky, surfaceWorlds } from '../../sky/ephemeris'
import { solarCoordinates, wrapHour, type Vec3 } from '../../sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../../sky/skyParams'
import { risen, skyToFloor } from './layout'

/**
 * Worlds merged into others that the recipe list still carries on this base: Obsidian is part of
 * Fire and Badlands part of Mars. They get no stone. #1093 is adding the one list of real worlds;
 * read that here when it lands and delete this.
 */
const MERGED_AWAY: ReadonlySet<string> = new Set(['obsidian', 'badlands'])

export type StoneKind = 'home' | 'sun' | 'world' | 'unseen' | 'moon' | 'pebble'

export interface Stone {
  /** The body it stands for: a recipe id, 'sun', or the ephemeris id of a Trojan or small moon. */
  id: string
  kind: StoneKind
  /** Metres from the centre stone, world X and Z. */
  x: number
  z: number
  /** Radius of the stone, metres, before the player's scale. */
  radius: number
  /** Pale stone tinted a little toward its world, linear 0..1. */
  tint: [number, number, number]
  /** Its own soft light, 0..1: faint for a stone that only marks a place, full while its light is above the horizon and the sky draws it. */
  glow: number
}

/** Radius in metres, by class. A world's own size (its recipe's `body.size`, 0.42 to 1.25) sets its stone's. */
export const STONE_RADIUS = {
  home: 1.7,
  sun: 1.9,
  world: (size: number) => 0.8 + 0.7 * size,
  unseen: (size: number) => 0.4 + 0.3 * size,
  moon: 0.45,
  pebble: 0.38,
} as const

const PALE: readonly [number, number, number] = [0.80, 0.79, 0.74]
/**
 * The floor lies below the reach of daylight (site.ts), so every stone carries a little light of
 * its own or it could not be found: a world below the horizon rests at REST_GLOW, a world no eye
 * sees at UNSEEN_GLOW.
 */
export const REST_GLOW = 0.16
export const UNSEEN_GLOW = 0.1
const SUN_TINT: readonly [number, number, number] = [0.90, 0.78, 0.52]
const base = (id: string) => id.split('~')[0]
const tintOf = (colour: number, toward: number, out: [number, number, number]) => {
  // Swatches are sRGB hex; a rough square is close enough to linear for a tint this faint.
  const r = (colour >> 16 & 255) / 255, g = (colour >> 8 & 255) / 255, b = (colour & 255) / 255
  out[0] = PALE[0] + (r * r - PALE[0]) * toward
  out[1] = PALE[1] + (g * g - PALE[1]) * toward
  out[2] = PALE[2] + (b * b - PALE[2]) * toward
  return out
}

/** Where the floor is, for the sky: its centre in the world, and the tile's size. */
export interface FloorPlace { x: number; z: number; size: number }

const observer = { longitude: 0, latitude: 0 }
const sun: Vec3 = [0, 1, 0]
const at = { x: 0, z: 0 }
const RAD_TO_HOURS = 12 / Math.PI, RAD_TO_DEG = 180 / Math.PI

/**
 * What surfaceSky is asked for the floor: the same observer the sky uses (Environment.ts), at the
 * floor's centre in place of the camera, on the room clock.
 */
export function floorObserver(place: FloorPlace, now: number): { hour: number; latitude: number; azimuth: number } {
  solarCoordinates(place.x, place.z, place.size, sunSpatialScale.value, sunTilt.value, observer)
  return { hour: wrapHour(currentHour(now) + observer.longitude * RAD_TO_HOURS), latitude: observer.latitude * RAD_TO_DEG, azimuth: sunAzimuth.value }
}

/**
 * The floor's stones at room time `now`, into `out` (reused; its length is set). `recipe` is the
 * world in play. The first stone is always this world's, at the centre.
 */
export function stonesAt(recipe: string, place: FloorPlace, radius: number, out: Stone[], now: number = dayNow()): Stone[] {
  const { hour, latitude, azimuth } = floorObserver(place, now)
  const drawn = surfaceSky(recipe, now, hour, latitude, azimuth, sun)
  const every = surfaceWorlds(recipe, now, hour, latitude, azimuth, sun)
  let n = 0
  const put = (id: string, kind: StoneKind, r: number): Stone => {
    const s = out[n] ?? (out[n] = { id, kind, x: 0, z: 0, radius: r, tint: [PALE[0], PALE[1], PALE[2]], glow: 0 })
    n++
    s.id = id; s.kind = kind; s.radius = r; s.x = 0; s.z = 0; s.glow = 0
    s.tint[0] = PALE[0]; s.tint[1] = PALE[1]; s.tint[2] = PALE[2]
    return s
  }
  const home = put(base(recipe), 'home', STONE_RADIUS.home)
  home.tint[0] = 0.90; home.tint[1] = 0.90; home.tint[2] = 0.87
  home.glow = 0.55
  const sunStone = put('sun', 'sun', STONE_RADIUS.sun)
  skyToFloor(sun, radius, at)
  sunStone.x = at.x; sunStone.z = at.z
  sunStone.glow = REST_GLOW + (1 - REST_GLOW) * risen(sun)
  sunStone.tint[0] = SUN_TINT[0]; sunStone.tint[1] = SUN_TINT[1]; sunStone.tint[2] = SUN_TINT[2]
  // Planets first, so a moon can be set against its parent's stone.
  for (let pass = 0; pass < 2; pass++) {
    for (const body of every) {
      const id = body.id
      if (id === undefined) continue
      const world = planetById(base(id))
      const companion = body.kind === 'trojan' || body.kind === 'moonlet'
      const moonOf = !companion && world?.body?.parent && body.kind === 'neighbour' ? world.body.parent : undefined
      if ((moonOf !== undefined) !== (pass === 1)) continue
      if (!companion && (!world || MERGED_AWAY.has(world.id))) continue
      const seen = drawn.some(d => d.id === id)
      if (companion) {
        // A light the sky shows with no world of its own: a pebble under it. One the sky does not show is left off.
        if (!seen) continue
        const s = put(id, 'pebble', STONE_RADIUS.pebble)
        skyToFloor(body.direction, radius, at)
        s.x = at.x; s.z = at.z; s.glow = REST_GLOW + 0.5 * risen(body.direction)
        continue
      }
      const size = world!.body?.size ?? 1
      if (moonOf !== undefined) {
        // Another world's moon: never in this sky. A pebble resting against its parent's stone, on the side away from the centre.
        const parent = out.slice(0, n).find(s => s.id === moonOf)
        if (!parent) continue
        const s = put(world!.id, 'moon', STONE_RADIUS.moon)
        const reach = Math.hypot(parent.x, parent.z) || 1
        const gap = parent.radius + STONE_RADIUS.moon * 0.9
        s.x = parent.x + parent.x / reach * gap; s.z = parent.z + parent.z / reach * gap
        tintOf(world!.swatch[0], 0.12, s.tint)
        s.glow = UNSEEN_GLOW
        continue
      }
      const s = put(world!.id, seen ? 'world' : 'unseen', seen ? STONE_RADIUS.world(size) : STONE_RADIUS.unseen(size))
      skyToFloor(body.direction, radius, at)
      s.x = at.x; s.z = at.z
      tintOf(world!.swatch[0], seen ? 0.22 : 0.1, s.tint)
      s.glow = seen ? REST_GLOW + (1 - REST_GLOW) * risen(body.direction) : UNSEEN_GLOW
    }
  }
  out.length = n
  return out
}

/** The most stones a floor can hold: this world, the Sun, every recipe, and the sky's companions. */
export const MAX_STONES = PLANETS.length + 8
