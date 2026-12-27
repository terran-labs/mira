/** The swimmer rig points along +X. Rotate its frame once so the shark's
 * nose, the physical spine and the tow anchor all still point along +Z. */
import * as T from 'three/webgpu'
import { swimArm, swimSpine } from '../../creatures/seaFauna/swimBody'
import { joint, smooth } from '../../creatures/worldFauna/sculpt'
import type { WhaleSharkFamily, WhaleSharkPlan } from './plan'
import { cycleTime } from './pose'

export const stations = [.114, .27, .38, .5, .62, .737, .84, .916, .958]

/** Filter feed during the existing gathering. Ease each end without keeping
 * state, even if a spectator first sees the animal halfway through a stop. */
export function atVent(plan: WhaleSharkPlan, family: WhaleSharkFamily, seconds: number): number {
  const t = cycleTime(plan, family, seconds)
  for (const leg of family.legs) {
    if (leg.mood !== 'gathering') continue
    const inside = Math.min(t - leg.start, leg.start + leg.duration - t)
    if (inside > 0) return smooth(inside, 0, 4)
  }
  return 0
}

export function sharkRig() {
  const root = new T.Group()
  const frame = joint(root, 'Swimming frame')
  frame.rotation.y = -Math.PI / 2
  const { spine } = swimSpine(frame, stations.map(a => .5 - a), 1)
  const [skull, chest] = spine
  const sides = [-1, 1]
  const fins = sides.map(s => swimArm(chest, -.02, -.013, -s * .158, -.048, -.028, -s * .067))
  const gills = sides.map(s => joint(skull, 'gills', stations[0] - .156, 0, -s * .15))
  const jaw = joint(skull, 'jaw', stations[0] - .235, -.012, 0)
  const bones = [...spine, ...fins.flatMap(f => [f.arm, f.tip]), ...gills, jaw]

  // The pose clock keeps its phase in double precision, even after a long
  // visit. Speed changes the stroke's size. Never send epoch seconds to a float.
  function pose(phase: number, speed: number, stroke: number, turn: number, gaze: number,
    feed: number, arch: number, nod: number, flick: number) {
    const amp = (.05 + .035 * speed) * stroke
    const lift = (s: number) => arch * (.048 - .24 * (s - .38) ** 2) + nod * .095 * (1 - smooth(s, 0, .32))
    let height = lift(stations[1])
    chest.position.y = height
    let last = 0, prevYaw = 0, prevPitch = 0
    for (let i = 1; i < spine.length - 1; i++) {
      const at = stations[i + 1], length = at - stations[i]
      const x = amp * smooth(at, .245, 1) ** 2 * Math.sin(phase - 5 * at)
        + turn * .39 * (at - .27) ** 2 + flick * .16 * smooth(at, .5, 1) ** 2
      const next = lift(at)
      const yaw = -Math.asin(T.MathUtils.clamp((x - last) / length, -.88, .88))
      const pitch = Math.asin(T.MathUtils.clamp((height - next) / length, -.8, .8))
      spine[i].rotation.set(0, yaw - prevYaw, pitch - prevPitch, 'YXZ')
      last = x
      height = next
      prevYaw = yaw
      prevPitch = pitch
    }
    skull.rotation.set(0, .07 * gaze - chest.rotation.y,
      Math.atan2(lift(stations[0]) - chest.position.y, stations[1] - stations[0]) - chest.rotation.z)
    spine[8].rotation.y = -.25 * stroke * Math.cos(phase - 5.1) - .28 * prevYaw

    const breath = .5 + .5 * Math.sin(phase * .5 - .46)
    for (let i = 0; i < 2; i++) {
      const s = sides[i]
      fins[i].arm.rotation.x = .19 * turn + s * .065 * Math.sin(phase * .5 + 1.3)
      fins[i].tip.rotation.x = .075 * turn + s * .055 * Math.sin(phase * .5 + .57)
      gills[i].rotation.y = -s * (.012 + .045 * breath + .032 * feed)
    }
    const opening = .005 * breath + feed * (.09 + .052 * breath)
    jaw.rotation.z = -opening * .64
    jaw.position.y = -.012 - opening * .086
  }
  return { root, bones, spine, fins, gills, jaw, pose }
}
export type SharkRig = ReturnType<typeof sharkRig>
