import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import type { Resident } from '../../src/world/creatures/glacialFauna/residents'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

const dt = 1 / 60

// Measure the quickest swing of an actual paw, including the outside foot on
// turns. The limit follows the gait, the terrain and the size of this bear.
function quickestStep(one: Resident) {
  const { plan, group, index, ground } = one
  const { cycle, phase } = plan.groups[group]
  const p = newCreaturePose(one.pose.feet.length)
  const last = p.feet.map(() => new THREE.Vector3()), at = new THREE.Vector3()
  let fastest = 0
  for (let frame = 0; frame * dt < cycle; frame++) {
    creaturePose(plan, group, index, frame * dt - phase, ground, p)
    for (const [i, foot] of p.feet.entries()) {
      at.set(foot.x, foot.y, foot.z)
      if (frame && p.moving) fastest = Math.max(fastest, last[i].distanceToSquared(at))
      last[i].copy(at)
    }
  }
  return Math.sqrt(fastest)
}

it('divides even the fastest movement into smaller steps as a driver brakes, waits and the bear moves on', () => {
  const seed = 894493, saved = worldSeed.value
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  const sampler = new HeightSampler(data)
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
      const limit = quickestStep(one)
      expect(limit).toBeGreaterThan(0)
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
        expect(worst, when).toBeLessThanOrEqual(limit)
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
