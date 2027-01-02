import {
  COMPANY, COMPANY_HOPS, COMPANY_SECONDS, CREATURE_COMPANY, CREATURE_EVENT_LEAD, CREATURE_PLANS,
  creatureCooldown, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { nearestImage } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { companyEnabled, creatureRoom, creatureRoomEpoch, retellCreatureEvents, takeCreatureEvent } from '../events'
import type { FoxPose } from './models/types'
import { FOX_TROT, type FoxRound, type IceWorld, type PenguinFile } from './plan'
import { foxAt, newBody, newFoxPose, type IceBody } from './pose'

type Point = { x: number; z: number }
type Walk = { from: IceBody; to: Point; home: IceBody; arrive: number; leave: number; stride: number; curled: number }
type Hop = { event: CreatureEvent; walks: Walk[]; since: number; count: number }
const plan = CREATURE_PLANS.glacialFoxes
// A run lasts to the next agreed target, including the room's half second lead.
// Keep a little speed in reserve for a turn or a late start.
const BOUND_SPEED = 16
const FOLLOW_STEP = 1
/** Patience reaches farther than a HUD prompt. Only count the actual body, never the next destination. */
const beside = (rey: WorldPerson, b: IceBody, world: IceWorld) =>
  Math.abs(rey.y-b.y) < 2.5 && gap(near(rey,b,world.size),b) <= 5
const gap = (a: Point, b: Point) => Math.hypot(b.x-a.x, b.z-a.z)
const yaw = (a: Point, b: Point) => Math.atan2(a.z-b.z, b.x-a.x)
const ease = (u: number) => { const v = Math.max(0, Math.min(1,u)); return v*v*(3-2*v) }
const turn = (a: number, b: number, u: number) => a + Math.atan2(Math.sin(b-a), Math.cos(b-a))*ease(u)
const near = (p: Point, ref: Point, size: number) => ({
  x: nearestImage(p.x,ref.x,size), z: nearestImage(p.z,ref.z,size),
})

// Only the proposer searches the ground. A hop reserves a clear walk back to
// a particular future point of the moving round, even if the driver leaves.
function safe(world: IceWorld, a: Point, b: Point) {
  const n = Math.max(1, Math.ceil(gap(a,b)/.45))
  let last = world.ground(a.x,a.z)
  for (let i=1; i<=n; i++) {
    const x = a.x+(b.x-a.x)*i/n, z = a.z+(b.z-a.z)*i/n
    const y = world.ground(x,z)
    if (!Number.isFinite(y) || y < world.ice-.03 || Math.abs(y-last) > .34 || world.clear?.(x,z,.4) === false) return false
    last = y
  }
  return true
}

function sample(hop: Hop, which: number, world: IceWorld, t: number, b: IceBody, p: FoxPose) {
  const { event: e, walks } = hop
  const { from, to, home, arrive, leave, stride } = walks[which]
  const back = t >= leave
  const a = back ? to : from, goal = back ? home : to
  const start = back ? leave : e.start, end = back ? e.end : arrive
  const u = Math.min(1, (t-start)/Math.max(.001,end-start))
  const distance = gap(a,goal), moving = t < end && distance > .01
  b.x = a.x+(goal.x-a.x)*u
  b.z = a.z+(goal.z-a.z)*u
  b.y = world.ground(b.x,b.z)
  // At the end of an invitation look back down the trail toward Rey.
  const lookBack = e.cue === COMPANY.guide ? 5 : e.cue === COMPANY.follow && distance > 2 ? 2 : 0
  const angle = e.heading! * Math.PI/180
  const face = yaw(to, { x:e.x/4+Math.sin(angle)*lookBack, z:e.z/4+Math.cos(angle)*lookBack })
  const along = distance > .01 ? yaw(a,goal) : face
  b.yaw = turn(back ? face : from.yaw, along, (t-start)*3)
  b.yaw = turn(b.yaw, back ? home.yaw : face, back ? 1-(end-t)*2 : (t-end)*2)
  const dx = .4*Math.cos(b.yaw), dz = -.4*Math.sin(b.yaw)
  b.pitch = .6*Math.atan2(world.ground(b.x+dx,b.z+dz)-world.ground(b.x-dx,b.z-dz),.8)
  b.roll = 0
  const phase = t*1.7+which*2
  const fast = distance/(end-start) > FOX_TROT*1.6
  const goodbye = e.cue === COMPANY.goodbye || t > leave-1.6
  const bow = goodbye || e.cue === COMPANY.play || e.cue === COMPANY.greet
  const beat = t-(goodbye ? leave-1.6 : arrive)-which*.18
  p.playBow = !moving && bow ? ease(beat*3)*ease((1.25-beat)*3) : 0
  // Renewing the same resting place must not wake a sleeping fox.
  const settled = distance <= .01 ? walks[which].curled : 0
  const settle = !back && e.cue === COMPANY.rest ? ease(t-arrive+settled)*ease(leave-1.5-t) : 0
  p.curl = Math.max(settle, walks[which].curled*(1-ease((t-e.start)*2)))
  p.crouch = p.curl*.55
  p.gait = moving ? fast ? 1 : .5 : 0
  p.stride = stride + (back ? gap(from,to)/.6 : 0) + u*distance/.6
  p.tailLift = p.curl ? -.4 : .35
  p.tailSway = .4*Math.sin(phase*2)*(1-p.curl)
  p.ears = 1-p.curl*.8
  p.blink = Math.max(p.curl, ease((Math.sin(phase)-.99)*100))
  p.headRoll = moving ? 0 : .3*Math.sin(phase)*(1-p.curl)
  p.headPitch = moving ? 0 : -.18
  p.headYaw = p.pounce = p.snow = 0
  b.act = moving ? fast ? 'bound' : 'trot' : p.playBow ? 'play' : p.curl ? 'rest' : 'listen'
}

/** Build only from the record and the preceding walk, never a rendered frame. */
function build(round: FoxRound, file: PenguinFile, world: IceWorld, e: CreatureEvent, prior?: Hop): Hop | undefined {
  if ((e.after ?? 0) !== (prior?.event.start ?? 0)) return
  const walks: Walk[] = []
  const angle = e.heading! * Math.PI/180
  const target = { x:e.x/4, z:e.z/4 }
  const side = { x: Math.cos(angle)*1.35, z: -Math.sin(angle)*1.35 }
  for (const which of [0,1] as const) {
    const from = newBody(), home = newBody(), p = newFoxPose()
    if (prior) sample(prior,which,world,e.start,from,p)
    else foxAt(round,file,which,world,e.start,from,p)
    const stride = p.stride, curled = p.curl
    foxAt(round,file,which,world,e.end,home,p)
    if (which === 0 && (from.x-target.x)*side.x+(from.z-target.z)*side.z < 0) {
      side.x *= -1; side.z *= -1
    }
    const sign = which ? -1 : 1
    const to = e.cue === COMPANY.goodbye ? {x:from.x,z:from.z} : { x:target.x+sign*side.x, z:target.z+sign*side.z }
    const d = gap(from,to)
    if (d > 65 || gap(to,home) > 115) return
    const running = e.cue === COMPANY.follow || e.cue === COMPANY.rest || e.cue === COMPANY.play
    const pace = running ? Math.min(BOUND_SPEED, Math.max(FOX_TROT, d/FOLLOW_STEP))
      : d > 3 ? 4.8-which*.25 : FOX_TROT
    const arrive = e.start + d / pace
    const leave = e.cue === COMPANY.goodbye ? e.start+1.6 : arrive+7
    if (leave >= e.end || gap(to,home) > (e.end-leave)*3.2) return
    walks.push({ from, home, to, arrive, leave, stride, curled })
  }
  return {event:e, walks, since:prior?.since ?? e.start, count:(prior?.count ?? 0)+1}
}

export class FoxCompany {
  inviting = false
  readonly friends = 'the Arctic foxes'
  private hop?: Hop
  private pending?: Hop
  private here = newBody()
  private nowPose = newFoxPose()
  private body = newBody()
  private pose = newFoxPose()
  private epoch = -1
  private separated = 0
  private calm = 0
  private still = 0
  private next = 0
  private guide = 0
  private restUntil = 0
  private lastWho = -1
  private round?: FoxRound

  sample(which: number, world: IceWorld, t: number, b: IceBody, p: FoxPose) {
    const hop = this.pending && t >= this.pending.event.start ? this.pending : this.hop
    if (!hop || t < hop.event.start || t >= hop.event.end) return false
    sample(hop,which,world,t,b,p)
    return true
  }

  update(round: FoxRound, file: PenguinFile, world: IceWorld, t: number, dt: number, rey?: WorldPerson) {
    if (this.epoch !== creatureRoomEpoch || this.round !== round) {
      this.epoch = creatureRoomEpoch
      this.round = round
      this.hop = this.pending = undefined
      this.separated = this.calm = this.still = this.next = this.restUntil = 0
      retellCreatureEvents(plan,0,0)
    }
    const room = creatureRoom()
    if (this.pending && t >= this.pending.event.start) {
      this.hop = this.pending
      this.pending = undefined
    }
    if (room) {
      for (let e; (e = takeCreatureEvent(plan,0,0,t));) {
        const walk = build(round,file,world,e,e.after ? this.pending ?? this.hop : undefined)
        if (!walk) continue
        if (e.start > t) this.pending = walk
        else this.hop = walk
      }
    }
    if (this.hop && t >= this.hop.event.end) {
      this.restUntil = this.hop.event.end + creatureCooldown(this.hop.event)
      this.lastWho = this.hop.event.who
      this.hop = undefined
    }
    this.inviting = false
    if (!rey || !companyEnabled() || (room && !room.speaksFor(rey.id)) ||
        !Number.isFinite(rey.x+rey.y+rey.z+(rey.vx ?? 0)+(rey.vz ?? 0)+(rey.heading ?? 0)+t)) return
    const speed = Math.hypot(rey.vx ?? 0,rey.vz ?? 0)
    const prior = this.hop
    const start = t + CREATURE_EVENT_LEAD
    this.still = rey.onFoot && speed < .24 ? this.still+dt : 0
    const claim = this.pending ?? prior
    if (claim && claim.event.who !== rey.id) return
    if (claim && rey.onFoot && speed < 3 && claim.event.cue !== COMPANY.goodbye && t < claim.walks[0].leave-1.6) {
      for (const which of [0,1] as const) {
        if (!this.sample(which,world,t,this.body,this.pose)) foxAt(round,file,which,world,t,this.body,this.pose)
        if (beside(rey,this.body,world)) { this.inviting = true; break }
      }
    }
    if (this.pending || (prior && t < this.next)) return
    if (!prior && (!rey.onFoot || speed > 3 || (this.lastWho === rey.id && t < this.restUntil))) {
      this.calm = 0
      return
    }
    const b = this.body, p = this.pose
    if (prior) {
      if (prior.event.cue === COMPANY.goodbye || start < prior.event.start+1 ||
        start >= prior.walks[0].leave-1.6 || prior.count >= COMPANY_HOPS) return
      sample(prior,0,world,start,b,p)
    } else foxAt(round,file,0,world,start,b,p)
    const pos = near(rey,b,world.size)
    const d = gap(pos,b)
    if (!prior) {
      if (d > 13 || Math.abs(rey.y-b.y) > 3 || Math.abs(rey.vy ?? 0) > 2) { this.calm = 0; return }
      for (const which of [0,1] as const) {
        foxAt(round,file,which,world,t,this.here,this.nowPose)
        if (beside(rey,this.here,world)) { this.inviting = true; break }
      }
      if (t < this.next) return
      this.calm += Math.min(dt,.25)
      if ((this.calm < 1.8 && !rey.waving && !rey.resting) || p.snow || p.pounce) return
    }
    if (!prior || d < 40) this.separated = 0
    else if (!this.separated) this.separated = t
    const leaving = !rey.onFoot || (this.separated > 0 && t-this.separated >= 8) || Math.abs(rey.y-b.y) > 5
    let cue: number = !prior ? COMPANY.greet : leaving ? COMPANY.goodbye :
      rey.waving || (rey.vy ?? 0) > 2 ? COMPANY.play : rey.resting || this.still > 6 ? COMPANY.rest : COMPANY.follow
    let heading = rey.heading ?? 0
    let ahead = 0
    if (cue === COMPANY.follow && speed > .45) {
      heading = Math.atan2(-(rey.vx ?? 0),-(rey.vz ?? 0))
      ahead = 1.2 + Math.min(speed, BOUND_SPEED)*(CREATURE_EVENT_LEAD+FOLLOW_STEP)
    }
    if (prior && cue === COMPANY.follow && t >= this.guide && speed < 2) {
      // The public penguin slide is always in this pair's own habitat.
      const [x,z] = file.runout
      const distance = gap(pos,{x,z})
      if (distance > 6 && distance < 70) {
        cue = COMPANY.guide
        heading = Math.atan2(pos.x-x,pos.z-z)
        ahead = 5
      }
    }
    if (prior && cue !== COMPANY.goodbye) {
      if (cue === COMPANY.rest && prior.event.cue === cue) {
        heading = prior.event.heading! * Math.PI/180
      }
      const age = start-prior.event.start
      if (age < 4 && ((cue === prior.event.cue && speed < .45) ||
        (prior.event.cue === COMPANY.greet || prior.event.cue === COMPANY.guide || prior.event.cue === COMPANY.play) && cue === COMPANY.follow && speed < .45)) return
    }
    this.next = t+FOLLOW_STEP
    const e: CreatureEvent = { plan, group:0, member:0, kind:CREATURE_COMPANY, who:rey.id, start, end:start,
      cue, heading: (Math.round(heading*180/Math.PI)+360)%360, after:prior?.event.start ?? 0,
      x:toQuarters(pos.x-Math.sin(heading)*ahead), z:toQuarters(pos.z-Math.cos(heading)*ahead) }
    for (let seconds=cue === COMPANY.goodbye ? 5 : 12; seconds<=60; seconds+=3) {
      e.end = start+seconds
      if (prior && e.end-prior.since > COMPANY_SECONDS) break
      const hop = build(round,file,world,e,prior)
      if (!hop || hop.walks.some(w => ['dig','leap'].includes(w.home.act))) continue
      if (!hop.walks.every(w => safe(world,w.from,w.to))) break
      if (!hop.walks.every(w => safe(world,w.to,w.home))) continue
      if (room) room.send(e)
      else this.pending = hop
      if (!prior || cue === COMPANY.guide) this.guide = t+22
      this.calm = 0
      return
    }
  }
}
