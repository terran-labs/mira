import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { PAD_X, PAD_Y, PAD_Z } from './shuttle'
import type { FlightSite, SitePoint } from './schedule'

export interface PortSite extends FlightSite {
  origin: SitePoint
  size: number
  yaw: number
}

export const towers = [0, 1] as const

/** Local +Z faces the arriving road. The turning loop continues down the
 * middle. Both pads sit outboard so a hopper never parks in traffic. */
export function portSite(origin: SitePoint, yaw: number, size: number, landing: SitePoint,
  cruiseAltitude: number): PortSite {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const dx = wrapDelta(origin.x, landing.x, size), dz = wrapDelta(origin.z, landing.z, size)
  const town = { x: c * dx - s * dz, y: landing.y - origin.y, z: s * dx + c * dz }
  const mount = (side: number) => ({ x: side * 32, y: 0, z: 12 })
  const pad = (side: number) => ({ x: mount(side).x + side * PAD_X, y: PAD_Y, z: mount(side).z + PAD_Z })
  return {
    origin, yaw, size, town, cruiseY: cruiseAltitude - origin.y,
    mounts: [mount(-1), mount(1)], pads: [pad(-1), pad(1)],
  }
}

export function canonical(site: PortSite, p: SitePoint) {
  const { origin, yaw, size } = site
  const c = Math.cos(yaw), s = Math.sin(yaw)
  return {
    x: wrapCoord(origin.x + c * p.x + s * p.z, size), y: origin.y + p.y,
    z: wrapCoord(origin.z - s * p.x + c * p.z, size),
  }
}
