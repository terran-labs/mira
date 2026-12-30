import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { dance, ease, frame, hit, place, reach, tau, track, windowAt, type GeckoActor, type SocialArgs } from './geckoSocialRig'

const { atan, atan2, cos, hypot, PI, sin } = Math
const deck = 1.55, run = 2.1, length = run*Math.SQRT2
const radius = hypot(3.7,2.9), arc = atan2(3.7,-2.9)

// Bow out around the stalk, perpendicular to the original run. This keeps
// the tread coordinate used by the feet and both landing points unchanged.
const bow = .29
const curve = (t:number) => bow*sin(PI*t)**2
const heading = (t:number) => atan(bow*PI*sin(2*PI*t)/run)
export function stairPoint(t:number,out=new Vector3()) {
  const d = curve(t)
  return out.set(-3.7+run*t-d,deck*t,-2.9-run*t-d)
}
/** Distance up the original run also locates a point on the bowed stairs.
 * The foot and the mesher must include the same height at the toe of the bank. */
export function treadHeight(s:number,base:number) {
  return deck*Math.ceil(8*s)/8+base*(1-s)
}
export function slidePoint(t:number,out=new Vector3()) {
  const d = curve(t)
  return out.set(1.6+run*t+d,deck*(1-ease(t,0,1)),-5+run*t-d)
}

const spot = new Vector3()
// Each queue position moves one place left during the change. The one
// leaving the chute takes the newly vacant place on the right.
function route(m:Matrix4,slot:number,t:number,size:number,ground:SocialArgs['ground']) {
  if (slot>1) {
    const walk = ease(t,1,14)
    const a = arc*((slot-1-walk)*2/3-1)
    const x = radius*sin(a), z = radius*cos(a)
    return place(m,x,ground(x,z),z,size,a+PI/2+PI/2*windowAt(t,0,15,2))
  }
  const tap = windowAt(t,7.75,11,1)
  const station = .79-.39*tap
  if (slot===1) {
    const climb = ease(t,.75,6)
    stairPoint(climb,spot)
    // Clear the raised noses while the pads plant on individual treads.
    spot.y += deck/16*windowAt(climb,0,1,.12)
    const enter = ease(t,6,7.75)
    const left = -station*(1-ease(t,11,14))
    const turn = heading(climb)
    const tilt = atan(deck*cos(turn)/length)*windowAt(t,.65,6.25,.9)
    return place(m,spot.x+(left-spot.x)*enter,spot.y+ground(-3.7,-2.9)*(1-climb),spot.z-.14*enter,
      size,PI/2-arc+(arc-PI/4)*ease(t,0,1)-3*PI/4*ease(t,5.75,7.75)+turn,tilt)
  }
  const exit = ease(t,10.5,12.75)
  const slide = Math.min(1,Math.max(0,(t-12.75)/2.25))**1.55
  slidePoint(slide,spot)
  const turn = heading(slide)
  const tilt = -atan(6*slide*(1-slide)*deck*cos(turn)/length)
  return place(m,station*ease(t,1,5)*(1-exit)+spot.x*exit,spot.y+ground(3.7,-2.9)*slide,
    spot.z-.14*(1-exit),size,-PI/2+PI/4*exit+(arc-5*PI/4)*ease(t,15,15.75)+turn,tilt)
}

// Sub-Belly plays half time, Gecko-Tek chops twice a beat, Tidepool
// rolls, Cricket-Funk skips the offbeat and Abyssal sweeps four beats.
export function groove(id:number,beat:number) {
  switch (id) {
    case 0: return sin(PI*beat)
    case 1: return .87*Math.tanh(2*sin(tau*beat))
    case 2: return sin(PI*beat/2)
    case 3: return .63*sin(PI*beat)+.37*sin(tau*beat+1.4)
    default: return cos(PI*beat/4)
  }
}
const sizes = [1.08,.92,1,.86,1.04]
const accents = [[1,.46,.1],[.04,.93,1],[.06,1,.46],[1,.19,.55],[.53,.18,1]]
const dyes = [2,4,0,3,1]

const contact = new Vector3(), bend = new Vector3(), curl = new Vector3()
const baseTurn = new Quaternion(), endTurn = new Quaternion()
/** The curled ends touch behind the mixer just after the high five.
 * Solve two links to the last tail joint, keeping the sculpt's lengths
 * even for a little DJ taking over from the biggest one. */
