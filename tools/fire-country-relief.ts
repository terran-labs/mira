/** Study only. One seed and its three compositions per invocation.
 * node --import tsx tools/fire-country-relief.ts 255104 */
import { generateTerrain, terrainChecksum, type TerrainData } from '../src/world/terrain/generate'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { fireSoilGrid, FIRE_DRAWN_SOIL } from '../src/world/terrain/fireSoil'
import { lavaSurfaceAt } from '../src/world/terrain/lava'
import { HeightSampler } from '../src/world/terrain/sampler'
import { materializationPointOf } from '../src/world/terrain/spawn'
import { launches } from './fire-country-launches'
import { writeFileSync } from 'node:fs'

const round = (x: number) => Math.round(x * 100) / 100
type XZ = { x: number; z: number }
const seed = Number(process.argv[2])
applyPlanet('volcanic', seed)
snapSeaLevel()
const options = currentTerrainSettings()
const base = generateTerrain(seed, options)
const { size, cell, resolution: n } = base,
  m = n - 1
const wrap = (d: number) => d - size * Math.round(d / size)
const gap = (a: XZ, b: XZ) => Math.hypot(wrap(a.x - b.x), wrap(a.z - b.z))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const position = (k: number) => ({ x: (k % n) * cell - size / 2, z: Math.floor(k / n) * cell - size / 2 })
const vertex = (i: number, j: number) => ((j + m) % m) * n + ((i + m) % m)
const coord = (p: XZ) => [round(p.x), round(p.z)]
const originalArrival = materializationPointOf(new HeightSampler(base))
const oldLaunches = launches(base)

// Largest axis-aligned square of dry ground at less than 5% grade,
// using the maximum of the two triangle gradients. Repeat both axes.
function square(flat: Uint8Array) {
  const row = new Uint16Array(2 * m + 1)
  let best = 0,
    where = 0
  for (let j = 0; j < 2 * m; j++) {
    let previous = 0
    for (let i = 0; i < 2 * m; i++) {
      const k = (j % m) * n + (i % m)
      const z = flat[k] ? Math.min(previous, row[i], row[i + 1]) + 1 : 0
      previous = row[i + 1]
      row[i + 1] = z
      if (z > best) {
        best = z
        where = k
      }
    }
  }
  const p = position(where)
  return { width: best * cell, centre: [wrap(p.x + (1 - best) * cell * 0.5), wrap(p.z + (1 - best) * cell * 0.5)] }
}

function areas(mask: Uint8Array) {
  const out: number[] = [],
    stack = new Int32Array(mask.length)
  for (let k = 0; k < mask.length; k++) {
    if (!mask[k]) continue
    let size = 1
    stack[0] = k
    mask[k] = 0
    for (let t = 0; t < size; t++) {
      const p = stack[t],
        i = p % n,
        j = Math.floor(p / n)
      for (const v of [vertex(i - 1, j), vertex(i + 1, j), vertex(i, j - 1), vertex(i, j + 1)]) {
        if (!mask[v]) continue
        mask[v] = 0
        stack[size++] = v
      }
    }
    out.push(round((size * cell * cell) / 10000))
  }
  return out.sort((a, b) => b - a)
}

