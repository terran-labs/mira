import { Group } from 'three/webgpu'
import type { Detail, Ground } from './metalwork'
import type { flightAt, hopperAt } from './schedule'
import { towers, type PortSite } from './site'
import { buildShuttle } from './shuttle'
import { buildPort } from './tower'

export type Flight = ReturnType<typeof flightAt>
export type Hopper = ReturnType<typeof hopperAt>

/** Ground and motion share the same local frame. The hopper has its own
 * root because it may be in a different image of the wrapping world. */
export function buildWatch(site: PortSite, detail: Detail, ground: Ground) {
  const root = new Group()
  const rigs = towers.map(i => {
    const { x, y, z } = site.mounts[i]
    const rig = buildPort(detail, (u, v) => ground(u + x, v + z) - y, i ? 1 : -1)
    rig.root.position.set(x, y, z)
    root.add(rig.root)
    return rig
  })
  const hopper = buildShuttle(detail)
  return {
    root, rigs, hopper,
    fly(ships: readonly Flight[], daylight: number) {
      for (const i of towers) {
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
