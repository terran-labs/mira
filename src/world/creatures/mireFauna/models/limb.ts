import { Quaternion, Vector3, type Group } from 'three/webgpu'
import { placeOf } from '../../chain'
import { solveLimb, TREAD_LIMIT, type LimbSpec } from '../../rig'
import { joint, smooth, type Ground } from '../../worldFauna/sculpt'

export const point = (x = 0, y = 0, z = 0) => new Vector3(x,y,z)
export const unit = (v = 0) => Math.min(1,Math.max(0,v))

/** A bank sampled in the animal's frame, with the same tilt limit as a walking sole. */
export function bankNormal(ground: Ground, x: number, z: number, reach: number, out: Vector3) {
  const dx = ground(x-reach,z)-ground(x+reach,z)
  const dz = ground(x,z-reach)-ground(x,z+reach)
  return out.set(dx,Math.max(2*reach,Math.hypot(dx,dz)/Math.tan(TREAD_LIMIT)),dz).normalize()
}

/** Feet are given in root space. A moving shoulder cannot pull a hand off its leaf. */
export function limb(root: Group, parent: Group, name: string, hip: Vector3, pad: Vector3,
  spec: LimbSpec, pole: Vector3) {
  const upper = joint(parent,name,...hip.toArray())
  const lower = joint(upper,name+' lower')
  const foot = joint(lower,name+' foot')
  const chain = {upper,lower,foot}
  const goal = {at:pad.clone(),turn:new Quaternion(),pole}
  const solve = () => solveLimb(chain,root,spec,goal)
  const reach = spec.upper + spec.lower - .0001
  const origin = point(), ankle = point()
  function drop() {
    placeOf(upper,root,origin)
    ankle.set(0,spec.ankle??0,0).applyQuaternion(goal.turn).add(goal.at)
    const horizontal = (origin.x-ankle.x)**2+(origin.z-ankle.z)**2
    return Math.max(0,origin.y-ankle.y-Math.sqrt(Math.max(0,reach*reach-horizontal)))
  }
  solve()
  return {upper,lower,foot,goal,solve,pad,drop}
}

/** On a slope lower the body once for the farthest print. Solving each
 * leg at full stretch on its own would leave the downhill foot in the air. */
export function settle(body: Group, legs: ReturnType<typeof limb>[]) {
  let lower = 0
  for (const leg of legs) lower = Math.max(lower,leg.drop())
  body.position.y -= lower
  for (const leg of legs) leg.solve()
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
