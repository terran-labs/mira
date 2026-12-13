/**
 * A Mira world loaded headless, the way the game builds it (ProceduralTerrain.generate):
 * the planet recipe and seed go through the parameter registry (applyPlanet), the terrain is
 * generated from currentTerrainSettings(), the world water is configured and the seam sealed.
 * Everything here reads the game's own generators; nothing is copied or re-implemented.
 *
 * Coordinates are world metres, y up. Headings follow the game's convention: 0 faces -Z,
 * 90 degrees faces -X (README "Places").
 */
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sealSeam } from '../../src/world/terrain/sampler'
import { configureWorldWater } from '../../src/world/terrain/ProceduralTerrain'
import { applyChannelDefaults, params, worldSeed } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { waterRiverLines } from '../../src/world/water/falls'
import { worldSeaKind } from '../../src/world/terrain/settings'

export interface WorldSpec {
  kind: string
  seed: number
  /** Extra registry values, as a scene's world.params would set them (for example world.spaceBases 0). */
  params?: Record<string, number | boolean | string>
  /** Release channel whose defaults the world is built with (the capture's --channel; default production). */
  channel?: 'production' | 'beta'
}

export interface World {
  spec: WorldSpec
  data: TerrainData
  sampler: HeightSampler
  size: number
  half: number
  /** Ground height the physics collides with. */
  ground(x: number, z: number): number
  /** Unit normal at (x, z). */
  normal(x: number, z: number): { x: number; y: number; z: number }
  /** Slope in degrees. */
  slope(x: number, z: number): number
  /** Bring a coordinate into the tile. */
  wrap(v: number): number
  /** Shortest signed delta a to b across the torus. */
  delta(a: number, b: number): number
  /** Liquid surface at rest (no waves) at (x, z): the sea, a lake, a river or a pool, as liquidLevelAt reads it. */
  liquid(x: number, z: number): number
  /** Liquid depth over the ground at (x, z), 0 when dry. */
  depth(x: number, z: number): number
  /** True when the world's sea is lava, not water. */
  lavaSea: boolean
}

const cache = new Map<string, World>()
let activeKey = ''

const keyOf = (spec: WorldSpec) => `${spec.channel ?? 'production'}|${spec.kind}|${spec.seed}|${JSON.stringify(spec.params ?? {})}`

/** Put this world's recipe, seed and extra settings in the registry, as the game would have them. */
function applySpec(spec: WorldSpec): void {
  applyChannelDefaults(spec.channel ?? 'production')
  applyPlanet(spec.kind, spec.seed, { source: 'preset' })
  for (const [id, v] of Object.entries(spec.params ?? {})) if (params.get(id)) params.set(id, v as never, 'preset')
  snapSeaLevel()
  activeKey = keyOf(spec)
}

/**
 * Make `w` the world the registry describes. Several layout functions (sea level, sea kind,
 * grottos, flowers, sun) read the registry, which holds one world at a time: call this before
 * any of them when more than one world is loaded.
 */
export function activate(w: World): void {
  if (activeKey !== keyOf(w.spec)) {
    applySpec(w.spec)
    configureWorldWater(w.data.size, worldSeed.value)
  }
}

export function loadWorld(spec: WorldSpec): World {
  const key = keyOf(spec)
  const hit = cache.get(key)
  if (hit) { activate(hit); return hit }
  applySpec(spec)
  const data = generateTerrain(worldSeed.value, currentTerrainSettings())
  configureWorldWater(data.size, worldSeed.value)
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const size = data.size, half = size / 2
  const n = { x: 0, y: 1, z: 0 }
  const sea = seaLevel()
  const rivers = waterRiverLines(data, sampler, sea)
  const seated = Boolean(data.settings.riverSeating)
  const liquid = (x: number, z: number) => {
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    const base = lavaSurfaceAt(data.lava, wx, wz, sea, rivers, seated ? sampler.heightAt(wx, wz) : undefined)
    return data.caves?.length ? springCavePoolSurfaceAt(data.caves, wx, wz, base) : base
  }
  const world: World = {
    spec, data, sampler, size, half,
    ground: (x, z) => sampler.heightAt(x, z),
    normal: (x, z) => { const o = { x: 0, y: 1, z: 0 }; sampler.normalAt(x, z, o); return o },
    slope: (x, z) => { sampler.normalAt(x, z, n); return Math.acos(Math.min(1, n.y)) * 180 / Math.PI },
    wrap: (v) => (v >= -half && v < half ? v : wrapCoord(v, size)),
    delta: (a, b) => { let d = b - a; d -= Math.round(d / size) * size; return d },
    liquid,
    depth: (x, z) => Math.max(0, liquid(x, z) - sampler.heightAt(x, z)),
    lavaSea: (worldSeaKind.value as number) === 0,
  }
  cache.set(key, world)
  return world
}

/** Heading (radians, game convention: 0 faces -Z, +pi/2 faces -X) from a direction on the ground. */
export function headingOf(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz)
}

/** Unit ground direction of a heading. */
export function dirOf(heading: number): { x: number; z: number } {
  return { x: -Math.sin(heading), z: -Math.cos(heading) }
}
