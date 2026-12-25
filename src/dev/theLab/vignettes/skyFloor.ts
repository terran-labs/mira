/** The whales' sky floor (#1089): the planets laid out in glowing stones on the Tropic's deep bed, a whale shark over them. */
import { Vector3 } from 'three/webgpu'
import { SkyFloor } from '../../../world/seabed/skyFloor/SkyFloor'
import { WhaleSharks } from '../../../world/water/whaleSharks/WhaleSharks'
import { emptyPlan } from '../../../world/water/whaleSharks/plan'
import type { VignetteSet } from './set'

const SEA = 46, RADIUS = 30
const ground = (x: number, z: number) => .16 * Math.sin(x * .21 + 1) * Math.cos(z * .17) + .03 * Math.sin(x * 1.3 + Math.sin(z * .6))
  + 16 * Math.min(1, Math.max(0, (Math.hypot(x, z) - 50) / 90)) ** 2

export default {
  planet: 'archipelago',
  sun: { bearing: 20, height: 62 },
  // Early afternoon, when most of the planets are up and so most of the stones are out.
  hour: 13,
  eye: [5, 11.5, 33], look: [-.5, 1.2, -1], fov: 44,
  ground, fine: 34, sea: SEA, shadow: 40, at: 2,
  underwater: { daylight: .3, haze: .013, tint: 0x2a8fb4, deep: 0x05304f },
  furnish({ scene, camera, free }) {
    const floor = new SkyFloor(scene)
    free(() => floor.dispose())
    floor.place({ x: 0, z: 0, y: 0, depth: SEA, relief: 0, crowded: 0 }, { seed: 1089, size: 2048, recipe: 'archipelago', sea: SEA, heightAt: ground }, RADIUS)
    const sharks = new WhaleSharks(scene, {
      plan: () => emptyPlan({ seed: 1, size: 2048, sea: SEA }), roomTime: () => 0,
      eye: (out: Vector3) => out.copy(camera.position), people: () => [], towed: () => false, game: {},
    }, null)
    free(() => sharks.dispose())
    return seconds => {
      floor.update(camera.position, SEA)
      sharks.stage([{ x: -5.5, y: 9.6, z: 3, length: 13, yaw: Math.PI * .62, tail: seconds * .88, speed: .6, activity: .5, spotSeed: 717, glowSeed: 4171 }], 3)
    }
  },
} satisfies VignetteSet
