import type { WorldPerson } from '../../people'
import { smooth } from '../worldFauna/sculpt'
import { inlets, local, point, type Beach } from './beach'
import { elder, parked, type Visit } from './visit'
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

const bedHeading = (t:number) => -pi*hold(t,34,37,44,47.8)
const pupDelay = .55
const climbing = (t:number) => hold(t,22,26,29,33)

function onSand(p: MonkPose, t:number, pup:boolean) {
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
  return {u,v:-(pup?.13:.26)*roll,heading:bedHeading(t),roll:-1.95*roll}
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
const walkSpeed = 1.9 // m/s to make room
const homeSpeed = walkSpeed/2
const pivotSpeed = 1.4 // radians/s
const parkingSlack = .5 // metres of suspension travel and creep on the sloping strand
const pullAwaySpeed = .6 // m/s with the driver asking to move

// Move just far enough along the hull normal to put the whole bed beyond its tangent.
function clearHull(du:number, dv:number, radius:number, pair:boolean) {
  const d = Math.hypot(du,dv)
  const nu = d ? du/d : 0, nv = d ? dv/d : 1
  const reach = pair ? halfU*Math.abs(nu)+halfV*Math.abs(nv) : 0
  const shift = Math.max(0,radius+reach-d)
  return {u:nu*shift,v:nv*shift}
}

// A second visitor may park on the elder's walk. Choose the side from
// the whole path so it stays the same as she draws level with the car.
function clearWalk(trip:Visit, u:number, v:number, cu:number, cv:number, radius:number) {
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
  const shift = near*Math.max(0,radius-d)/length
  return {u:nu*shift,v:nv*shift}
}

/** Only the sidestep has memory. A new observer starts at the current target. */
interface Sidestep {
  u:number; v:number
  parkedAt?:Map<number,{u:number;v:number}>
  facing?:number
  walked?:number
}

// A braked Buggy rocks through the parking threshold several times.
// Keep the first footprint until the driver pulls away or the hull leaves it.
function footprint(step:Sidestep, car:WorldPerson, c:{u:number;v:number}) {
  const stops = step.parkedAt
  const spot = stops?.get(car.id)
  if (stops && spot) {
    const leaving = car.driving && Math.hypot(car.vx??0,car.vz??0)>pullAwaySpeed
    if (!leaving && Math.hypot(spot.u-c.u,spot.v-c.v)<=parkingSlack) return spot
    stops.delete(car.id)
  }
  if (!parked(car)) return
  step.parkedAt ??= new Map()
  step.parkedAt.set(car.id,c)
  return c
}

// Both centres move by exactly the same amount. Turn on each seal's
// own belly, never swinging the pup around the mother's pivot.
function walkPair(step:Sidestep, u:number, v:number, t:number, dt:number) {
  const du = u-step.u, dv = v-step.v, left = Math.hypot(du,dv)
  const home = Math.hypot(u,v)<1e-8
  const rest = bedHeading(t)
  // Let the pup finish climbing on or off before starting home.
  const climb = climbing(t-pupDelay)
  if (home && left>1e-8 && climb>0 && climb<1) return
  const face = step.facing ?? rest
  const target = left>1e-8 ? Math.atan2(dv,du) : rest
  const angle = Math.atan2(Math.sin(target-face),Math.cos(target-face))
  if (Math.abs(angle)>pivotSpeed*dt) {
    step.facing = face+Math.sign(angle)*pivotSpeed*dt
    return
  }
  if (left<=1e-8) {
    step.facing = undefined
    if (home) step.walked = 0
    return
  }
  step.facing = target
  const distance = Math.min(left,(home ? homeSpeed : walkSpeed)*dt)
  step.u = distance===left ? u : step.u+du*distance/left
  step.v = distance===left ? v : step.v+dv*distance/left
  step.walked = (step.walked??0)+distance
}

export function sealAt(b:Beach, member:number, now:number, ground:Ground, cars:readonly WorldPerson[],
  trip?:Visit, outPose?:MonkPose, solidClear?:MonkObstacleCheck, step?:Sidestep, dt?:number) {
  const pup = member===1, scale = pup?.51:1
  const t = cycle(now-(pup?pupDelay:0),48)
  const pose = outPose ? resetPose(outPose) : resting()
  const swim = member===3 ? crossing(pose,b,now) : undefined
  let {u,v,heading,roll} = swim ?? (member===2 ? visitElder(pose,now,trip) : onSand(pose,t,pup))
  const climb = pup ? climbing(t) : 0
  const ride = smooth(climb,.27,.73)
  if (pup) {
    v += (1.21+.52*hold(t,32,34,45,47))*(1-climb)
    u -= .28*(1-climb)
    heading -= 2.25*climb*(1-climb)
    pose.headPitch -= 1.65*climb*(1-climb)
  }

  const startU = u, startV = v
  const pairStep = member<2 ? step : undefined
  if (pairStep?.parkedAt) {
    if (dt===undefined) pairStep.parkedAt.clear()
    else if (dt>0) for (const id of pairStep.parkedAt.keys()) {
      if (!cars.some(car=>car.id===id && Math.abs(car.y-(b.sea+1))<=6)) pairStep.parkedAt.delete(id)
    }
  }
  // A driver can steer around a resting seal. Only a parked hull takes
  // space from the beds or the elder's walk. The swimmer keeps its route.
  for (const car of cars) {
    if (Math.abs(car.y-(b.sea+1))>6) continue
    const centre = local(b,car.x,car.z)
    const c = pairStep && dt!==0 ? footprint(pairStep,car,centre) : (swim || parked(car) ? centre : undefined)
    if (!c) continue
    const radius = (car.hull ?? car.radius ?? 2.2)+1.4
    if (member === 2 && trip && radius<4.1 && Math.hypot(c.u-trip.carU,c.v-trip.carV)<4.1-radius) continue
    if (!swim) {
      const cu = c.u-(u-startU), cv = c.v-(v-startV)
      const pair = clearHull(bedU-cu,bedV-cv,radius,true)
      const neighbour = clearHull(elder.u-cu,elder.v-cv,radius,false)
      // Once the sand between the beds runs out, carry the neighbour
      // along the strand too. A greeting still follows its own path.
      if (member<2) {
        u += neighbour.u>spareSand ? Math.max(pair.u,neighbour.u-spareSand) : pair.u
        v += pair.v
      } else {
        const here = trip ? clearWalk(trip,startU,startV,cu,cv,radius) : neighbour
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

  // Limit the combined displacement, even when two visitors park or
  // leave together. The seal's own round keeps running on room time.
  let pivot = 0
  if (pairStep) {
    const phase = cycle(now,48)
    if (dt===undefined) {
      pairStep.u = u-startU
      pairStep.v = v-startV
      pairStep.facing = undefined
      pairStep.walked = Math.hypot(pairStep.u,pairStep.v)
    } else if (dt>0) walkPair(pairStep,u-startU,v-startV,phase,dt)
    u = startU+pairStep.u
    v = startV+pairStep.v
    if (pairStep.facing!==undefined) {
      const turn = pairStep.facing-bedHeading(phase)
      pivot = Math.atan2(Math.sin(turn),Math.cos(turn))
      heading += pivot
    }
  } else if (step && !swim) {
    const du = u-startU-step.u, dv = v-startV-step.v
    const distance = Math.hypot(du,dv)
    if (dt!==undefined && distance>walkSpeed*dt) {
      const part = walkSpeed*dt/distance
      u = startU+step.u+du*part
      v = startV+step.v+dv*part
    }
    step.u = u-startU
    step.v = v-startV
  }

  if (!swim && (u!==startU || v!==startV || pivot!==0)) {
    // Use distance along the sidestep for the same belly and flipper
    // stroke as the haul. The pup keeps her seat through the whole turn.
    const du = u-startU, dv = v-startV, away = Math.hypot(du,dv)
    const upright = ease(Math.max(away,Math.abs(pivot)),0,.64)
    roll *= 1-upright
    pose.fan *= 1-upright
    const effort = ease(away,0,.64)*(1-ride)
    if (member===2) {
      const side = (du*Math.sin(heading)-dv*Math.cos(heading))/Math.max(1,away)
      heading += 1.28*side
    }
    const phase = pose.humpPhase-2*pi*(pairStep?.walked??away)/(pup?.81:1.16)
    const lift = .11+.09*Math.sin(phase)
    // The two walks can overlap. Hand the wave back to the round without
    // resetting its phase under a moving spine.
    if (pairStep && pose.hump && effort<1) {
      const base = pose.hump*(1-effort)
      const wave = base*Math.sin(pose.humpPhase)+.76*effort*Math.sin(phase)
      const arch = base*Math.cos(pose.humpPhase)+.76*effort*Math.cos(phase)
      pose.hump = Math.hypot(wave,arch)
      pose.humpPhase = Math.atan2(wave,arch)
    } else {
      pose.humpPhase = phase
      pose.hump += (.76-pose.hump)*effort
    }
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