function inspect(d: TerrainData) {
  const { heights: h, fireCountry: country, fireSoil: deposit } = d
  if (!country || !deposit || !d.settings.landlocked) throw Error('Missing oceanless study')
  const sampler = new HeightSampler(d),
    s = fireSoilGrid(d),
    start = materializationPointOf(sampler)
  const eye = start.y + 1.8,
    land = new Uint8Array(h.length),
    flat = land.slice(),
    soil = land.slice(),
    rough = land.slice()
  const heights: number[] = []
  let dry = 0,
    oldDry = 0,
    loam = 0,
    nearest = Infinity,
    visible = Infinity,
    ahead = Infinity,
    roads = 0,
    seam = 0,
    oldCave = 0,
    oldLip = 0
  const wetAt = (d: TerrainData, x: number, z: number, y: number) =>
    lavaSurfaceAt(d.lava, x, z, -Infinity, undefined, y) > y
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const k = j * n + i,
        x = i * cell - size / 2,
        z = j * cell - size / 2,
        y = h[k],
        was = base.heights[k]
      if (!Number.isFinite(y) || !(deposit[k] >= 0 && deposit[k] <= 255)) throw Error('Invalid grid')
      if (!i && (y !== h[k + m] || deposit[k] !== deposit[k + m])) seam++
      if (!j && (y !== h[k + m * n] || deposit[k] !== deposit[k + m * n])) seam++
      if (y !== was) {
        if (d.roadDist[k] < 11) roads++
        for (const c of base.caverns ?? [])
          if (gap({ x, z }, { x: c.centreX, z: c.centreZ }) <= c.clearRadius + 38) oldCave++
        for (const p of base.fireShelves ?? [])
          if (gap({ x, z }, { x: p.x - 14 * p.dirX, z: p.z - 14 * p.dirZ }) <= Math.hypot(26, p.width / 2 + 11) + cell)
            oldLip++
      }
      if (was <= 0) heights.push(y)
      else if (!wetAt(base, x, z, was)) oldDry++
      if (wetAt(d, x, z, y)) continue
      dry++
      land[k] = 1
      const g =
        Math.max(Math.hypot(y - h[k + 1], y - h[k + n]), Math.hypot(h[k + n + 1] - h[k + 1], h[k + n + 1] - h[k + n])) /
        cell
      if (g < 0.05) flat[k] = 1
      if (was <= 0 && g < 0.05) rough[k] = 1
      if (s.corner(i, j) < FIRE_DRAWN_SOIL) continue
      loam++
      soil[k] = 1
      const dx = wrap(x - start.x),
        dz = wrap(z - start.z),
        r = Math.hypot(dx, dz)
      nearest = Math.min(nearest, r)
      if (r > 250 || r >= ahead) continue
      let clear = true
      for (let t = 4; t < r - 2; t += 2)
        if (sampler.heightAt(start.x + (dx * t) / r, start.z + (dz * t) / r) > eye + ((y - eye) * t) / r + 0.15) {
          clear = false
          break
        }
      if (clear) {
        visible = Math.min(visible, r)
        if ((-Math.sin(start.heading) * dx - Math.cos(start.heading) * dz) / r > 0.72) ahead = r
      }
    }
  const sections = areas(soil),
    flats = square(flat),
    oldSeaFlat = square(rough)
  heights.sort((a, b) => a - b)
  const [p10, p90] = [0.1, 0.9].map((f) => heights[Math.floor(f * heights.length)])
  const launch = launches(d)
  const water = d.lava.pools.filter((p) => p.liquid === 'water'),
    hot = d.lava.pools.filter((p) => p.liquid === 'lava')
  const lines = d.lava.rivers.filter((r) => r.liquid === 'water')
  const hotLines = d.lava.rivers.filter((r) => r.liquid === 'lava')
  const heatGap = (p: XZ, r: number) =>
    Math.min(
      ...hot.map((q) => gap(q, p) - r - q.radius),
      ...hotLines.flatMap((q) => q.points.map((t) => gap(t, p) - r - q.width * 0.5)),
    )
  const buffer = Math.min(
    ...water.map((p) => heatGap(p, p.radius)),
    ...lines.flatMap((r) => r.points.map((t) => heatGap(t, r.width * 0.5))),
  )
  const endpoints = d.lava.rivers
    .filter((r) => !r.tributary)
    .every((r) => {
      const p = r.points.at(-1)!
      return d.lava.pools.includes(r.pool) && gap(p, r.pool) < r.pool.radius && Math.abs(r.pool.surface - p.y) < 0.001
    })
  const sinks = country.sinks.map((p) => {
    const rise = p.rim - p.floor,
      run = gap(p.exit[0], p.exit.at(-1)!)
    const at = (u: number, v: number) =>
      sampler.heightAt(p.mouth.x + u * p.mouth.dx - v * p.mouth.dz, p.mouth.z + u * p.mouth.dz + v * p.mouth.dx)
    let steep = 0,
      bench = 0,
      behind = 0,
      wall = Infinity
    for (let index = 1; index < p.exit.length; index++) {
      const q = p.exit[index - 1],
        r = p.exit[index],
        length = gap(q, r)
      const point = (i: number) => sampler.heightAt(q.x + (wrap(r.x - q.x) * i) / 10, q.z + (wrap(r.z - q.z) * i) / 10)
      for (let i = 1; i <= 10; i++) steep = Math.max(steep, (10 * Math.abs(point(i) - point(i - 1))) / length)
    }
    for (let v = -20; v <= 20; v += 2) {
      for (let u = -30; u <= 0; u++) bench = Math.max(bench, Math.abs(at(u, v) - p.floor))
      for (let u = 24; u <= 84; u += 2) behind = Math.max(behind, at(24, v) - at(u, v))
      wall = Math.min(wall, at(21, v) - at(2, v))
    }
    return {
      centre: coord(p),
      distance: round(gap(p, start)),
      rise,
      grade: round((100 * rise) / run),
      steep: round(100 * steep),
      bench: round(bench),
      behind: round(behind),
      wall: round(wall),
    }
  })
  let link: { from: number[]; to: number[]; distance: number; grade: number; closed: boolean } | undefined
  // The generator splits a loop into open arcs at junctions.
  for (const road of d.roads)
    if (road.closed || road.kind === 'plain')
      for (const p of road.points)
        for (const s of country.sinks) {
          const q = s.exit.at(-1)!,
            len = gap(p, q)
          if (len >= (link?.distance ?? Infinity) || len < 1 || Math.abs(q.y - p.y) / len > 0.18) continue
          link = {
            from: coord(p),
            to: coord(q),
            distance: round(len),
            grade: round((100 * Math.abs(q.y - p.y)) / len),
            closed: road.closed,
          }
        }
  return {
    seed,
    checksum: terrainChecksum(d),
    ms: round(d.timings.fireSinksStudy),
    loam: round((100 * loam) / dry),
    sections,
    nearest: round(nearest),
    visible: round(visible),
    ahead: round(ahead),
    p10: round(p10),
    p90: round(p90),
    spread: round(p90 - p10),
    flats,
    oldSeaFlat,
    oldLaunches,
    launch,
    beforeRate: round((1e6 * oldLaunches) / (oldDry * cell * cell)),
    rate: round((1e6 * launch) / (dry * cell * cell)),
    roads,
    oldCave,
    oldLip,
    seam,
    arrival: same(originalArrival, start),
    oldBlades: base.bladeClusters?.length,
    blades: d.bladeClusters?.length,
    originalBlades: same(base.bladeClusters, d.bladeClusters?.slice(0, base.bladeClusters?.length)),
    geometry: ['layout', 'roads', 'caverns', 'caves', 'spaceBases', 'fireShelves'].filter(
      (key) => !same(d[key as keyof TerrainData], base[key as keyof TerrainData]),
    ),
    water: water.length,
    hot: hot.length,
    streams: lines.length,
    nearLake: round(Math.min(...water.map((p) => gap(p, start)))),
    buffer: round(buffer),
    endpoints,
    sinks,
    link,
  }
}

for (const mix of ['forest', 'garden', 'swell']) {
  const d = generateTerrain(seed, { ...options, study1999: mix, landlocked: 1 } as typeof options)
  const out = inspect(d)
  if (process.env.OUT)
    writeFileSync(process.env.OUT + '/' + seed + '-' + mix + '-land.json', JSON.stringify(out, null, 2))
  const { sinks, ...rest } = out
  console.log(mix, JSON.stringify(rest))
  if (mix === 'forest') console.log(JSON.stringify(sinks))
}
