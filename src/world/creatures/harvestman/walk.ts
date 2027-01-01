/** Local path for the spire root crossing. +X down the bank, +Z across it. */
import * as T from 'three/webgpu'
import { legOn, turnOnSpot, type CreatureLeg, type CreatureMember, type GaitSpec, type LegSpec } from '../plan'
import { archedWalkPose, newCreaturePose, pathSeat, settlePose, standPose, type CreatureGround } from '../pose'
import { chooseLimbPole, padTurn, solveLimb } from '../rig'
import { placeOf } from '../chain'

export const HIP = .78, RADIUS = .022, END = 2.88
// A cross section at the 24.1 cm crest on 562949. The base slopes both ways.
export const bank: CreatureGround = (x,z) => {
  const u = Math.min(1, Math.abs(x + .055 * z) / .40)
  return .036 * x + .018 * z + .241 * (1 - u*u*(3 - 2*u))
}

function memberFor(pairs: 3 | 4) {
  const legs: LegSpec[] = [], phases: number[] = [], probes: number[] = []
  for (const side of [-1,1]) {
    function add(hipX: number, hipZ: number, footX: number, footZ: number, phase: number, feel = false) {
      if (feel) probes.push(legs.length)
      legs.push({ hipX, hipY: HIP, hipZ: side*hipZ, footX, footZ: side*footZ,
        upper: feel ? 1.03 : .82, lower: feel ? 1.55 : 1.35, cannon: 0, ankle: 0, fore: hipX > 0 })
      phases.push(side < 0 ? phase : .5 - phase)
    }
    add(.12,.235,.89,.98,0)
    if (pairs === 4) add(.276,.156,1.72,.39,.5,true)
    add(-.036,.24,-.075,1.27,.5)
    add(-.227,.20,-1.05,.82,0)
  }
  const gait: GaitSpec = { phases, duty:.68, stride:.72, speed:.36, lift:.145, bob:.012, bobRate:2, rock:.009 }
  const species = { legs, walk:gait, fast:gait, radius:1.9, turnRadius:1, hurryOver:Infinity,
    trunk: { fore:.56, aft:-.56 }, tilt:{pitch:.17,roll:.12} }
  const member: CreatureMember = { spec:{species, scale:1, lag:0, side:0}, legs:[], x:-END,z:0,hx:1,hz:0,seed:0 }
  return { member, probes }
}

export interface Parked { x: number; z: number; radius: number }

/** Refuse a blocked rehearsal lane before stepping off. The animal waits
 * on the near side of a gap or a parked vehicle. */
function clearLane(ground: CreatureGround, radius: number, car?: Parked) {
  if (car && Math.hypot(Math.max(0,Math.abs(car.x)-END),car.z) <= radius + car.radius) return false
  for (let i=-48; i<=48; i++) for (let j=-19; j<=19; j++) {
    const x = i*.1, z = j*.1, y = ground(x,z)
    if (!Number.isFinite(y) || Math.abs(y-ground(x-.1,z))>.14 || Math.abs(y-ground(x,z-.1))>.14) return false
  }
  return true
}

function itinerary(member: CreatureMember) {
  const { spec } = member, gait = spec.species.walk
  let duration = 0
  function add(leg: CreatureLeg) {
    // Count the two stationary half steps too, so the probes meet their
    // starting phase exactly even after an about turn or a cold join.
    const u = leg.path.u, n = u.length-1
    const extra = 1-gait.duty + 1-gait.duty*.5
    const full = leg.still ? 13 : Math.round(u[n]+extra)
    const scale = (full-extra)/u[n]
    for (let i=0; i<=n; i++) u[i] *= scale
    if (leg.still) {
      leg.speed /= scale
      leg.move = leg.path.length/leg.speed + leg.ramp
    }
    leg.start = duration
    duration += leg.pre + leg.move + leg.post
    member.legs.push(leg)
  }
  for (const dir of [1,-1]) {
    const n=97, length=2*END, ds=length/(n-1)
    const path={ n, ds, length, x:Float64Array.from({length:n},(_,i)=>(i*ds-END)*dir),z:new Float64Array(n),
      hx:new Float64Array(n).fill(dir), hz:new Float64Array(n), u:new Float64Array(n) }
    add(legOn(path,gait,1,gait.speed,member.legs.length))
    add(turnOnSpot(spec,dir*END,0,dir,0,-dir,0,member.legs.length)!)
  }
  return duration
}

