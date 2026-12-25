/** Standing square in metres, +X towards the nose, +Z to the right. The soles are at Y = 0. */
import * as THREE from 'three/webgpu'
import type { LegSpec } from '../plan'
import { standLeg } from '../rig'
import { joint, sides } from '../worldFauna/sculpt'

export function polarBearSkeleton(root: THREE.Group, legs: readonly LegSpec[], hipHeight: number,
  { cub, neck, head: size }: { cub: boolean; neck: number; head: number }) {
  const trunk = joint(root, 'Bear trunk', 0, hipHeight)
  const pelvis = joint(trunk, 'Pelvis', cub ? -.50 : -.60, (cub ? .80 : .97) - hipHeight)
  const loin = joint(pelvis, 'Loin', cub ? .38 : .45, -.01)
  const chest = joint(loin, 'Chest', cub ? .36 : .43, .02 - (cub ? 0 : .01))
  const base = joint(chest, 'Neck base', cub ? .17 : .19, cub ? .01 : .02)
  const middle = joint(base, 'Middle neck', .16 * neck, cub ? .01 : 0)
  const upper = joint(middle, 'Upper neck', .15 * neck, cub ? .02 : -.016)
  const head = joint(upper, 'Poll', .13 * neck, cub ? .02 : -.022)
  head.scale.setScalar(size)
  const jaw = joint(head, 'Jaw', .05, -.07)
  const lids = joint(head, 'Eyelids', .161, .038)
  const gaze = joint(head, 'Gaze', .161, .038)
  const ears = sides.map(s => joint(head, s < 0 ? 'Left ear' : 'Right ear', -.033, .11, s * .127))
  const tail = joint(pelvis, 'Tail', cub ? -.32 : -.35, cub ? .01 : -.02)
  const tip = joint(tail, 'Tail tip', -.05, cub ? -.07 : -.09)
  const limbs = legs.map(spec => {
    const name = (spec.hipZ < 0 ? 'Left ' : 'Right ') + (spec.fore ? 'fore ' : 'hind ')
    const blade = spec.fore ? joint(chest, name + 'blade', .1, cub ? .15 : .18, .86 * spec.hipZ) : undefined
    const upper = joint(root, name + (spec.fore ? 'upper arm' : 'thigh'))
    const lower = joint(root, name + (spec.fore ? 'forearm' : 'shin'))
    const cannon = joint(root, name + (spec.fore ? 'wrist' : 'hock'))
    const foot = joint(root, name + 'paw')
    const leg = { blade, upper, lower, cannon, foot }
    standLeg(leg, spec)
    // Bind to the actual stance solve, including the small sideways offset at each wrist.
    const parent = blade ?? pelvis
    parent.attach(upper)
    upper.attach(lower)
    lower.attach(cannon)
    cannon.attach(foot)
    return leg
  })
  return { trunk, pelvis, loin, chest, base, middle, upper, head, jaw, lids, gaze, ears, tail, tip, limbs }
}

export type BearSkeleton = ReturnType<typeof polarBearSkeleton>
