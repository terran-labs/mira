import type { WorldPerson } from '../../people'
import { smooth } from '../worldFauna/sculpt'
import { inlets, local, point, type Beach } from './beach'
import { elder, type Visit } from './visit'
import type { MonkPose } from './model'

const pi = Math.PI
export const loop = 96
const ease = (t:number, a:number, b:number) => smooth(t,a,b)
const hold = (t:number, a:number, b:number, c:number, d:number) => ease(t,a,b)-ease(t,c,d)
const cycle = (now:number, period:number) => now - period*Math.floor(now/period)

export function resting(): MonkPose {
  return { headYaw:0,headPitch:0,headRoll:0,blink:0,bend:0,stroke:0,strokePhase:0,arch:0,
    hump:0,humpPhase:0,foreL:0,foreR:0,scratch:0,yawn:0,submerged:0,fan:0,buoyancy:0,sand:0 }
}

function asleep(p: MonkPose, amount:number) {
  p.blink += (1-p.blink)*amount
  p.headYaw += (.32-p.headYaw)*amount
  p.headPitch += (.32-p.headPitch)*amount
  p.foreR += (1-p.foreR)*amount
}

// The hips draw up while the chest is planted, then release. The nose
// leads the ripple by a quarter turn, also on the smaller, quicker pup.
function haul(p: MonkPose, distance:number, moving:number, step=.52) {
  const phase = distance*2*pi/step
  p.humpPhase = phase
  p.hump = moving
  p.foreL = p.foreR = moving*(.11+.09*Math.sin(phase))
  return distance - moving*.72*Math.sin(phase)*step/(2*pi)
}

function onSand(p: MonkPose, t:number, pup:boolean) {
  const turn = hold(t,34,37,44,47.8)
  const walk = hold(t,15,16.5,19.5,21) + hold(t,37,38,42,44)
  const progress = hold(t,15,21,37,44)
  const u = haul(p,1.6*progress,walk,pup?.29:.53)-.8
  const roll = hold(t,7,9.5,11.5,14)
  p.headPitch = -.11-.36*roll-.08*Math.sin(t*1.4)
  p.headYaw = (pup?-.47:.39)*hold(t,4,6,14,16)
  p.foreL += .98*smooth(roll,0,.65)
  p.foreR += .61*roll
  p.fan = roll*.75
  p.arch = roll*.3
  p.blink = .75*roll
  p.yawn = hold(t,4,5.8,6,7.4)
  asleep(p,1-hold(t,2,4,46,48))
  return {u,v:-(pup?.13:.26)*roll,heading:-pi*turn,roll:-1.95*roll}
}

function visitElder(p: MonkPose, now:number, visit?: Visit) {
  const t = cycle(now,48), age = visit ? now-visit.start : -1
  const out = { ...elder,heading:.64,roll:0 }
  const awake = hold(t,14,17,30,34)
  const scratch = hold(t,16,17,21,22)
  p.foreR = scratch*(.86+.11*Math.cos(9*t))
  p.headPitch = -.36*awake
  p.headYaw = .3*scratch
  p.yawn = hold(t,23,25.4,25.9,27)
  p.sand = ease(t,28,29.1)
  p.foreR += .55*hold(t,27.7,28.4,28.5,29.3)
  asleep(p,1-awake)
  if (!visit || age<0 || age>=42) return out
  const attend = hold(age,0,2,39,42)
  const du = visit.u-elder.u, dv = visit.v-elder.v, far = Math.hypot(du,dv)
  const face = Math.atan2(dv,du)
  const walking = hold(age,2,3,13,14)+hold(age,27,28,38,39)
  const distance = far*hold(age,2,14,27,39)
  const travel = (walking ? haul(p,distance,walking) : distance)/Math.max(.001,far)
  p.foreR *= 1-attend*(1-walking)
  out.u += du*travel
  out.v += dv*travel
  const swivel = visit.turn-face
  const toCar = Math.atan2(Math.sin(swivel),Math.cos(swivel))
  out.heading += (face-.64)*attend + toCar*hold(age,12,15,24,27) - pi*hold(age,24,27,39,42)
  const sneeze = hold(age,16,16.18,16.26,16.83)
  p.blink += (sneeze-p.blink)*attend
  p.headYaw += (.26*Math.sin(age*1.75)-p.headYaw)*attend
  p.headPitch += (-.66+.54*walking+.93*sneeze-p.headPitch)*attend
  p.yawn += (sneeze-p.yawn)*attend
  p.sand *= 1-attend
  asleep(p,hold(age,18,20,23,24.6))
  return out
}

