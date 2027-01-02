import { expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { Arrival } from '../../src/world/creatures/arrival'
import { planVolcanic } from '../../src/world/creatures/volcanicFauna/plan'
import { newFamilyPose, volcanicPose } from '../../src/world/creatures/volcanicFauna/pose'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { animalGround, firePlants } from './firePlants'
import { sharedTerrain } from './sharedTerrain'
import { tortoiseDiscs } from './tortoiseShape'

// The tortoises spun half a turn on the spot in two seconds (2 January 2027). 982014 is the public Fire, where they live in the first picture.
it.each([982014, 1, 4242])('on Fire %i the tortoises walk round at the end of the bank, feet planted, and touch nothing', seed => {
  applyPlanet('volcanic', seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), { size } = data
  const sea = worldLavaAltitude.value, land = (x: number, z: number) => sampler.heightAt(x, z)
  const plants = firePlants(sampler, sea), clear = animalGround(data), arrival = new Arrival(data, sampler, clear, plants)
  const { members, cycle, phase, stops: [a, b] } = planVolcanic(data, land, sea, clear, arrival, plants)!.groups[0]
  const plan = planVolcanic(data, land, sea, clear, new Arrival(data, sampler, clear, plants), plants)!
  const long = Math.hypot(b.x - a.x, b.z - a.z), hx = (b.x - a.x) / long, hz = (b.z - a.z) / long
  const frames = members.map(newFamilyPose), feet = members.map(() => [] as { x: number; z: number; down: boolean }[])
  const near = plants.filter(p => Math.hypot(wrapDelta(a.x, p.x, size), wrapDelta(a.z, p.z, size)) < long + 10 + p.reach)
  const least = { apart: Infinity, plant: Infinity, lava: Infinity }, most = { slide: 0, aside: 0, past: 0, spin: 0, step: 0 }, turns: number[] = []
  const turning = members.map(() => NaN), was = members.map(() => ({ x: NaN, z: NaN, hx: 0, hz: 0 })), DT = .05
  for (let k = 0; k <= Math.ceil(cycle / DT) + 1; k++) {
    const t = k * DT - phase, shapes = members.map(({ spec: { scale } }, i) => {
      volcanicPose(plan, i, t, 12, land, frames[i])
      const { body } = frames[i], last = was[i], straight = Math.abs(body.hx * hx + body.hz * hz) > .9986
      if (k) {
        most.step = Math.max(most.step, Math.hypot(body.x - last.x, body.z - last.z) / DT)
        most.spin = Math.max(most.spin, Math.acos(Math.min(1, body.hx * last.hx + body.hz * last.hz)) / DT * 180 / Math.PI)
      }
      was[i] = { x: body.x, z: body.z, hx: body.hx, hz: body.hz }
      if (straight) { if (turning[i] > 0) turns.push((k - turning[i]) * DT); turning[i] = 0 } else if (turning[i] === 0) turning[i] = k
      body.feet.forEach((foot, f) => {
        // From where it came down to where it stands now, as long as it is down.
        const print = feet[i][f], down = foot.stance === 1
        if (down && print?.down) most.slide = Math.max(most.slide, Math.hypot(foot.x - print.x, foot.z - print.z))
        else feet[i][f] = { x: foot.x, z: foot.z, down }
      })
      return tortoiseDiscs(body, scale)
    })
    shapes.forEach((discs, i) => {
      for (const d of discs) {
        const on = (d.x - a.x) * hx + (d.z - a.z) * hz, aside = Math.abs((d.z - a.z) * hx - (d.x - a.x) * hz) + d.r
        most.aside = Math.max(most.aside, aside)
        most.past = Math.max(most.past, on + d.r - long, d.r - on)
        if (!clear(d.x, d.z, d.r)) expect.fail(`seed ${seed}: tortoise ${i} touches a rock or a tree at ${t.toFixed(1)} s`)
        least.lava = Math.min(least.lava, land(d.x, d.z) - lavaSurfaceAt(data.lava, d.x, d.z, sea))
        for (const p of near) least.plant = Math.min(least.plant, Math.hypot(wrapDelta(d.x, p.x, size), wrapDelta(d.z, p.z, size)) - p.reach - d.r)
        for (const others of shapes.slice(i + 1)) for (const o of others) least.apart = Math.min(least.apart, Math.hypot(o.x - d.x, o.z - d.z) - o.r - d.r)
      }
    })
  }
  const says = `seed ${seed}, a walk of ${long.toFixed(1)} m in ${cycle.toFixed(0)} s: turns ${Math.min(...turns).toFixed(1)} to ${Math.max(...turns).toFixed(1)} s, at most ${most.spin.toFixed(0)} degrees a second`
    + `; to each other ${least.apart.toFixed(2)} m, to a plant ${least.plant.toFixed(2)} m, over the lava ${least.lava.toFixed(2)} m; ${most.aside.toFixed(2)} m aside, ${most.past.toFixed(2)} m past the ends`
    + `; a standing foot moves ${(most.slide * 1000).toFixed(2)} mm; ${most.step.toFixed(2)} m/s`
  console.log(says)
  expect(turns.length, says).toBeGreaterThanOrEqual(2 * members.length)
  expect(Math.min(...turns), says).toBeGreaterThan(6)
  expect(Math.max(...turns), says).toBeLessThan(10)
  expect(most.slide, says).toBeLessThan(.01)
  expect(least.apart, says).toBeGreaterThan(.3)
  expect(least.plant, says).toBeGreaterThan(0)
  expect(least.lava, says).toBeGreaterThan(0)
  // What the bank keeps free of plants, roads and pads beside the line (NEAR_ROOM), and past its ends.
  expect(Math.max(most.aside, most.past), says).toBeLessThan(3.6)
}, 120_000)
