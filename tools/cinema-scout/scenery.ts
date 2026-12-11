/**
 * Living and growing things, by the game's own layout functions (no meshes are built):
 * kelp, seaweed and fish shoals (SeabedLife.buildSeabedLifeLayout), coral and reef
 * (benthic.worldReefLayout), giant and young mushrooms with their real cap geometry
 * (Grottos.buildGrottoLayout plus the same contact shape the colliders use), jellies and
 * mantas (AbyssalFauna.layoutCell, tiled exactly as AbyssalField does), and the sun.
 */
import { buildSeabedLifeLayout, type SeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { worldReefLayout } from '../../src/world/terrain/benthic'
import { REEF_KIND_HEIGHT } from '../../src/world/terrain/reefShapes'
import { buildGrottoLayout, worldGrottos, worldGrottoSeed, worldGrottoDensity } from '../../src/world/terrain/Grottos'
import { GROTTO_HEIGHT, buildGrottoContactShape } from '../../src/world/terrain/grottoShapes'
import { grottoSpeciesFor } from '../../src/world/terrain/grottoSpecies'
import { layoutCell, hueWeights, type Jelly, type Manta } from '../../src/world/water/AbyssalFauna'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { worldSeaKind } from '../../src/world/terrain/settings'
import { seaLevel } from '../../src/world/seaLevel'
import { sunDirection, solarCoordinates, wrapHour } from '../../src/world/sky/skyMath'
import { params } from '../../shared/params'
import { activate, type World } from './world'

export interface Point { x: number; y: number; z: number }

/** A bucketed index of points for radius queries. */
export class PointGrid<T extends { x: number; z: number }> {
  private cells = new Map<number, T[]>()
  constructor(readonly items: T[], readonly cell = 16) {
    for (const it of items) {
      const k = this.key(Math.floor(it.x / cell), Math.floor(it.z / cell))
      let a = this.cells.get(k); if (!a) this.cells.set(k, (a = [])); a.push(it)
    }
  }
  private key(i: number, j: number) { return (i + 4096) * 8192 + (j + 4096) }
  near(x: number, z: number, r: number): T[] {
    const out: T[] = [], c = this.cell
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++)
        for (const it of this.cells.get(this.key(i, j)) ?? []) if ((it.x - x) ** 2 + (it.z - z) ** 2 <= r * r) out.push(it)
    return out
  }
  count(x: number, z: number, r: number) { return this.near(x, z, r).length }
}

export interface Kelp extends Point { height: number; girth: number }
export interface Reef extends Point { kind: number; scale: number; height: number }
export interface Mushroom extends Point {
  /** Giant: a cap a vehicle can land on (scale above 0.9, solid in the game; young ones are sensors). */
  giant: boolean
  scale: number
  /** Cap top above the root, cap radius, neck height (cap underside), metres. */
  height: number
  cap: number
  neck: number
  stem: number
  yaw: number
  style: number
  variant: number
  species: number
  girth: number
  tall: number
  /** The cap's contact profile (grottoShapes.ts), unscaled, as the colliders are built from. */
  profile: ReturnType<typeof buildGrottoContactShape>['profile']
}

export interface Scenery {
  seabed: SeabedLifeLayout
  kelp: PointGrid<Kelp>
  seaweed: PointGrid<Point>
  reef: PointGrid<Reef>
  fish: { x: number; y: number; z: number; radius: number }[]
  mushrooms: Mushroom[]
  jellies: Jelly[]
  mantas: Manta[]
}

const cache = new WeakMap<World, Scenery>()

