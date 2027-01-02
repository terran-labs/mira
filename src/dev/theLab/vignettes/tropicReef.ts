/** The lagoon floor (#1065, #1089): an octopus out from its den, garden eels up, a pufferfish at its circle. */
import * as THREE from 'three/webgpu'
import { drain } from '../../../core/sliced'
import { createOpaqueStoneMaterial, solidGeometry } from '../../../world/terrain/BenthicReef'
import { REEF_KIND, buildReefShape } from '../../../world/terrain/reefShapes'
import { ReefDwellers } from '../../../world/creatures/seaFauna/dwellers'
import type { SeaFrame } from '../../../world/creatures/seaFauna/family'
import { sandCircles } from '../../../world/creatures/seaFauna/puffers'
import { seaSkin } from '../../../world/creatures/seaFauna/skin'
import { DOLPHIN_POD, type TropicSeaPlan } from '../../../world/creatures/seaFauna/world'
import { closedPath, emptyPod, type Dweller, type DwellerPlan, type SwimSea } from '../../../world/creatures/swim/plan'
import { FaunaBatch } from '../../../world/creatures/worldFauna/batch'
import { randomStream } from '../../../world/creatures/worldFauna/sculpt'
import type { VignetteSet } from './set'

const SEA = 9, SIZE = 2048
const ground = (x: number, z: number) => .05 * Math.sin(x * .8 + 1) * Math.cos(z * .7) + .012 * Math.sin(x * 7 + 2 * Math.sin(z * 1.1))
  + 5 * THREE.MathUtils.smoothstep(-z, 7, 34) * (.5 + .5 * Math.sin(x * .19 + 2)) - 7 * THREE.MathUtils.smoothstep(-z, 40, 160)

/** At home all day: its outing is over before the picture starts. */
const settled = (seed: number, x: number, z: number): Dweller =>
  ({ seed, x, z, y: ground(x, z), path: closedPath([x, z, x + 1, z, x, z + 1], [1, 1, 1]), leaves: -1000, cycle: 1e7, scale: 1 })
const plan = (...dwellers: Dweller[]) => ({ seed: 1065, size: SIZE, sea: SEA, dwellers }) as unknown as DwellerPlan

const coral: readonly (readonly [number, number, number, number, number])[] = [
  [REEF_KIND.tableCoral, 1, .46, -2.6, -2.7], [REEF_KIND.staghornCoral, 2, .34, 2.4, -2.2], [REEF_KIND.brainCoral, 3, .4, 1.75, -1.15],
  [REEF_KIND.fanCoral, 4, .42, -1.75, -1.7], [REEF_KIND.tubeCoral, 5, .32, 3.3, -3.3], [REEF_KIND.anemoneCrown, 6, .26, -1.5, .35],
  [REEF_KIND.brainCoral, 7, .8, -4.6, -4.4], [REEF_KIND.tableCoral, 8, 1, 4.9, -6.2], [REEF_KIND.coralArch, 9, .7, -.7, -9.5], [REEF_KIND.staghornCoral, 10, .9, -7.6, -8.2],
]

export default {
  planet: 'archipelago',
  sun: { bearing: 140, height: 58 },
  eye: [.06, .75, 2.3], look: [-.02, .24, -.3], fov: 40,
  ground, fine: 5, sea: SEA, shadow: 5, at: 6.4,
  underwater: { daylight: .85, haze: .052, tint: 0x4fc6cf, deep: 0x0c5a78 },
  furnish({ camera, mobile, add }) {
    const group = new THREE.Group(), palette = seaSkin(mobile), batch = new FaunaBatch()
    const coat = { mobile, batch, palette, random: randomStream(1065) }
    const reef = new ReefDwellers(group, coat, mobile)
    const circles = drain(sandCircles({ group, coat, later: sculpt => sculpt() }))
    batch.build(group, palette.fur, palette.polished, !mobile)
    reef.built()
    const stone = createOpaqueStoneMaterial({ isPolyp: 1, roughBias: .25, name: 'benthic-polyp' })
    const placing = new THREE.Object3D()
    for (const [kind, seed, scale, x, z] of coral) {
      // The reef's stone is drawn in batches in the game and reads its place from one, so each piece is a batch of one.
      const geometry = solidGeometry(buildReefShape(kind, seed, 3), true), mesh = new THREE.InstancedMesh(geometry, stone, 1)
      placing.position.set(x, ground(x, z) - .04, z)
      placing.scale.setScalar(scale)
      placing.rotation.y = seed
      placing.updateMatrix()
      mesh.setMatrixAt(0, placing.matrix)
      mesh.frustumCulled = false
      mesh.castShadow = mesh.receiveShadow = true
      add(mesh, () => { geometry.dispose(); mesh.dispose() })
    }
    add(group, () => { batch.dispose(); palette.dispose(); stone.dispose() })
    const bed = { seed: 1065, size: SIZE, sea: SEA, oceanDepthAt: (x: number, z: number) => SEA - ground(x, z) } as unknown as SwimSea
    const sea: TropicSeaPlan = {
      sea: bed, bed, corals: [[{ x: 1.75, z: -1.15, radius: .6 }], []],
      dolphins: emptyPod(bed, DOLPHIN_POD), turtles: [],
      octopuses: plan(settled(11, -.62, .55)), eels: plan(settled(23, .5, -4.3)), puffers: plan(settled(7, 1.12, .32)),
    }
    const view = { x: 0, y: 0, z: 0, size: SIZE, reach: 1 }
    const frame: SeaFrame = { t: 0, dt: 0, now: 0, view, vehicles: [], people: [], bodies: [] }
    return (seconds, dt) => {
      view.x = camera.position.x
      view.y = camera.position.y
      view.z = camera.position.z
      frame.t = frame.now = seconds
      frame.dt = dt
      reef.update(frame, sea)
      circles.update(frame, sea, frame.people)
      batch.sync()
    }
  },
} satisfies VignetteSet
