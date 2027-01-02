import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { cachedCavity } from './cavity'
import { nearWeldedRock } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import type { LavaPool } from './lava'
import { smoothstep } from './noise'
import { kalraithObsidianZone, volcanicSoilShare } from './regionalGeology'
import { PAD_SURFACE_RADIUS, ROAD_WIDTH } from './roadConstants'
import { isLandlocked } from './settings'

// The landform pass supplies the unweathered deposit on the height lattice,
// including its duplicate borders. Older generators supply only the bedrock.
type Land = TerrainData & { fireSoil?: Float32Array | Uint8Array }
// The generator numbers the cut faces with the full height row stride.
const cutFaces = (data: Land) => (data as { fireCountry?: { faces?: readonly number[] } }).fireCountry?.faces
export const hasFireDeposit = (data: Land) => !!data.fireSoil

// Legacy chunks have no atlas. Negative volcanic attributes carry both
// values. Cave walls and launch meshes still supply ordinary rock in [0,1].
export function packFireRock(rock: number, soil: number) {
  return -1 - Math.round(rock * 4096) - .5 * soil
}

export function meanFireRock(a: number, b: number) {
  if (a >= 0) return (a + b) * .5
  const ra = Math.floor(-a), rb = Math.floor(-b)
  return -Math.round((ra + rb) * .5) + ((a + ra) + (b + rb)) * .5
}

const grids = new WeakMap<Land, ReturnType<typeof makeGrid>>()

export const FIRE_DRAWN_SOIL = .55
export const ROOT_UP = .9396926207859084 // cos(20°)

/** The same triangle feeds the road atlas, legacy terrain chunks, wheels and roots.
 * A zero cache byte means unseen. Work only on visited vertices until the atlas
 * visits the rest in strips. An edit replaces the height array. */
export function fireSoilGrid(data: Land) {
  let grid = grids.get(data)
  if (!grid || grid.heights !== data.heights || grid.deposit !== data.fireSoil || grid.faces !== cutFaces(data)) {
    grid = makeGrid(data)
    grids.set(data, grid)
  }
  return grid
}

