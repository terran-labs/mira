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

/** A low vehicle blocks the bank before it touches down. Release the
 * footprint gradually as it climbs. The flight limit also applies on exit. */
export function roofHeight(x:number, y:number, z:number, size:number, cars:readonly WorldPerson[]) {
  let lift = 0
  for (let i=0;i<cars.length;i++) {
    const v = cars[i], dx = wrapDelta(x,v.x,size), dz = wrapDelta(z,v.z,size)
    if (dx*dx+dz*dz>32*32) continue
    const r = radius(v)
    const gap = Math.max(Math.hypot(dx,dz)-r-1.5,Math.abs(v.y-y)-r-2)
    const u = Math.min(1,Math.max(0,1-gap/3))
    lift = Math.max(lift,u*u*(3-2*u)*Math.max(4.3,Math.min(v.y-y,2)+r+1.8))
  }
  return lift
}

export type CoolGround = (x:number,z:number)=>boolean

// A car approaching either end of the walk can leave the birds waiting
// on their own side. Between the perches and the warm lip, turn that
// waiting line through a semicircle. A member always takes the shoulder
// of its assigned lane, even if the car stops or a viewer arrives halfway.
const perch = -1.25, middle = 2
function waitAt(bank:GlassBank, body:CreaturePose, cars:readonly WorldPerson[], size:number, side:number) {
  let forward = 0, back = 0, out = 0
  const along = (body.x-bank.x)*bank.hx+(body.z-bank.z)*bank.hz
  const across = (body.z-bank.z)*bank.hx-(body.x-bank.x)*bank.hz
  for (let i=0;i<cars.length;i++) {
    const v = cars[i], dx = wrapDelta(bank.x,v.x,size), dz = wrapDelta(bank.z,v.z,size)
    if (dx*dx+dz*dz>32*32) continue
    const r = radius(v)+.72, x = dx*bank.hx+dz*bank.hz
    const z = dz*bank.hx-dx*bank.hz
    // At the warm end the driver can brake and reverse while the birds
    // walk home. Let a full hull radius turn the normal by only 45 degrees.
    const angle = x<middle ? .5*Math.PI*Math.max(0,(x-perch)/(middle-perch))
      : .5*Math.PI+Math.atan((x-middle)/r)
    const nx = Math.cos(angle), nz = Math.sin(angle)
    const lateral = (z-across)*side
    const release = Math.max(0,(Math.abs(lateral)-r)*(1+Math.sign(lateral)*nz),(Math.abs(v.y-body.y)-r-1)*.65,
      (Math.hypot(v.vx ?? 0,v.vz ?? 0)-2)*4)
    // Project onto the tangent of the expanded hull. Combine components
    // independently so a change of the widest blocker cannot swap sides.
    const depth = r+(x-along)*nx+lateral*nz-release
    if (depth<=0) continue
    forward = Math.max(forward,depth*nx)
    back = Math.min(back,depth*nx)
    out = Math.max(out,depth*nz)
  }
  const alongStep = forward+back
  body.x += bank.hx*alongStep-bank.hz*side*out
  body.z += bank.hz*alongStep+bank.hx*side*out
}

// Test the whole step, with room for both feet and the chest. Fast
// incoming traffic still meets the soft shield when a bird is grounded.
function clear(x:number,z:number,y:number,ox:number,oz:number,cars:readonly WorldPerson[],size:number) {
  const dx = x-ox, dz = z-oz, length2 = dx*dx+dz*dz
  for (let i=0;i<cars.length;i++) {
    const v = cars[i], vx = wrapDelta(ox,v.x,size), vz = wrapDelta(oz,v.z,size)
    if (vx*vx+vz*vz>32*32 || Math.hypot(v.vx ?? 0,v.vz ?? 0)>=SHIELD_FAST_SPEED) continue
    const r = radius(v)+.5
    if (Math.abs(v.y-y)>r+1) continue
    const toward = vx*dx+vz*dz
    // A car can appear already over a bird. Allow a short step if its
    // nearest point to the car is the start. A new arrival or a zero step
    // cannot use this exception to settle inside the footprint.
    if (vx*vx+vz*vz<r*r) {
      if (!length2 || toward>0) return false
      continue
    }
    const t = length2 ? Math.min(1,Math.max(0,toward/length2)) : 0
    if ((vx-t*dx)**2+(vz-t*dz)**2<r*r) return false
  }
  return true
}

