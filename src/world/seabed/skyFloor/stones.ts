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
 * another world is a pebble against its parent's stone. The Sun has a stone. This world is the
 * centre stone. Bodies with no world of their own (the ephemeris's small moons) and recipes merged
 * into another world (shared/recipes.ts, #1093) get none.
 *
 * A stone's place is a plain function of the room clock: nothing is integrated, so a carrier can
 * be given the same course later (the canon lead, 24 December 2026).
 */
import { isMergedWorld } from '../../../../shared/recipes'
import { PLANETS, planetById } from '../../planetRecipes'
import { currentHour, dayNow } from '../../sky/dayCycle'
import { surfaceSky, surfaceWorlds } from '../../sky/ephemeris'
import { solarCoordinates, wrapHour, type Vec3 } from '../../sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../../sky/skyParams'
import { risen, skyToFloor } from './layout'
import { STONE_BREADTH } from './shape'

export type StoneKind = 'home' | 'sun' | 'world' | 'unseen' | 'moon'

export interface Stone {
  /** The body it stands for: a recipe id, or 'sun'. */
  id: string
  kind: StoneKind
  /** Metres from the centre stone, world X and Z. */
  x: number
  z: number
  /** Radius of the stone, metres, before the player's scale. */
  radius: number
  /** Pale stone tinted a little toward its world, linear 0..1. */
  tint: [number, number, number]
  /** Its own soft light: faint for a stone that only marks a place, stronger while its light is above the horizon and the sky draws it, over 1 for the centre and the Sun. */
  glow: number
}

/** Radius in metres, by class. A world's own size (its recipe's `body.size`, 0.42 to 1.25) sets its stone's. */
export const STONE_RADIUS = {
  home: 1.7,
  sun: 1.9,
  world: (size: number) => 0.8 + 0.7 * size,
  unseen: (size: number) => 0.4 + 0.3 * size,
  moon: 0.45,
} as const

const PALE: readonly [number, number, number] = [0.56, 0.55, 0.51]
/**
 * By night the deep plain is dark, so every stone carries a little light of its own or it could
 * not be found: a world below the horizon rests at REST_GLOW and brightens to RISEN_GLOW, a world
 * no eye sees stays at UNSEEN_GLOW. The centre and the Sun are the two easiest to find, by night
 * too (the canon lead, 25 December 2026): a diver reads every other stone against them. A glow
 * over CROWN_FROM also lights the stone's whole top (SkyFloor.ts).
 */
export const HOME_GLOW = 1.5
export const SUN_GLOW = 1.3
export const CROWN_FROM = 1.1
export const RISEN_GLOW = 0.85
export const REST_GLOW = 0.3
export const UNSEEN_GLOW = 0.1
const SUN_TINT: readonly [number, number, number] = [0.66, 0.56, 0.36]
const base = (id: string) => id.split('~')[0]
const tintOf = (colour: number, toward: number, out: [number, number, number]) => {
  // Swatches are sRGB hex; a rough square is close enough to linear for a tint this faint.
  const r = (colour >> 16 & 255) / 255, g = (colour >> 8 & 255) / 255, b = (colour & 255) / 255
  out[0] = PALE[0] + (r * r - PALE[0]) * toward
  out[1] = PALE[1] + (g * g - PALE[1]) * toward
  out[2] = PALE[2] + (b * b - PALE[2]) * toward
  return out
}

/**
 * How near the centre stone's middle a stone of `radius` may come. A world that passes close to
 * straight up has its stone go round the centre stone, never through it; its bearing stays true.
 */
export const clearOfHome = (radius: number): number => (STONE_RADIUS.home + radius) * STONE_BREADTH + 0.2
const keepClear = (p: { x: number; z: number }, radius: number): void => {
  const reach = Math.hypot(p.x, p.z), least = clearOfHome(radius)
  if (reach >= least) return
  if (reach < 1e-6) { p.x = least; p.z = 0; return }
  p.x *= least / reach
  p.z *= least / reach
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
export function floorObserver(place: FloorPlace, now: number): { hour: number; latitude: number; azimuth: number; longitude: number } {
  solarCoordinates(place.x, place.z, place.size, sunSpatialScale.value, sunTilt.value, observer)
  return { hour: wrapHour(currentHour(now) + observer.longitude * RAD_TO_HOURS), latitude: observer.latitude * RAD_TO_DEG, azimuth: sunAzimuth.value, longitude: observer.longitude }
}

/**
 * The floor's stones at room time `now`, into `out` (reused; its length is set). `recipe` is the
 * world in play. The first stone is always this world's, at the centre.
 */
export function stonesAt(recipe: string, place: FloorPlace, radius: number, out: Stone[], now: number = dayNow()): Stone[] {
  const { hour, latitude, azimuth, longitude } = floorObserver(place, now)
  const drawn = surfaceSky(recipe, now, hour, latitude, azimuth, sun, longitude)
  const every = surfaceWorlds(recipe, now, hour, latitude, azimuth, sun, longitude)
  let n = 0
  const put = (id: string, kind: StoneKind, r: number): Stone => {
    const s = out[n] ?? (out[n] = { id, kind, x: 0, z: 0, radius: r, tint: [PALE[0], PALE[1], PALE[2]], glow: 0 })
    n++
    s.id = id; s.kind = kind; s.radius = r; s.x = 0; s.z = 0; s.glow = 0
    s.tint[0] = PALE[0]; s.tint[1] = PALE[1]; s.tint[2] = PALE[2]
    return s
  }
  const home = put(base(recipe), 'home', STONE_RADIUS.home)
  home.tint[0] = 0.62; home.tint[1] = 0.62; home.tint[2] = 0.59
  home.glow = HOME_GLOW
  const sunStone = put('sun', 'sun', STONE_RADIUS.sun)
  skyToFloor(sun, radius, at)
  keepClear(at, sunStone.radius)
  sunStone.x = at.x; sunStone.z = at.z
  sunStone.glow = SUN_GLOW
  sunStone.tint[0] = SUN_TINT[0]; sunStone.tint[1] = SUN_TINT[1]; sunStone.tint[2] = SUN_TINT[2]
  // Planets first, so a moon can be set against its parent's stone.
  for (let pass = 0; pass < 2; pass++) {
    for (const body of every) {
      const id = body.id
      if (id === undefined) continue
      const world = planetById(base(id))
      // Small moons and companions have no world of their own to stand for.
      if (body.kind === 'trojan' || body.kind === 'moonlet' || !world || isMergedWorld(world.id)) continue
      const moonOf = world.body?.parent && body.kind === 'neighbour' ? world.body.parent : undefined
      if ((moonOf !== undefined) !== (pass === 1)) continue
      const seen = drawn.some(d => d.id === id)
      const size = world.body?.size ?? 1
      if (moonOf !== undefined) {
        // Another world's moon: never in this sky. A pebble resting against its parent's stone, on the side away from the centre.
        const parent = out.slice(0, n).find(s => s.id === moonOf)
        if (!parent) continue
        const s = put(world.id, 'moon', STONE_RADIUS.moon)
        const reach = Math.hypot(parent.x, parent.z) || 1
        const gap = parent.radius + STONE_RADIUS.moon * 0.9
        s.x = parent.x + parent.x / reach * gap; s.z = parent.z + parent.z / reach * gap
        tintOf(world.swatch[0], 0.12, s.tint)
        s.glow = UNSEEN_GLOW
        continue
      }
      const s = put(world.id, seen ? 'world' : 'unseen', seen ? STONE_RADIUS.world(size) : STONE_RADIUS.unseen(size))
      skyToFloor(body.direction, radius, at)
      keepClear(at, s.radius)
      s.x = at.x; s.z = at.z
      tintOf(world.swatch[0], seen ? 0.22 : 0.1, s.tint)
      s.glow = seen ? REST_GLOW + (RISEN_GLOW - REST_GLOW) * risen(body.direction) : UNSEEN_GLOW
    }
  }
  out.length = n
  return out
}

/** The most stones a floor can hold: the Sun and every recipe, this world's among them. */
export const MAX_STONES = PLANETS.length + 1
