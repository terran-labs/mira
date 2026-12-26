import { hidingDepth, type Giant } from './bigfootGrove'
import { asideUntil } from './makeWay'
import { turnOnSpot, type CreatureMember } from './plan'
import { pathSeat, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose } from './pose'
import type { CreatureVisit } from './visit'
import { smooth } from './worldFauna/sculpt'

/** Find cover from the agreed quarter-metre stop, so a late joiner can
 * reproduce the planted turn without knowing where the car used to be. */
export function peekAt(trip: CreatureVisit, trees: Giant[], member: CreatureMember) {
  if (trip.gaze || trip.out.path.length < .3) return
  const { far, home } = trip
  const tree = trees.find(p => {
    const reach = Math.hypot(p.x-far.x,p.z-far.z)
    return Math.abs(reach-Math.hypot(hidingDepth(p),p.bark)) < .2
  })
  if (!tree) return
  const { x,z,hx,hz } = far
  const d = Math.hypot(tree.x-x,tree.z-z)
  const fx = (tree.x-x)/d, fz = (tree.z-z)/d
  const side = fx*(home.z-z) - fz*(home.x-x) > 0 ? 1 : -1
  const turn = turnOnSpot(member.spec,x,z,hx,hz,fx,fz,0)
  const back = turnOnSpot(member.spec,x,z,fx,fz,hx,hz,0)
  const facing = turn ? pathSeat(turn.path,true,{ ...far }) : far
  const duration = turn ? turn.pre+turn.move+turn.post : 0
  const until = asideUntil(trip)
  if (trip.hold < duration*2 + 2) return
  return { tree, poseAt(t: number, ground: CreatureGround, pose: CreaturePose) {
    const left = until-t, into = trip.hold-left
    if (left <= 0 || into <= 0) return 0
    if (turn && into < duration) walkPose(member,turn,into,far,ground,pose)
    else if (back && left < duration) walkPose(member,back,duration-left,facing,ground,pose)
    else standPose(member,facing,ground,pose)
    settlePose(member,ground,pose)
    const peek = smooth(Math.min(left,into)-duration,0,1.6)
    return side*peek*(.24+.76*smooth(Math.sin(into*1.15),-.8,.6))
  } }
}
