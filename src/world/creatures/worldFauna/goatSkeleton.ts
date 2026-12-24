/** Family C, standing square. Metres in the animal's frame. X towards the nose, Z right. */
import * as THREE from 'three/webgpu'
import type { LegSpec } from '../plan'
import { standLeg } from '../rig'
import { joint, sides } from './sculpt'

export const limits = {
  neck: [1.06, .84, .78], poll: 1.31, jaw: .09, ear: .81, tail: [1.2, .68],
  fold: [1.05, .5] as const,
}

export function goatSkeleton(root: THREE.Group, legs: readonly LegSpec[], hipHeight: number,
  { hump, head: scale }: { hump: number; head: number }) {
  // The pose turns the whole trunk about the midpoint between the two pairs of legs.
  const trunk = joint(root, 'Goat trunk', 0, hipHeight)
  const pelvis = joint(trunk, 'Pelvis', -.35, .71 - hipHeight)
  const loin = joint(pelvis, 'Loin', .29, .035)
  const chest = joint(loin, 'Chest', .31, .015)
  const withers = .792 + .38 * hump
  // The first cervical joint sits low between the blades. The poll is still at
  // (.64, withers + .165), including on the short-crested kid.
  const base = joint(chest, 'Neck base', .036, withers - .855)
  const middle = joint(base, 'Middle neck', .142, .045)
  const upper = joint(middle, 'Upper neck', .119, .094)
  const head = joint(upper, 'Poll', .093, .121)
  head.scale.setScalar(scale)
  const jaw = joint(head, 'Mandible', 0, -.042)
  const eyes = joint(head, 'Eyelids', .047, .002)
  const ears = sides.map(s => joint(head, s < 0 ? 'Left ear' : 'Right ear', -.062, .04, s * .067))
  const tail = joint(pelvis, 'Tail', -.175, .118)
  const tip = joint(tail, 'Tail tip', -.064, -.07)
  const limbs = legs.map(spec => {
    const side = (spec.hipZ < 0 ? 'Left ' : 'Right ') + (spec.fore ? 'fore ' : 'hind ')
    const blade = spec.fore ? joint(chest, side + 'blade', -.06, .12, spec.hipZ) : undefined
    const upper = joint(root, side + (spec.fore ? 'upper arm' : 'thigh'))
    const lower = joint(root, side + (spec.fore ? 'forearm' : 'gaskin'))
    const cannon = joint(root, side + 'cannon')
    const foot = joint(root, side + 'hoof')
    const pivot = joint(root, side + 'socket', spec.hipX, spec.hipY, spec.hipZ)
    const limb = { blade, pivot, upper, lower, cannon, foot }
    standLeg(limb, spec)
    // Preserve the solver's square stance while building the parent chain.
    const girdle = blade ?? pelvis
    girdle.attach(pivot)
    pivot.attach(upper)
    upper.attach(lower)
    lower.attach(cannon)
    cannon.attach(foot)
    return limb
  })
  return { trunk, pelvis, loin, chest, base, middle, upper, head, jaw, eyes, ears, tail, tip, limbs, withers }
}

export type GoatSkeleton = ReturnType<typeof goatSkeleton>