/** One crossing in each direction. Stop long enough in deep water to
 * drop the tail and sleep upright before pushing off with both fins. */
function crossing(p: MonkPose, b:Beach, now:number) {
  const t = cycle(now,48), back = cycle(now,loop)>=48
  const along = ease(t,17,20)*.5 + ease(t,26,29)*.5
  const u = inlets[0] + (inlets[1]-inlets[0])*(back ? 1-along : along)
  const land = hold(t,3,10,36,43)
  const water = hold(t,8,18,28,38)
  const v = -haul(p,5*land,hold(t,3,4,8,10)+hold(t,36,38,42,43)) - (b.offshore-5)*water
  const heading = -pi/2 + pi*(back?-1:1)*(.5*ease(t,16,19)+.5*ease(t,27,30)-ease(t,43,47))
  p.stroke = hold(t,7,10,19,21)+hold(t,25,27,36,39)
  p.strokePhase = 5.5*t
  p.fan = p.stroke
  p.blink = hold(t,19,21,25,26)
  p.headPitch = -.23+.14*p.stroke
  return {u,v,heading,roll:.39*p.stroke*Math.sin(t), upright:hold(t,19,21,25,27), dive:hold(t,13,20,26,33)}
}

function resetPose(p: MonkPose): MonkPose {
  p.headYaw = 0; p.headPitch = 0; p.headRoll = 0; p.blink = 0; p.bend = 0; p.stroke = 0; p.strokePhase = 0; p.arch = 0
  p.hump = 0; p.humpPhase = 0; p.foreL = 0; p.foreR = 0; p.scratch = 0; p.yawn = 0; p.submerged = 0; p.fan = 0; p.buoyancy = 0; p.sand = 0
  return p
}

type Ground = (x:number,z:number)=>number
/** Real-time obstacle check: true when a seal of `radius` centred at `(worldX, worldZ)` clears rocks, cliffs, and caverns (#1738). */
export type MonkObstacleCheck = (worldX: number, worldZ: number, radius: number) => boolean

/** Smoothly steer seals out of solid rocks, boulders, and cliffs without single-frame ring-snap jumps (#1738). */
function clearObstacle(
  b: Beach,
  u: number,
  v: number,
  heading: number,
  radius: number,
  solidClear: MonkObstacleCheck,
): { u: number; v: number } {
  const pt0 = point(b, u, v)
  if (solidClear(pt0.x, pt0.z, radius)) return { u, v }

  const maxPush = 8.0
  const isClearAt = (cu: number, cv: number) => {
    const pt = point(b, cu, cv)
    return solidClear(pt.x, pt.z, radius)
  }
  const exitDistAlong = (dx: number, dy: number): number => {
    let hi = -1
    for (let d = 0.25; d <= maxPush; d += 0.25) {
      if (isClearAt(u + dx * d, v + dy * d)) { hi = d; break }
    }
    if (hi < 0) return maxPush
    let lo = Math.max(0, hi - 0.25)
    for (let it = 0; it < 5; it++) {
      const mid = (lo + hi) * 0.5
      if (isClearAt(u + dx * mid, v + dy * mid)) hi = mid
      else lo = mid
    }
    return hi
  }

  // Smooth perpendicular bias: seaward (-v) when moving horizontally, sideways (+u) when moving vertically,
  // so approaching any obstacle dead-center arcs smoothly around it instead of flipping or jumping.
  const ch = Math.cos(heading), sh = Math.sin(heading)
  const bxRaw = sh * sh, byRaw = -ch * ch
  const bm = Math.hypot(bxRaw, byRaw) || 1
  const bx = bxRaw / bm, by = byRaw / bm

  const rays = 24
  let sx = 0, sy = 0
  for (let k = 0; k < rays; k++) {
    const a = (k * 2 * pi) / rays
    const dx = Math.cos(a), dy = Math.sin(a)
    const d = exitDistAlong(dx, dy)
    const w = Math.exp(-d * 0.35) * (1 + 0.9 * (dx * bx + dy * by))
    sx += dx * w
    sy += dy * w
  }
  const mag = Math.hypot(sx, sy)
  if (mag < 1e-6) return { u, v }
  const nx = sx / mag, ny = sy / mag
  const push = exitDistAlong(nx, ny)
  if (push < maxPush || isClearAt(u + nx * push, v + ny * push)) return { u: u + nx * push, v: v + ny * push }
  return { u, v }
}

