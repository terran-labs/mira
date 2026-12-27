import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import type { CreatureGround, CreaturePose } from '../pose'
import { SHIELD_DEFAULT_VEHICLE_RADIUS } from '../shield'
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
    if (dx*dx+dz*dz>32*32 || passing(v)) continue
    const r = radius(v)
    if (Math.abs(v.y-y)>r+3) continue
    const u = Math.min(1,Math.max(0,(r+3.5-Math.hypot(dx,dz))/2))
    lift = Math.max(lift,u*u*(3-2*u)*Math.max(4.3,v.y-y+r+1.8))
  }
  return lift
}

/** A planted foot stays planted. Divert the whole short lane sideways, including its
 * turn and a passing hop. Extend each end of the blocked interval until it clears
 * every parked hull, so two adjacent vehicles cannot push a walker into each other. */
export function clearLane(bank:GlassBank, side:number, body:CreaturePose, ground:CreatureGround,
  cars:readonly WorldPerson[], size:number) {
  let left = side, right = side
  for (let pass=0;pass<cars.length;pass++) {
    let changed = false
    for (let i=0;i<cars.length;i++) {
      const v = cars[i], dx = wrapDelta(bank.x,v.x,size), dz = wrapDelta(bank.z,v.z,size)
      if (dx*dx+dz*dz>32*32 || passing(v)) continue
      const r = radius(v)+.78 // turn of the last two steps, plus the folded tail
      if (Math.abs(v.y-body.y)>r+2) continue
      const along = dx*bank.hx+dz*bank.hz
      const end = Math.max(-1.5-along,along-5.5,0)
      if (end>=r) continue
      const w = Math.sqrt(r*r-end*end), across = dz*bank.hx-dx*bank.hz
      if (left>across-w && left<across+w) { left=across-w-Math.max(0,across-side)*.68; changed=true }
      if (right>across-w && right<across+w) { right=across+w+Math.max(0,side-across)*.68; changed=true }
    }
    if (!changed) break
  }
  if (left===side && right===side) return
  const offset = side-left<right-side ? left-side : right-side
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
}
