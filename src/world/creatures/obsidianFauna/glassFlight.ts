import { MathUtils } from 'three/webgpu'
import type { WorldPerson } from '../../people'
import { roofHeight } from './birdTraffic'
import { glasswingCorridorAvoid, type CorridorAvoidOut } from '../tinyYield'
import type { CreatureGround } from '../pose'
import type { GlasswingPose } from './models/types'
import type { GlassBank } from './glassBank'

export const GLIDER_SIZE = 1.25
/** The Glasswing's original SOARER flight spec, metres per second. */
export const GLASSWING_SPEED = 12
export const GRIP_OFFSET = .21*GLIDER_SIZE
const tau = Math.PI*2
const ease = (t: number) => MathUtils.smoothstep(t,0,1)
const corridor: CorridorAvoidOut = { dx: 0, dz: 0, lift: 0, flare: 0 }

export function gliderFrame() {
  const pose: GlasswingPose = { spread:0, flex:0, flap:0, dihedral:0, billow:0, headYaw:0,
    headPitch:0, tilt:0, neck:1, legs:1, grip:1, hang:0, beak:0, sleep:0 }
  return { airborne:false,x:0,y:0,z:0,hx:1,hz:0,roll:0,pitch:0,pose }
}

/** The same loop for all three centres, stagger only the wrists and the last lowering of the feet.
 * A passing car can lift the formation without restarting the orbit or changing its phase. */
export function glassFlight(bank: GlassBank, i: number, time: number, ground: CreatureGround,
  frame: ReturnType<typeof gliderFrame>, at: {x:number; z:number}, lift = 0, open = 0, cars?: readonly WorldPerson[], size = 0, dt = Infinity) {
  const ox = frame.x+GRIP_OFFSET*frame.pose.grip*frame.hx, oy = frame.y
  const oz = frame.z+GRIP_OFFSET*frame.pose.grip*frame.hz
  const p = frame.pose
  const t = MathUtils.euclideanModulo(time+bank.phase,43)
  const fly = ease((t-2)/2.3)*ease((16-t)/2.3)
  // Climb first, curve out over the warm air, bank in one long turn, brake above the marks.
  const u = MathUtils.clamp((t-2.4)/13.2,0,1)
  const angle = tau*(u-Math.sin(tau*u)/tau)
  const along = 5.6*Math.sin(angle), across = 5.6*(1-Math.cos(angle))
  const home = ground(at.x,at.z)
  frame.x = at.x + bank.hx*along - bank.hz*across
  frame.z = at.z + bank.hz*along + bank.hx*across
  frame.hx = bank.hx*Math.cos(angle)-bank.hz*Math.sin(angle)
  frame.hz = bank.hz*Math.cos(angle)+bank.hx*Math.sin(angle)
  const roof = cars && cars.length ? roofHeight(frame.x,home,frame.z,size,cars) : 0
  if (cars && cars.length) glasswingCorridorAvoid(frame.x,home,frame.z,size,cars,i,corridor)
  else { corridor.dx = 0; corridor.dz = 0; corridor.lift = 0; corridor.flare = 0 }
  frame.x += corridor.dx
  frame.z += corridor.dz
  const evadeRoof = Math.max(roof,corridor.lift)
  const air = Math.max(fly,lift,Math.min(1,evadeRoof/4.3),corridor.flare)
  const climb = Math.max(4.3*air,evadeRoof) + 2.6*fly*Math.sin(Math.PI*u)
  const clear = Math.max(0,ground(frame.x,frame.z)-home)
  frame.y = home+.06+.31*GLIDER_SIZE+climb+clear*Math.max(fly,corridor.flare)
  frame.airborne = air>0
  frame.roll = -.49*fly*Math.sin(Math.PI*u)
  // Nose up on the way out and down on the way home. A bird that only makes room for a car stays level: between two
  // rounds it is at the end of one and the start of the next.
  frame.pitch = .27*fly*Math.cos(Math.PI*u)
  const stretch = ease((t-21-i*.18)/1.8)*ease((27+i*.13-t)/2)
  const spread = Math.max(ease((t-.45-i*.15)/1.4)*ease((18+i*.16-t)/1.7),open,air)
  const beat = Math.sin(tau*(time*.94+i*.13))
  const soar = ease((t-4)/2)*ease((14-t)/2)
  p.spread = Math.max(spread,stretch*.95)
  p.flap = (.87-.79*soar)*beat*ease(air*3) + .22*stretch*(1-air)
  p.dihedral = .48-.36*air
  p.billow = (.55+.33*Math.cos(tau*u))*p.spread
  p.flex = .35*soar
  p.grip = 1-ease(air*2)
  p.legs = 1-ease(air)
  p.neck = 1-air
  p.headYaw = .55*p.neck*Math.sin(time*.53+i) - .45*frame.roll
  p.headPitch = .09+.17*air
  p.tilt = .23*p.neck*Math.sin(time*.72+i)**3
  p.beak = .07*air*(1-soar)
  p.sleep = 0
  // Bound the drawn root, including the shift when the feet release.
  const gx = GRIP_OFFSET*p.grip*frame.hx, gz = GRIP_OFFSET*p.grip*frame.hz
  const dx = frame.x+gx-ox, dy = frame.y-oy, dz = frame.z+gz-oz
  const step = Math.hypot(dx,dy,dz), limit = GLASSWING_SPEED*dt
  if (step>limit) {
    const ratio = limit/step
    frame.x = ox+dx*ratio-gx
    frame.y = oy+dy*ratio
    frame.z = oz+dz*ratio-gz
    frame.airborne = true
  }
}
