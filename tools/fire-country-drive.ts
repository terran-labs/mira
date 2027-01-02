/** Terrain comparison for #1999. One world per invocation. Use the
 * standard Buggy and Rapier heightfield, without scenery or steering.
 * Plan every line from the ground mask alone before measuring a run. */
import { Vector3 } from 'three/webgpu'
import { writeFileSync } from 'node:fs'
import { worldGravity } from '../shared/params'
import { FIXED_DT, initPhysics } from '../src/core/physics'
import { MiraBuggy } from '../src/vehicles/MiraBuggy'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel, seaLevel } from '../src/world/seaLevel'
import { heightfieldDesc } from '../src/world/terrain/collider'
import { fireSoilGrid, FIRE_DRAWN_SOIL } from '../src/world/terrain/fireSoil'
import { generateTerrain } from '../src/world/terrain/generate'
import { lavaSurfaceAt } from '../src/world/terrain/lava'
import { rng } from '../src/world/terrain/noise'
import { HeightSampler, sealSeam } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { classifySurface } from '../src/world/terrain/surface'
import { harness } from '../tests/vehicles2/harness'

const seed = Number(process.env.SEED ?? process.argv[2])
if (!seed) throw Error('Supply the terrain seed')
const sand = seed === 558900
applyPlanet(sand ? 'desert' : 'volcanic', seed, { resetWorld: true })
snapSeaLevel()
const settings = currentTerrainSettings()
const d = generateTerrain(seed, sand ? settings : ({ ...settings, study1999: 'forest' } as typeof settings))
sealSeam(d)
const s = new HeightSampler(d)
const { size, resolution: n, heights: h, cell } = d,
  m = n - 1
const soil = sand ? undefined : fireSoilGrid(d)
const sea = sand ? seaLevel() : -Infinity
const mask = new Int32Array(n * n)
const index = (i: number, j: number) => ((i + m) % m) + ((j + m) % m) * n
const round = (x: number) => +x.toFixed(2)
const slopes: number[] = [],
  faces: number[] = []
for (let j = 0; j < m; j++)
  for (let i = 0; i < m; i++) {
    const k = i + j * n,
      x = i * cell - size / 2,
      z = j * cell - size / 2
    if (d.roadDist[k] < 8 || (soil && soil.corner(i, j) < FIRE_DRAWN_SOIL)) continue
    if (h[k] <= lavaSurfaceAt(d.lava, x, z, sea, undefined, h[k])) continue
    const grade =
      Math.hypot(h[index(i + 1, j)] - h[index(i - 1, j)], h[index(i, j + 1)] - h[index(i, j - 1)]) / (2 * cell)
    if (
      sand &&
      classifySurface({
        look: d.settings.look,
        slope: 1 - 1 / Math.hypot(grade, 1),
        height: h[k],
        sea,
        lavaSea: false,
        snowHeight: Infinity,
        volcanic: d.volcanic[k],
        roadDist: d.roadDist[k],
        madeRoad: false,
      }) !== 'sand'
    )
      continue
    slopes.push((Math.atan(grade) * 180) / Math.PI)
    for (const [k0, k1, k2] of [
      [k, k + 1, k + n],
      [k + n + 1, k + 1, k + n],
    ])
      faces.push((Math.atan(Math.hypot(h[k1] - h[k0], h[k2] - h[k0]) / cell) * 180) / Math.PI)
    mask[k] = -1
  }
function stats(a: number[]) {
  a.sort((a, b) => a - b)
  return {
    samples: a.length,
    median: round(a[Math.floor(a.length / 2)]),
    over25: round((100 * a.filter((x) => x > 25).length) / a.length),
  }
}
const slope = stats(slopes),
  triangles = stats(faces)
console.log({ seed, slope, triangles })
// Find the connected districts across both seams. Give even a small
// one its own line before allocating the remaining starts by area.
const sections: number[][] = []
let sectionId = 0
for (let k = 0; k < mask.length; k++)
  if (mask[k] === -1) {
    const q = [k],
      id = ++sectionId
    mask[k] = id
    for (let j = 0; j < q.length; j++) {
      const p = q[j],
        x = p % n,
        z = Math.floor(p / n)
      for (const v of [index(x - 1, z), index(x + 1, z), index(x, z - 1), index(x, z + 1)]) {
        if (mask[v] !== -1) continue
        mask[v] = id
        q.push(v)
      }
    }
    if (q.length * cell * cell >= 3000) sections.push(q)
  }
