import { Quaternion, Vector3, type Group } from 'three/webgpu'
import { solveLimb, type LimbSpec } from '../../rig'
import { joint, smooth } from '../../worldFauna/sculpt'

export const point = (x = 0, y = 0, z = 0) => new Vector3(x,y,z)
export const unit = (v = 0) => Math.min(1,Math.max(0,v))

/** Feet are given in root space. A moving shoulder cannot pull a hand off its leaf. */
export function limb(root: Group, parent: Group, name: string, hip: Vector3, pad: Vector3,
  spec: LimbSpec, pole: Vector3) {
  const upper = joint(parent,name,...hip.toArray())
  const lower = joint(upper,name+' lower')
  const foot = joint(lower,name+' foot')
  const chain = {upper,lower,foot}
  const goal = {at:pad.clone(),turn:new Quaternion(),pole}
  const solve = () => solveLimb(chain,root,spec,goal)
  solve()
  return {upper,lower,foot,goal,solve,pad}
}

export interface Print { at: Vector3; turn: Quaternion; lift: number }
export const print = (): Print => ({at:point(),turn:new Quaternion(),lift:0})

/** Two neighbouring footfalls in units of the route. Clamp the last step into
 * a square stance. While the foot is down its print is independent of time. */
export function step(progress: number, cycles: number, phase: number, out: Print,
  locate: (u: number, at: Vector3) => number, height: number) {
  const time = progress * cycles
  const first = Math.floor(time + phase) - phase
  const start = unit(first/cycles), end = unit((first+1)/cycles)
  const left = cycles*start, span = cycles*(end-start)
  const swing = span > 0 ? smooth(time,left+.32*span,left+.68*span) : 0
  const a = locate(start,out.at)
  const b = locate(end,next)
  out.lift = start===end ? 0 : Math.sin(Math.PI*swing)
  out.at.lerp(next,swing)
  out.at.y += height*out.lift
  out.turn.setFromAxisAngle(up,a+(b-a)*swing)
}
const next = point(), up = point(0,1)
