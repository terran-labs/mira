import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import type { FennecPose, JerboaPose, OwlPose, PrairieDogPose } from './models/types'
import { locate, MOUND_HEIGHT, PERCH, type DrylandPlan } from './plan'

export const TOWN = ['sentinel', 'west', 'east', 'owl'] as const
export const SAND = ['fox', 'jerboa'] as const
export type Role = (typeof TOWN)[number] | (typeof SAND)[number]
export const CYCLE = 32
const PI = Math.PI, TAU = 2*PI
const clamp = (x: number) => Math.max(0, Math.min(1,x))
function ease(x: number) {
  const u = clamp(x)
  return u*u*(3-2*u)
}
function interval(t: number, a: number, b: number, fade: number) {
  return ease((t-a)/fade)*ease((b-t)/fade)
}

export function newFrame() {
  return {
    x: 0, y: 0, z: 0, yaw: 0, tilt: 0,
    visit: { last: NaN, id: Infinity, x: 0, z: 0, quiet: 0, time: 0, turn: 0, stretch: 0 },
    look: {
      yaw: 0, pitch: 0, blink: 0, stride: 0, trot: 0, sit: 0, dig: 0, curl: 0, earLeft: 0, earRight: 0,
      hop: 0, phase: 0, steer: 0, earSettle: 0, tuftLift: 0, upright: 0, groom: 0,
      bob: 0, flight: 0, open: 0, flap: 0, stretchLeft: 0, stretchRight: 0,
      walk: 0, stand: 0, yip: 0, greet: 0, tilt: 0,
      travel: 0, strides: 0, distance: 0, arc: 0, turn: 0, spring: 0, slopeX: 0, slopeZ: 0,
      gather: 0, push: 0, land: 0, flick: 0, recline: 0, frontStretch: 0, backStretch: 0,
    } satisfies FennecPose & JerboaPose & OwlPose & PrairieDogPose,
  }
}
export type Frame = ReturnType<typeof newFrame>

export interface Moment {
  seconds: number
  hour: number
  watch: number
  /** Muzzle reach measured in the greeting pose when the two rigs are built. */
  reach: number
  size: number
  ground(x: number, z: number): number
  visitors: readonly WorldPerson[]
}

/** An out and back over six long bounds, with an unhurried turn at either end. */
function bounce(site: DrylandPlan, t: number, awake: number, out: Frame) {
  const p = out.look
  const back = t >= 16, leg = t % 16
  const hop = clamp((leg-2)/2.7)*6
  const step = Math.min(5,Math.floor(hop)), f = hop-step
  const side = step%2 ? -1 : 1
  const u = (back ? 1 : -1)*(2.7-.9*(step+ease(f)))
  const v = -.5*side*(1-2*ease(f))
  const turn = ease((t-12)/2) - ease((t-28)/2)
  const moving = interval(leg,1.7,5,.3)
  p.hop = awake*moving
  p.steer = p.hop*(back ? -1 : 1)*Math.sin(PI*hop)
  // The sixth landing is at 4.7 s. The ears rebound after the heels
  // settle. The tuft comes to rest as the ears finish their turn.
  p.earSettle = awake*(interval(leg,4.7,4.96,.13)-.46*interval(leg,4.96,5.14,.09))
  p.tuftLift = awake*ease((leg-1.7)/.27)*(1-ease((leg-4.7)/.44))
  p.groom = awake*interval(leg,8,11,.5)
  p.upright = awake*(interval(leg,.2,1.7,.4)+interval(leg,5.1,7.9,.5)+interval(leg,13,15.9,.5))
  p.phase = TAU*(hop+3*Math.max(0,leg-7))
  p.pitch = .23*p.upright - .12*(1-awake)
  locate(site,-2.7+awake*(u+2.7),-1.7+awake*(v+.5),out)
  out.yaw -= awake*(PI*turn + (back ? -1 : 1)*.79*Math.cos(PI*hop)*moving)
  out.y += .125*p.hop*(1-Math.cos(TAU*hop))*.5
}

function route(out: Frame, count: number, progress: number, distance = 0, arc = 0, turn = 0) {
  const p = out.look
  p.strides = count
  p.travel = count*progress
  p.distance = distance
  p.arc = arc
  p.turn = turn
}

