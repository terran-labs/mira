import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { planCreatures } from '../../src/world/creatures/plan'
import { REACH, legReach, creatureHip, creaturePose, creatureStanding, newCreaturePose } from '../../src/world/creatures/pose'
import { VISIT_KEEPS, planStepAside, planVisit, visitPose, type CreatureVisit } from '../../src/world/creatures/visit'
import { SIERRA_DEER_FAMILY, SIERRA_PAD_KEEP_OUT } from '../../src/world/terrain/sierraFauna/species'

// A visit is a walk off the shared round and back. What a player would see as a bug: a hoof that
// skates, a body that jumps when the visit begins or ends, an animal that walks into the person
// or the lake, or one that does not end up exactly where the rest of the room expects it.
it.each([1, 373048])('lets the fawn visit a patient person and return to its place, seed %i', seed => {
  const terrain = generateTerrain(seed, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const pad = SIERRA_PAD_KEEP_OUT, trees = forestOccupancy(terrain)
  const plan = planCreatures({
    seed, ground, water: 0,
    clear: (x: number, z: number, r: number) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r && !trees.overlaps(x, z, r),
  }, [SIERRA_DEER_FAMILY])
  const herd = plan.groups[0], fawn = 1, member = herd.members[fawn]
  const scale = member.spec.scale, legs = member.spec.species.legs
  const home = { x: 0, z: 0, hx: 1, hz: 0 }, hip = { x: 0, y: 0, z: 0 }
  const start = 1_800_000_000
  function follow(visit: CreatureVisit, second: number, k: number, px: number, pz: number, spare: number, keeps: number): void {
  expect(visit.end - visit.start, 'fits before the family moves on').toBeLessThanOrEqual(spare + 1e-5)
  let pose = newCreaturePose(4), old = newCreaturePose(4)
  const plain = newCreaturePose(4)
  const dt = 1 / 60, frames = Math.ceil((visit.end - visit.start + 2) / dt)
  let nearest = Infinity, looked = false
  for (let frame = 0; frame < frames; frame++) {
    const t = visit.start - 1 + frame * dt
    const label = `seed ${seed}, visit at ${second} s toward ${k}${visit.gaze ? '' : ' (stepping aside)'}, frame ${frame}`
    creaturePose(plan, 0, fawn, t, ground, pose)
    const alert = visitPose(herd, visit, t, ground, pose)
    if (alert === 1) looked = true
    if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)) throw Error(`Non-finite body, ${label}`)
    if (!(ground(pose.x, pose.z) > 0)) throw Error(`In the lake, ${label}`)
    if (Math.hypot(pose.x - pad.x, pose.z - pad.z) < pad.radius) throw Error(`On the pad, ${label}`)
    nearest = Math.min(nearest, Math.hypot(pose.x - px, pose.z - pz))
    if (frame) {
      const moved = Math.hypot(pose.x - old.x, pose.z - old.z)
      if (moved > member.spec.species.walk.speed * scale * dt * 1.3 + 1e-6) throw Error(`Body jumped ${moved} m, ${label}`)
      if (Math.abs(pose.y - old.y) > .03 + 1.5 * moved) throw Error(`Body height jumped, ${label}`)
      let turn = Math.abs(pose.yaw - old.yaw)
      if (turn > Math.PI) turn = 2 * Math.PI - turn
      if (turn > .12) throw Error(`Body snapped round by ${turn} at ${(t - visit.start).toFixed(2)} s of out ${(visit.out.pre + visit.out.move + visit.out.post).toFixed(2)} + hold ${visit.hold.toFixed(2)} + back ${(visit.back.pre + visit.back.move + visit.back.post).toFixed(2)} + face ${visit.face ? (visit.face.pre + visit.face.move + visit.face.post).toFixed(2) : 0}, moving ${pose.moving} speed ${pose.speed.toFixed(2)}, out length ${visit.out.path.length.toFixed(2)} back ${visit.back.path.length.toFixed(2)}, ${label}`)
    }
    for (const [i, foot] of pose.feet.entries()) {
      const prior = old.feet[i]
      if (foot.y < ground(foot.x, foot.z) - 1e-6) throw Error(`Hoof under the ground, ${label}`)
      if (frame && foot.stance && prior.stance) {
        const slid = Math.hypot(foot.x - prior.x, foot.z - prior.z)
        if (slid !== 0 && slid < .02 * scale) throw Error(`Planted hoof slid ${slid} m, ${label}, leg ${i}`)
      }
      if (frame && Math.hypot(foot.x - prior.x, foot.y - prior.y, foot.z - prior.z) > .3 * scale) throw Error(`Hoof teleported, ${label}, leg ${i}`)
      creatureHip(pose, member, i, hip)
      const reach = Math.hypot(hip.x - foot.x, hip.y - foot.y - legs[i].ankle * scale, hip.z - foot.z)
      if (reach > legReach(legs[i]) * scale * (REACH + .001)) throw Error(`Leg ${i} overstretched, ${label}`)
    }
    const swap = old; old = pose; pose = swap
  }
  expect(looked, 'stands and looks').toBe(visit.gaze)
  expect(nearest, 'keeps a respectful distance').toBeGreaterThan(keeps)
  // Back in the shared round: the same hooves on the same ground as an animal that never left.
  creaturePose(plan, 0, fawn, visit.end + .5, ground, plain)
  expect(old.feet, 'ends on its own footprints').toEqual(plain.feet)
  }
  let visits = 0, asides = 0
  for (let second = 0; second < herd.cycle && (visits < 6 || asides < 6); second += 1) {
    const t0 = start + second
    const spare = creatureStanding(plan, 0, fawn, t0, home) - 2.5
    if (spare < 10) continue
    let visited = false, stepped = false
    for (let k = 0; k < 8 && !(visited && stepped); k++) {
      const cos = Math.cos(k * Math.PI / 4), sin = Math.sin(k * Math.PI / 4)
      const visit = visited ? undefined : planVisit(herd, fawn, home, t0, home.x + 8 * cos, home.z + 8 * sin, spare)
      if (visit) { visited = true; visits++; follow(visit, second, k, home.x + 8 * cos, home.z + 8 * sin, spare, VISIT_KEEPS - .6) }
      // A vehicle five metres off: the fawn may swing a little as it turns away, never toward it.
      const aside = stepped ? undefined : planStepAside(herd, fawn, home, t0, home.x + 5 * cos, home.z + 5 * sin, spare)
      if (aside) { stepped = true; asides++; follow(aside, second, k, home.x + 5 * cos, home.z + 5 * sin, spare, 4.2) }
    }
  }
  expect(asides, 'steps aside planned').toBeGreaterThan(0)
  expect(visits, 'visits planned').toBeGreaterThan(0)
})
