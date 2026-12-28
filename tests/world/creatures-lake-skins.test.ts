import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { divingLoon, pondTurtle } from '../../src/world/creatures/worldFauna/freshwater'
import { evaluateDivingLoonPose, evaluatePondTurtlePose, newAquaticPose } from '../../src/world/creatures/worldFauna/lakeHabitat'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'

const perch = { x: 0, y: .06, z: 0, yaw: 0, waterDirX: 1, waterDirZ: 0 }
const water = () => 0, bed = () => -4
const home = { x: 4.5, z: 0, radius: 3.4 }

it('paddles through an opposing heading without reversing the turn or snapping the shell level', () => {
  const pose = newAquaticPose()
  const start = 1_800_000_120, phase = 4 // start of the painted turtle's round
  const at = (t: number, yaw: number) => {
    evaluatePondTurtlePose({ ...perch, yaw }, home, bed, water, start + t, phase, 0, pose)
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(pose.roll, pose.yaw, pose.pitch, 'YXZ'))
  }
  // Place the log opposite the tangent midway through boarding, then leaving.
  for (const t of [1.9, 23.6]) {
    const yaw = evaluatePondTurtlePose(undefined, home, bed, water, start + t, phase, 0, pose).yaw + Math.PI
    let previous = at(0, yaw), largest = 0, frame = 0
    for (let i = 1; i <= 26 * 60; i++) {
      const now = at(i / 60, yaw)
      const turn = previous.angleTo(now)
      if (turn > largest) { largest = turn; frame = i }
      previous = now
    }
    // Replay the fastest frame. A real stroke divides into smaller movements.
    previous = at((frame - 1) / 60, yaw)
    for (let i = 1; i <= 16; i++) {
      const now = at((frame - 1 + i / 16) / 60, yaw)
      expect(previous.angleTo(now)).toBeLessThan(largest / 4)
      previous = now
    }
  }
})

for (const mobile of [false, true]) for (const bird of [true, false]) {
  const name = (bird ? 'Loon' : 'Pond turtle') + (mobile ? ' on phone' : ' on desktop')
  it(name + ' keeps a bending skin through the stroke and the change of distance', () => {
    const batch = new FaunaBatch(), palette = materials(mobile)
    const top = new THREE.Group(), root = new THREE.Group(), body = new THREE.Group()
    top.add(root)
    root.add(body)
    const coat = { batch, palette, mobile, random: randomStream(373048) }
    const drive = bird ? divingLoon(coat, body) : pondTurtle(coat, body, .86)
    batch.build(top, palette.fur, palette.polished, false)
    try {
      const skins = top.children.filter((m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh)
      for (const level of [0, 1, 2]) {
        root.userData.level = level
        batch.sync()
        const coat = skins.find(m => m.visible && m.material === palette.fur)!
        const { skinIndex, skinWeight } = coat.geometry.attributes
        const bends = new Set<string>()
        for (let i = 0; i < skinWeight.count; i++) {
          if (skinWeight.getY(i) <= 0) continue
          for (const slot of [skinIndex.getX(i), skinIndex.getY(i)]) bends.add(coat.skeleton.bones[slot].name)
        }
        expect(bends.has(bird ? 'Nape' : 'Neck')).toBe(true)
        expect(bends.has(bird ? 'Paddle' : 'Wrist')).toBe(true)
        if (bird) expect(bends.has('Flight feathers')).toBe(true)
      }

      // Changing stroke frequency by multiplying the epoch by a varying
      // speed used to scramble the foot phase on entry into the water.
      const joints: THREE.Object3D[] = []
      body.traverse(b => joints.push(b))
      const previous = joints.map(b => b.quaternion.clone())
      const pose = newAquaticPose()
      const period = bird ? 76 : 52
      const clock = Math.floor(1_800_000_000 / period) * period
      let largest = 0
      for (let i = 0; i <= period * 60; i++) {
        const t = clock + i / 60
        if (bird) evaluateDivingLoonPose(home, bed, water, t, 0, 0, pose)
        else evaluatePondTurtlePose(perch, home, bed, water, t, 0, 0, pose)
        drive(t, { ...pose, turn: 0, curiosity: 0 })
        joints.forEach((b, j) => {
          if (i) largest = Math.max(largest, previous[j].angleTo(b.quaternion))
          previous[j].copy(b.quaternion)
        })
      }
      expect(largest).toBeLessThan(Math.PI / 8)
    } finally {
      batch.dispose()
      palette.dispose()
    }
  })
}
