import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { PAD_X, PAD_Y, PAD_Z } from './shuttle'
import { crossingPoint, flightAt, liftWeight, type FlightSite, type SitePoint } from './schedule'
import type { HeightSampler } from '../terrain/sampler'
import { skyHeight } from '../riftTraffic/skyline'

export interface PortSite extends FlightSite {
  origin: SitePoint
  size: number
  yaw: number
}

export const towers = [0, 1] as const

export function canyonCrossing(site: PortSite, ground: HeightSampler) {
  const pad=ground.data.riftStart
  if (!pad) return
  const {size,yaw,origin}=site
  const c=Math.cos(yaw), s=Math.sin(yaw)
  const local=(x:number,z:number,y=0)=>({x:c*x-s*z,z:s*x+c*z,y})
  const d=280, a=pad.heading+.075
  const x=pad.x-d*Math.sin(a), z=pad.z-d*Math.cos(a)
  const height=skyHeight(ground,a,d,.19)
  if (!Number.isFinite(height)) return
  const gate=local(wrapDelta(origin.x,x,size),wrapDelta(origin.z,z,size),Math.max(site.cruiseY,height-origin.y))
  const landing=canonical(site,site.town)
  const back=local(wrapDelta(x,landing.x,size),wrapDelta(z,landing.z,size))
  const town={x:gate.x+back.x,y:site.town.y,z:gate.z+back.z}
  const tangent=local(165*Math.cos(a),-165*Math.sin(a))
  if (tangent.x*town.x+tangent.z*town.z>0) { tangent.x*=-1; tangent.z*=-1 }
  site.crossing={town,gate,tangent}
  // Sample both return routes before preparing the visibility bounds.
  for (const destination of site.pads) {
    const n=Math.ceil((Math.hypot(back.x,back.z)+Math.hypot(gate.x,gate.z)+240)/2)
    for (let i=0;i<=n;i++) {
      const q=canonical(site,{...crossingPoint(site,destination,i/n),y:0})
      gate.y=Math.max(gate.y,ground.heightAt(q.x,q.z)+65-origin.y)
    }
  }
  // Higher and farther out than the shuttle. The nose points downrange
  // at the port, including when the shortest approach crosses a tile edge.
  const reach=350
  const high=skyHeight(ground,pad.heading,reach,.19)-origin.y
  if (Number.isFinite(high)) site.entry=local(
    wrapDelta(origin.x,pad.x-reach*Math.sin(pad.heading),size),
    wrapDelta(origin.z,pad.z-reach*Math.cos(pad.heading),size),
    Math.max(high,gate.y+48))
  let lift=0
  for (const i of towers) {
    const mount=site.mounts[i]
    for (let tick=-359;tick<=-130;tick++) {
      const age=tick/10
      const f=flightAt((i?180:0)+age,i,site)
      const q=canonical(site,{x:mount.x+f.x,y:f.y,z:mount.z+f.z})
      const deficit=ground.heightAt(q.x,q.z)+38-q.y
      if (deficit>0) lift=Math.max(lift,deficit/liftWeight(age))
    }
  }
  site.approachLift=lift
}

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
