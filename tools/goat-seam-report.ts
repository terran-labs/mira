/**
 * Alpine #1528. Survey the family a fresh ?meet=goat visitor is offered, on the existing round.
 * node tools/with-vite.mjs tools/goat-seam-report.ts [seeds...]
 * Same room clocks, aspect ratios and two light adjustments as the original survey.
 * Time only the shipped saltPlaces iterator. Include GC and JIT in the measurements.
 */
import * as THREE from 'three/webgpu'
import { wrapDelta } from '../shared/wrap'
import { saltPlaces, type SaltVisit } from '../src/world/creatures/worldFauna/goatSalt'
import type { Game } from '../src/core/Game'
import { createCast } from '../src/world/creatures/cast'
import { meetReply } from '../src/world/creatures/meet'
import { LINK_HOUR, planetHourFor } from '../src/world/linkStart'
import { applyPlanet } from '../src/world/planets'
import { seaLevel, snapSeaLevel } from '../src/world/seaLevel'
import { setDayClock } from '../src/world/sky/dayCycle'
import { sunDayEpoch, sunTimeOfDay } from '../src/world/sky/skyParams'
import { sunWhere } from '../src/world/sky/sunWhere'
import { faunaGround } from '../src/world/terrain/faunaGround'
import { generateTerrain } from '../src/world/terrain/generate'
import { openGround } from '../src/world/terrain/openGround'
import { DEFAULT_OUTCROP_RECIPES } from '../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { TerrainOutcroppings } from '../src/world/terrain/TerrainOutcroppings'

const sample = [373048, 894493, 4, 7, 42, 2024, 4242, 1, 99, 123, 555, 349433, 23, 29, 145, 365, 572, 1012, 7070, 31011, 71299, 940128]
type Point = { x: number; z: number }
const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z)
function inspect(seed: number) {
  let now = 1_800_000_000
  setDayClock(() => now)
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), size = data.size
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, worldInView: false, add() {}, remove() {} } as unknown as Game
  const walls = new TerrainOutcroppings(game.scene, {} as never, sampler, game.camera, DEFAULT_OUTCROP_RECIPES, true)
  const free = openGround(data, [walls]), water = faunaGround(sampler, seaLevel())
  const ctx = { game, data, sampler, ...water, ...free, liquidHeightAt: water.stillWater }
  const cast = createCast(ctx)!
  try {
    const normal = new THREE.Vector3()
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    const upAt = (x: number, z: number) => sampler.normalAt(x, z, normal).y
    const ground = { size, heightAt, upAt, clear: free.clear, liquidHeightAt: water.stillWater, lavaAt: () => false,
      sunAt: (x: number, z: number) => sunWhere(x, z, size) }
    const ask = (t: number, name = 'goat') => cast.whereabouts!(name, t)
    const bands = cast.goats!.bands(), preferred = ask(now)!
    const family = (p: Point) => bands.homes.findIndex(q => q.x === p.x && q.z === p.z)
    const first = family(preferred.lives!), cycle = bands.plan.groups[first].cycle
    const near = (home: Point, p: Point) => ({ x: home.x + wrapDelta(home.x, p.x, size), z: home.z + wrapDelta(home.z, p.z, size) })
    const distance = (a: Point, b: Point) => dist(a, near(a, b))
    // The link can offer a different adult or a different family. Only the latter changes the home.
    const arrivals: { g: number; position: Point }[] = []
    let missing = 0
    for (const shape of [16 / 9, 390 / 844]) for (let i = 0; i < 6; i++) {
      now = 1_800_000_041 + cycle * i / 6
      let start = meetReply('goat', ask, now, ground, shape)
      for (let j = 0; start && j < 2; j++) {
        sunTimeOfDay.value = planetHourFor(start.home, size, LINK_HOUR, now)
        sunDayEpoch.value = now
        start = meetReply('goat', ask, now, ground, shape)
      }
      if (!start?.position) { missing++; continue }
      // A start without a lens has no follow name. Identify its family by the animal in the reply.
      const at = start.animal
      const g = start.follow ? family(ask(now, start.follow)!.lives!)
        : bands.homes.reduce((best, q, i) => distance(q, at) < distance(bands.homes[best], at) ? i : best, 0)
      if (distance(bands.homes[g], at) > bands.homes[g].radius + 5) throw Error(`Unknown home on ${seed}`)
      arrivals.push({ g, position: start.position })
    }
    const sites = new Map<typeof bands.plan.groups[number], SaltVisit>()
    const times = bands.plan.groups.map(group => {
      const job = saltPlaces(ctx, [group], sites)
      let longest = 0, peakCpu = 0, pieces = 0
      const before = process.cpuUsage(), start = performance.now()
      for (;;) {
        const prev = process.cpuUsage(), t = performance.now()
        const done = job.next().done
        const elapsed = performance.now() - t, cpu = process.cpuUsage(prev)
        longest = Math.max(longest, elapsed)
        peakCpu = Math.max(peakCpu, (cpu.system + cpu.user) / 1000)
        pieces++
        if (done) break
      }
      const ms = performance.now() - start, cpu = process.cpuUsage(before)
      return { ms, cpu: (cpu.system + cpu.user) / 1000, peakCpu, longest, pieces }
    })
    const families = bands.plan.groups.flatMap((g, i) => sites.has(g) ? [i] : [])
    const landed = arrivals.map(a => a.g)
    return { seed, families, landed, missing, covered: landed.filter(i => families.includes(i)).length,
      cpu: times.reduce((v, t) => v + t.cpu, 0), ms: times.reduce((v, t) => v + t.ms, 0),
      peakCpu: Math.max(...times.map(t => t.peakCpu)), longest: Math.max(...times.map(t => t.longest)), first: times[0] }
  } finally { cast.dispose(); walls.dispose() }
}

let worlds = 0, starts = 0, covered = 0, missing = 0
for (const seed of process.argv.length > 3 ? process.argv.slice(3).map(Number) : sample) {
  const result = inspect(seed)
  if (result.families.length) worlds++
  starts += result.landed.length
  covered += result.covered
  missing += result.missing
  console.log('SEAM', JSON.stringify(result, (_, v) => typeof v === 'number' ? +v.toFixed(3) : v))
}
console.log('TOTAL', { worlds, starts, covered, missing })
