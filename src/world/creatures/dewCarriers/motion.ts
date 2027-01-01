import * as T from 'three/webgpu'
import { placeOf } from '../chain'
import { padTurn, solveLimb } from '../rig'
import { smooth, type Ground } from '../worldFauna/sculpt'
import type { Fan } from './body'

export interface Trace {
  x: number
  z: number
  /** Positive turns take the nose from +X towards +Z. */
  angle: number
  tuck?: number
}
export type Journey = (seconds: number, out: Trace, footprint?: boolean) => void

const { sin, cos, floor, PI } = Math
const trace = (): Trace => ({ x:0, z:0, angle:0 })
const centre = trace(), last = trace(), next = trace()
const up = new T.Vector3(), ahead = new T.Vector3()
const sole = new T.Vector3(), socket = new T.Quaternion()
const goal = { at:new T.Vector3(), turn:new T.Quaternion(), pole:new T.Vector3() }
const stride = .48, still = .59, feel = .022

function print(path: Journey, t: number, foot: T.Vector3, scale: number, out: Trace) {
  out.tuck = 0
  path(t,out,true)
  const c = cos(out.angle)*scale, s = sin(out.angle)*scale
  // Step under the hips as the knees fold. Sample at plant time
  // so lowering the belly never slides a loaded foot over the sand.
  const tuck = out.tuck ?? 0
  const x = foot.x*(1-.16*tuck), z = foot.z*(1-.29*tuck)
  out.x += x*c - z*s
  out.z += x*s + z*c
}

/** Reconstruct the last and next footprints directly from the room clock.
 * A turning foot has a fixed yaw in the world for the whole stance as well. */
export function poseFan(fan: Fan, ground: Ground, path: Journey, seconds: number, phase: number, raised: number, look: number, rest = 0, lift = 0) {
  path(seconds,centre)
  const { x,z,angle } = centre
  const c = cos(angle), s = sin(angle), y = ground(x,z)
  const dx = (ground(x+.1,z) - ground(x-.1,z))*5
  const dz = (ground(x,z+.1) - ground(x,z-.1))*5
  const slope = Math.atan(c*dx+s*dz), roll = Math.atan(s*dx-c*dz)
  const beat = seconds/stride + phase
  path(seconds+.1,next)
  path(seconds-.1,last)
  const weight = Math.min(1,Math.hypot(next.x-last.x,next.z-last.z,.18*(next.angle-last.angle))*15)
  const breath = sin(seconds*2.61 + phase*8)
  const { root,hips,ribs,shell,neck,head,frame } = fan
  const scale = frame.scale.x
  root.position.set(x,y,z)
  root.rotation.y = -angle
  hips.position.y = .464 - .2*rest - .244*sin(slope) - .034*raised - .012*weight*cos(beat*4*PI)
  hips.position.z = .028*weight*sin(beat*2*PI)+.012*(1-weight)*(1-raised)*sin(seconds*.94+phase*9)
  hips.rotation.set(roll,0,slope-.065*raised,'ZXY')
  ribs.rotation.z = .018*breath - .076*raised
  ribs.position.y = .018 + .008*breath
  shell.rotation.z = -.37*raised + .014*breath
  neck.rotation.set(0,-.42*look,-.43*raised + (.19+.32*raised)*lift + .024*breath,'YZX')
  head.rotation.set(.04*look,-.58*look,-.19*raised + (.09+.15*raised)*lift + .024*sin(1.76*seconds+phase),'YZX')
  fan.blink(smooth(cos(seconds*1.43 + phase*6),.993,1))
  for (let i=0; i<2; i++) {
    fan.ears[i].rotation.z = .072*sin(seconds*2.3 + phase*5 + i) - .18*raised
    fan.arms[i].touch(rest)
  }
  for (let i=0; i<4; i++) {
    const l = fan.legs[i]
    const t = beat + (i===0 || i===3 ? 0 : .5)
    const u = t-floor(t), start = seconds - u*stride
    // A driver can steer after a foot has landed. Hold that footprint
    // until lift, even as the route of the next step bends round the car.
    const last = l.print
    if (floor(t)!==l.plantBeat || Math.hypot(last.x-x,last.z-z)>.58) {
      print(path,start + still*.5*stride,l.foot,scale,last)
      l.plantBeat = floor(t)
    }
    print(path,start + (1+still*.5)*stride,l.foot,scale,next)
    const f = smooth(u,still,1)
    const px = last.x + (next.x-last.x)*f, pz = last.z + (next.z-last.z)*f
    const yaw = last.angle + Math.atan2(sin(next.angle-last.angle),cos(next.angle-last.angle))*f - angle
    const lift = Math.min(.046,.46*Math.hypot(next.x-last.x,next.z-last.z))*sin(PI*f)
    const sx = (ground(px+feel,pz)-ground(px-feel,pz))/(2*feel)
    const sz = (ground(px,pz+feel)-ground(px,pz-feel))/(2*feel)
    up.set(-sx*c-sz*s,1,sx*s-sz*c)
    ahead.set(cos(yaw),0,sin(yaw))
    padTurn(up,ahead,goal.turn)
    goal.at.set((px-x)*c+(pz-z)*s,ground(px,pz)+lift-y,(pz-z)*c-(px-x)*s).divideScalar(scale)
    goal.pole.set(l.fore ? -.36 : .36,.24+.46*rest,l.side)
    // If a sidestep carries the shoulder past a straight leg's reach,
    // let the shoulder follow the foot by just the shortfall. Both
    // segments keep their length and the sole stays on its print.
    l.arm.position.copy(l.hip)
    if (solveLimb(l.joints,frame,l.spec,goal)>1e-6) {
      placeOf(l.paw,frame,sole)
      socket.copy(hips.quaternion)
      if (l.fore) socket.multiply(ribs.quaternion)
      l.arm.position.add(sole.subVectors(goal.at,sole).applyQuaternion(socket.invert()))
    }
  }
}