function allowed(x:number,z:number,body:CreaturePose,ox:number,oz:number,cars:readonly WorldPerson[],
  size:number,cool?:CoolGround) {
  if (!clear(x,z,body.y,ox,oz,cars,size)) return false
  if (!cool) return true
  if (!cool(x,z)) return false
  for (let i=0;i<body.feet.length;i++) {
    const foot = body.feet[i]
    if (!cool(x+(foot.x-body.x),z+(foot.z-body.z))) return false
  }
  return true
}

/** The clock supplies the desired pose. Budget the actual 3D step from
 * the last pose, including a hop, a change of slope or a sudden obstruction.
 * Search around a blocked step, never jump to the far end of a vehicle. */
export function walkClear(bank:GlassBank, body:CreaturePose, ground:CreatureGround,
  cars:readonly WorldPerson[], size:number, ox:number,oy:number,oz:number, budget:number, lane:number, cool?:CoolGround) {
  const initial = !Number.isFinite(budget)
  const planX = body.x, planZ = body.z
  // The first search must have the same bearing for a reused frame and
  // a new one. Only subsequent strides start from a previous print.
  if (initial) { ox=planX; oz=planZ }
  waitAt(bank,body,cars,size,lane<0 ? -1 : 1)
  const targetX = body.x, targetZ = body.z
  body.x=planX; body.z=planZ
  const base = ground(body.x,body.z)
  const height = body.y-base
  let dx = targetX-ox, dz = targetZ-oz
  const length = Math.hypot(dx,dz)
  let x = targetX, z = targetZ
  if (length>budget) { x = ox+dx*budget/length; z = oz+dz*budget/length }
  if (!allowed(x,z,body,initial?x:ox,initial?z:oz,cars,size,cool)) {
    // At first sight a parked car can cover the planned start. In motion
    // every candidate stays within one stride, even if two cars trade places.
    let best = Infinity
    const heading = Math.atan2(dz,dx)
    const rings = initial ? 24 : 1
    for (let k=1;k<=rings && best===Infinity;k++) {
      const distance = initial ? k*.5 : budget
      for (let i=0;i<24;i++) {
        const a = heading+i*Math.PI/12
        const px = ox+distance*Math.cos(a)
        const pz = oz+distance*Math.sin(a)
        const score = (targetX-px)**2+(targetZ-pz)**2
        if (score>=best || !allowed(px,pz,body,initial?px:ox,initial?pz:oz,cars,size,cool)) continue
        best=score; x=px; z=pz
      }
    }
    if (best===Infinity) { x=ox; z=oz }
  }
  let y = x===body.x && z===body.z ? body.y : ground(x,z)+height
  if (!initial) {
    // Reserve enough travel for height. Resample after shortening a
    // horizontal stride, then spend only the remainder on a rise or fold.
    const distance = Math.hypot(x-ox,y-oy,z-oz)
    if (distance>budget) {
      const k = budget/distance
      x = ox+(x-ox)*k
      z = oz+(z-oz)*k
      // The last few millimetres can put a toe back over the hot edge.
      if (cool && !allowed(x,z,body,ox,oz,cars,size,cool)) { x=ox; z=oz }
      const rise = Math.sqrt(Math.max(0,budget*budget-(x-ox)**2-(z-oz)**2))
      y = Math.max(oy-rise,Math.min(oy+rise,ground(x,z)+height))
    }
  }
  dx=x-body.x; dz=z-body.z
  body.x=x; body.y=y; body.z=z
  if (!dx && !dz) return
  for (let i=0;i<body.feet.length;i++) {
    const foot = body.feet[i]
    foot.y += ground(foot.x+dx,foot.z+dz)-ground(foot.x,foot.z)
    foot.x += dx
    foot.z += dz
  }
}
