import { MathUtils } from 'three/webgpu'
import type { CreatureGround } from '../pose'
import type { GlasswingPose } from './models/types'
import { perchOf, type GlassBank } from './glassBank'

export const GLIDER_SIZE = 1.25
const tau = Math.PI*2
const ease = (t: number) => MathUtils.smoothstep(t,0,1)

export function gliderFrame() {
  const pose: GlasswingPose = { spread:0, flex:0, flap:0, dihedral:0, billow:0, headYaw:0,
    headPitch:0, tilt:0, neck:1, legs:1, grip:1, hang:0, beak:0, sleep:0 }
  return { x:0,y:0,z:0,hx:1,hz:0,roll:0,pitch:0,pose }
}

/** The same loop for all three centres, stagger only the wrists and the last lowering of the feet.
 * A passing car can lift the formation without restarting the orbit or changing its phase. */
export function glassFlight(bank: GlassBank, i: number, time: number, ground: CreatureGround,
  frame: ReturnType<typeof gliderFrame>, lift = 0, open = 0) {
  const at = perchOf(bank,i), p = frame.pose
  const t = MathUtils.euclideanModulo(time+bank.phase,43)
  const fly = ease((t-2)/2.3)*ease((16-t)/2.3)
  const air = Math.max(fly,lift)
  // Climb first, curve out over the warm air, bank in one long turn, brake above the marks.
  const u = MathUtils.clamp((t-2.4)/13.2,0,1)
  const angle = tau*(u-Math.sin(tau*u)/tau)
  const along = 5.6*Math.sin(angle), across = 5.6*(1-Math.cos(angle))
  const home = ground(at.x,at.z)
  frame.x = at.x + bank.hx*along - bank.hz*across
  frame.z = at.z + bank.hz*along + bank.hx*across
  frame.hx = bank.hx*Math.cos(angle)-bank.hz*Math.sin(angle)
  frame.hz = bank.hz*Math.cos(angle)+bank.hx*Math.sin(angle)
  const climb = 4.3*air + 2.6*fly*Math.sin(Math.PI*u)
  const clear = Math.max(0,ground(frame.x,frame.z)-home)
  frame.y = home+.06+.31*GLIDER_SIZE+climb+clear*fly
  frame.roll = -.49*fly*Math.sin(Math.PI*u)
  frame.pitch = .27*air*Math.cos(Math.PI*u)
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
}
