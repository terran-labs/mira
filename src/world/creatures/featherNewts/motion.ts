import { Vector3, Quaternion } from 'three/webgpu'
import { placeOf } from '../chain'
import type { NewtRig } from './rig'

const { PI, sin, cos } = Math
const tau = 2*PI
const tip = new Vector3(), joint = new Vector3(), turn = new Quaternion()

/** The stroke runs down the spine. Use the difference between successive
 * tangents, so adding a joint cannot amplify a turn. */
export function swimStroke(rig: NewtRig, seconds: number, seed: number, effort = 1) {
  const phase = seconds*tau*(1.04+.07*sin(seed*2.7)) + seed*2.39
  let last = 0, distance = 0
  for (const [i,bone] of rig.back.entries()) {
    if (i) distance -= bone.position.x
    const u = distance/.606
    const angle = effort*(.071+.63*u*u)*sin(phase - 6.42*u)
    bone.rotation.set(0,angle-last,0)
    last = angle
  }
  rig.head.rotation.set(0,-.046*effort*sin(phase),.025*effort*cos(phase))
  for (const {arm,fore,plant,side} of rig.legs) {
    // Trail the feet in the local flow just outside the curved flank.
    // Use the same two-bone solve as a foot standing on the bottom.
    placeOf(arm,rig.root,joint)
    placeOf(rig.back[fore?1:5],rig.root,tip,turn)
    tip.set(fore?-.076:-.091,-.014,side*(fore?.034:.029)).applyQuaternion(turn).add(joint)
    const yaw = 2*Math.atan2(turn.y,turn.w) - side*(fore?2.27:1.1)
    plant(tip.x,tip.y,tip.z,-.08,yaw,1.35)
  }
  fanGills(rig,phase,effort,0)
}

/** Each side feels the shoulder stroke at a different instant. The lowest
 * plume lags the upper one, and the two sides open together for a breath. */
export function fanGills(rig: NewtRig, phase: number, flow: number, fan: number) {
  for (const {bone,s,i} of rig.gills) {
    const lag = phase - .27*i
    const trail = flow*(.24+s*.062*sin(lag)) - fan*.16
    bone.rotation.set(s*(.038*flow*cos(lag)+.085*fan),-s*trail,trail*(.87-.36*i))
  }
}

export const walkSpeed = .12, swimSpeed = .5
const stride = .096, stance = .6
export const cycle = (value: number) => value - Math.floor(value)

/** World distance is the independent variable. Subtract the body's travel
 * until lift, then ease the paw exactly one stride ahead in world space. */
export function newtStep(distance: number, seed: number, diagonal: boolean) {
  const u = cycle(distance/stride + seed*.381966 + (diagonal ? .5 : 0))
  const t = Math.max(0,(u-stance)/(1-stance))
  return { advance:stride*(stance/2-u+t*t*(3-2*t)), lift:.012*sin(PI*t)**2, planted:u<=stance }
}

export function walkStroke(rig: NewtRig, seconds: number, seed: number, scale = 1) {
  const distance = seconds*walkSpeed/scale
  const phase = tau*cycle(distance/stride + seed*.381966)
  const bend = sin(phase-.46)
  const angles = [.086,.042,-.032,-.088,-.075,.012,.15,.31,.44,.38,.15]
  let last = 0
  rig.chest.position.y = .058-.0018*cos(2*phase)
  for (const [i,bone] of rig.back.entries()) {
    const angle = angles[i]*bend
    bone.rotation.set(0,angle-last,0)
    last = angle
  }
  rig.head.rotation.set(0,-.064*bend,.027)
  for (const {fore,side,plant,foot} of rig.legs) {
    const {advance,lift} = newtStep(distance,seed,fore===(side>0))
    plant(foot.x+advance,lift,foot.z)
  }
  fanGills(rig,phase,.27,.42*cos(phase*2-.65))
}
