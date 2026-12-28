/** The Mire's capybaras (#863, #1065), down at the bank after grazing, with a great blue heron along for the ride. */
import * as THREE from 'three/webgpu'
import type { MirePlan } from '../../../world/creatures/mireFauna/bank'
import { capybara, heron, type Moment } from '../../../world/creatures/mireFauna/motion'
import { FaunaBatch } from '../../../world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../../world/creatures/worldFauna/sculpt'
import { plantGrove, type Shroom } from './grove'
import type { VignetteSet } from './set'

const { smoothstep } = THREE.MathUtils
/** The water's edge, metres in front of the middle of the picture. Inland is away from the camera. */
const EDGE = 3.1
const ground = (x: number, z: number) => {
  const inland = EDGE - z + .22 * Math.sin(x * .8 + 1) + .1 * Math.sin(x * 2.3)
  return (inland > 0 ? .55 * (1 - Math.exp(-inland * .42)) : Math.max(-1.6, inland * .24))
    + .02 * Math.sin(x * 1.9 + z * 1.3) + 9 * smoothstep(-z, 14, 90) * (.55 + .45 * Math.sin(x * .06 + 2.4))
}
const plan: MirePlan = {
  bank: { x: -1.75, z: EDGE, dx: 0, dz: -1, pools: [-1.3, -1.35, -1.2], wades: [-.75, -.8] },
  water: 0, frogs: [], offset: 0,
}
const grove: readonly Shroom[] = [
  [0, 2, .95, -4.3, -3.6], [2, 1, .8, 4.7, -3.2], [1, 0, .5, -2.9, -1.9], [1, 2, 1.2, 7.4, -7.5], [2, 0, 1.25, -8.2, -8.6], [0, 1, 1.4, 1.4, -11], [0, 0, .42, 3.6, -1.6],
]

export default {
  planet: 'swamp',
  sun: { bearing: 230, height: 24 },
  eye: [-3.4, .95, 4.3], look: [-.25, 1.13, -.49], fov: 26,
  // Two minutes of their day: grazing, a rest facing the water with the heron up, and the swim.
  ground, fine: 9, sea: 0, shadow: 9, at: 67.4,
  furnish(stage) {
    const { mobile, night, add } = stage
    const palette = materials(mobile, true), batch = new FaunaBatch(), group = new THREE.Group()
    const coat = { mobile, batch, palette, random: randomStream(1065) }
    const family = [0, 1, 2].map(i => capybara(coat, plan, i))
    const animals = [...family, ...[0, 1].map(i => heron(coat, plan, i, family[1]))]
    for (const { root } of animals) group.add(root)
    for (const { root } of family) root.userData.onLegs = true
    batch.build(group, palette.fur, palette.polished, !mobile, ground)
    add(group, () => { batch.dispose(); palette.dispose() })
    plantGrove(stage, grove)
    const moment: Moment = { t: 0, now: 0, night, ground, visitors: [], size: 2048 }
    return seconds => {
      moment.t = moment.now = seconds
      // The host moves before its passenger.
      for (const animal of animals) {
        animal.root.userData.level = 0
        animal.pose(moment)
      }
      batch.sync()
    }
  },
} satisfies VignetteSet
