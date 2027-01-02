import { wrapDelta, wrapDistance } from '../../../shared/wrap'
import { curveParam } from '../curveParam'
import type { HeightSampler } from '../terrain/sampler'
import type { TrafficPlan } from './plan'

export interface Beacon { x: number; z: number; height: number }

/** Required altitude on a radial line at distance d. Use the same sphere
 * as the ground camera, including the sideways spread of a tall object. */
export function skyHeight(ground: HeightSampler, heading: number, d: number, margin: number) {
  const pad = ground.data.riftStart!
  const eye = ground.heightAt(pad.x,pad.z) + 2
  const inv = 2 * Math.sqrt(Math.PI) * curveParam.value / ground.data.size
  const dx = -Math.sin(heading), dz = -Math.cos(heading)
  let slope = -.12
  for (let r=6; r<d; r+=3) {
    const h = ground.heightAt(pad.x+dx*r,pad.z+dz*r)
    const tangent = inv ? ((1+h*inv)*Math.cos(r*inv)-(1+eye*inv))/((1+h*inv)*Math.sin(r*inv)) : (h-eye)/r
    slope = Math.max(slope,tangent)
  }
  slope += margin
  if (!inv) return eye+d*slope
  const divisor = Math.cos(d*inv)-slope*Math.sin(d*inv)
  return divisor > 0 ? ((1+eye*inv)/divisor-1)/inv : Infinity
}

/** Town-local coordinates keep the relay in the existing solid batch.
 * Only choose a ridge in the same wrapped image as the town and pad. */
export function skyline(ground: HeightSampler, plan: TrafficPlan, blocked: (x:number,z:number,r:number)=>boolean,
  heading = ground.data.riftStart?.heading): Beacon | undefined {
  const {riftStart:pad,size} = ground.data
  if (!pad || heading === undefined) return
  const {town} = plan
  const tx = wrapDelta(pad.x,town.x,size), tz = wrapDelta(pad.z,town.z,size)
  const range = Math.hypot(tx,tz)
  if (range && -(tx*Math.sin(heading)+tz*Math.cos(heading)) > .98*range) {
    const height = skyHeight(ground,Math.atan2(-tx,-tz),range,.07)-town.y
    if (height <= 210) return {x:0,z:0,height:Math.max(151,height)}
  }
  const c=Math.cos(town.yaw), s=Math.sin(town.yaw)
  // Prefer a ridge beyond the pad exit. Only widen the search when
  // the normal band has no clear site within the mast height limit.
  for (const [near,far,step] of [[144,272,16],[88,348,8]]) for (const angle of [-.08,.08,0,-.16,.16,-.21,.21]) {
    const a=heading+angle
    for (let d=near;d<=far;d+=step) {
      const x=-d*Math.sin(a), z=-d*Math.cos(a)
      const u=x-tx, v=z-tz
      if (Math.max(Math.abs(u),Math.abs(v))>=size/2-16 || Math.hypot(u,v)<180) continue
      const px=pad.x+x,pz=pad.z+z
      if (blocked(px,pz,10) || wrapDistance(px,pz,plan.port.x,plan.port.z,size)<140 ||
          wrapDistance(px,pz,plan.townPad.x,plan.townPad.z,size)<32 ||
          plan.points.some(p=>wrapDistance(px,pz,p.x,p.z,size)<25)) continue
      const y=ground.heightAt(px,pz)
      const height=Math.max(25,skyHeight(ground,a,d,.14)-y)
      if (height<=65)
        return {x:c*u-s*v,z:s*u+c*v,height}
    }
  }
}
