import { Matrix4, Vector3 } from 'three/webgpu'
import { dance, ease, frame, hit, place, reach, tau, track, windowAt, type SocialArgs } from './geckoSocialRig'

const { PI, cos, sin } = Math
const size = .87, apart = .94
const palm = (t:number) => windowAt(t,0,8,1.75)
const shoulder = (t:number) => windowAt(t,8,16,2)
const lift = (t:number) => windowAt(t,11,15,1.5)
const invert = (t:number) => windowAt(t,16,22,1.6)
const turn = (t:number) => ease(t,8,9.5)*(1-ease(t,20.5,22))
const vault = (t:number) => windowAt(t,1,4,1.5)

/** The pair exchanges places twice. The first flyer becomes the second
 * springboard, so both can walk straight into the next phrase. */
function crossing(m:Matrix4,right:boolean,t:number,ground:SocialArgs['ground']) {
  const second = t>=27
  const u = t-(second ? 27 : 22)
  const flyer = right===second
  const across = ease(u,1,4)
  const x = apart*(flyer ? 2*across-1 : 1-2*ease(u,.25,4.75))
  const y = ground(x,0)
  if (flyer) {
    const angle = second ? -PI*ease(u,4,5) : 0
    return place(m,x,y+.56*vault(u),0,size,angle,.27*sin(tau*across))
  }
  const angle = -PI/2*((second ? 0 : 2)*(1-ease(u,0,1.4))+windowAt(u,0,5,1.4))
  return place(m,x,y,0,size,angle)
}

function pairPath(m:Matrix4,right:boolean,t:number,ground:SocialArgs['ground']) {
  t = (t+32)%32
  if (t>=22) return crossing(m,right,t,ground)
  const side = right ? 1 : -1
  const spin = tau*ease(t,2,6)
  const angle = spin-PI*(right ? 1 : 0)+side*PI/2*turn(t)
  const r = apart-.77*palm(t)-.766*shoulder(t)-.174*ease(lift(t),.45,1)
  let x = side*r*cos(spin), z = -side*r*sin(spin)
  const high = right ? lift(t) : 0
  z += .27*high
  const y = ground(x,z)+.62*high+.1*sin(PI*high)
  const freeze = invert(t)
  // One turns around the planted first tail joint. The other plants
  // both forefeet and kicks the hind pair over the shoulders.
  const yaw = angle+(right ? 0 : 2*tau*ease(t,17.5,20.5))
  const pivot = right ? .215 : -.56
  x += pivot*size*(cos(angle)-cos(yaw))
  z -= pivot*size*(sin(angle)-sin(yaw))
  return place(m,x,y+(right ? .236 : -.023)*size*freeze,z,size,yaw,(right ? -1.53 : .62)*freeze,pivot)
}

const anchor = new Vector3(), inverse = new Matrix4()
export function pair({steps,clock,draw,ground}:SocialArgs,right:boolean) {
  const t = clock.beat%32
  const path = (m:Matrix4,u:number) => pairPath(m,right,u,ground)
  path(frame,t)
  const side = right ? 1 : -1
  const u = t-(t>=27 ? 27 : 22)
  const air = t>=22 && right===(t>=27) ? vault(u) : 0
  const tuck = t>=22 && right!==(t>=27) ? windowAt(u,.75,4.25,.95) : 0
  const high = lift(t), freeze = invert(t)
  const body = draw(right ? 6 : 5,frame,!!(air || freeze || (right && high)))
  if (!body) return
  const linked = palm(t), close = shoulder(t), pulse = hit(t)
  const sway = sin(PI*t)*side*(1-linked)*(1-high)*(1-tuck)
  // Counterbalance through the sternum. Both wrists still touch as
  // the weight rocks from one partner onto the other.
  const pitch = linked*(1.29+.12*side*sin(PI*t))+.48*close+(right ? -.34 : .88)*high
  dance(steps,body,right ? 5 : 6,t,sway,.018+.043*pulse-.039*tuck,pitch,.15*sway)
  body.neck.rotation.z += .27*linked-.22*tuck
  body.skull.rotation.x += .32*close*side
  track(body,path,t,ground,.09,1-ease(Math.max(air,freeze,right ? high : 0),0,.2))
  if (freeze) {
    if (right) {
      body.neck.rotation.z += 1.27*freeze
      body.skull.rotation.z += .32*freeze
      inverse.copy(frame).invert()
    } else {
      body.tail[0].rotation.z -= .77*freeze
      body.neck.rotation.z -= .54*freeze
    }
  }
  for (const leg of body.legs) {
    const {side:s,end,foot} = leg
    if (linked && end>0) {
      reach(body,leg,.17/size-.017,.59+.062*pulse,s*.235,linked)
      foot.rotation.z -= PI/2*linked
    }
    if (close && end>0) {
      const inner = s===side
      reach(body,leg,.18,inner ? .45 : .41+.15*pulse,s*(inner ? .185 : .51),close)
      if (high && !right) reach(body,leg,.27/size-.365,.62/size,s*.336,high)
    }
    if (freeze) {
      if (right && end>0) {
        anchor.set(apart-s*.336*size,ground(apart-s*.336*size,.215*size)+.026*size,.215*size).applyMatrix4(inverse)
        reach(body,leg,anchor.x,anchor.y,anchor.z,ease(freeze,0,.2))
        foot.rotation.z += 1.53*freeze
      } else {
        reach(body,leg,.32*end+.13*s*sin(PI*t),.15+.1*s*cos(PI*t),s*.46,freeze)
      }
    }
    if (air) {
      // Hands brush the back at the top of the vault. Hind legs trail.
      reach(body,leg,end>0 ? .12 : -.55,end>0 ? -.35 : .19,s*.212,air)
    }
  }
}