function fox(site: DrylandPlan, t: number, awake: number, out: Frame) {
  const p = out.look
  const run = ease((t-3)/4), spring = ease((t-7)/.8), home = ease((t-21)/5)
  const jump = Math.sin(PI*spring)
  const trip = 2.7*run + 1.4*spring - 4.1*home
  locate(site,-2.25+awake*trip,1.45+.45*awake*Math.sin(PI*run)**2,out)
  out.y += awake*.32*jump
  out.yaw -= awake*PI*(ease((t-18)/2)-ease((t-28)/2)) + Math.atan(PI/6*Math.sin(TAU*run))*awake
  p.spring = jump*awake
  p.gather = awake*interval(t,6.69,7.16,.22)
  p.push = awake*interval(t,7,7.39,.18)
  p.land = awake*interval(t,7.41,8.07,.21)
  p.flick = Math.sin(t*TAU*1.5)*Math.max(0,Math.cos(t*TAU*.5))**4
  if (awake && t>=3 && t<7) route(out,12,run,270*awake,45*awake)
  if (awake && t>=18 && t<20) route(out,6,ease((t-18)/2),0,0,-PI*awake)
  if (awake && t>=21 && t<26) route(out,18,home,410*awake)
  if (awake && t>=28 && t<30) route(out,6,ease((t-28)/2),0,0,PI*awake)
  p.trot = awake*(interval(t,3,7,.46)+interval(t,21,26,.7))
  p.dig = awake*(interval(t,9,10.81,.32)+interval(t,11.46,13,.32))
  p.sit = awake*(interval(t,.1,2.9,.7)+interval(t,13.5,18,.9))
  p.curl = 1-awake
  p.stride = TAU*(12*run+spring+18*home+6*ease((t-9)/1.81)+5*ease((t-11.46)/1.54))
  p.pitch = awake*(.18*p.sit + .29*Math.sin(TAU*spring) - .08*p.dig)
}

function town(site: DrylandPlan, role: Role, t: number, now: Moment, out: Frame) {
  const p = out.look
  if (role === 'owl') {
    const leg = t%16, crossing = ease((leg-6)/2.8)
    const u = (t<16 ? -1 : 1)*PERCH*(1-2*crossing)
    const fly = interval(leg,5.72,9.08,.6)
    locate(site,u,1.25,out)
    out.y = MOUND_HEIGHT+.82*fly
    out.yaw += PI*.5 + (t<16 ? -1 : 1)*PI*.5*interval(leg,5,10,.95)
    p.flight = ease((fly-.15)/.85)
    // It leaves the ground on open wings and folds them only when it stands again. The beats begin as it lifts off.
    p.open = interval(leg,5.5,9.3,.34)
    p.flap = Math.sin(TAU*6*t)*ease(fly/.25)
    // One long look across the mound. Pause low before rising again.
    p.bob = interval(leg,.9,3.2,.84)
    p.stretchLeft = interval(t,11,14,.9)
    p.stretchRight = interval(t,27,30,.9)
    return
  }
  if (role === 'sentinel') {
    locate(site,0,-1.1,out)
    out.y = MOUND_HEIGHT
    out.yaw += PI*.5
    p.stand = 1
    p.yip = interval(t,23,23.85,.425)
    return
  }
  const d = role === 'west' ? -1 : 1
  const approaching = ease((t-7)/3), returning = ease((t-13)/3)
  const together = approaching-returning
  const facing = interval(t,5.8,17.2,1.2)
  const distance = 1.29
  locate(site,d*(distance+(now.reach-distance)*together),0,out)
  out.yaw += PI*.5 + d*PI*.5*facing
  p.walk = interval(t,7,10,.4)+interval(t,13,16,.4)
  if (t>=5.8 && t<7) route(out,4,facing,0,0,d*PI*.5)
  if (t>=7 && t<10) route(out,7,approaching,100*(distance-now.reach))
  if (t>=13 && t<16) route(out,7,returning,-100*(distance-now.reach))
  if (t>=16 && t<17.2) route(out,4,1-facing,0,0,-d*PI*.5)
  p.stride = 7*TAU*together
  p.greet = interval(t,9.25,13.75,.75)
  p.pitch = site.barren ? 0 : -.32*(1-facing)*(.8+.2*Math.sin(t*TAU/2+d))
  p.tilt = d*.18*interval(t,9.61,13.39,.57)
  const start = d<0 ? 23.28 : 24.07
  p.yip = interval(t,start,start+.88,.44)
}

/** A visitor can wake the fox without starting her night route. Keep the
 * visit on this actor so two stands or rooms never share a listening pose. */
