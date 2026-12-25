/** Standing square, +X forward, +Y up and +Z right. All lengths precede member scale. */
import * as THREE from 'three/webgpu'
import { Chain } from '../chain'
import type { LegSpec } from '../plan'
import { standLeg } from '../rig'
import { joint, sides } from '../worldFauna/sculpt'
import type { BipedBuild } from './yeti'

export function yetiSkeleton(root: THREE.Group, legs: readonly LegSpec[], hip: number,
  build: BipedBuild, width: number) {
  const { tall, head: size, arm, stoop } = build
  const height = (y: number) => hip + (y - 1.05) * tall
  const trunk = joint(root, 'Yeti stance', 0, hip)
  const pelvis = joint(trunk, 'Pelvis')
  const lumbar = joint(pelvis, 'Lumbar', 0, .23 * tall)
  const ribs = joint(lumbar, 'Ribs', 0, .32 * tall)
  const chest = joint(ribs, 'Chest', 0, .34 * tall)
  const neck = joint(chest, 'Neck', .10, .16 * tall)
  const nape = joint(neck, 'Nape', .08, .13 * tall)
  const skull = joint(nape, 'Skull', .11 + .07 * stoop, .13 * tall - .04 * stoop + .20 * (size - 1))
  skull.scale.setScalar(size)
  const jaw = joint(skull, 'Jaw', .15, -.07)
  // The eye grows wider in the young but its forward projection is the same.
  // Turn the lid about the centre of the corneal arc so it sweeps the surface.
  const eye = .079 * Math.sqrt(build.eye), radius = eye * eye / .034
  const lidArc = 1.46 * Math.asin(eye / radius)
  const lids = joint(skull, 'Upper lids', .303 - radius, -.028)
  const gaze = joint(skull, 'Gaze', .25, -.028)
  const seat = joint(chest, 'Pack seat')
  const spine = new Chain([lumbar, ribs, chest], neck, [.38, .41, .41], [.35, .4, .25])
  const cervical = new Chain([neck, nape], skull, [.47, .55], [.4, .6])
  const limbs = legs.map(spec => {
    const side = spec.hipZ > 0 ? 'Right ' : 'Left '
    const upper = joint(root, side + 'thigh'), lower = joint(root, side + 'shin')
    const cannon = joint(root, side + 'heel'), foot = joint(root, side + 'sole')
    const toes = joint(foot, side + 'toes', .2, .04)
    // How high an interrupted walk still holds this foot as the walker sits, 0 to 1.
    const limb = { upper, lower, cannon, foot, toes, aloft: 0 }
    standLeg(limb, spec)
    pelvis.attach(upper)
    upper.attach(lower)
    lower.attach(cannon)
    cannon.attach(foot)
    return limb
  })
  const spec = { fore: true, upper: .64 * arm, lower: .55 * arm }
  const arms = sides.map(s => {
    const side = s > 0 ? 'Right ' : 'Left '
    const clavicle = joint(chest, side + 'collar', .02, .12 * tall, s * .15 * width)
    const upper = joint(clavicle, side + 'arm', -.02, .02 * tall - (build.forest?.drop ?? 0), s * .47 * width)
    const lower = joint(upper, side + 'forearm', 0, -spec.upper)
    const foot = joint(lower, side + 'palm', 0, -spec.lower)
    const thumb = joint(foot, side + 'thumb', .04 * arm, -.08 * arm, -s * .09 * arm)
    const fingers = joint(foot, side + 'fingers', .02 * arm, -.18 * arm)
    return { s, clavicle, upper, lower, foot, thumb, fingers }
  })
  return { root, trunk, pelvis, lumbar, ribs, chest, neck, nape, skull, jaw, lids, gaze, eye, radius, lidArc, seat, spine, cervical,
    limbs, arms, spec, height }
}
export type YetiSkeleton = ReturnType<typeof yetiSkeleton>
