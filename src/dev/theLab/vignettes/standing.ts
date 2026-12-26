/** One of the game's ground animals, standing where a set puts it and facing (hx, hz). */
import type { CreatureMember, MemberSpec } from '../../../world/creatures/plan'
import { newCreaturePose, settlePose, standPose, type CreatureGround } from '../../../world/creatures/pose'

export function standing(spec: MemberSpec, x: number, z: number, hx: number, hz: number, seed: number) {
  const length = Math.hypot(hx, hz)
  const member: CreatureMember = { spec: { ...spec, lag: 0, side: 0 }, legs: [], x, z, hx: hx / length, hz: hz / length, seed }
  const pose = newCreaturePose(spec.species.legs.length)
  return {
    member, pose,
    settle(ground: CreatureGround) {
      standPose(member, member, ground, pose)
      settlePose(member, ground, pose)
    },
  }
}
