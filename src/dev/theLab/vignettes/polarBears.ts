/** Glacial's polar bears (#1012): a mother keeping watch over one cub sitting and one on its back in the snow. */
import * as THREE from 'three/webgpu'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../../world/creatures/rig'
import { BEAR_FAMILIES } from '../../../world/creatures/glacialFauna/bearFamily'
import { bearLookAtRest, polarBear, type BearLook } from '../../../world/creatures/glacialFauna/polarBear'
import { FaunaBatch } from '../../../world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../../world/creatures/worldFauna/sculpt'
import type { VignetteSet } from './set'
import { standing } from './standing'

const { smoothstep } = THREE.MathUtils
const ground = (x: number, z: number) => .09 * Math.sin(x * .45 + 1) * Math.cos(z * .38) + .03 * Math.sin(x * 1.3) * Math.sin(z * 1.1 + 1)
  + 2.4 * smoothstep(-z, 7, 40) * (.5 + .5 * Math.sin(x * .13 + 2))
  + smoothstep(-z, 90, 560) * (88 + 42 * Math.sin(x * .0105 + 1.2) + 20 * Math.sin(x * .033) + 8 * Math.sin(x * .083 + z * .04))

/** Mother, then her two: where they are, which way they face and what they are doing. */
const family: readonly { at: readonly [number, number]; faces: readonly [number, number]; look: Partial<BearLook> }[] = [
  { at: [.55, -.65], faces: [-.86, .5], look: { alert: .55, turn: .35 } },
  { at: [-1.35, .55], faces: [.35, .95], look: { sit: 1, alert: .6, turn: .2 } },
  { at: [.75, 1.35], faces: [-.6, .5], look: { roll: 1 } },
]

export default {
  planet: 'ice',
  sun: { bearing: 74, height: 20 },
  eye: [-.35, 1, 6.6], look: [-.05, .66, 0], fov: 32,
  ground, fine: 8, shadow: 7, at: 2.6,
  furnish({ mobile, add }) {
    const palette = materials(mobile, true), batch = new FaunaBatch(), group = new THREE.Group()
    const bears = BEAR_FAMILIES[0].map(({ kind, name, salt, spec }, i) => {
      const { at, faces, look } = family[i], root = new THREE.Group()
      root.name = name
      root.scale.setScalar(spec.scale)
      group.add(root)
      const body = standing(spec, ...at, ...faces, salt)
      const bear = polarBear({ mobile, batch, palette, random: randomStream(1012 ^ salt) }, root, kind, 0, spec.species.legs, trunkHeight(body.member))
      return { ...body, bear, look: { ...bearLookAtRest(), ...look } }
    })
    batch.build(group, palette.fur, palette.polished, !mobile, ground)
    add(group, () => { batch.dispose(); palette.dispose() })
    return seconds => {
      for (const { bear, member, pose, settle, look } of bears) {
        settle(ground)
        bear.rig.root.userData.level = 0
        bear.posture(pose, member, look, seconds, ground)
        applyCreaturePose(bear.rig, member, pose)
        bear.animate(seconds, look)
        applyCreatureLegs(bear.rig, member, pose)
        bear.paws(pose, member)
      }
      batch.sync()
    }
  },
} satisfies VignetteSet
