import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { roomSeconds } from '../../src/core/clock'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { riverOtter } from '../../src/world/creatures/worldFauna/freshwater'
import {
  evaluateRiverOtterPose, newAquaticPose, resolveFreshwaterHabitat, type ResolvedFreshwaterHabitat,
} from '../../src/world/creatures/worldFauna/lakeHabitat'
import { materials, randomStream, type Ground } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { identityFaunaFrame } from '../../src/world/creatures/worldFauna/species'
import { swimHome } from '../../src/world/creatures/worldFauna/speciesSmall'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { buildLakeFloorLayout } from '../../src/world/terrain/LakeFloorScenery'
import { forEachWildlifeNear } from '../../src/world/wildlifeRegistry'
import { sierraWorld } from './sierraWorlds'

const water = () => 0
const clear = () => true
const grassy = () => false
const shore = (seed: number) => ({ seed, clear, bare: clear, grassy })
const slope = (_x: number, z: number) => Math.max(-3, .17 * z)
const log = { start: { x: -3, y: -1.2, z: -9 }, end: { x: 3, y: -1.2, z: -9 }, radius: .24 }
const logs = { sunkenLogs: [log] }
const frame = identityFaunaFrame()
const pair = [[1, 0], [.84, 15.5]] as const

function checkFooting(plan: ResolvedFreshwaterHabitat, land: Ground, seed: number) {
  const home = plan.otterHome!
  for (const [scale, phase] of pair) {
    const top = new THREE.Group(), actor = new THREE.Group(), body = new THREE.Group()
    top.add(actor)
    actor.add(body)
    const batch = new FaunaBatch(), palette = materials(false)
    const drive = riverOtter({ batch, palette, mobile: false, random: randomStream(seed) }, body, scale)
    batch.build(top, palette.fur, palette.polished, false)
    try {
      const p = new THREE.Vector3()
      for (const clock of [64, 66.5, 69]) {
        const pose = evaluateRiverOtterPose(home, plan.otterLog, land, water,
          clock - phase, phase, scale, undefined, newAquaticPose())
        actor.position.set(pose.x, pose.y, pose.z)
        actor.rotation.y = pose.yaw
        body.rotation.set(pose.roll, 0, pose.pitch)
        drive(clock, { ...pose, curiosity: .8, turn: .5 })
        top.updateMatrixWorld(true)
        for (let level = 0; level < 3; ++level) {
          actor.userData.level = level
          batch.sync()
          const gaps = [Infinity, Infinity, Infinity, Infinity, Infinity]
          let bottom = Infinity
          for (const mesh of top.children) {
            if (!(mesh instanceof THREE.SkinnedMesh) || !mesh.visible) continue
            const at = skinPlacer(mesh, new THREE.Matrix4())
            const rest = mesh.geometry.attributes.position
            for (let i = 0; i < rest.count; ++i) {
              at(i, p)
              const gap = p.y - land(p.x, p.z)
              bottom = Math.min(bottom, gap)
              // Use rest coordinates to identify the four paws and the belly after bending.
              const x = rest.getX(i), z = rest.getZ(i)
              if (Math.abs(z) < .06 && Math.abs(x) < .1) gaps[0] = Math.min(gaps[0], gap)
              if (Math.abs(z) > .083 && (x < -.23 || x > .15)) {
                const paw = 1 + (z > 0 ? 1 : 0) + (x > 0 ? 2 : 0)
                gaps[paw] = Math.min(gaps[paw], gap)
              }
            }
          }
          const where = JSON.stringify({ seed, clock, scale, level, gaps })
          expect(bottom, where).toBeGreaterThanOrEqual(-.00001)
          expect(Math.max(...gaps), where).toBeLessThan(.007)
        }
      }
    } finally {
      batch.dispose()
      palette.dispose()
    }
  }
}

it('supports the belly and each paw without burying any of the skin at every planned rest', () => {
  // Include one known gentle incline so a change to Alpine shores cannot make the test vacuous.
  const plan = resolveFreshwaterHabitat(slope, frame, undefined, logs, 0, shore(4242))
  expect(plan.otterHome?.bank?.y).toBeGreaterThan(0)
  checkFooting(plan, slope, 4242)
  // Revised Alpine can carry turf to the water. The shallow alternative
  // still rests on the bed. Leave only an oblique route from the log so
  // checking across that route would mistake uphill grass for an obstacle.
  const shelf = resolveFreshwaterHabitat(slope, frame, undefined, logs, 0, {
    ...shore(4242), bare: x => x > 3, grassy: (x, z) => slope(x, z) >= -.05,
  })
  const home = shelf.otterHome!
  expect(home.bank?.y).toBeLessThan(0)
  checkFooting(shelf, slope, 4242)
  for (const [scale, phase] of pair) {
    let previous = Infinity
    const pose = newAquaticPose()
    for (let step = 0; step <= 12 * 60; ++step) {
      evaluateRiverOtterPose(home, log, slope, water, 69 + step / 60 - phase, phase, scale, undefined, pose)
      if (step) expect(Math.abs(pose.y - previous)).toBeLessThan(.05)
      previous = pose.y
    }
    expect(pose.y).toBeLessThan(home.bank!.y)
  }
  for (const seed of [373048, 1]) {
    const { ground, frame, world, sampler, terrain } = sierraWorld(seed, 1)
    const { habitat } = buildLakeFloorLayout(terrain, sampler)
    const lane = swimHome(ground, frame)
    const survey = { seed, clear: world.clear!, bare: world.clear!, grassy: (x: number, z: number) => ground(x, z) >= -.05 }
    const lake = resolveFreshwaterHabitat(ground, frame, lane, habitat, 0, survey)
    const original = resolveFreshwaterHabitat(ground, frame, lane, habitat)
    expect({ ...lake, otterHome: original.otterHome }).toEqual(original)
    expect(lake.otterHome).toMatchObject(original.otterHome!)
    if (lake.otterHome?.bank) {
      checkFooting(lake, ground, seed)
      // Crossing opposite headings while joining the swimming loop used
      // to reverse the turn in a single frame on both of these lakes.
      for (const [scale, phase] of pair) {
        const pose = newAquaticPose()
        let previous = 0, turn = 0
        for (let step = 0; step <= 44 * 60; ++step) {
          evaluateRiverOtterPose(lake.otterHome, lake.otterLog, ground, water,
            44 + step / 60 - phase, phase, scale, undefined, pose)
          const change = pose.yaw - previous
          if (step) turn = Math.max(turn, Math.abs(Math.atan2(Math.sin(change), Math.cos(change))))
          previous = pose.yaw
        }
        expect(turn).toBeLessThan(THREE.MathUtils.degToRad(5))
      }
    }
  }
})

