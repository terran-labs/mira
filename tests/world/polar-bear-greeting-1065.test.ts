import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { planResidents, Residents, type Resident } from '../../src/world/creatures/glacialFauna/residents'
import { creaturePose, creatureStanding, newCreaturePose } from '../../src/world/creatures/pose'
import { setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

const dt = 1 / 60, seed = 894493
let data: TerrainData, sampler: HeightSampler
beforeAll(() => {
  data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sampler = new HeightSampler(data)
})

/**
 * When a bear has settled into the longest stop of its round. The round is laid out around the plants, so a time
 * written down for one layout finds the bear walking on the next. `lying` asks for a stop where it lies down.
 */
function longestStop(name: string, { plan, group, index, ground }: Resident, lying = false): number {
  const { cycle } = plan.groups[group], pose = newCreaturePose(4), seat = { x: 0, z: 0, hx: 1, hz: 0 }
  let when = 0, longest = 0
  for (let t = 1_800_012_000; t < 1_800_012_000 + cycle; t += .5) {
    const activity = creaturePose(plan, group, index, t, ground, pose)
    if (pose.moving || pose[activity] < 1 || lying && activity !== 'rest') continue
    const stay = creatureStanding(plan, group, index, t, seat)
    if (stay > longest) { longest = stay; when = t }
  }
  if (!when) throw Error(`${name} never ${lying ? 'lies down' : 'settles'} at a stop in its whole round, so no driver can meet it there`)
  return when
}

it('lets the cub untuck its paws for a visit and fold them back under it when it returns', () => {
  const family = new Residents(planResidents(data, sampler), sampler, data.size)
  const cub = family.bears.find(b => b.group === 0 && b.index === 1)!
  const start = longestStop('Polar bear cub', cub, true)
  family.advance(cub, start, start, [], [])
  const car = { id: 1, x: cub.pose.x + 33.5, y: cub.pose.y, z: cub.pose.z }
  const people = [car]
  for (let frame = 0; !cub.trip && frame < 12 / dt; frame++) {
    const t = frame * dt, now = start + (frame + 1) * dt
    car.x -= Math.min(6, Math.max(0, 6 - 4 * (t - 4))) * dt
    family.watch(people, now, dt)
    family.advance(cub, now, now, people, people)
  }
  expect(cub.trip?.gaze, 'the cub visits the parked driver').toBe(true)
  const { start: leave, end } = cub.trip!
  const restAt = (now: number) => {
    family.advance(cub, now, now, people, people)
    return cub.pose.rest
  }
  // The visit used to drop the entire rest at departure and restore it
  // at once on return, as if the cub had been lying there the whole time.
  expect(restAt(leave - dt)).toBe(1)
  expect.soft(restAt(leave), 'rising to visit').toBeGreaterThan(.5)
  expect(restAt(end - dt)).toBe(0)
  expect.soft(restAt(end + dt), 'settling on return').toBeLessThan(.5)
  expect(restAt(end + 3)).toBeGreaterThan(.5)
  family.dispose()
})

// A passing driver interrupts each bear at a stop. A circling driver can make
// a second pass before she finishes sitting back down. Use the same room times
// and paths for both runs of a trial, with a fresh driver and no outstanding trip.
const bearings = [
  { name: 'Polar bear mother', group: 0, index: 0 },
  { name: 'Polar bear cub', group: 0, index: 1 },
  { name: 'Small polar bear cub', group: 0, index: 2 },
  { name: 'Polar bear', group: 1, index: 0 },
]

it.each(['brake', 'pass', 'circle'] as const)('divides the fastest movement into smaller steps during a %s', mode => {
  const saved = worldSeed.value
  const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene()
  const view = { camera, scene, isPaused: false, add() {}, remove() {} }
  const car = { id: 1, x: 0, y: 0, z: 0, vx: 0, vz: 0 }, people = [car]
  let clock = 0, seconds = 0
  let family: ReturnType<typeof createGlacialResidents> | undefined
  try {
    params.set(worldSeed.def.id, seed)
    setDayClock(() => clock)
    setWorldPeople(() => people)
    setWorldVehicles(() => people)
    family = createGlacialResidents({ game: view as unknown as Game, data, sampler, liquidHeightAt: () => 0 })
    const { update } = family
    for (const { name, group, index } of bearings) {
      if (mode === 'brake' && index) continue
      const one = family.residents.bears.find(b => b.group === group && b.index === index)!
      const root = scene.getObjectByName(name)!
      const joints: THREE.Object3D[] = []
      root.traverse(part => { if (!(part instanceof THREE.Mesh)) joints.push(part) })
      const last = joints.map(() => new THREE.Vector3()), here = new THREE.Vector3()
      // Include the four original approaches, then sample the rest of the round.
      const times = mode === 'brake' ? [1800012078, 1800012200, 1800012600, 1800012800] : [longestStop(name, one)]
      const cycle = one.plan.groups[group].cycle
      if (mode === 'brake') for (let i = 0; i < 36; i++) times.push(1800012900 + i * cycle / 36)
      const start = newCreaturePose(4)
      const approach = (time: number) => {
        clock = mode === 'brake' ? time - 6 : time
        creaturePose(one.plan, group, index, clock, one.ground, start)
        one.trip = one.tripEnd = one.aside = one.settled = one.visitor = undefined
        car.id++
        car.y = start.y
        car.z = start.z
        car.vx = car.vz = 0
        seconds += 100
        if (mode !== 'brake') {
          car.x = start.x + (mode === 'pass' ? -36 : 5.5)
          if (mode === 'pass') car.z += 4
          camera.position.set(start.x + 9, start.y + 3, start.z + 3)
          update(seconds)
          return
        }
        // Approach at 6 m/s. Settle the speed estimate before braking at
        // 4 m/s² to a stop five metres from where the bear was standing.
        for (let i = 0; i <= 16; i++) {
          car.x = start.x + 33.5 - 1.5 * i
          car.vx = -6
          camera.position.set(car.x + 3, car.y + 2, car.z)
          update(seconds)
          if (i < 16) { clock += .25; seconds += .25 }
        }
      }
      const advance = (frame: number, part = 1, divisions = 1) => {
        const duration = dt / divisions
        if (mode === 'circle') {
          const angle = (frame + part / divisions) * dt * 8 / 5.5
          car.vx = -8 * Math.sin(angle); car.vz = 8 * Math.cos(angle)
          car.x = start.x + 5.5 * Math.cos(angle); car.z = start.z + 5.5 * Math.sin(angle)
        } else {
          car.vx = mode === 'pass' ? 12 : -Math.max(0, 6 - 4 * frame * dt)
          car.x += car.vx * duration
          if (mode === 'brake') camera.position.x = car.x + 3
        }
        clock += duration
        update(seconds += duration)
        if (!root.visible) throw Error(name + ' disappeared on approach')
      }
      for (const [trial, time] of times.entries()) {
        approach(time)
        const span = mode === 'pass' ? 22 : mode === 'circle' ? 36 : trial < 4 ? 8 : 3
        let worst = 0, peak = 0, joint = 0, paused = false
        for (let frame = 0; frame < span / dt; frame++) {
          advance(frame)
          root.updateMatrixWorld(true)
          for (let i = 0; i < joints.length; i++) {
            here.setFromMatrixPosition(joints[i].matrixWorld)
            const distance = last[i].distanceTo(here)
            if (!Number.isFinite(distance)) throw Error(name + ' has a nonfinite joint position')
            if (frame && distance > worst) {
              worst = distance
              peak = frame
              joint = i
            }
            last[i].copy(here)
          }
          if (!paused && one.trip && clock > one.trip.start + .2) {
            view.isPaused = true
            update(seconds + 1)
            root.updateMatrixWorld(true)
            for (let i = 0; i < joints.length; i++) {
              here.setFromMatrixPosition(joints[i].matrixWorld)
              expect(here.distanceTo(last[i]), name + ' ' + joints[i].name + ' moved on pause').toBeLessThan(1e-8)
            }
            view.isPaused = false
            paused = true
          }
        }
        if (mode !== 'brake') expect(paused, name + ' stepped aside').toBe(true)
        // Replay up to the same instant. A switch would still move the joint
        // the whole distance in one of the sixteen smaller steps.
        const point = joints[joint]
        const when = name + ' ' + point.name + ' at ' + (clock - span + (peak + 1) * dt).toFixed(3)
        if (!worst) continue
        approach(time)
        for (let frame = 0; frame < peak; frame++) advance(frame)
        const from = point.getWorldPosition(new THREE.Vector3())
        last[joint].copy(from)
        let longest = 0
        for (let part = 1; part <= 16; part++) {
          advance(peak, part, 16)
          point.getWorldPosition(here)
          longest = Math.max(longest, here.distanceTo(last[joint]))
          last[joint].copy(here)
        }
        expect.soft(longest, when).toBeLessThan(worst / 2)
        // A replay that missed the motion altogether proves nothing.
        expect.soft(here.distanceTo(from), when).toBeGreaterThan(worst / 2)
      }
    }
  } finally {
    family?.dispose()
    setDayClock(roomSeconds)
    setWorldPeople(() => [])
    setWorldVehicles(() => [])
    params.set(worldSeed.def.id, saved)
  }
}, 30_000)