function tailTap({tail,hips}:GeckoActor,side:number,size:number,amount:number) {
  contact.set(-.96/size,.16/size,side*.39/size).sub(hips.position).sub(tail[0].position)
  curl.addVectors(tail[2].position,tail[3].position)
  const d = contact.length(), first = tail[1].position
  const along = (first.lengthSq()+d*d-curl.lengthSq())/(2*d)
  const across = Math.sqrt(Math.max(0,first.lengthSq()-along*along))
  bend.set(-contact.z,0,contact.x).setLength(across).addScaledVector(contact,along/d)
  baseTurn.setFromUnitVectors(curl.copy(first).normalize(),bend.normalize())
  tail[0].quaternion.slerp(baseTurn,amount)
  contact.addScaledVector(bend,-first.length()).applyQuaternion(baseTurn.invert()).normalize()
  curl.addVectors(tail[2].position,tail[3].position).normalize()
  tail[1].quaternion.slerp(endTurn.setFromUnitVectors(curl,contact),amount)
  tail[2].quaternion.slerp(endTurn.identity(),amount)
}

export function booth({steps,clock,ground,draw}:SocialArgs,id:number) {
  const {dj,next,remaining,beat} = clock
  const t = Math.max(0,16-remaining)
  const slot = id===dj ? 0 : id===next ? 1 : (id-dj+5)%5
  const size = sizes[id]
  const path = (m:Matrix4,u:number) => route(m,slot,u,size,ground)
  path(frame,t)
  const incoming = slot===1, outgoing = slot===0
  const slide = outgoing ? windowAt(t,12.5,15.5,.45) : 0
  const elevated = incoming ? t>.75 : outgoing && t<15
  const body = draw(id,frame,elevated)
  if (!body) return
  const play = incoming ? ease(t,6,7.65) : outgoing ? 1-ease(t,10.5,12) : 0
  const tap = play*windowAt(t,7.75,11,1)
  const wave = groove(id,beat), pulse = hit(beat)
  const bass = id===0 ? hit(beat/2) : 0
  const sway = wave*(1-.86*tap)*(1-slide)
  dance(steps,body,dyes[id],beat,sway,.02+.044*pulse+.044*bass-.047*slide,
    play*(.4+.22*pulse+.41*tap)+.09*(1-play),.2*sway)
  const [r,g,b] = accents[id]
  body.root.userData.voice.set(r,g,b,pulse*(.24+.9*play))
  body.root.userData.pressure = bass
  body.belly.scale.set(1,1+.34*bass,1+.5*bass)
  body.sac.scale.setScalar(1+.48*pulse*play+.3*bass)
  body.neck.rotation.y += (incoming ? .81 : -.81)*tap
  body.skull.rotation.x += .22*sway
  body.skull.rotation.z += (id===1 ? .18*hit(2*beat) : id===3 ? .26*wave : 0)*play
  for (let j=0;j<body.tail.length;j++) {
    body.tail[j].rotation.z -= .12*slide+(id===4 ? .15*hit((beat-j*.3)/4) : 0)
  }
  if (tap) tailTap(body,incoming ? -1 : 1,size,tap*windowAt(t,8.75,10.75,.8))
  const floor = (x:number,z:number) => {
    if (incoming) {
      const s = (x+3.7-z-2.9)/(2*run)
      if (s<=0) return ground(x,z)
      const h = s>=1 ? deck : treadHeight(s,ground(-3.7,-2.9))
      return t<1 ? ground(x,z)*(1-ease(t,0,1))+h*ease(t,0,1) : h
    }
    return outgoing && t<13 ? deck : ground(x,z)
  }
  if (t>0 && t<16) track(body,path,t,floor,incoming ? .18 : .09,1-slide)

  for (const leg of body.legs) {
    const { side,end } = leg
    if (slide) reach(body,leg,.31*end,.15+.06*pulse,side*.49,slide)
    if (!play || end<0) continue
    // In solo position the two pads ride opposite inner rims. Move
    // both to one disc while sharing the booth with the next player.
    const share = incoming ? 1-ease(t,11,14) : ease(t,1,5)
    const scratch = groove(id,beat-side*.17)
    const up = (id===3 ? hit(beat+.5) : id===4 ? hit(beat/4) : pulse)**4
    const cue = (side===1 ? up : 0)*(1-tap)
    reach(body,leg,(.34+.068*scratch-.1*cue)/size,(.297+.29*cue)/size,
      side*(.489-.213*share+.036*sway)/size,play)
    if (side===(incoming ? -1 : 1)) {
      // Local +Z points left across the decks. The inside pads meet
      // above the mixer, including when the two bodies differ in size.
      reach(body,leg,.15/size,(.57+.05*pulse)/size,side*.384/size,tap)
      leg.foot.rotation.x += -side*PI/2*tap
    }
  }
}
