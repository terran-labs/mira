import { isBelly, scores, roles } from '../../../audio/geckoJam'
import { incline } from './geckoPoses'
import { bandSeat, coat, type Fan, type Spot } from './geckoCompany'

const { sin, cos, PI, min, max } = Math
const song = scores[0]
export const secondsPerBeat = 4*song.step
const bass = song.notes.filter(h=>isBelly(h.role))
const solos = bass.filter((h,i)=>h.role!==bass[(i+bass.length-1)%bass.length].role)
const mod = (x:number,n:number) => ((x%n)+n)%n
const clamp = (x:number) => max(0,min(1,x))
function ease(x:number) { x=clamp(x); return x*x*(3-2*x) }
const windowAt = (t:number, start:number, end:number, edge:number) =>
  ease((t-start)/edge)*ease((end-t)/edge)
export const seats = roles.map((_,i)=>bandSeat(i))

/** Consecutive notes by one singer belong to a single turn. Look across
 * the loop boundary too, so joining a room mid-phrase needs no history. */
export function soloAt(seconds: number) {
  const at = mod(seconds,song.loop)
  let index = solos.length-1
  while (index>0 && solos[index].at>at+1e-7) index--
  const note = solos[index], next = solos[(index+1)%solos.length]
  const length = (next.at>note.at ? next.at : next.at+song.loop)-note.at
  const age = max(0,at-note.at)
  const strength = windowAt(age,0,length,min(.26,length*.42))
  const walk = length>=1.02 ? windowAt(age,0,length,.385) : 0
  const bow = windowAt(age,length-.31,length,.15)
  const previous = solos[(index+solos.length-1)%solos.length]
  const i = roles.indexOf(note.role), prev = roles.indexOf(previous.role)
  const mix = ease(age/.28)
  return { i, age, strength, walk, bow, nod:sin(PI*clamp(age/.29)),
    x:seats[prev].x*(1-mix)+seats[i].x*mix, z:seats[prev].z*(1-mix)+seats[i].z*mix }
}

export function danceTime(seconds:number, horn:number, stage:number) {
  const beat = seconds/secondsPerBeat
  const reply = beat-(Math.floor(horn/secondsPerBeat)+1)
  const clock = mod(beat+stage*64,576)
  return { beat, solo:soloAt(seconds), follow:soloAt(seconds-secondsPerBeat),
    ride:windowAt(clock,8,32,4), gift:windowAt(clock,200,224,6), share:windowAt(clock,392,416,5),
    reply, cheer:windowAt(reply,0,1.6,.32) }
}
export type DanceTime = ReturnType<typeof danceTime>

export function bearing(yaw: number, from: Spot, to: Spot) {
  const angle = Math.atan2(from.z-to.z,to.x-from.x)-yaw
  return Math.atan2(sin(angle),cos(angle))
}

/** Each pair comes in together. The lookout stays on the cushion while the
 * others go off in search of snacks. The next entrance starts from rest. */
export function reception(f: Fan, beat: number) {
  const age = mod(beat+f.group*31-44,128)
  const idle = f.id===8 || f.id===2
  return {
    outside: idle ? 0 : 1-windowAt(age,0,128,4),
    look: idle ? 0 : windowAt(age,3,7,1)*sin((age-3)*PI*.5),
    greet: idle || f.rank>1 ? 0 : windowAt(age,6,13,2.6),
    tap: idle ? 0 : windowAt(age,15,123,2),
    bob: idle ? 0 : windowAt(age,18,121,2),
    dance: idle ? 0 : windowAt(age,21,118,3),
    copy: idle ? 0 : windowAt(mod(beat-2*f.rank-9*f.group,32),0,13,1.5),
  }
}

/** Shared story time. A gift travels along the radius to its favourite.
 * Cushion mates each take half the distance and turn to face the music. */