// The pair shares a bed even when the pup rides. Their rolls and hauls
// span [-1.08, .8] along the beach and [-.26, 1.73] inland.
const bedU = (-1.08+.8)/2, bedV = (-.26+1.73)/2
const halfU = .8-bedU, halfV = 1.73-bedV
const sealRadius = 1.15
const spareSand = bedU-halfU-elder.u-2*sealRadius
const sidestepSpeed = 3.3 // m/s, about one and a half adult lengths each second

function clearance(d:number, radius:number, closing:number) {
  const wanted = Math.max(0,radius-d)
  // Don't race ahead of an oncoming Buggy farther than the seal can
  // return before it crosses the bed. A parked visitor gets full room.
  return closing>.3 ? Math.min(wanted,sidestepSpeed*d/closing) : wanted
}

// Move just far enough along the hull normal to put the whole bed beyond its tangent.
function clearHull(du:number, dv:number, radius:number, pair:boolean, vu:number, vv:number) {
  const d = Math.hypot(du,dv)
  const nu = d ? du/d : 0, nv = d ? dv/d : 1
  const reach = pair ? halfU*Math.abs(nu)+halfV*Math.abs(nv) : 0
  const shift = clearance(d,radius+reach,vu*nu+vv*nv)
  return {u:nu*shift,v:nv*shift}
}

// A second visitor may park on the elder's walk. Choose the side from
// the whole path so it stays the same as she draws level with the car.
function clearWalk(trip:Visit, u:number, v:number, cu:number, cv:number, radius:number, vu:number, vv:number) {
  const du = trip.u-elder.u, dv = trip.v-elder.v
  const along = ((cu-elder.u)*du+(cv-elder.v)*dv)/(du*du+dv*dv || 1)
  const at = Math.max(0,Math.min(1,along))
  const x = elder.u+at*du, y = elder.v+at*dv
  const near = 1-ease(Math.hypot(u-x,v-y),radius,radius+2)
  let nu = x-cu, nv = y-cv
  const d = Math.hypot(nu,nv)
  // On the line itself use its perpendicular, away from the pair.
  if (d<1e-6) { nu = -dv; nv = du }
  const length = Math.hypot(nu,nv) || 1
  const shift = near*clearance(d,radius,(vu*nu+vv*nv)/length)/length
  return {u:nu*shift,v:nv*shift}
}

/** Only the sidestep has memory. A new observer starts at the current target. */
interface Sidestep { u:number; v:number }

