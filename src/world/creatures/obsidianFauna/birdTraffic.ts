import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import type { CreatureGround, CreaturePose } from '../pose'
import { SHIELD_DEFAULT_VEHICLE_RADIUS, SHIELD_FAST_SPEED } from '../shield'
import type { GlassBank } from './glassBank'

/** Below walking speed the birds make room. Only moving vehicles meet a ground shield. */
export function passing(v:WorldPerson) {
  return (v.vx ?? 0)**2+(v.vz ?? 0)**2 >= 1
}

function radius(v:WorldPerson) {
  const box = v.beam && v.long ? Math.hypot(v.beam,Math.max(v.long,v.nose ?? 0,v.tail ?? 0)) : 0
  return Math.max(box,v.hull || v.radius || SHIELD_DEFAULT_VEHICLE_RADIUS)
}

/** Stay aloft if a driver parks under a perch. Climb before the leading edge reaches the roof. */
export function roofHeight(x:number, y:number, z:number, size:number, cars:readonly WorldPerson[]) {
  let lift = 0
  for (let i=0;i<cars.length;i++) {
    const v = cars[i], dx = wrapDelta(x,v.x,size), dz = wrapDelta(z,v.z,size)
    // A roof under the landing site remains solid on both sides of the shield threshold.
    if (dx*dx+dz*dz>32*32) continue
    const r = radius(v)
    if (Math.abs(v.y-y)>r+3) continue
    const u = Math.min(1,Math.max(0,(r+3.5-Math.hypot(dx,dz))/2))
    lift = Math.max(lift,u*u*(3-2*u)*Math.max(4.3,v.y-y+r+1.8))
  }
  return lift
}

/** Each hull blocks one interval of the bank, including the turn and hop.
 * Start from the last clear lane, not the middle of the walk. While a driver
 * creeps across it, the bird must never choose the other side through the car.
 * Join intersecting intervals before picking an edge, regardless of car order. */
export function clearLane(bank:GlassBank, side:number, body:CreaturePose, ground:CreatureGround,
  cars:readonly WorldPerson[], size:number, previous=side, dt=0) {
  let left = previous, right = previous, low = -Infinity, high = Infinity
  for (let pass=0;pass<cars.length;pass++) {
    const beforeLeft = left, beforeRight = right
    for (let i=0;i<cars.length;i++) {
      const v = cars[i], dx = wrapDelta(bank.x,v.x,size), dz = wrapDelta(bank.z,v.z,size)
      if (dx*dx+dz*dz>32*32) continue
      const r = radius(v)+.78 // turn of the last two steps, plus the folded tail
      if (Math.abs(v.y-body.y)>r+2) continue
      // Slow arrivals need the full lane before they brake. Fast impacts
      // are handled by the ordinary ground shield and the agreed hop.
      const speed = Math.hypot(v.vx ?? 0,v.vz ?? 0)
      if (speed>=SHIELD_FAST_SPEED) continue
      const along = dx*bank.hx+dz*bank.hz, across = dz*bank.hx-dx*bank.hz
      const end = Math.max(-1.5-along,along-5.5,0)
      // A tangent at 45 degrees keeps the approach continuous even where
      // the derivative of a circular end cap would be infinite.
      const w = Math.min(r,Math.SQRT2*r-end)*Math.min(1,2*(1-speed/SHIELD_FAST_SPEED))
      if (w<=0) continue
      // Keep neighbouring tracks separate, tapering back to their own lanes.
      const extra = .68*Math.max(0,Math.min(Math.abs(across-side),2*w-Math.abs(across-side)))
      const a = across-w-(across>side ? extra : 0)
      const b = across+w+(across<side ? extra : 0)
      if (a<right && b>left) {
        left = Math.min(left,a)
        right = Math.max(right,b)
      } else if (b<=previous) low = Math.max(low,b)
      else if (a>=previous) high = Math.min(high,a)
    }
    if (left===beforeLeft && right===beforeRight) break
  }
  // A moving edge carries the lane with it. When it opens, walk back only
  // through the free interval, even if another vehicle is still in the way.
  const home = Math.max(low,Math.min(high,side))
  const stride = 1.4*dt
  const lane = left<right ? (previous-left<right-previous ? left : right)
    : Math.max(previous-stride,Math.min(previous+stride,home))
  if (lane===side) return side
  const offset = lane-side
  const dx = -bank.hz*offset, dz = bank.hx*offset
  body.y += ground(body.x+dx,body.z+dz)-ground(body.x,body.z)
  body.x += dx
  body.z += dz
  for (let i=0;i<body.feet.length;i++) {
    const foot = body.feet[i]
    foot.y += ground(foot.x+dx,foot.z+dz)-ground(foot.x,foot.z)
    foot.x += dx
    foot.z += dz
  }
  return lane
}