export function visit(f: Fan, friend: Fan | undefined, clock: DanceTime) {
  const mood = reception(f,clock.beat)
  let x=f.x+f.approach.x*mood.outside, z=f.z+f.approach.z*mood.outside, yaw=f.yaw
  if (friend && mood.greet) {
    const d = Math.hypot(friend.x-x,friend.z-z)
    const close = (d-.76*(f.size+friend.size))*.5*mood.greet/d
    yaw += bearing(yaw,{x,z},friend)*mood.greet
    x += (friend.x-x)*close
    z += (friend.z-z)*close
  }
  // Shoulder to shoulder between stories. Ease apart before walking out.
  const lean = (f.id===6 || f.id===7) && friend
    ? mood.dance*(1-clock.share)*windowAt(mod(clock.beat+5,32),0,23,3) : 0
  if (friend && lean) {
    const adult = f.id===6 ? f : friend, young = f.id===7 ? f : friend
    const side = Math.sign((young.x-adult.x)*sin(adult.yaw)+(young.z-adult.z)*cos(adult.yaw)) || 1
    const offset = side*(f.id===6 ? -.19 : .26)
    const dx = (adult.x+young.x)/2 + sin(adult.yaw)*offset
    const dz = (adult.z+young.z)/2 + cos(adult.yaw)*offset
    x += (dx-x)*lean
    z += (dz-z)*lean
    yaw += Math.atan2(sin(adult.yaw-yaw),cos(adult.yaw-yaw))*lean
  }
  const ride = f.id===1 && friend ? clock.ride : 0
  const petal = f.id===3 ? clock.gift : 0
  if (ride && friend) {
    x += (friend.x-.10*cos(friend.yaw)-x)*ride
    z += (friend.z+.10*sin(friend.yaw)-z)*ride
    const turn = friend.yaw-yaw
    yaw += Math.atan2(sin(turn),cos(turn))*ride
  }
  if (petal) {
    const star = seats[f.favourite]
    const side = (x*star.z-z*star.x)>0 ? 1 : -1
    // Walk around the tail, ending alongside the cheek.
    const across = side*(.85+.25*sin(PI*petal))
    x += (star.x*.95-cos(star.a)*across-x)*petal
    z += (star.z*.95-sin(star.a)*across-z)*petal
    yaw += bearing(yaw,{x,z},{x:.69*star.x,z:.69*star.z})*petal
  }
  if (friend && (f.id===6 || f.id===7)) {
    const adult = f.id===6 ? f : friend
    const young = f.id===7 ? f : friend
    const sign = Math.sign((young.x-adult.x)*sin(adult.yaw)+(young.z-adult.z)*cos(adult.yaw)) || 1
    const offset = sign*(f.id===6 ? -.19 : .32)
    const seat = Math.hypot(adult.x-f.cushion.x,adult.z-f.cushion.z)<.54 ? f.cushion : adult
    x += (seat.x+sin(adult.yaw)*offset-x)*clock.share
    z += (seat.z+cos(adult.yaw)*offset-z)*clock.share
    yaw += Math.atan2(sin(adult.yaw-yaw),cos(adult.yaw-yaw))*clock.share
  }
  // The friends take turns dancing in pairs. Neither partner rears up
  // during an entrance, a ride, or while carrying a flower.
  const turn = mod(clock.beat,128)
  const first = windowAt(mod(turn+32,128),0,63,1.1)*(1-clock.ride)
  const second = windowAt(turn,54,96,1.1)*(1-clock.gift)
  const third = max(windowAt(turn,31,54,1.1),clock.ride*(1-first)*(1-second))
  const up = mood.dance*(f.id<2 ? first : f.id===3 || f.id===4 ? second :
    f.id===6 || f.id===7 ? third*(1-clock.share) : f.id===5 ? windowAt(turn,59,68,1) : 0)
  return { x,z,yaw,ride,petal,lean,up,...mood }
}

/** One diagonal has a fixed foothold through the other pair's swing.
 * At either end of the stride both pairs come to rest under the body. */
export function stride(progress:number, diagonal:number, cycles = 1) {
  const lap = Math.min(cycles-1,Math.floor(progress*cycles))
  // Each diagonal must travel the *whole* distance while it owns the
  // swing. At the handoff one pair is ahead of the hips, the other behind.
  const u = clamp(2*(progress*cycles-lap)-(diagonal>0 ? 0 : 1))
  return { delta:(lap+ease(u))/cycles-progress, lift:u===0 || u===1 ? 0 : sin(PI*u)**2 }
}

// Keep the shared steps and score in the existing Mire request. Build the
// palette only when the late venue arrives.
export function socialSteps() {
  return { stride, incline, coats: Array.from({ length:7 }, (_,i)=>coat(i)) }
}