it('chooses the same bank and pose from the same world and room clock, even after a pause', () => {
  const read = () => resolveFreshwaterHabitat(slope, frame, undefined, logs, 0, shore(4242)).otterHome!
  const a = read(), b = read()
  expect(a).toEqual(b)
  for (const [scale, phase] of pair) {
    for (const clock of [57, 63, 66, 66, 70, 76]) {
      const t = clock - phase
      const first = evaluateRiverOtterPose(a, log, slope, water, t, phase, scale, undefined, newAquaticPose())
      const guest = { x: first.x + 4, y: -.8, z: first.z }
      expect(evaluateRiverOtterPose(b, log, slope, water, t, phase, scale, guest, newAquaticPose())).toEqual(first)
    }
    // A nearby diver must not pull the otter off its course in a single
    // frame as the bank visit starts or ends.
    for (const boundary of [44, 88]) {
      const t = boundary - phase
      const at = evaluateRiverOtterPose(a, log, slope, water, t, phase, scale, undefined, newAquaticPose())
      const guest = { x: at.x + 6, y: -.8, z: at.z }
      for (const dt of [-1 / 60, 1 / 60]) {
        const next = evaluateRiverOtterPose(b, log, slope, water, t + dt, phase, scale, guest, newAquaticPose())
        expect(Math.hypot(next.x - at.x, next.y - at.y, next.z - at.z)).toBeLessThan(.05)
      }
    }
  }

  // Multiplying the room time by the current pace can skip thousands of
  // strokes in a single frame when the animal rolls over to float.
  const root = new THREE.Group(), batch = new FaunaBatch(), palette = materials(false)
  const drive = riverOtter({ batch, mobile: false, random: randomStream(4242), palette }, root)
  const joints: THREE.Object3D[] = []
  root.traverse(bone => joints.push(bone))
  const previous = joints.map(bone => bone.quaternion.clone())
  const start = Math.floor(1798154000 / 132) * 132 + 24
  let largest = 0
  for (let tick = 0; tick <= 14 * 60; tick++) {
    const time = start + tick / 60
    const pose = evaluateRiverOtterPose(a, log, slope, water, time, 0, 1, undefined, newAquaticPose())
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

it('shows the otter to a visitor and nearby bots at the far shore of a classic lake', () => {
  // A log nine metres off the opposite bank, well outside the inlet's draw range.
  const shoreZ = frame.lake.centre.z - 110
  const ground = (x: number, z: number) => slope(x, Math.max(z, shoreZ - z))
  const farLog = { ...log, start: { ...log.start, z: shoreZ + 9 }, end: { ...log.end, z: shoreZ + 9 } }
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const fauna = createAlpineFauna({ scene, camera } as Game, ground, water, true, clear, frame,
    undefined, { sunkenLogs: [farLog] }, 2048, undefined, clear, grassy)
  try {
    const bank = fauna.freshwater!.otterHome!.bank!
    camera.position.set(bank.x, 1, bank.z + 1)
    setDayClock(() => 66)
    fauna.update(1)
    const otter = scene.getObjectByName('River otter')!
    expect(otter.parent!.visible && otter.visible).toBe(true)
    expect(Math.hypot(otter.position.x - bank.x, otter.position.z - bank.z)).toBeLessThan(.1)
    let found = false
    forEachWildlifeNear(bank.x, bank.z, 1, (x, _y, z, _radius, _buffer, id) => {
      if (id === 'alpine-river-otter' && Math.hypot(x - bank.x, z - bank.z) < .1) found = true
    }, 2048)
    expect(found).toBe(true)
  } finally {
    setDayClock(roomSeconds)
    fauna.dispose()
  }
})

it('keeps the water routine when the bank is obstructed, grassy, absent or unsurveyed', () => {
  const blocked = () => false
  for (const [ground, rules] of [[slope, undefined], [slope, { ...shore(1), clear: blocked }],
    [slope, { ...shore(1), bare: blocked }], [slope, { ...shore(1), grassy: () => true }],
    [() => -3, shore(1)]] as const) {
    const plan = resolveFreshwaterHabitat(ground, frame, undefined, logs, 0, rules)
    expect(plan.otterHome?.bank).toBeUndefined()
    const pose = evaluateRiverOtterPose(plan.otterHome!, log, ground, water, 74, 0, 1, undefined, newAquaticPose())
    expect(pose.rest).toBeGreaterThan(0)
    expect(pose.y).toBeLessThan(0)
  }
})
