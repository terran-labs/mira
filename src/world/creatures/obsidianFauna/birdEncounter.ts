import { MathUtils } from 'three/webgpu'
import { CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, creatureKey, toQuarters, type CreatureEvent } from '../../../../shared/creatureEvents'
import { wrapDelta, wrapDistance } from '../../../../shared/wrap'
import type { ChimePart } from '../../../audio/song/chimeStage'
import type { WorldPerson } from '../../people'
import { creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../events'
import type { CreaturePlan } from '../plan'
import type { CreatureGround } from '../pose'
import type { birdFrames } from './birdBodies'
import type { GlassBank } from './glassBank'
import { glassFlight } from './glassFlight'
import { walkClear, type CoolGround } from './birdTraffic'
import { emberlingPose, swingFor } from './pack'

const plan = CREATURE_PLANS.fireGlassBirds
const flock = creatureKey({plan,group:0,member:0})
export const NOTICE = 11
const duration = 6
const empty: readonly WorldPerson[] = []
const ease = (t:number) => MathUtils.smoothstep(t,0,1)

/** Everyone plays only the echoed invitation, including the sender. A refusal leaves the old round intact. */
export function birdEncounter(bank: GlassBank, y: number, size: number) {
  let solo: CreatureEvent | undefined, askAfter = -Infinity
  let session = creatureRoom(), epoch = creatureRoomEpoch
  return (now:number, vehicles:readonly WorldPerson[]) => {
    const room = creatureRoom()
    if (session !== room || epoch !== creatureRoomEpoch) {
      session = room
      epoch = creatureRoomEpoch
      solo = undefined
      askAfter = -Infinity
    }
    const agreed = room && currentCreatureEvent(flock,now)
    if (agreed?.kind === CREATURE_ASIDE && Math.abs(agreed.end-agreed.start-duration)<.001 &&
        wrapDistance(bank.x,bank.z,agreed.x/4,agreed.z/4,size) <= NOTICE+.3) return agreed
    if (solo && now >= solo.end) solo = undefined
    if (solo || now < askAfter) return solo
    for (const v of vehicles) {
      if (room && !room.speaksFor(v.id)) continue
      const vx = v.vx ?? 0, vz = v.vz ?? 0, speed2 = vx*vx+vz*vz
      const x = wrapDelta(bank.x,v.x,size), z = wrapDelta(bank.z,v.z,size)
      if (speed2 < .4 || Math.abs(v.y-y)>5 || x*x+z*z>NOTICE**2) continue
      const until = -(x*vx+z*vz)/speed2
      if (until < 0 || until > 2.6 || Math.hypot(x+vx*until,z+vz*until)>5+(v.hull ?? 1)) continue
      const start = now+(room ? CREATURE_EVENT_LEAD : 0)
      const e = { plan,group:0,member:0,kind:CREATURE_ASIDE,who:v.id,start,end:start+duration,
        x:toQuarters(v.x),z:toQuarters(v.z) }
      askAfter = now+1.5
      if (room) room.send(e)
      else solo = e
      break
    }
    return solo
  }
}

function listen(part: ChimePart, x:number, z:number, hx:number, hz:number, size:number) {
  const dx = wrapDelta(x,part.x,size), dz = wrapDelta(z,part.z,size)
  return MathUtils.clamp(Math.atan2(hx*dz-hz*dx,hx*dx+hz*dz),-1.1,1.1)
}

/** Follow the shared round under the sidestep. A passing vehicle must
 * not trigger a jump that takes the ground shield away at contact. */
export function sampleBirds(bank: GlassBank, pack: CreaturePlan, size:number, t:number, ground:CreatureGround,
  frames:ReturnType<typeof birdFrames>, pass?:CreatureEvent, song?:ChimePart, cars:readonly WorldPerson[] = empty,
  cool?:CoolGround, elapsed?:number) {
  const dt = !Number.isFinite(frames.sampled) ? Infinity : elapsed ?? (t<frames.sampled ? Infinity : t-frames.sampled)
  frames.sampled = t
  const ago = pass ? t-pass.start : -Infinity
  const lift = ease((ago-.15)/1.05)*ease((duration-.65-ago)/1.25)
  const spread = ease(ago/.32)*ease((duration-ago)/.82)
  const cue = song?.cue, hear = cue && song && wrapDistance(bank.x,bank.z,song.x,song.z,size)<190 ? cue.gain : 0
  const side = pass && wrapDelta(bank.x,pass.x/4,size)*bank.hx+wrapDelta(bank.z,pass.z/4,size)*bank.hz > 0 ? -1 : 1
  for (let i=0;i<frames.wings.length;i++) {
    const f = frames.wings[i]
    glassFlight(bank,i,t,ground,f,frames.roosts[i],lift,spread,cars,size,dt)
    if (song && hear && !i) {
      const attention = hear*f.pose.neck
      f.pose.headYaw += (listen(song,f.x,f.z,f.hx,f.hz,size)-f.pose.headYaw)*attention
      f.pose.tilt += .22*attention
    }
  }
  for (let i=0;i<frames.walkers.length;i++) {
    const {body,frame,member} = frames.walkers[i]
    const ox = body.x, oy = body.y, oz = body.z
    emberlingPose(pack,i,t,ground,body,frame)
    const into = Math.min(ago-i*.055,duration-ago-i*.055)
    const look = frame.look
    if (song && hear && (i===1 || i===3)) {
      const attention = hear*(1-look.sleep)
      look.headYaw += (listen(song,body.x,body.z,body.hx,body.hz,size)-look.headYaw)*attention
      look.tilt += (.42-look.tilt)*attention
      look.crest += (.95-look.crest)*attention
    }
    if (into>0) {
      const u = ease(into/1.65), length = 1.55, distance = side*length*u
      const { scale, species: { walk } } = member.spec
      const dx = bank.hx*distance, dz = bank.hz*distance
      const step = ground(body.x+dx,body.z+dz)-ground(body.x,body.z)
      const wake = ease(into/.26)
      body.y += step+.285*scale*Math.max(frame.bath,frame.nap)*wake
      body.x += dx
      body.z += dz
      look.sleep *= 1-wake
      look.curl *= 1-wake
      look.tailWrap *= 1-wake
      look.arms = Math.max(look.arms,.86*Math.sin(Math.PI*u))
      // Alternate the two feet while stepping off a resting spot. The
      // last half stride brings them level. Retrace the prints on return.
      // An ongoing walk or a lookout hop already supplies its footfalls.
      const steps = 2*Math.ceil(length/(walk.stride*scale))
      const phase = (steps+1)*u
      // Give the feet back to their regular stride before it starts,
      // and pick up a sidestep from where the last stride planted them.
      const aside = body.moving ? 0 : ease(Math.min(body.since,body.until)/.35)*(1-frame.hop)
      for (let j=0;j<body.feet.length;j++) {
        const foot = body.feet[j]
        let travel = distance, lift = 0
        if (aside) {
          const beat = 2*Math.floor((phase-j)/2)+j
          const from = Math.max(0,beat-1), to = Math.min(steps,beat+1)
          const swing = Math.min(1,(phase-beat)/(2*(1-walk.duty)))
          travel += aside*(side*length*(from+(to-from)*ease(swing))/steps-distance)
          if (from!==to && swing>0 && swing<1) {
            const free = aside*Math.sin(Math.PI*swing)
            lift = walk.lift*scale*free
            // The toe hangs as far as the foot is off the ground, never further:
            // a full swing here would snap it level where the regular walk takes over (#1303).
            foot.swing = swingFor(Math.max(Math.sin(Math.PI*foot.swing),free))
            foot.stance = 0; foot.lift += lift
          }
        }
        const fx = bank.hx*travel, fz = bank.hz*travel
        foot.y += ground(foot.x+fx,foot.z+fz)-ground(foot.x,foot.z)+lift
        foot.x += fx
        foot.z += fz
      }
    }
    const speed = member.spec.species.fast.speed*member.spec.scale
    walkClear(bank,body,ground,cars,size,ox,oy,oz,speed*dt,member.spec.side,cool)
  }
}
