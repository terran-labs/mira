import { Vector3, Quaternion, MathUtils } from 'three/webgpu'
import { placeOf } from '../chain'
import type { NewtRig } from './rig'

const { PI, sin, cos } = Math
const tau = 2*PI
const tip = new Vector3(), joint = new Vector3(), turn = new Quaternion()

/** The stroke runs down the spine. Use the difference between successive
 * tangents, so adding a joint cannot amplify a turn. */
export function swimStroke(rig: NewtRig, seconds: number, seed: number, effort = 1) {
  rig.chest.position.y = .058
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
  for (const {arm,fore,foot,plant,side} of rig.legs) {
    // Trail the feet in the local flow just outside the curved flank.
    // Use the same two-bone solve as a foot standing on the bottom.
    placeOf(arm,rig.root,joint)
    placeOf(rig.back[fore?1:5],rig.root,tip,turn)
    tip.set(fore?-.076:-.091,-.014,side*(fore?.034:.029)).applyQuaternion(turn).add(joint)
    const yaw = 2*Math.atan2(turn.y,turn.w) - side*(fore?2.27:1.1)
    tip.lerp(foot,1-effort)
    plant(tip.x,tip.y,tip.z,-.08*effort,yaw*effort,1.35*effort)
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

const walkingBend = [.086,.042,-.032,-.088,-.075,.012,.15,.31,.44,.38,.15]

export function walkStroke(rig: NewtRig, seconds: number, seed: number, scale = 1) {
  const distance = seconds*walkSpeed/scale
  const phase = tau*cycle(distance/stride + seed*.381966)
  const bend = sin(phase-.46)
  const angles = walkingBend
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

export type NewtAction = 'walk' | 'swim' | 'rest' | 'sip'

/** One straight stand lane, in metres above the bed. The caller supplies
 * elapsed room seconds for the selected behaviour and a signed visitor
 * bearing in radians. No previous pose or frame delta is needed. */
export function poseNewt({rig,scale}: {rig:NewtRig;scale:number}, action:NewtAction,
  seconds:number, seed:number, depth=1.5, visitor=0) {
  const {root,chest,head} = rig
  root.position.set(0,0,0)
  root.rotation.set(0,0,0)
  if (action==='walk') {
    walkStroke(rig,seconds,seed,scale)
    root.position.x = seconds*walkSpeed
  } else if (action==='swim') {
    swimStroke(rig,seconds,seed)
    root.position.set(seconds*swimSpeed,.45*depth,0)
  } else if (action==='rest') {
    const breath = seconds*(1.16+.1*sin(seed))+seed
    const interval = 4.3+.73*cos(seed*7.4)
    const elapsed = cycle(seconds/interval+seed*.37)*interval
    const flick = elapsed<.53 ? sin(PI*elapsed/.53)**2 : 0
    chest.position.y = .045+.0004*(1+cos(breath))
    rig.back.forEach((b,i)=>b.rotation.set(0,i>4?.062*sin(breath*.43-i*.32):0,0))
    const look = .5-.5*cos(.88*seconds)
    head.rotation.set(0,MathUtils.clamp(visitor,-.44,.44)*look,.04*look+.012*sin(breath))
    for (const {plant,foot} of rig.legs) plant(foot.x,0,foot.z)
    fanGills(rig,breath,.04,flick+.14*sin(breath))
  } else {
    // Start with feet down. Pitch only once the tail has cleared the bed.
    // At the crest, solve the lift from this pose's nostril position.
    const travel = depth/swimSpeed*1.48
    const time = cycle(seconds/(2*travel+1.1))*(2*travel+1.1)
    const up = MathUtils.smoothstep(time,0,travel)
    const down = MathUtils.smoothstep(time,travel+.55,2*travel+.55)
    const height = up-down
    const fold = MathUtils.smoothstep(height,0,.34)
    swimStroke(rig,seconds,seed,fold)
    const pitch = .4*MathUtils.smoothstep(height,.42,.96)
    root.rotation.z = pitch
    placeOf(head,root,joint,turn)
    tip.set(.101,.019,.021).applyQuaternion(turn).add(joint)
    root.position.y = height*(depth-scale*(tip.x*sin(pitch)+tip.y*cos(pitch)))
  }
  root.updateMatrixWorld(true)
}