function listen(out: Frame, now: Moment, visitor: WorldPerson | undefined, distance: number,
  bearing: number, awake: number, beat: number) {
  const p = out.look, v = out.visit
  const dt = Number.isFinite(v.last) ? now.seconds-v.last : 0
  v.last = now.seconds
  if (dt<0 || dt>3) {
    v.id = Infinity
    v.time = v.turn = v.stretch = v.quiet = 0
  }
  const elapsed = dt>0 && dt<=3 ? dt : 0
  const near = ease((now.watch-distance)/(.5*now.watch))
  if (visitor && near) {
    const moved = Math.hypot(wrapDelta(v.x,visitor.x,now.size),wrapDelta(v.z,visitor.z,now.size))
    if (visitor.id!==v.id || moved>.16 || Math.hypot(visitor.vx ?? 0,visitor.vz ?? 0)>.55) {
      v.id = visitor.id
      v.x = visitor.x
      v.z = visitor.z
      v.quiet = now.seconds
    }
  } else {
    v.id = Infinity
    v.quiet = now.seconds
  }
  // A passing car gets a listen. Only a quiet one gets the long stretch.
  const settled = near>.4 && now.seconds-v.quiet>=2.8
  const approach = (from: number, to: number, rate: number) =>
    from+Math.max(-rate*elapsed,Math.min(rate*elapsed,to-from))
  v.time = approach(v.time,settled ? 7 : near*2.8,1)
  v.stretch = approach(v.stretch,settled ? 1 : 0,1.4)
  v.turn = approach(v.turn,near*bearing,1.45)
  const t = v.time, sleep = 1-awake
  const lift = ease((t-.9)/1.9), rise = ease((t-3.45)/2.72)
  p.curl = sleep*(1-lift)
  p.recline = ease(sleep/.68)*(1-rise)
  p.frontStretch = sleep*v.stretch*interval(t,2.85,5.05,1.02)
  p.backStretch = sleep*v.stretch*interval(t,4.65,6.95,1.06)
  p.pitch += .19*sleep*lift
  p.yaw = p.yaw*(1-ease(t/.95))+v.turn*.53*ease((t-.63)/1.34)
  const blink = ease((Math.sin(9*beat)-.994)/.006)
  p.blink = blink+(1-blink)*sleep*(1-ease((t-.72)/.92))
  // Give each ear a small independent search, even for a visitor straight ahead.
  const swivel = .7*v.turn
  p.earLeft = .22*Math.sin(beat*7)+swivel*ease(t/.65)+.32*interval(t,0,1.12,.48)
  p.earRight = .24*Math.sin(beat*5+.8)+swivel*ease((t-.37)/.74)-.28*interval(t,.37,1.61,.56)
}

/** Paths, leaps and footfalls depend only on the room clock. */
export function drylandPose(site: DrylandPlan, role: Role, now: Moment, out: Frame) {
  const t = ((now.seconds % CYCLE)+CYCLE*(1+site.phase))%CYCLE
  const awake = site.town ? 1 : ease((Math.abs(now.hour-12)-4.7)/1.6)
  const beat = t*TAU/CYCLE
  const p = out.look
  out.y = out.tilt = p.pitch = 0
  route(out,0,0)
  out.yaw = Math.atan2(site.dx,site.dz)
  if (role === 'fox') fox(site,t,awake,out)
  else if (role === 'jerboa') bounce(site,t,awake,out)
  else town(site,role,t,now,out)
  out.y += now.ground(out.x,out.z)
  if (role === 'fox' || role === 'jerboa' || role === 'west' || role === 'east') {
    const x = .1*Math.cos(out.yaw), z = -.1*Math.sin(out.yaw)
    p.slopeX = (now.ground(out.x+x,out.z+z)-now.ground(out.x-x,out.z-z))*5
    p.slopeZ = (now.ground(out.x-z,out.z+x)-now.ground(out.x+z,out.z-x))*5
  }

  let best = Infinity, id = Infinity, sideways = 0, front = 0
  let visitor: WorldPerson | undefined
  for (const v of now.visitors) {
    const dx = wrapDelta(out.x,v.x,now.size), dz = wrapDelta(out.z,v.z,now.size)
    const dy = v.y-out.y, r2 = dx*dx+dz*dz+dy*dy
    if (r2 < best || (r2 === best && v.id < id)) {
      visitor = v
      best = r2
      id = v.id
      sideways = dx*Math.sin(out.yaw)+dz*Math.cos(out.yaw)
      front = dx*Math.cos(out.yaw)-dz*Math.sin(out.yaw)
    }
  }
  const pair = role === 'west' || role === 'east'
  const exchange = pair ? interval(t,22.2,26.1,.81) : 0
  const free = pair ? 1-interval(t,5.2,17.8,.6)-exchange : 1
  const attention = free*awake*ease((now.watch-Math.sqrt(best))/(now.watch*.65))
  const offset = role === 'west' ? -1 : role === 'east' ? 1 : role === 'owl' ? 2 : 0
  const scan = Math.sin(3*beat+offset)*.4 + Math.sin(7*beat-offset)*.12
  const turn = Math.atan2(sideways,Math.max(.45,front))
  p.yaw = role === 'fox' ? awake*scan : free*awake*(scan*(1-attention)+attention*turn*.48)
  p.blink = 1-awake+awake*ease((Math.sin(9*beat+offset)-.994)/.006)
  if (pair) {
    p.yaw += (role === 'west' ? 1 : -1)*exchange*1.39
    // Bring the lower nose up over the final few millimetres of sloping sand.
    const other = now.ground(2*site.x-out.x,2*site.z-out.z)
    out.y += p.greet*Math.max(0,other-out.y)
    p.stand = attention
    p.pitch += attention*(.16-p.pitch)
  } else if (role === 'owl') {
    const perch = 1-p.flight
    p.yaw = perch*(scan*(1-attention)*2.7+attention*turn*1.46)
    p.pitch = attention*perch*.25
    out.tilt = attention*perch*.82*Math.sin(beat*5)
    p.bob += (1-p.bob)*attention*perch*ease((Math.cos(beat*13)-.42)/.58)
  } else if (role === 'fox') {
    listen(out,now,visitor,Math.sqrt(best),turn,awake,beat)
  }
}
