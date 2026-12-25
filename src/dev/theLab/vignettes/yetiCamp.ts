/** Christmas at the Yetis' camp (#1087): the family round its fire, the aurora over the shelter. */
import * as THREE from 'three/webgpu'
import { createCampFire } from '../../../world/yetiCamp/fire'
import { createCampObjects } from '../../../world/yetiCamp/objects'
import { yetiGlyph } from '../../../world/yetiCamp/language'
import { newCreaturePose, settlePose, standPose } from '../../../world/creatures/pose'
import type { CreatureMember } from '../../../world/creatures/plan'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../../world/creatures/rig'
import { yeti, yetiLookAtRest, type YetiLook } from '../../../world/creatures/glacialFauna/yeti'
import { foldKnees, restHands } from '../../../world/creatures/glacialFauna/yetiHands'
import { YETI_FAMILY } from '../../../world/creatures/glacialFauna/yetiSpecies'
import { auroraStyleFor, skyAuroraHeight } from '../../../world/sky/aurora'
import { FaunaBatch } from '../../../world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../../world/creatures/worldFauna/sculpt'
import type { VignetteSet } from './set'

/** Who sits where: metres from the fire, degrees round it from the far side, and what they are at. */
const seats: readonly { who: number; round: number; out: number; look: Partial<YetiLook> }[] = [
  { who: 0, round: -66, out: 3.2, look: { sit: 1, alert: .3, turn: .5 } },
  { who: 2, round: -34, out: 3.5, look: { sit: 1, tilt: .5 } },
  { who: 1, round: -4, out: 3.7, look: { sit: 1, alert: .5 } },
  { who: 3, round: 25, out: 3, look: { sit: 1, tilt: -.6, alert: .4 } },
  { who: 7, round: 52, out: 4.1, look: { wave: 1, alert: 1, turn: .7 } },
]

const ground = (x: number, z: number) => {
  const d = Math.hypot(x, z)
  const drift = .09 * Math.sin(x * .33 + 1) * Math.cos(z * .27) * THREE.MathUtils.smoothstep(d, 5, 16)
  const far = THREE.MathUtils.smoothstep(-z, 34, 420)
  return drift + far * (74 + 34 * Math.sin(x * .013 + 2) + 20 * Math.sin(x * .031) + 9 * Math.sin(x * .083 + z * .04))
}

export default {
  planet: 'ice',
  sun: { bearing: 205, height: -11 },
  eye: [2.4, 1.75, 8.6], look: [.1, 1.62, -1], fov: 40,
  ground, at: 4.2,
  furnish({ sky, mobile, night, add }) {
    const seed = 1087
    // Glacial's quiet aurora, out over the ridge behind the shelter.
    const { aurora } = sky, high = skyAuroraHeight.value
    aurora.style.value = auroraStyleFor(4, 4, 3, seed, 0).style
    aurora.gate.value = sky.auroraStrength.value
    aurora.height.value = high
    aurora.invHeight.value = 1 / Math.max(1e-4, high)
    aurora.clock.value = 64
    const objects = createCampObjects({ seed, mobile, ground, glyph: yetiGlyph })
    const fire = createCampFire({ seed, mobile, ground })
    const palette = materials(mobile, true), batch = new FaunaBatch(), group = new THREE.Group()
    const family = seats.map(seat => {
      const { age, salt, spec } = YETI_FAMILY[seat.who], a = THREE.MathUtils.degToRad(seat.round)
      const x = seat.out * Math.sin(a), z = -seat.out * Math.cos(a), l = Math.hypot(x, z)
      const member: CreatureMember = { spec: { ...spec, lag: 0, side: 0 }, legs: [], x, z, hx: -x / l, hz: -z / l, seed: salt }
      const root = new THREE.Group()
      root.name = `${YETI_FAMILY[seat.who].name} ${seat.who}`
      root.scale.setScalar(spec.scale)
      group.add(root)
      const built = yeti({ mobile, batch, palette, random: randomStream(seed ^ salt) }, root, age, seat.who % 3, spec.species.legs, trunkHeight(member))
      return { member, built, look: { ...yetiLookAtRest(), ...seat.look }, pose: newCreaturePose(spec.species.legs.length) }
    })
    batch.build(group, palette.fur, palette.polished, !mobile)
    fire.warm(objects.root, 13)
    fire.warm(group, 13)
    add(objects.root, objects.dispose)
    add(fire.root, fire.dispose)
    add(group, () => { batch.dispose(); palette.dispose() })
    return seconds => {
      for (const { member, built, look, pose } of family) {
        standPose(member, member, ground, pose)
        settlePose(member, ground, pose)
        built.rig.root.userData.level = 0
        built.posture(pose, member, look, ground)
        applyCreaturePose(built.rig, member, pose)
        built.animate(seconds, look)
        applyCreatureLegs(built.rig, member, pose)
        foldKnees(built.bones, member.spec.species.legs, look.sit)
        restHands(built.bones, look, pose, seconds, ground)
      }
      batch.sync()
      objects.update(seconds, night, 2, 2)
      fire.update(seconds, night, 2, 2)
    }
  },
} satisfies VignetteSet
