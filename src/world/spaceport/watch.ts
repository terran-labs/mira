import { drain } from '../../core/sliced'
import { Group, type Object3D } from 'three/webgpu'
import type { Detail, Ground } from './metalwork'
import type { flightAt, hopperAt } from './schedule'
import { towers, type PortSite } from './site'
import { buildShuttle } from './shuttle'
import { portSteps, type buildPort } from './tower'

export type Flight = ReturnType<typeof flightAt>
export type Hopper = ReturnType<typeof hopperAt>

/** Ground and motion share the same local frame. The hopper has its own
 * root because it may be in a different image of the wrapping world. */
export function buildWatch(site: PortSite, detail: Detail, ground: Ground) {
  return drain(watchSteps(site, detail, ground))
}

export function* watchSteps(site: PortSite, detail: Detail, ground: Ground, partial?: Set<Object3D>, boarding = false) {
  const root = new Group()
  const rigs: ReturnType<typeof buildPort>[] = []
  for (const i of towers) {
    const { x, y, z } = site.mounts[i]
    const rig = yield* portSteps(detail, (u, v) => ground(u + x, v + z) - y, i ? 1 : -1, partial, boarding)
    rig.root.position.set(x, y, z)
    root.add(rig.root)
    rigs.push(rig)
    yield
  }
  const hopper = buildShuttle(detail)
  partial?.add(hopper)
  yield
  return {
    root, rigs, hopper,
    fly(ships: readonly Flight[], daylight: number, passenger = -1) {
      const next = ships[0].age < 300 && (ships[1].age >= 300 || ships[0].age > ships[1].age) ? 0 : 1
      rigs[0].board?.(rigs[0].tower, next, Math.ceil(300 - ships[next].age))
      for (const i of towers) {
        rigs[i].showBay(i, ships[i].age, i === passenger)
        rigs[i].ship.visible = ships[i].present
        rigs[i].applyPose(ships[i], daylight)
        rigs[i].ship.position.x=ships[i].x
        rigs[i].ship.rotation.set(ships[i].pitch,ships[i].yaw,0,'YXZ')
      }
    },
    cross(p: Hopper) {
      hopper.position.set(p.x, p.y, p.z)
    },
  }
}