sections.sort((a, b) => a.length - b.length)
const rnd = rng(seed),
  all = sections.flat()
const normal = new Vector3()
const starts: { x: number; z: number; dx: number; dz: number; length: number }[] = []
for (const [i, want] of [60, 80, 100, 120, 160, 200, 220, 240, 260, 280].entries()) {
  const points = !sand && i < sections.length ? sections[i] : all
  let best = 0,
    chosen
  for (let b = 0; b < 4000; b++) {
    const k = points[Math.floor(points.length * rnd())],
      a = k % n,
      t = Math.floor(k / n)
    const x = a * cell - size / 2,
      z = t * cell - size / 2
    if (starts.some((p) => Math.hypot(p.x - x, p.z - z) < 45)) continue
    if (s.normalAt(x, z, normal).y < (b < 2500 ? 0.965 : 0.79)) continue
    const heading = rnd() * Math.PI * 2,
      dx = Math.sin(heading),
      dz = Math.cos(heading)
    let length = 0
    for (let r = cell; r <= want; r += cell) {
      if (mask[index(Math.round(a + (r * dx) / cell), Math.round(t + (r * dz) / cell))] !== mask[k]) break
      length = r
    }
    if (length <= best) continue
    best = length
    chosen = { x, z, dx, dz, length }
    if (length === want) break
  }
  if (!chosen) throw Error('No line through district ' + i)
  starts.push(chosen)
}

await initPhysics()
const tests = []
for (const start of starts) {
  const { x, z, dx, dz, length } = start
  const bed = harness(worldGravity.value, false)
  const { world, game, terrain } = bed
  Object.assign(terrain, { size, heightAt: s.heightAt.bind(s), normalAt: s.normalAt.bind(s) })
  world.createCollider(heightfieldDesc(d, 96))
  world.step()
  const car = new MiraBuggy(game, terrain, new Vector3(x, s.heightAt(x, z) + 1.1, z), Math.atan2(-dx, -dz))
  car.isLocal = false
  car.input.brakes = true
  bed.step(car, Math.round(0.8 / FIXED_DT))
  car.input.brakes = false
  car.input.y = 1
  const p0 = car.body.translation()
  let elapsed = 0,
    air = 0,
    clear = 0,
    run = 0,
    speed = 0
  while (elapsed < 15 && run < length) {
    bed.step(car)
    const p = car.body.translation(),
      v = car.body.linvel()
    elapsed += FIXED_DT
    if (!car.wheelsGrounded) {
      air += FIXED_DT
      // A skid on the chassis can unload all four wheels. Count only
      // ticks with no active terrain contact in the second figure.
      let touching = false
      for (let i = 0; i < car.body.numColliders() && !touching; i++) {
        const c = car.body.collider(i)
        world.contactPairsWith(c, (other) => {
          world.contactPair(c, other, (manifold) => {
            if (manifold.numSolverContacts()) touching = true
          })
        })
      }
      if (!touching) clear += FIXED_DT
    }
    speed += Math.hypot(v.x, v.z) * FIXED_DT
    run = (p.x - p0.x) * dx + (p.z - p0.z) * dz
  }
  tests.push({ ...start, elapsed, air, clear, run, speed, finished: run >= length })
  car.dispose()
  world.free()
}
const seconds = tests.reduce((a, p) => a + p.elapsed, 0)
const measured = {
  seed,
  slope,
  triangles,
  sections: sections.length,
  finished: tests.filter((p) => p.finished).length,
  lengths: starts.map((p) => p.length),
  speed: round(tests.reduce((a, p) => a + p.speed, 0) / seconds),
  forward: round(tests.reduce((a, p) => a + p.run, 0) / seconds),
  airSeconds: round(tests.reduce((a, p) => a + p.air, 0) / tests.length),
  flightSeconds: round(tests.reduce((a, p) => a + p.clear, 0) / tests.length),
  airPercent: round((100 * tests.reduce((a, p) => a + p.air, 0)) / seconds),
}
console.log(JSON.stringify(measured))
const out = process.env.NEXUS_OUT || process.env.OUT
if (out) writeFileSync(out + '/' + seed + '-drive.json', JSON.stringify({ measured, tests }, null, 2))
