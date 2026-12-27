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

/** Shift the short walk as a unit. A car moving across a lane can leave
 * the bird on either side of its centre. Give it a way around the end too,
 * using the cool end of the walk as its bearing, never the last frame.
 * A visitor arriving during the stop can reconstruct that same detour. */
export function clearLane(bank:GlassBank, side:number, body:CreaturePose, ground:CreatureGround,
  cars:readonly WorldPerson[], size:number, hop:number) {
  // Bound the five tracks at the dust and at the warm end.
  // Reserve the bend and the tail, plus the current excursion of a shared hop.
  const start = .25+Math.min(0,hop), finish = 3.6+Math.max(0,hop)
  let along = 0, across = 0, largest = 0, first = Infinity
  for (let i=0;i<cars.length;i++) {
    const v = cars[i], dx = wrapDelta(bank.x,v.x,size), dz = wrapDelta(bank.z,v.z,size)
    if (dx*dx+dz*dz>32*32) continue
    const r = clearance(v,body.y)
    const x = dx*bank.hx+dz*bank.hz, z = dz*bank.hx-dx*bank.hz-side
    if (!r || x<=start-r || x>=finish+r || Math.abs(z)>=r+spacing(z,r)) continue
    // The widest obstruction sets the bearing. Resolve ties by room identity.
    if (r<largest || (r===largest && v.id>=first)) continue
    largest = r
    first = v.id
    along = .85-x
    across = -z
    if (!along && !across) along = -1
  }
  if (!largest) return
  // Intersect the bearing with each expanded hull. The connected interval
  // containing the original lane ends at the first clear place on that ray.
  let shift = 0
  for (let pass=0;pass<cars.length;pass++) {
    const prior = shift
    for (let i=0;i<cars.length;i++) {
      const v = cars[i], dx = wrapDelta(bank.x,v.x,size), dz = wrapDelta(bank.z,v.z,size)
      if (dx*dx+dz*dz>32*32) continue
      const r = clearance(v,body.y)
      if (!r) continue
      const x = dx*bank.hx+dz*bank.hz, z = dz*bank.hx-dx*bank.hz-side
      const left = x-finish-r, right = x-start+r
      // Keep the five tracks distinct where they fan out on one flank.
      const spare = spacing(z,r)
      const lower = z-r-(z>0 ? spare : 0), upper = z+r+(z<0 ? spare : 0)
      if ((!along && (left>=0 || right<=0)) || (!across && (lower>=0 || upper<=0))) continue
      const enterX = along ? (along>0 ? left : right)/along : -Infinity
      const exitX = along ? (along>0 ? right : left)/along : Infinity
      const enterZ = across ? (across>0 ? lower : upper)/across : -Infinity
      const exitZ = across ? (across>0 ? upper : lower)/across : Infinity
      const enter = Math.max(enterX,enterZ), exit = Math.min(exitX,exitZ)
      if (enter<shift && exit>shift) shift = exit
    }
    if (shift===prior) break
  }
  if (!shift) return
  const dx = (bank.hx*along-bank.hz*across)*shift
  const dz = (bank.hz*along+bank.hx*across)*shift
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

function spacing(z:number,r:number) {
  return .68*Math.max(0,Math.min(Math.abs(z),2*r-Math.abs(z)))
}

// Full clearance before braking, yielding to the ground shield for fast impacts.
function clearance(v:WorldPerson,y:number) {
  const r = radius(v)+.78
  if (Math.abs(v.y-y)>r+2) return 0
  const speed = Math.hypot(v.vx ?? 0,v.vz ?? 0)
  return r*Math.max(0,Math.min(1,2*(1-speed/SHIELD_FAST_SPEED)))
}