export function walkingStudy(pairs: 3 | 4 = 4, ground: CreatureGround = bank, car?: Parked, bankSide?: 'path' | 'seat') {
  const { member, probes }=memberFor(pairs)
  const { legs, radius, walk }=member.spec.species
  const duration=itinerary(member), pose=newCreaturePose(legs.length)
  // Real crossings are surveyed before seating. On this bank the inner feet
  // plant on the buttress. Contract only their prints near the trunk. The
  // mapping depends on the chosen print, never on the moving centre of mass.
  const clear=!!bankSide || clearLane(ground,radius,car)
  function narrow(x:number,z:number) {
    if (z<.86 || Math.abs(x)>1.45) return z
    const bend=Math.min(1,(z-.86)/.41)
    return z-.25*bend*bend*(1-T.MathUtils.smoothstep(Math.abs(x),.25,1.45))
  }
  const footGround:CreatureGround=bankSide==='path' ? (x,z)=>ground(x,narrow(x,z)) : ground
  const root=new T.Group(), body=new T.Bone()
  body.position.y=HIP
  root.add(body)
  const limbs=legs.map(spec=>{
    const upper=new T.Bone(), lower=new T.Bone(), foot=new T.Bone()
    body.add(upper); upper.add(lower); lower.add(foot)
    upper.position.set(spec.hipX,0,spec.hipZ)
    return { upper,lower,foot }
  })
  const starts=member.legs.map(l=>pathSeat(l.path,false,{x:0,z:0,hx:1,hz:0}))
  const socket=new T.Vector3(), up=new T.Vector3(), ahead=new T.Vector3()
  const goal={ at:new T.Vector3(), pole:new T.Vector3(), turn:new T.Quaternion() }
  // Probe along both bones. Even the segment below a clear knee can cut
  // the back of a ridge. All positions passed by the rig are root local.
  function gap(a:T.Vector3,b:T.Vector3,t:number) {
    const u=a.x+(b.x-a.x)*t,v=a.z+(b.z-a.z)*t
    const x=pose.x+u*pose.hx-v*pose.hz,z=pose.z+u*pose.hz+v*pose.hx
    return pose.y+a.y+(b.y-a.y)*t-ground(x,z)-RADIUS
  }
  function room(knee:T.Vector3) {
    let free=gap(socket,knee,.25)
    free=Math.min(free,gap(socket,knee,.5),gap(socket,knee,.75))
    for(let j=0;j<=10;j++) free=Math.min(free,gap(knee,goal.at,j*.094))
    return free
  }
  let missed=0, short=0
  function at(seconds:number,stand=false,dip=0,centred=bankSide==='seat') {
    if (!clear || stand) {
      standPose(member,centred ? {x:0,z:0,hx:1,hz:0} : starts[0],ground,pose)
      settlePose(member,ground,pose)
    } else {
      const t=((seconds%duration)+duration)%duration
      let i=0
      while (i+1<member.legs.length && t>=member.legs[i+1].start) i++
      const leg=member.legs[i]
      archedWalkPose(member,leg,t-leg.start,starts[i],footGround,pose,probes,1-walk.duty)
      if (bankSide==='path') for (let j=0;j<pose.feet.length;j++) {
        const foot=pose.feet[j]
        if (!probes.includes(j)) foot.z=narrow(foot.x,foot.z)
        else if (foot.z>0 && Math.abs(pose.hz)<.001) {
          // Sweep the long pair sideways towards the crest on a circular
          // arc. Lengthening the stroke here would leave the surveyed lane.
          const span=Math.hypot(foot.x-pose.x,foot.z)
          const along=Math.sqrt(span*span-1.05**2)
          const feel=1-T.MathUtils.smoothstep(Math.abs(pose.x+along*pose.hx),.12,1.04)
          if (!feel) continue
          foot.z+=(1.05-foot.z)*feel
          foot.x=pose.x+pose.hx*Math.sqrt(span*span-foot.z*foot.z)
          foot.y=ground(foot.x,foot.z)+foot.lift
        }
      }
    }
    const {hx,hz}=pose
    root.position.set(pose.x,pose.y,pose.z)
    root.rotation.y=pose.yaw
    body.position.y=HIP-dip*.135
    body.rotation.set(pose.roll,0,pose.pitch-dip*.085)
    missed=short=0
    for(let i=0;i<legs.length;i++) {
      const limb=limbs[i], foot=pose.feet[i], spec=legs[i]
      const x=foot.x,z=foot.z,dx=x-pose.x,dz=z-pose.z
      const sx=(ground(x+.02,z)-ground(x-.02,z))*25, sz=(ground(x,z+.02)-ground(x,z-.02))*25
      up.set(-sx*hx-sz*hz,1,sx*hz-sz*hx)
      ahead.set(foot.hx*hx+foot.hz*hz,0,foot.hz*hx-foot.hx*hz)
      padTurn(up,ahead,goal.turn)
      goal.at.set(dx*hx+dz*hz,foot.y-pose.y,dz*hx-dx*hz)
      placeOf(limb.upper,root,socket)
      goal.pole.set(spec.footX*.6,1,spec.footZ*.6)
      if (!chooseLimbPole(spec,socket,goal.at,goal.pole,room)) missed++
      short=Math.max(short,solveLimb(limb,root,spec,goal))
    }
    root.updateMatrixWorld(true)
    return pose
  }
  return { member, root, body, limbs, pose, duration, probes, ground, clear, at,
    get blockedLegs(){return missed}, get residual(){return short} }
}
export type Study = ReturnType<typeof walkingStudy>
