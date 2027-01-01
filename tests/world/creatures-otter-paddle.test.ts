import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { riverOtter } from '../../src/world/creatures/worldFauna/freshwater'
import { evaluateRiverOtterPose, newAquaticPose, OTTERS } from '../../src/world/creatures/worldFauna/lakeHabitat'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'

it('lets the pair drift together, take separate dives and pass the crossing without touching', () => {
  const home = { x: 0, z: 0, radius: 7.5 }
  const water = () => 0, bed = () => -4
  const log = new THREE.Line3(new THREE.Vector3(-3.5, -1.15, 0), new THREE.Vector3(3.5, -2.6, 0))
  const trunk = { start: log.start, end: log.end, radius: .38 }
  const near = new THREE.Vector3(), at = new THREE.Vector3()
  let clearance = Infinity
  const poses = OTTERS.map(() => newAquaticPose())
  let together = false, youngDives = false, adultDives = false, closest = Infinity
  let drift = 0, swim = 0
  for (let tick = 0; tick <= 44 * 20; tick++) {
    const { x, z } = poses[0]
    OTTERS.forEach(({ phase, scale }, i) => {
      const p = evaluateRiverOtterPose(home, trunk, bed, water, 1800000000 + tick / 20, phase, scale, undefined, poses[i])
      at.set(p.x, p.y, p.z)
      clearance = Math.min(clearance, log.closestPointToPoint(at, true, near).distanceTo(at) - trunk.radius)
    })
    const [a, b] = poses
    const gap = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
    closest = Math.min(closest, gap)
    const step = tick ? Math.hypot(a.x - x, a.z - z) : 0
    if (a.rest === 1 && b.rest === 1) {
      together ||= gap < 3 && a.roll === Math.PI && b.roll === Math.PI
      drift = Math.max(drift, step)
    }
    if (!a.rest && !b.rest) swim = Math.max(swim, step)
    adultDives ||= !a.rest && b.rest === 1
    youngDives ||= !b.rest && a.rest === 1
  }
  expect(together && adultDives && youngDives).toBe(true)
  expect(clearance).toBeGreaterThan(.1) // room for the belly
  expect(closest).toBeGreaterThan(1.2) // about one adult from nose to tail
  expect(drift).toBeLessThan(swim)
})

it('keeps the stroke continuous as an otter rolls over to float on a long running room clock', () => {
  const water = () => 0, bed = () => -4
  const home = { x: 0, z: 0, radius: 7 }
  // Multiplying the room time by the current pace can skip thousands of
  // strokes in a single frame when the animal rolls over to float.
  const root = new THREE.Group(), batch = new FaunaBatch(), palette = materials(false)
  const drive = riverOtter({ batch, mobile: false, random: randomStream(4242), palette }, root)
  const joints: THREE.Object3D[] = []
  root.traverse(bone => joints.push(bone))
  const previous = joints.map(bone => bone.quaternion.clone())
  const start = Math.floor(1798154000 / 132) * 132 + 21
  let largest = 0
  for (let tick = 0; tick <= 24 * 60; tick++) {
    const time = start + tick / 60
    const pose = evaluateRiverOtterPose(home, undefined, bed, water, time, 0, 1, undefined, newAquaticPose())
    drive(time, { ...pose, curiosity: 0, turn: 0 })
    joints.forEach((bone, i) => {
      if (tick) largest = Math.max(largest, previous[i].angleTo(bone.quaternion))
      previous[i].copy(bone.quaternion)
    })
  }
  batch.dispose()
  palette.dispose()
  expect(largest).toBeLessThan(THREE.MathUtils.degToRad(5))
})
