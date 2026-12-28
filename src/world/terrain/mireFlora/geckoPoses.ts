import * as T from 'three/webgpu'
import type { sculptGecko } from './geckoModel'

export type Body = ReturnType<typeof sculptGecko> extends Generator<unknown,infer Actor> ? Actor : never
const turn = new T.Quaternion(), inverse = new T.Quaternion(), angle = new T.Euler()
const start = new T.Vector3(), reach = new T.Vector3()

/** A cast member can go from a sleeping child to a singer or climber in one frame. */
export function neutral(actor: Body) {
  actor.chest.quaternion.identity()
  actor.belly.quaternion.identity()
  actor.neck.position.set(.13,.059,0)
  actor.skull.rotation.x = 0
  actor.root.userData.closed = 0
  for (const {foot} of actor.legs) foot.quaternion.identity()
}

/** Pivot the trunk about the hips. The soft belly follows the sternum.
 * For a planted forefoot transform the old pad back into the new shoulder
 * frame, sharing the difference between upper arm and wrist. */
export function incline(actor: Body, pitch: number, yaw: number, arms = 0) {
  const {chest,belly} = actor
  turn.setFromEuler(angle.set(0,yaw,pitch,'YXZ'))
  inverse.copy(turn).invert()
  start.copy(chest.position)
  for (const bone of [chest,belly]) {
    bone.position.applyQuaternion(turn)
    bone.quaternion.copy(turn)
  }
  for (const {side,end,shoulder,elbow,foot} of actor.legs) {
    if (end<0) continue
    reach.copy(start).add(shoulder.position).add(elbow.position).add(foot.position)
      .sub(chest.position).applyQuaternion(inverse)
      .sub(shoulder.position).sub(elbow.position).sub(foot.position)
    elbow.position.addScaledVector(reach,.48*(1-arms))
    foot.position.addScaledVector(reach,.52*(1-arms))
    foot.quaternion.identity().slerp(inverse,1-arms)
    if (arms) {
      elbow.position.x += .16*arms
      elbow.position.z += side*.06*arms
      foot.position.y += .20*arms
      foot.position.z += side*.075*arms
    }
  }
}

/** Two hind pads carry the sway. A broad sweep of both wrists makes the
 * beat visible through a windscreen, even on the simplest silhouette. */
export function rear(actor: Body, amount: number, beat: number) {
  const swing = Math.sin(Math.PI*beat), clap = .5+.5*Math.cos(2*Math.PI*beat)
  incline(actor,(1.02+.27*clap)*amount,.36*amount*swing,amount)
  actor.neck.rotation.z -= (.64+.25*clap)*amount
  actor.neck.rotation.x += .27*amount*swing
  actor.skull.rotation.z += .2*amount
  for (const {end,side,elbow,foot} of actor.legs) if (end>0) {
    elbow.position.z += side*amount*(.09-.15*clap)
    foot.position.x += (.06+side*.11*swing)*amount
    foot.rotation.y = side*.65*amount*clap
  }
}

export function rest(actor: Body, asleep: boolean, beat: number) {
  const height = .144+.005*Math.cos(beat*1.8)
  const drop = actor.hips.position.y-height
  actor.hips.position.y = height
  actor.sac.scale.setScalar(.82)
  actor.jaw.rotation.z = 0
  for (const {foot,elbow,end,side} of actor.legs) {
    const lower = drop+(end>0 ? actor.chest.position.y-.005 : 0)
    elbow.position.y += lower*.48
    foot.position.y += lower*.52
    if (asleep) {
      elbow.position.z = .068*side
      foot.position.z = -.028*side
      foot.position.x = .118*end
      foot.rotation.y = .5*side*end
    }
  }
  actor.chest.position.y = .005
  if (!asleep) {
    actor.neck.rotation.set(0,.15*Math.sin(.34*beat),-.43)
    actor.skull.rotation.set(0,0,.16)
    return
  }
  // Turn the animal in its bed. The forelegs tuck in with the shoulders.
  actor.root.userData.closed = 1
  actor.chest.position.applyAxisAngle(vertical,-1.04)
  actor.chest.rotation.y = -1.04
  actor.belly.position.applyAxisAngle(vertical,-.56)
  actor.belly.rotation.y = -.56
  actor.neck.rotation.set(0,-1.21,-.36)
  actor.skull.rotation.set(0,-.27,.04)
  for (const [j,bone] of actor.tail.entries()) bone.rotation.set(0,[.8,.43,.08,.14][j],-.026)
}

const vertical = new T.Vector3(0,1,0)
