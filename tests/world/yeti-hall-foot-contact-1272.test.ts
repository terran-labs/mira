import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import { yeti, yetiLookAtRest } from '../../src/world/creatures/glacialFauna/yeti'
import { foldKnees } from '../../src/world/creatures/glacialFauna/yetiHands'
import { YETI_FAMILY } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { applyCreaturePose, applyCreatureLegs, trunkHeight } from '../../src/world/creatures/rig'
import { legOn, type CreatureMember } from '../../src/world/creatures/plan'
import { creaturePose, newCreaturePose, type CreatureGround, type CreaturePose } from '../../src/world/creatures/pose'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { sunDayLength } from '../../src/world/sky/skyParams'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'

// The children stay at the outdoor fire. Replay one separately on a copy
// of a visitor's route with its own stride, speed and time to turn.
function childTrip(visitor: CreatureMember, child: CreatureMember) {
  const { species, scale } = child.spec
  let time = 5
  const legs = visitor.legs.map(source => {
    const leg = source.still ? { ...source } : legOn({ ...source.path, u: source.path.u.slice() },
      species.walk, scale, species.walk.speed * scale, source.to)
    if (source.turn) {
      time += 8
      leg.turn = { ...source.turn, start: time }
      time += source.turn.pre + source.turn.move + source.turn.post + .1
    }
    leg.start = time
    time += leg.pre + leg.move + leg.post + .1
    return leg
  })
  return { member: { ...child, legs }, end: time + 5 }
}

function measure(index: number, member: CreatureMember, ground: CreatureGround) {
  const root = new THREE.Group(), batch = new FaunaBatch(), palette = materials(false)
  const { age, salt } = YETI_FAMILY[index], { scale, species } = member.spec
  root.scale.setScalar(scale)
  const y = yeti({ batch, palette, mobile: false, detail: 1, random: randomStream(salt) },
    root, age, 0, species.legs, trunkHeight(member))
  const look = yetiLookAtRest(), sole = new THREE.Vector3()
  const contact = y.bones.limbs.map(() => ({ down: false, anchor: new THREE.Vector3() }))
  let peak = 0, contacts = 0
  return {
    sample(pose: CreaturePose, t: number) {
      look.sit = pose.rest
      look.pace = Math.min(1, pose.speed / (species.walk.speed * scale))
      look.stride = pose.stride
      y.posture(pose, member, look, ground)
      applyCreaturePose(y.rig, member, pose)
      y.animate(t, look)
      applyCreatureLegs(y.rig, member, pose)
      foldKnees(y.bones, species.legs, look.sit)
      for (const [i, foot] of pose.feet.entries()) {
        const c = contact[i]
        if (!foot.stance) {
          c.down = false
          continue
        }
        // Compare every loaded frame with touchdown. A foot can slide
        // and return to its print before it lifts.
        y.bones.limbs[i].foot.getWorldPosition(sole)
        if (!c.down) {
          c.anchor.copy(sole)
          c.down = true
          contacts++
        }
        peak = Math.max(peak, c.anchor.distanceTo(sole))
      }
    },
    finish(fps: number) {
      y.pack?.dispose()
      batch.dispose()
      palette.dispose()
      expect(contacts).toBeGreaterThan(contact.length)
      expect.soft(peak, `${age} ${index} at ${fps} fps`).toBeLessThanOrEqual(.03)
    },
  }
}

it.each([20, 30, 60])('keeps planted soles fixed from camp to the hall seats and back at %i fps', fps => {
  const saved = sunDayLength.value
  try {
    sunDayLength.value = 1200
    const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const plants = planGlacialFlora(sampler).map(glacialFootprint)
    const plans = planResidents(data, sampler, 1, undefined, undefined, plants)
    const { trip } = plans.hall!, group = plans.yeti!.group
    expect(trip.active).toBe(true)
    const residents = new Residents(plans, sampler, data.size)
    const guests = residents.yeti.filter(one => trip.includes(one.index))
    expect(guests.length).toBeGreaterThan(0)
    const rigs = guests.map(one => measure(one.index, one.member, one.ground))
    for (let k = -4 * fps; k <= (plans.campRest!.arrive + 4) * fps; k++) {
      const t = group.cycle - group.phase + k / fps
      residents.watch([], t, 1 / fps)
      for (const one of residents.yeti) residents.advance(one, t, t, [], [])
      guests.forEach((one, i) => rigs[i].sample(one.pose, t))
    }
    for (const rig of rigs) rig.finish(fps)
    const { member, end } = childTrip(guests[0].member, group.members[3])
    const plan = { groups: [{ ...group, members: [member], phase: 0, cycle: end + 5 }] }
    const pose = newCreaturePose(2), child = measure(3, member, guests[0].ground)
    for (let k = 0; k <= end * fps; k++) {
      const t = k / fps
      creaturePose(plan, 0, 0, t, guests[0].ground, pose)
      child.sample(pose, t)
    }
    child.finish(fps)
    residents.dispose()
  } finally {
    sunDayLength.value = saved
  }
})
