/** The Fire world's basalt tortoises (#863): the file at rest on a warm bank, cinder moths lifting off their shells. */
import * as THREE from 'three/webgpu'
import type { GaitSpec } from '../../../world/creatures/plan'
import { applyCreaturePose } from '../../../world/creatures/rig'
import { basaltTortoise, cinderMoth, tortoiseLegs, volcanicMaterials, type MothPose, type TortoiseLook } from '../../../world/creatures/volcanicFauna/models'
import { FaunaBatch } from '../../../world/creatures/worldFauna/batch'
import { randomStream } from '../../../world/creatures/worldFauna/sculpt'
import type { VignetteSet } from './set'
import { standing } from './standing'

const { smoothstep } = THREE.MathUtils
const ground = (x: number, z: number) => .07 * Math.sin(x * .7 + 1) * Math.cos(z * .6) + .02 * Math.sin(x * 2.9 + z * 1.7)
  + 5 * smoothstep(-z, 9, 60) * (.5 + .5 * Math.sin(x * .09 + 1.6))
  + smoothstep(-z, 120, 620) * (150 + 70 * Math.sin(x * .0085 + .6) + 26 * Math.sin(x * .027))

const walk: GaitSpec = { phases: [0, .5, .75, .25], duty: .76, stride: .34, speed: .31, lift: .06, bob: .009, bobRate: 2, rock: 0 }
const species = { legs: tortoiseLegs, radius: 1.47, walk, fast: walk, turnRadius: 1, hurryOver: Infinity }

/** Size, x, z, the way it faces, and what it is about. */
const file: readonly { scale: number; at: readonly [number, number]; faces: readonly [number, number]; look: Partial<TortoiseLook> }[] = [
  { scale: 1, at: [.55, .3], faces: [-.8, .75], look: { reach: .95, pitch: -.28, yaw: .28, bask: .85 } },
  { scale: .91, at: [-1.95, -1.05], faces: [-.55, .8], look: { reach: .5, pitch: .3, yaw: -.3, bask: .8 } },
  { scale: .83, at: [2.6, -1.9], faces: [-1, .35], look: { reach: .8, pitch: .05, yaw: .45, bask: .75 } },
]
/** Size, how far round and out from the first shell, how high, and whether it has settled. */
const moths = [
  { scale: .95, round: 0, out: 0, high: 0, open: 0 }, { scale: .78, round: 2.2, out: .95, high: 1.75, open: 1 },
  { scale: .9, round: 4, out: 1.5, high: 1.5, open: 1 }, { scale: .8, round: 5.6, out: 1.25, high: 1.95, open: 1 },
] as const

export default {
  planet: 'volcanic',
  sun: { bearing: 292, height: 9 },
  eye: [-1.1, 1.05, 5.4], look: [.1, .72, -.3], fov: 35,
  ground, exposure: 1.4, fine: 9, shadow: 7, at: 3.1,
  furnish({ mobile, add }) {
    const palette = volcanicMaterials(mobile), batch = new FaunaBatch(), group = new THREE.Group()
    const coat = { mobile, batch, palette, random: randomStream(863) }
    const family = file.map(({ scale, at, faces, look }, i) => {
      const root = new THREE.Group()
      root.name = `Basalt tortoise ${i + 1}`
      root.scale.setScalar(scale)
      group.add(root)
      const model = basaltTortoise(coat, root, i)
      model.rig.tread = ground
      return { model, look: { reach: 0, yaw: 0, pitch: 0, tuck: 0, blink: 0, bask: 0, ...look }, ...standing({ species, scale, lag: 0, side: 0 }, ...at, ...faces, 863 + i) }
    })
    const flock = moths.map((moth, i) => {
      const root = new THREE.Group()
      root.name = `Cinder moth ${i + 1}`
      root.scale.setScalar(moth.scale)
      root.rotation.order = 'YXZ'
      group.add(root)
      const wings: MothPose = { spread: moth.open, beat: 0, feelers: 0, glow: .9 }
      return { ...moth, root, wings, model: cinderMoth(coat, root, i % 4) }
    })
    batch.build(group, palette.fur, palette.polished, !mobile, ground)
    add(group, () => { batch.dispose(); palette.dispose() })
    const [first] = file, top = 1.06 * first.scale
    return seconds => {
      for (const [i, { model, look, member, pose, settle }] of family.entries()) {
        settle(ground)
        model.rig.root.userData.level = 0
        applyCreaturePose(model.rig, member, pose)
        const { yaw = 0, reach = 0 } = file[i].look
        model.pose({ ...look, yaw: yaw + .1 * Math.sin(seconds * .47 + i), reach: reach + .05 * Math.sin(seconds * .6 + i * 2) }, pose)
      }
      for (const [i, { root, model, wings, round, out, high, open, scale }] of flock.entries()) {
        const a = round + .5 * open * seconds, [x, z] = [first.at[0] + out * Math.cos(a), first.at[1] + out * Math.sin(a)]
        root.userData.level = 0
        root.position.set(x, open ? ground(x, z) + high + .14 * Math.sin(seconds * 1.1 + i) : ground(x, z) + top + .032 * scale, z)
        root.rotation.set(.2 * open * Math.sin(a), 1.1 - a * open, 0)
        const stroke = seconds * (21 + i * 2) + i * 1.3
        wings.beat = .8 * open * Math.sin(stroke)
        wings.sweep = .8 * open * Math.cos(stroke)
        wings.breath = open ? 0 : .5 + .5 * Math.sin(seconds * 1.14)
        model.pose(wings)
      }
      batch.sync()
    }
  },
} satisfies VignetteSet