export function sealAt(b:Beach, member:number, now:number, ground:Ground, cars:readonly WorldPerson[],
  trip?:Visit, outPose?:MonkPose, solidClear?:MonkObstacleCheck, step?:Sidestep, dt?:number) {
  const pup = member===1, scale = pup?.51:1
  const t = cycle(now-(pup?.55:0),48)
  const pose = outPose ? resetPose(outPose) : resting()
  const swim = member===3 ? crossing(pose,b,now) : undefined
  let {u,v,heading,roll} = swim ?? (member===2 ? visitElder(pose,now,trip) : onSand(pose,t,pup))
  const climb = pup ? hold(t,22,26,29,33) : 0
  const ride = smooth(climb,.27,.73)
  if (pup) {
    v += (1.21+.52*hold(t,32,34,45,47))*(1-climb)
    u -= .28*(1-climb)
    heading -= 2.25*climb*(1-climb)
    pose.headPitch -= 1.65*climb*(1-climb)
  }

  const startU = u, startV = v
  let passing = false, roomToRoll = 1
  // A car parked across the swimmer's line bends the whole approach
  // round its hull. Begin the diversion before either flipper reaches it.
  for (const car of cars) {
    if (Math.abs(car.y-(b.sea+1))>6) continue
    const c = local(b,car.x,car.z)
    const radius = (car.hull ?? car.radius ?? 2.2)+1.4
    if (member === 2 && trip && radius<4.1 && Math.hypot(c.u-trip.carU,c.v-trip.carV)<4.1-radius) continue
    if (!swim) {
      const cu = c.u-(u-startU), cv = c.v-(v-startV)
      const vx = car.vx ?? 0, vz = car.vz ?? 0
      const vu = b.ux*vx+b.uz*vz, vv = b.ux*vz-b.uz*vx
      const bedDistance = Math.hypot(cu-bedU,cv-bedV)
      if (vx*vx+vz*vz>.09 && bedDistance<radius+14) passing = true
      if (member<2) roomToRoll = Math.min(roomToRoll,ease(bedDistance,radius,radius+2))
      const pair = clearHull(bedU-cu,bedV-cv,radius,true,vu,vv)
      const neighbour = clearHull(elder.u-cu,elder.v-cv,radius,false,vu,vv)
      // Once the sand between the beds runs out, carry the neighbour
      // along the strand too. A greeting still follows its own path.
      if (member<2) {
        u += neighbour.u>spareSand ? Math.max(pair.u,neighbour.u-spareSand) : pair.u
        v += pair.v
      } else {
        const here = trip ? clearWalk(trip,startU,startV,cu,cv,radius,vu,vv) : neighbour
        u += pair.u < -spareSand && here.u<=0 ? Math.min(here.u,pair.u+spareSand) : here.u
        v += here.v
      }
    } else if (c.v < -b.offshore+5) {
      v -= Math.max(0,radius+v-c.v)*(1-smooth(Math.abs(u-c.u),radius,radius+3))*
        (1-smooth(Math.abs(v-c.v),radius,radius+3))
    } else {
      const side = c.u<8 ? 1 : -1
      const spare = (u-c.u)*side
      const amount = Math.max(0,radius-spare)*(1-smooth(Math.abs(v-c.v),radius,radius+3))
      u += side*amount*(1-smooth(Math.abs(spare),radius,radius+3))
    }
  }

  // Driving directly across a bed can reverse the hull normal. Let the
  // shield handle contact while the seal catches up, even on the way back.
  if (step && !swim) {
    const du = u-startU-step.u, dv = v-startV-step.v
    const distance = Math.hypot(du,dv)
    // Walk back at a lower pace. If a car stops on the bed, the whole
    // family can clear even the width of the pair's bed within a second.
    const speed = u===startU && v===startV ? 1.9 : passing ? sidestepSpeed : 5
    if (dt!==undefined && distance>speed*dt) {
      const part = speed*dt/distance
      u = startU+step.u+du*part
      v = startV+step.v+dv*part
    }
    step.u = u-startU
    step.v = v-startV
  }

  if (!swim && (roomToRoll<1 || u!==startU || v!==startV)) {
    // Use distance along the sidestep for the same belly and flipper
    // stroke as the haul. The pup keeps her seat through the whole turn.
    const du = u-startU, dv = v-startV, away = Math.hypot(du,dv)
    const upright = 1-roomToRoll*(1-ease(away,0,.64))
    roll *= 1-upright
    pose.fan *= 1-upright
    const effort = upright*(1-ride)
    const side = (du*Math.sin(heading)-dv*Math.cos(heading))/Math.max(1,away)
    heading += 1.28*side
    pose.humpPhase -= 2*pi*away/(pup?.81:1.16)
    pose.hump += (.76-pose.hump)*effort
    const lift = .11+.09*Math.sin(pose.humpPhase)
    pose.foreL += (lift-pose.foreL)*effort
    pose.foreR += (lift-pose.foreR)*effort
    pose.blink *= 1-effort
  }

  if (solidClear) {
    const nudged = clearObstacle(b, u, v, heading, scale * sealRadius, solidClear)
    u = nudged.u
    v = nudged.v
  }

  const {x,z} = point(b,u,v)
  const a = Math.atan2(b.uz,b.ux)+heading
  const hx = Math.cos(a), hz = Math.sin(a)
  const floor = ground(x,z), depth = b.sea-floor
  const afloat = swim ? smooth(depth,0,.67) : 0
  const upright = swim?.upright ?? 0
  const bob = .056*Math.sin(2*pi*t/3)
  const drift = b.sea-.135-1.24*(swim?.dive??0)+bob
  const normal = (dx:number,dz:number) => Math.atan((ground(x+dx*.43,z+dz*.43)-ground(x-dx*.43,z-dz*.43))/.86)
  const pitch = normal(hx,hz)*(1-afloat)+upright*1.43 + .045*afloat*Math.cos(pose.strokePhase)
  const bank = -normal(-hz,hx)*(1-afloat)
  const rest = floor+scale*(.267+.109*Math.sin(roll)**2)
  const y = rest + .535*ride + afloat*Math.max(0,drift-rest)
  pose.buoyancy = Math.max(afloat,Math.sin(roll)**2)
  pose.submerged = smooth(b.sea-y-.85*Math.sin(pitch),-.06,.06)*afloat
  pose.arch += .04*Math.sin(t*2*pi/4)
  return { x,y,z,hx,hz,pitch,yaw:-a,roll:roll+bank,pose }
}
