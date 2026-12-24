/**
 * Where a visit to the whale sharks starts (`?meet=whale-shark`, #1065).
 *
 * A family cruises at five metres a second and many metres down, so a start beside where a shark
 * is now shows empty water ten seconds later. The start is put beside the path of the first
 * family's lead adult instead, off its bow, at the place it reaches a few seconds after whoever
 * opened the link first sees the sea: it comes out of the blue towards the visitor and passes.
 *
 * Nothing is moved and no clock is touched. The place is the plan's own, at the time the sharks
 * are drawn by.
 */
import { MEET_LATER, MEET_SHOW, MEET_SHOW_REACH, MEET_SWIMMER, type Whereabouts } from '../../creatures/meet'
import type { WhaleSharkPlan } from './plan'
import { newPose, whaleSharkPose } from './pose'

/**
 * Seconds after the first sight of the sea that the shark reaches the place the start is beside,
 * and how far off its bow the camera stands, radians. Off its left bow: the camera's line is turned
 * so the place shows left of the middle (`MEET_AT`), and from that side the shark comes into the
 * picture near the middle and crosses to the left as it passes, some 12 m from the vehicle. From
 * the right bow it would arrive from outside the left edge.
 */
export const SHARK_PASSES = 4, SHARK_BOW = 40 * Math.PI / 180

/**
 * The lead adult of the first family at room time `t` (the clock the sharks are drawn by), as a
 * place to start a visit beside. From the surface it is given a big swimmer's room; a vehicle that
 * dives is started under the water (`below`), 12 to 18 m from its path. Undefined when this sea
 * holds no family.
 */
export function whaleSharkWhereabouts(plan: WhaleSharkPlan, t: number): Whereabouts | undefined {
  const family = plan.families[0], lead = family ? family.members.findIndex(member => member.adult) : -1
  if (!family || lead < 0) return undefined
  const pose = whaleSharkPose(plan, 0, lead, t + MEET_LATER + SHARK_PASSES, newPose())
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z) || !Number.isFinite(pose.yaw)) return undefined
  // Its forward is (sin yaw, cos yaw). A start is looked for first along (hx, hz) from the place: off its left bow.
  const bow = pose.yaw + SHARK_BOW, here = { x: pose.x, y: pose.y, z: pose.z }
  const place = { ...here, hx: Math.sin(bow), hz: Math.cos(bow), afloat: true, later: here }
  const down = Math.max(0, Math.round(plan.sea - pose.y))
  return {
    ...place, keep: MEET_SWIMMER, note: `it swims ${down} m down here and shows nothing above the water`,
    below: { ...place, keep: MEET_SHOW, reach: MEET_SHOW_REACH, note: `it comes past here about ${SHARK_PASSES} s after the first sight of the sea, ${down} m down` },
  }
}
