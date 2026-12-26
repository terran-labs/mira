/** The frozen sea (#1019, #1026): a narwhal up in an open lead, with penguins, a seal and a fox on the ice. */
import * as THREE from 'three/webgpu'
import { buildFox, buildNarwhal, buildPenguin, buildSeal } from '../../../world/creatures/iceFauna/models'
import { newFoxPose, newPenguinPose, newSealPose, newWhalePose } from '../../../world/creatures/iceFauna/pose'
import { iceSkin } from '../../../world/creatures/iceFauna/skin'
import { FaunaBatch } from '../../../world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../../world/creatures/worldFauna/sculpt'
import type { VignetteSet } from './set'

/** The lead runs from the left foreground away to the right, its edges broken like sea ice. */
const shore = (x: number, z: number) => {
  const along = .8 * x - .6 * z, across = .6 * x + .8 * z
  const middle = 1.1 * Math.sin(along * .16 + .4) + .4 * Math.sin(along * .61 + 1)
  const half = 1.65 + .3 * Math.sin(along * .83) + .22 * Math.sin(along * 2.1 + 2) + .1 * Math.sin(along * 5.3)
  return Math.abs(across - middle) - half
}
const ground = (x: number, z: number) => {
  const d = shore(x, z)
  const ice = .34 + .05 * Math.sin(x * .7) * Math.sin(z * .9 + 1) + .1 * THREE.MathUtils.smoothstep(d, .2, 3)
  const ridge = THREE.MathUtils.smoothstep(-z, 60, 520) * (46 + 24 * Math.sin(x * .011 + .6) + 15 * Math.sin(x * .037 + z * .02))
  return THREE.MathUtils.lerp(-6, ice, THREE.MathUtils.smoothstep(d, -.1, .14)) + ridge
}

export default {
  planet: 'ice',
  sun: { bearing: 62, height: 19 },
  eye: [-.5, 1.75, 6.6], look: [.2, .72, -1], fov: 37,
  ground, exposure: .88, fine: 9, sea: 0, shadow: 11, at: 1.3,
  furnish({ mobile, add }) {
    const skin = iceSkin(mobile), coat = materials(mobile, true)
    const swimmers = new THREE.Group(), walkers = new THREE.Group()
    const batch = new FaunaBatch(), furred = new FaunaBatch()
    const smooth = { mobile, batch, palette: skin, random: randomStream(1026) }
    /** Yaw 0 faces +X. `y` left out stands it on the ice. */
    const place = <P>(model: { root: THREE.Group; model: { stand: number; pose(p: P, t: number): void } }, group: THREE.Group,
      pose: P, x: number, z: number, yaw: number, y?: number, pitch = 0) => {
      const holder = new THREE.Group()
      holder.name = `${model.root.name} ${group.children.length}`
      holder.add(model.root)
      holder.position.set(x, y ?? ground(x, z) + model.model.stand * model.root.scale.x, z)
      holder.rotation.set(0, yaw, pitch, 'YZX')
      group.add(holder)
      return (seconds: number) => { holder.userData.level = 0; model.model.pose(pose, seconds) }
    }
    const poses: ((seconds: number) => void)[] = []
    // Up through the lead with its tusk to the sky, as a narwhal rests between breaths.
    poses.push(place(buildNarwhal(smooth, 1), swimmers, { ...newWhalePose(), arch: .35, flipperL: .4, flipperR: .3, headPitch: -.1 }, -.55, 1.15, .62, -.42, .5))
    const file: readonly (readonly [number, number, number, number, number])[] = [
      [2.35, -3, 3.9, 0, .1], [3.05, -3.4, 3.7, .4, -.2], [3.75, -4.05, 3.5, .15, .3], [2.7, -4.4, 4.3, .7, 0], [4.35, -5.1, 3.6, 0, -.35],
    ]
    for (const [i, [x, z, yaw, flap, headYaw]] of file.entries()) {
      poses.push(place(buildPenguin(smooth, 1 + .05 * (i % 3)), swimmers, { ...newPenguinPose(), flap, flipperSpread: .2 + flap, headYaw, headPitch: i === 0 ? .25 : -.05 }, x, z, yaw))
    }
    poses.push(place(buildSeal(smooth, 1), swimmers, { ...newSealPose(), arch: .5, headYaw: .35, headPitch: -.2, bend: .25 }, -3.4, -2.6, -.35))
    poses.push(place(buildFox({ mobile, batch: furred, palette: coat, random: randomStream(863) }, 1), walkers,
      { ...newFoxPose(), headYaw: .3, tailLift: .35, ears: .4 }, 1.25, 2.95, 2.6))
    batch.build(swimmers, skin.fur, skin.polished, !mobile)
    furred.build(walkers, coat.fur, coat.polished, !mobile)
    add(swimmers, () => { batch.dispose(); skin.dispose() })
    add(walkers, () => { furred.dispose(); coat.dispose() })
    return seconds => {
      for (const pose of poses) pose(seconds)
      batch.sync()
      furred.sync()
    }
  },
} satisfies VignetteSet
