import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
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

it('lets the cub untuck its paws for a visit and fold them back under it when it returns', () => {
  const family = new Residents(planResidents(data, sampler), sampler, data.size)
  const cub = family.bears.find(b => b.group === 0 && b.index === 1)!
  // Replay the stop that sent the left hind paw across the ice in one frame.
  const start = 1_800_012_884 - 8.3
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

it('divides even the fastest movement into smaller steps as a driver brakes, waits and the bear moves on', () => {
  const saved = worldSeed.value
  const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene()
  const game = { camera, scene, isPaused: false, add() {}, remove() {} } as unknown as Game
  const car = { id: 1, x: 0, y: 0, z: 0 }, people = [car]
  let clock = 0, seconds = 0
  let family: ReturnType<typeof createGlacialResidents> | undefined
  try {
    params.set(worldSeed.def.id, seed)
    setDayClock(() => clock)
    setWorldPeople(() => people)
    setWorldVehicles(() => people)
    family = createGlacialResidents({ game, data, sampler, liquidHeightAt: () => 0 })
    const { update } = family
    for (const [group, name] of ['Polar bear mother', 'Polar bear'].entries()) {
      const one = family.residents.bears.find(b => b.group === group && b.index === 0)!
      const root = scene.getObjectByName(name)!
      const joints: THREE.Object3D[] = []
      root.traverse(part => { if (!(part instanceof THREE.Mesh)) joints.push(part) })
      const last = joints.map(() => new THREE.Vector3()), here = new THREE.Vector3()
      // Include the four reported approaches. In the third the lone bear
      // snapped over five seconds after the car was already stationary.
      const times = [1800012078, 1800012200, 1800012600, 1800012800]
      const cycle = one.plan.groups[group].cycle
      for (let i = 0; i < 36; i++) times.push(1800012900 + i * cycle / 36)
      const start = newCreaturePose(4)
      const approach = (time: number) => {
        clock = time - 6
        creaturePose(one.plan, group, 0, clock, one.ground, start)
        car.y = start.y
        car.z = start.z
        // Approach at 6 m/s. Settle the speed estimate before braking at
        // 4 m/s² to a stop five metres from where the bear was standing.
        seconds += 100
        for (let i = 0; i <= 16; i++) {
          car.x = start.x + 33.5 - 1.5 * i
          camera.position.set(car.x + 3, car.y + 2, car.z)
          update(seconds)
          if (i < 16) { clock += .25; seconds += .25 }
        }
      }
      const advance = (frame: number, duration = dt) => {
        car.x -= Math.max(0, 6 - 4 * frame * dt) * duration
        camera.position.x = car.x + 3
        clock += duration
        update(seconds += duration)
        if (!root.visible) throw Error(name + ' disappeared on approach')
      }
      for (const [trial, time] of times.entries()) {
        approach(time)
        let worst = 0, peak = 0, joint = 0
        for (let frame = 0; frame < (trial < 4 ? 8 : 3) / dt; frame++) {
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
        }
        // Replay up to the same instant. Split only this frame, keeping the
        // driver's speed fixed throughout it. A switch would still move the
        // joint the whole distance in one of the sixteen smaller steps.
        const point = joints[joint]
        const when = name + ' ' + point.name + ' at ' + (time - 2 + (peak + 1) * dt).toFixed(3)
        if (!worst) continue
        approach(time)
        for (let frame = 0; frame < peak; frame++) advance(frame)
        const from = point.getWorldPosition(new THREE.Vector3())
        last[joint].copy(from)
        let longest = 0
        for (let part = 0; part < 16; part++) {
          advance(peak, dt / 16)
          point.getWorldPosition(here)
          longest = Math.max(longest, here.distanceTo(last[joint]))
          last[joint].copy(here)
        }
        expect(longest, when).toBeLessThan(worst / 2)
        // A replay that missed the motion altogether proves nothing.
        expect(here.distanceTo(from), when).toBeGreaterThan(worst / 2)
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
