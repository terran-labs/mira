/** The Desert after sunset (#863): a fennec fox sitting up to listen, a jerboa on its hind feet beside it. */
import * as THREE from 'three/webgpu'
import { fennecFox } from '../../../world/creatures/drylandFauna/models/fennecFox'
import { jerboa } from '../../../world/creatures/drylandFauna/models/jerboa'
import type { DrylandPlan } from '../../../world/creatures/drylandFauna/plan'
import { drylandPose, newFrame, type Moment } from '../../../world/creatures/drylandFauna/pose'
import { FaunaBatch } from '../../../world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../../world/creatures/worldFauna/sculpt'
import type { VignetteSet } from './set'

const { smoothstep } = THREE.MathUtils
const dune = (x: number, z: number) => { const u = Math.abs(Math.sin(x * .021 + z * .013 + .5 * Math.sin(z * .017) + .9)); return 1 - u * (1.6 - .6 * u) }
const ground = (x: number, z: number) => .04 * Math.sin(x * .7 + 1) * Math.cos(z * .6) + .006 * Math.sin(x * 9 + 3 * Math.sin(z * .9)) * smoothstep(Math.hypot(x, z + 1), .3, 2)
  + 19 * smoothstep(-z, 6, 110) * dune(x, z) + 46 * smoothstep(-z, 160, 640) * (1 + Math.sin(x * .0075 + 2.1))

/** The round each keeps in the game, moved so that they pause side by side. */
const place = (x: number, z: number): DrylandPlan => ({ seed: 863, town: false, x, z, dx: 0, dz: -1, phase: 0, floor: 0 })

export default {
  planet: 'desert',
  sun: { bearing: 330, height: -3 },
  eye: [-1.35, .3, .5], look: [-.157, .27, -1.695], fov: 24,
  ground, fine: 4, exposure: 3.8, shadow: 3, at: 15,
  furnish({ mobile, add }) {
    const palette = materials(mobile, true), batch = new FaunaBatch(), group = new THREE.Group()
    const animals = ([['fox', fennecFox, place(1.9, 0)], ['jerboa', jerboa, place(2.087, -3.437)]] as const).map(([role, build, site], i) => {
      const root = new THREE.Group(), frame = newFrame()
      root.name = role
      group.add(root)
      const model = build({ mobile, batch, palette, random: randomStream(863 + i * 137) }, root)
      model.pose(frame.look)
      root.userData.onLegs = true
      return { role, site, root, frame, model }
    })
    batch.build(group, palette.fur, palette.polished, !mobile, ground)
    add(group, () => { batch.dispose(); palette.dispose() })
    const moment: Moment = { seconds: 0, hour: 21, watch: 14, reach: 0, size: 2048, ground, visitors: [] }
    return seconds => {
      moment.seconds = seconds
      for (const { role, site, root, frame, model } of animals) {
        drylandPose(site, role, moment, frame)
        root.position.set(frame.x, frame.y, frame.z)
        root.rotation.y = frame.yaw
        root.userData.level = 0
        model.pose(frame.look)
      }
      batch.sync()
    }
  },
} satisfies VignetteSet