export function scenery(w: World): Scenery {
  const hit = cache.get(w)
  if (hit) return hit
  activate(w)
  const d = w.data, sea = seaLevel()
  const seaKind = worldSeaKind.value as number
  const seabed = buildSeabedLifeLayout(d, sea, seaKind, seaFrozen(), false)
  const kelp = new PointGrid<Kelp>(seabed.kelp.map(k => ({ x: k.x, y: k.y, z: k.z, height: k.height, girth: k.girth })))
  const seaweed = new PointGrid<Point>(seabed.seaweed.map(k => ({ x: k.x, y: k.y, z: k.z })))
  const reefLayout = worldReefLayout(d, sea)
  const R = reefLayout.instances, reefs: Reef[] = []
  for (let i = 0; i < R.length; i += 7) reefs.push({ x: R[i], y: R[i + 1], z: R[i + 2], scale: R[i + 3], kind: R[i + 5], height: (REEF_KIND_HEIGHT[R[i + 5]] ?? 1) * R[i + 3] })
  const reef = new PointGrid<Reef>(reefs)
  const fish = seabed.fish.map(f => ({ x: f.cx, y: f.cy, z: f.cz, radius: f.radius }))

  // Mushrooms, as Grottos.plant does it: liquid top and wetness as the terrain answers them.
  const look = d.settings.look
  const sites = buildGrottoLayout(d, (x, z) => w.ground(x, z), (x, z) => 1 - w.normal(x, z).y,
    (x, z) => w.liquid(x, z), (x, z) => w.depth(x, z) > 0, Math.round(worldGrottos.value), worldGrottoSeed.value, worldGrottoDensity.value)
  const profiles = new Map<number, ReturnType<typeof buildGrottoContactShape>['profile']>()
  const mushrooms: Mushroom[] = []
  for (const site of sites) {
    const kind = grottoSpeciesFor(site.species, look)
    for (const p of site.plants) {
      const id = site.style * 64 + p.variant
      let prof = profiles.get(id)
      if (!prof) profiles.set(id, (prof = buildGrottoContactShape(site.style, p.variant, d.seed).profile))
      const hs = p.scale * kind.girth, vs = p.scale * kind.tall
      mushrooms.push({
        x: p.x, y: p.y, z: p.z, giant: p.scale > 0.9, scale: p.scale, yaw: p.yaw, style: site.style, variant: p.variant, species: site.species,
        girth: kind.girth, tall: kind.tall, profile: prof,
        height: GROTTO_HEIGHT * vs, cap: prof.capRadius * hs, neck: prof.neck[1] * vs, stem: prof.stemRadius * hs,
      })
    }
  }

  // Creatures: AbyssalField tiles the world in cells of about 44 m, seeded by cell index and look.
  const water = {
    heightAt: (x: number, z: number) => w.ground(x, z),
    liquidHeightAt: (x: number, z: number) => w.liquid(x, z),
    liquidLevelAt: (x: number, z: number) => w.liquid(x, z),
    liquidKindAt: (x: number, z: number) => (w.depth(x, z) > 0 ? (w.lavaSea ? 'lava' : 'water') : null) as 'lava' | 'water' | null,
  }
  const perSide = Math.round(w.size / 44), cell = w.size / perSide, weights = hueWeights(look)
  const jellies: Jelly[] = [], mantas: Manta[] = []
  if (!w.lavaSea) for (let j = 0; j < perSide; j++) for (let i = 0; i < perSide; i++) {
    const x0 = -w.size / 2 + i * cell, z0 = -w.size / 2 + j * cell
    if (w.depth(x0 + cell / 2, z0 + cell / 2) < 4 && w.depth(x0, z0) < 4) continue
    const key = j * perSide + i
    const c = layoutCell(water, x0, z0, cell, Math.imul(key + 1, 0x85ebca6b) ^ look, weights)
    jellies.push(...c.jellies); mantas.push(...c.mantas)
  }
  const out: Scenery = { seabed, kelp, seaweed, reef, fish, mushrooms, jellies, mantas }
  cache.set(w, out)
  return out
}

/**
 * The sun's unit direction (toward the sun) seen at (x, z) with the scene's `sun.timeOfDay`, as
 * Environment.ts computes it: local hour from longitude, latitude from z. Declination is taken as 0
 * (the ephemeris adds a small seasonal one that depends on the capture's epoch).
 */
export function sunAt(w: World, x: number, z: number, timeOfDay: number): { x: number; y: number; z: number; localHour: number; elevationDeg: number; azimuthDeg: number } {
  activate(w)
  const scale = Number(params.get('sun.spatialScale')?.value ?? 1)
  const tilt = Number(params.get('sun.tilt')?.value ?? 30)
  const az = Number(params.get('sun.azimuth')?.value ?? 0)
  const obs = { longitude: 0, latitude: 0 }
  solarCoordinates(x, z, w.size, scale, tilt, obs)
  const hour = wrapHour(timeOfDay + obs.longitude * 12 / Math.PI)
  const s = sunDirection(hour, obs.latitude * 180 / Math.PI, az, [0, 0, 0], 0)
  return { x: s[0], y: s[1], z: s[2], localHour: hour, elevationDeg: Math.asin(Math.max(-1, Math.min(1, s[1]))) * 180 / Math.PI, azimuthDeg: (Math.atan2(s[0], -s[2]) * 180 / Math.PI + 360) % 360 }
}

/** The `sun.timeOfDay` that gives local hour `hour` at x (README "Sun and sky"). */
export function timeOfDayFor(w: World, x: number, hour: number): number {
  const scale = Number(params.get('sun.spatialScale')?.value ?? 1)
  return wrapHour(hour - 24 * x / w.size * Math.round(scale))
}
