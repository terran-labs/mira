/** Private field survey for #1999. One seed per invocation. */
import { writeFileSync } from 'node:fs'
import { serialize } from 'node:v8'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../src/world/terrain/caves/realHoles'
import { fireBaseGround, fireSites } from '../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../src/world/terrain/fireFlora/plantFootprints'
import { FIRE_DRAWN_SOIL, fireSoilAt } from '../src/world/terrain/surface'
import { touchesLaunch } from '../src/world/terrain/launchCorridor'
import { registerHooks } from 'node:module'

// As in tools/dev/world-arch/farview-skip.ts, the scenery imports
// the lobby pitch study. Supply Vite's production flag in Node.
registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export {}', shortCircuit: true }
    const module = next(url, context)
    return module.source && url.includes('/src/')
      ? { ...module, source: String(module.source).replaceAll('import.meta.env.DEV', 'false') }
      : module
  },
})
const { plantGrottos } = await import('./lib/plantGround')

type XZ = { x: number; z: number }
const round = (v: number) => Math.round(v * 100) / 100
const seed = Number(process.argv[2])
applyPlanet('volcanic', seed)
snapSeaLevel()
const report = []
for (const mix of process.env.MIX ? [process.env.MIX] : ['forest', 'garden', 'swell']) {
  const d = generateTerrain(seed, { ...currentTerrainSettings(), study1999: mix } as ReturnType<
    typeof currentTerrainSettings
  >)
  sealSeam(d)
  applyRealHoleOpenings(d)
  const { size, cell, lava, fireCountry } = d
  if (!fireCountry) throw Error('Missing study')
  const s = new HeightSampler(d),
    { liquid, banks } = fireBaseGround(s)
  const grottos = plantGrottos(s, liquid)
  global.gc?.()
  const time = performance.now()
  const wrap = (x: number) => x - size * Math.round(x / size)
  const gap = (a: XZ, b: XZ) => Math.hypot(wrap(a.x - b.x), wrap(a.z - b.z))
  const mouths = fireCountry.deeps[0]
  const { x, z, dx, dz } = mouths.a
  const roof = { x: wrap(x + 318 * dx + 58 * dz), z: wrap(z + 318 * dz - 58 * dx) }
  const sites = fireSites(s, liquid, banks, undefined, { grottos })
  const plantMs = round(performance.now() - time)

  const packedKiB = Math.round(serialize(sites).length / 1024)
  const trees = sites.filter((p) => p.kind === 'araucaria' || p.kind === 'fern')
  const wrong = trees.filter(
    (t) => Math.min(fireSoilAt(s, t.x, t.z, false), fireSoilAt(s, t.x, t.z, true)) < FIRE_DRAWN_SOIL,
  )
  const blocked = sites
    .map(fireFootprint)
    .filter((t) => fireCountry.corridors.some((c) => touchesLaunch(c, t.x, t.z, t.reach, d.size)))
  const canopy = trees.filter((t) => gap(t, roof) <= 17).sort((a, b) => gap(a, roof) - gap(b, roof))
  let soil = 1
  for (let i = -17; i <= 17; i++)
    for (let j = -17; j <= 17; j++)
      if (i * i + j * j <= 289) soil = Math.min(soil, fireSoilAt(s, roof.x + i, roof.z + j, false))
  const root = {
    ...roof,
    y: s.heightAt(roof.x, roof.z),
    soil,
    trees: canopy.length,
    nearest: round(Math.min(...trees.map((p) => gap(p, roof)))),
    stems: canopy,
  }
  const bowls = fireCountry.basins.map((b) => {
    const { shelfX: ux, shelfZ: uz, radius: r } = b
    const pos = (a: number, v: number) => ({ x: b.x + a * ux - v * uz, z: b.z + a * uz + v * ux })
    const depth = (p: XZ) => b.surface - s.heightAt(p.x, p.z)
    const normal = { x: 0, y: 0, z: 0 }
    let maxDepth = 0,
      wet = 0,
      band = 0
    let near = Infinity,
      far = -Infinity,
      left = Infinity,
      right = -Infinity
    const limit = Math.floor(r / cell) * cell
    for (let a = -limit; a <= limit; a += cell)
      for (let v = -limit; v <= limit; v += cell)
        if (a * a + v * v <= r * r) {
          const t = depth(pos(a, v))
          maxDepth = Math.max(maxDepth, t)
          if (t > 0) {
            near = Math.min(near, a)
            far = Math.max(far, a)
            left = Math.min(left, v)
            right = Math.max(right, v)
            wet += cell * cell
          }
          if (t >= 3 && t <= 8) band += cell * cell
        }
    // Measure one metre lanes across the gentle bank. A lane qualifies
    // only if every sampled face is shallow to and including 12 m depth.
    function transect(v: number) {
      let shore = Math.sqrt(r * r - v * v)
      while (shore > 0 && depth(pos(shore, v)) < 0) shore -= 0.25
      let steep = 0,
        run = 0,
        reached = false
      for (let a = shore; a >= -r * 0.36; a -= 0.5) {
        const p = pos(a, v),
          q = depth(p)
        const { y } = s.normalAt(p.x, p.z, normal)
        steep = Math.max(steep, (Math.acos(Math.min(1, y)) * 180) / Math.PI)
        run = shore - a
        if (q >= 12) {
          reached = true
          break
        }
      }
      return { steep, run, reached }
    }
    const middle = transect(0)
    let lanes = 0,
      maximum = middle.steep
    if (middle.reached && middle.steep < 25)
      for (let v = 1; v < r; v++) {
        const a = transect(v),
          b = transect(-v)
        if (!a.reached || !b.reached || Math.max(a.steep, b.steep) >= 25) break
        maximum = Math.max(maximum, a.steep, b.steep)
        lanes = v
      }
    let clearance = Infinity
    function hot(p: XZ & { radius: number }) {
      clearance = Math.min(clearance, gap(b, p) - r - p.radius)
    }
    if (lava.lake) hot(lava.lake)
    for (const p of lava.pools) if (p.liquid !== 'water') hot(p)
    for (const c of d.caverns ?? []) {
      if (c.magmaPool) hot(c.magmaPool)
      for (const p of c.pools ?? []) if (p.liquid === 'lava') hot(p)
    }
    for (const line of lava.rivers)
      if (line.liquid !== 'water') {
        if (line.source) hot(line.source)
        for (let i = 1; i < line.points.length; i++) {
          const a = line.points[i - 1],
            p = line.points[i],
            u = wrap(p.x - a.x),
            v = wrap(p.z - a.z)
          const t = Math.max(0, Math.min(1, (wrap(b.x - a.x) * u + wrap(b.z - a.z) * v) / (u * u + v * v || 1)))
          hot({ x: a.x + t * u, z: a.z + t * v, radius: line.width / 2 })
        }
      }
    return {
      x: b.x,
      z: b.z,
      radius: r,
      wetRadius: round(Math.sqrt(wet / Math.PI)),
      length: far - near + cell,
      breadth: right - left + cell,
      depth: round(maxDepth),
      entry: pos(b.entry, 0),
      maxSlope: round(middle.steep),
      width: lanes * 2,
      shelfMax: round(maximum),
      run: middle.reached ? middle.run : null,
      area3to8: band,
      lava: round(clearance),
    }
  })
  report.push({
    seed,
    mix,
    bowls,
    root,
    sites: sites.length,
    trees: trees.length,
    plantMs,
    packedKiB,
    wrong: wrong.length,
    blocked: blocked.length,
    corridors: fireCountry.corridors.length,
  })
  console.log(
    seed,
    mix,
    'root',
    soil,
    root.trees,
    root.nearest,
    'violations',
    wrong.length,
    blocked.length,
    'same bowls',
    JSON.stringify(bowls) === JSON.stringify(report[0].bowls),
  )
  if (mix === 'forest') console.log(JSON.stringify(bowls))
}
if (process.env.OUT)
  writeFileSync(
    process.env.OUT + '/' + seed + (process.env.MIX ? '-' + process.env.MIX : '') + '-habitats.json',
    JSON.stringify(report, null, 2),
  )