function makeGrid(data: Land) {
  const { size, cell, resolution: row, heights, volcanic, roadDist, fireSoil: deposit } = data
  const n = row - 1, half = size / 2
  const scale = deposit instanceof Uint8Array ? 1 / 255 : 1
  const faces = cutFaces(data)
  const cuts = faces?.length ? new Set(faces) : null
  const cache = new Uint8Array(n * n)
  const cavity = deposit ? null : cachedCavity(data).cavity
  const hasSea = !data.settings.dry && !isLandlocked(data.settings)

  // Reserve the hot strip before planting. Only walk lattice points in
  // each segment's bounds, including short reaches across the world seam.
  function clear(a: { x: number; z: number }, radius: number, b = a, water?: number) {
    const x = (a.x + half) / cell, z = (a.z + half) / cell
    const dx = wrapDelta(a.x, b.x, size) / cell, dz = wrapDelta(a.z, b.z, size) / cell
    const r = radius / cell + (water === undefined ? .75 : 0), d2 = dx * dx + dz * dz
    const x1 = x + Math.max(0, dx) + r, z1 = z + Math.max(0, dz) + r
    for (let j = Math.ceil(z + Math.min(0, dz) - r); j <= z1; j++) {
      for (let i = Math.ceil(x + Math.min(0, dx) - r); i <= x1; i++) {
        const t = d2 ? Math.max(0, Math.min(1, ((i - x) * dx + (j - z) * dz) / d2)) : 0
        const u = i - x - dx * t, v = j - z - dz * t
        const distance2 = u * u + v * v
        if (water === undefined ? distance2 > r * r : distance2 >= r * r) continue
        const ix = (i % n + n) % n, iz = (j % n + n) % n, k = iz * n + ix
        if (water === undefined || heights[k + iz] <= water) {
          cache[k] = 1
        } else if (heights[k + iz] < water + .4 && cache[k] !== 1) {
          // Fade only the first 40 cm above water. In overlapping pools
          // the higher surface wins, and a hot bank always stays bare.
          const damp = smoothstep(0, .4, heights[k + iz] - water)
          cache[k] = Math.min(cache[k] || 255, 1 + Math.round(254 * soil(ix, iz, k + iz, k) * damp))
        }
      }
    }
  }
  // A freshwater disc bounds the water mesh. Islands and headlands
  // within it can be well above its surface. Untagged Fire pools are lava.
  function basin(pool: LavaPool & { liquid?: 'water' | 'lava' }) {
    clear(pool, pool.radius, pool, pool.liquid === 'water' ? pool.surface : undefined)
  }
  for (const pad of data.layout?.spawns ?? []) clear(pad, PAD_SURFACE_RADIUS)
  for (const river of data.lava?.rivers ?? []) {
    if (river.source) basin(river.source)
    const p = river.points
    for (let i = 1; i < p.length; i++) clear(p[i - 1], river.width * .5, p[i])
  }
  for (const pool of data.lava?.pools ?? []) basin(pool)
  if (data.lava?.lake) basin(data.lava.lake)

  function reserved(i: number) {
    return (hasSea && heights[i] < 1) || roadDist?.[i] <= ROAD_WIDTH * .5 + .5 * cell
  }

  function soil(ix: number, iz: number, i: number, k: number) {
    const y = heights[i]
    if (reserved(i)) return 0
    if (deposit ? !(deposit[i] > 0) : y > 46 || volcanic[i] > .36 || cavity![k] < -.05) return 0
    const dx = heights[ix ? i - 1 : i + n - 1] - heights[i + 1]
    const dz = heights[iz ? i - row : i + row * (n - 1)] - heights[i + row]
    const up = 2 * cell / Math.sqrt(dx * dx + dz * dz + 4 * cell * cell)
    const x = ix * cell - half, z = iz * cell - half
    // Cut banks show earth up to 43°, then expose the glass by 57°.
    // The planting limit is independent of the colour of these beds.
    let cover: number
    if (deposit) {
      const exposed = cuts?.has(i) ? 1 : smoothstep(.544639, .731354, up)
      cover = exposed * Math.min(1, deposit[i] * scale)
    } else {
      if (up <= .91) return 0
      const weathered = volcanicSoilShare(y, up, volcanic[i], kalraithObsidianZone(x, z, size))
      cover = smoothstep(.77, .97, weathered) * smoothstep(-.05, .063, cavity![k])
    }
    return cover > 0 && !nearWeldedRock(data, x, z) ? cover : 0
  }

  // Follow the six edges of the same triangles that supply at(). A small
  // glass pocket enclosed by soil is a gap in the deposit. Stop at any
  // protected point or connected glass extending 12 m in either direction.
  // Cache visited corners on early exits too, so large fields cost one walk.
  const island: number[] = []
  const boundary = 1 + Math.ceil(254 * FIRE_DRAWN_SOIL)
  const steps = [[-1, 0], [1, 0], [0, -1], [0, 1], [1, -1], [-1, 1]]
  function closePocket(k: number, ix: number, iz: number) {
    // On a scan of exposed glass the preceding corner already belongs
    // to a rejected component. Avoid a new search for each of its cells.
    const previous = cache[ix ? k - 1 : k + n - 1]
    if (previous && previous < boundary) return
    let left = 0, right = 0, top = 0, bottom = 0
    let enclosed = false
    island.length = 0
    island.push(k)
    for (let j = 0; j < island.length; j++) {
      const key = island[j], z = Math.floor(key / n), x = key - z * n, i = key + z
      if (reserved(i) || cuts?.has(i)) return
      for (const [dx, dz] of steps) {
        const u = (x + n + dx) % n, v = (z + n + dz) % n, next = v * n + u
        const known = cache[next]
        if (!known) cache[next] = 1 + Math.round(254 * soil(u, v, next + v, next))
        if (cache[next] >= boundary) {
          enclosed = true
          continue
        }
        if (known) {
          // Previously rejected glass or a cleared bank, pad or pool.
          if (!island.includes(next)) return
          continue
        }
        const a = wrapDelta(ix, u, n), b = wrapDelta(iz, v, n)
        left = Math.min(left, a)
        right = Math.max(right, a)
        top = Math.min(top, b)
        bottom = Math.max(bottom, b)
        if (Math.max(right - left, bottom - top) * cell >= 12) return
        island.push(next)
      }
    }
    if (!enclosed) return
    for (const key of island) {
      const z = Math.floor(key / n), x = key - z * n
      if (nearWeldedRock(data, x * cell - half, z * cell - half)) return
    }
    for (const key of island) cache[key] = 255
  }

  function corner(ix: number, iz: number) {
    if (ix === n) ix = 0
    if (iz === n) iz = 0
    const k = iz * n + ix
    if (!cache[k]) {
      cache[k] = 1 + Math.round(254 * soil(ix, iz, k + iz, k))
      if (deposit && cache[k] < boundary) closePocket(k, ix, iz)
    }
    return (cache[k] - 1) / 254
  }

  function at(x: number, z: number) {
    if (!Number.isFinite(x + z)) return 0
    const u = (wrapCoord(x, size) + half) / cell, v = (wrapCoord(z, size) + half) / cell
    const ix = Math.min(n - 1, Math.floor(u)), iz = Math.min(n - 1, Math.floor(v))
    const a = u - ix, b = v - iz
    const right = corner(ix + 1, iz), down = corner(ix, iz + 1)
    return a + b <= 1
      ? corner(ix, iz) * (1 - a - b) + right * a + down * b
      : corner(ix + 1, iz + 1) * (a + b - 1) + right * (1 - b) + down * (1 - a)
  }

  return { corner, at, heights, deposit, faces }
}
