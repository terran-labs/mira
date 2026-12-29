import { Quaternion, Vector3 } from 'three/webgpu'
import { booth, groove } from './geckoSocialBooth'
import { pair } from './geckoSocialPair'
import { dance, ease, frame, hit, place, reach, windowAt, type SocialArgs } from './geckoSocialRig'

export { slidePoint, stairPoint } from './geckoSocialBooth'
export type { SocialArgs, GeckoActor } from './geckoSocialRig'

/** Seek the room clock to these beats within any 96 beat set. */
export const socialCues = {
  palms: 3, shoulders: 10, lift: 13, handstand: 19, vault: 24.5,
  climb: 83, duet: 87.75, tap: 89, tailTap: 90, slide: 94, splash: 95,
}

const { cos, sin, PI, hypot } = Math
const front = new Vector3(), up = new Vector3(), side = new Vector3(), scale = new Vector3()
const point = new Vector3()
const pads = Array.from({length:4},()=>({toe:new Vector3(),normal:new Vector3(),lift:0}))
const pad = (end:number,s:number)=>pads[(end>0 ? 2 : 0)+(s>0 ? 1 : 0)]
const vertical = new Vector3(0,1,0), tilt = new Quaternion()

function hang(args:SocialArgs,i:number,perch:SocialArgs['perches'][number]) {
  const {steps,clock,draw}=args
  // Face down the cave wall towards the circle. A ceiling directly over
  // the circle needs a tangent even when the audience is straight below.
  up.copy(perch.normal).normalize()
  if (Math.abs(up.y)<.8) front.set(0,-1,0)
  else front.copy(perch.point).negate()
  front.projectOnPlane(up)
  if (front.lengthSq()<1e-6) front.set(1,0,0).projectOnPlane(up)
  side.crossVectors(front.normalize(),up).normalize()
  // Scuttle diagonally up, hang on all four toes, then retrace the
  // footholds. All offsets live in the tangent plane, even overhead.
  const size = .66, along = -.27, across = i%2 ? .24 : -.24
  const travel = windowAt((clock.beat+2*i)%8,0,7,2)
  // Check all four contacts before drawing. A thin hole within the patch
  // can still break a stride. Stay at the start or join the ring instead.
  function footing(t:number) {
    point.copy(perch.point).addScaledVector(front,along*t).addScaledVector(side,across*t)
    if (perch.project && !perch.project(point)) return false
    for (let end=-1;end<=1;end+=2) for (let s=-1;s<=1;s+=2) {
      const target=pad(end,s)
      const {toe,normal}=target
      const {delta,lift}=steps.stride(t,s*end,3)
      const x=(end>0 ? .215 : -.365)*size+along*(t+delta)
      const z=s*.336*size+across*(t+delta)
      toe.copy(perch.point).addScaledVector(front,x).addScaledVector(side,z)
      normal.copy(up)
      if (perch.project && (!perch.project(toe,normal) || normal.dot(up)<.7)) return false
      toe.addScaledVector(normal,.026*size).sub(point).multiplyScalar(1/size)
      normal.set(normal.dot(front),normal.dot(up),normal.dot(side))
      target.lift=lift
    }
    return true
  }
  if (!footing(travel) && !footing(0)) return audience(args,i,args.count-7)
  frame.makeBasis(front,up,side).scale(scale.setScalar(size)).setPosition(point)
  const actor = draw(i,frame,true)
  if (!actor) return
  const b = clock.beat-i*.28
  const wave = sin(PI*b)
  dance(steps,actor,i,b,wave,.036*hit(b),.16+.18*hit(b/2),.23*wave)
  actor.neck.rotation.z += .38
  // A soft amber rim separates the back from the cooler stone.
  actor.root.userData.voice.set(1,.63,.26,1.68+.12*sin(.5*PI*b))
  for (const leg of actor.legs) {
    const {toe,normal,lift}=pad(leg.end,leg.side)
    reach(actor,leg,toe.dot(front),toe.dot(up)+.038*lift,toe.dot(side))
    leg.foot.quaternion.multiply(tilt.setFromUnitVectors(vertical,normal))
    leg.foot.rotation.z += leg.end*.16*lift
  }
}

function audience({steps,clock,player,ground,draw}:SocialArgs,i:number,n:number) {
  // Leave the back open to the booth, and a lane through the front
  // between two tails. The shorter children sit nearest the sea.
  const k = i-7, half = Math.ceil(n/2)
  const a = k<half ? -2.41+2.03*k/Math.max(1,half-1) : .38+2.03*(k-half)/Math.max(1,n-half-1)
  const r = 2.69+.14*sin(i*4)
  const x = r*sin(a), z = r*cos(a), yaw = a+PI/2
  const size = .57+.13*sin(i*31)**2+.09*(1-cos(a))
  const y = ground(x,z)
  place(frame,x,y,z,size,yaw)
  const actor = draw(i,frame,false)
  if (!actor) return

  const { beat,dj,next,mix } = clock
  const phase = beat%32, lap = (phase+32-6*k/n)%32
  const wave = windowAt(lap,0,2.5,1.2)
  const drop = windowAt(phase,14,16,.4)
  const copy = windowAt(phase,16+k%3,24,1.3)
  const scratch = groove(dj,beat-1)*(1-mix)+groove(next,beat-1)*mix
  const dx = player.x-x, dz = player.z-z
  const distance = hypot(dx,dz)
  const reply = player.strength*(1-ease(distance,2,8))
  const look = -(dx*sin(yaw)+dz*cos(yaw))/Math.max(.35,distance)
  const echo = Math.max(copy,reply)
  const arms = Math.max(windowAt(phase,0,15,1.5),windowAt(phase,22,32,1.2),wave,echo)*(1-drop)
  const pulse = hit(beat-.026*(k%3))
  const sway = (1-echo)*sin(PI*beat+i)*.74+echo*scratch
  dance(steps,actor,i,beat,sway,.018+.052*pulse+.053*wave-.032*drop,
    arms*(.92+.24*wave-.46*echo),.19*sway+.45*look*reply)
  actor.neck.rotation.y += .77*look*reply
  actor.neck.rotation.z += .24*reply+.12*wave
  actor.sac.scale.setScalar(1+.46*reply*pulse+.15*wave)
  actor.root.userData.voice.w = wave+.58*reply
  for (const leg of actor.legs) {
    const {end,side:s,foot} = leg
    point.set(end>0 ? .215 : -.365,0,s*.336).applyMatrix4(frame)
    foot.position.y += (ground(point.x,point.z)-y)/size
    if (end<0) continue
    const clap = pulse**2
    reach(actor,leg,.14,.55+.12*pulse+.23*wave,s*(.38-.36*clap+.13*wave),arms)
    foot.rotation.x += s*PI/2*arms*clap*(1-echo)
    // Copy the platter scratches one beat later. A nearby player can
    // call up the same response between the band's answering phrases.
    reach(actor,leg,.27+.104*s*scratch,.23+.29*Math.max(0,s*scratch),s*.34,echo*arms)
  }
}

/** Only the tidal stage calls this. Cast indices stay with the same
 * performers across all five sets and the wrap back to Sub-Belly. */
export function socialShow(args:SocialArgs) {
  const {count,perches} = args
  for (let i=0;i<5;i++) booth(args,i)
  pair(args,false)
  pair(args,true)
  const ring = count-7-Math.min(4,perches.length)
  for (let i=7;i<count;i++) {
    if (i<7+ring) audience(args,i,ring)
    else hang(args,i,perches[i-7-ring])
  }
}
