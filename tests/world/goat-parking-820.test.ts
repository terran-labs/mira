import { beforeAll, expect, it } from 'vitest'
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { goatAhead } from '../../shared/faunaParams'
import { applyFieldLift, comerOf, newFieldLift, prepareBuggyCanopy, stepFieldLift } from '../../src/world/creatures/fieldLift'
import { creaturePose, newCreaturePose, type CreaturePose } from '../../src/world/creatures/pose'
import { GOAT_MEMBERS } from '../../src/world/creatures/worldFauna/goatHabitat'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

// The four stands on Alpine, relative to the billy. Reuse the prints from
// band 2 at 35 and 42 seconds so this test needs no terrain generation.
const families = [
  { seed: 373048, seats: [
    [-.75, 3, -.31577090881286596, .9488354615777683], [-.75, 1.5, -.7465713303852848, .6653053799923357],
    [.75, 1.5, .7579929519455357, .6522627421529553], [0, 0, -.8237953361431649, .5668873293245933],
  ] },
  { seed: 894493, seats: [
    [-3, -.75, -.9187691066875006, -.39479529961316956], [-1.5, -.75, -.6497850590765183, -.760118002023979],
    [-1.5, .75, -.8723136028037337, .4889468052493747], [0, 0, -.3161883195320299, -.9486964459675765],
  ] },
]
const straight = (a: number, b: number) => b - a

// Read the final pose against the vehicle, independently of the field's
// cached soles. A ray through the bonnet does not count a hoof at roof height.
function supports(body: RAPIER.RigidBody, pose: CreaturePose) {
  const centre = body.translation(), inverse = new Quaternion().copy(body.rotation()).normalize().invert()
  const down = new Vector3(0, -1, 0).applyQuaternion(inverse)
  return pose.feet.filter(foot => {
    const ray = new RAPIER.Ray({ x: foot.x, y: centre.y + 5, z: foot.z }, { x: 0, y: -1, z: 0 })
    const local = new Vector3(foot.x - centre.x, 5, foot.z - centre.z).applyQuaternion(inverse)
    const glass = prepareBuggyCanopy().ray([local.x, local.y, local.z], [down.x, down.y, down.z], 10)
    let first = glass ? local.distanceTo(new Vector3(...glass.point)) : Infinity
    for (let j = 0; j < body.numColliders(); j++) {
      const part = body.collider(j)
      if (part.isSensor()) continue
      const hit = part.castRay(ray, 10, false)
      if (hit >= 0) first = Math.min(first, hit)
    }
    return Math.abs(foot.y - ray.origin.y + first) <= .05
  }).length
}

function trunkDepth(body: RAPIER.RigidBody, pose: CreaturePose, scale: number) {
  const axis = new Vector3(pose.hx, Math.tan(pose.pitch), pose.hz).normalize()
  const centre = new Vector3(pose.x, pose.y + .735 * scale, pose.z).addScaledVector(axis, -.045 * scale)
  const angle = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis)
  const barrel = new RAPIER.Capsule(.29 * scale, .2 * scale)
  let depth = 0
  for (let j = 0; j < body.numColliders(); j++) {
    const part = body.collider(j)
    if (!part.isSensor()) depth = Math.max(depth, -(part.contactShape(barrel, centre, angle, 0)?.distance ?? 0))
  }
  return depth
}

it('lands beside a parked Buggy unless at least two hooves can stand on it', ({ onTestFinished }) => {
  const { game, terrain, world } = harness()
  const buggy = createVehicle(game, terrain, 'buggy', new Vector3(0, .69, 0), 0)
  onTestFinished(() => { buggy.dispose(); world.free() })
  const chassis = buggy.body, under = buggy.restHeight(), dims = { ...buggy.standingPlan(), under }
  const bins = [0, 0, 0, 0, 0], dt = 1 / 30
  let stops = 0, affected = 0, inside = 0, jumps = 0, steps = 0, farthest = 0, deepest = 0, fastest = 0
  for (const { seed, seats } of families) for (const degrees of [0, 10]) {
    const members = seats.map(([x, z, hx, hz], i) => ({ spec: GOAT_MEMBERS[i], x, z, hx, hz, seed, legs: [] }))
    const plan = { groups: [{ id: 0, stops: [], phase: 0, cycle: 60, members }] }
    const grade = Math.tan(degrees * Math.PI / 180), land = (x: number) => x * grade
    const up = new Vector3(-grade, 1, 0).normalize()
    let state = seed
    const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
    for (let j = 0; j < 100; j++) {
      const near = members[j % 4], r = 5 * Math.sqrt(random()), a = random() * 2 * Math.PI, heading = random() * 2 * Math.PI
      const x = near.x + r * Math.cos(a), z = near.z + r * Math.sin(a), y = land(x) + under / up.y
      const f = new Vector3(-Math.sin(heading), -grade * Math.sin(heading), -Math.cos(heading)).normalize()
      const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(f.clone().cross(up), up, f.clone().negate()))
      chassis.setRotation(rotation, true)
      chassis.setTranslation({ x, y, z }, true)
      world.propagateModifiedBodyPositionsToColliders()
      const car = comerOf({ id: 7, x, y, z, heading, vehicle: 'buggy', chassis, ...dims }, undefined, 0)
      let bad = false
      for (const [i, member] of members.entries()) {
        const ride = newFieldLift(), pose = newCreaturePose(4), scale = member.spec.scale
        const prior = new Vector3(member.x, land(member.x), member.z)
        for (let frame = 0; frame < 120; frame++) {
          creaturePose(plan, 0, i, frame * dt, land, pose)
          const lifted = stepFieldLift(ride, pose, scale, goatAhead.def.default, [car], dt, straight, land, () => pose)
          if (lifted) applyFieldLift(ride, member, land, pose, frame * dt)
          const step = Math.hypot(pose.x - prior.x, pose.y - prior.y, pose.z - prior.z)
          const walk = member.spec.species.walk.speed * scale
          fastest = Math.max(fastest, Math.hypot(pose.x - prior.x, pose.z - prior.z) / (walk * dt))
          farthest = Math.max(farthest, step)
          if (step > .5) jumps++
          if (!lifted) break
          prior.set(pose.x, pose.y, pose.z)
        }
        const depth = trunkDepth(chassis, pose, scale)
        deepest = Math.max(deepest, depth)
        if (depth > .25) inside++
        if (Math.hypot(pose.x - member.x, pose.z - member.z) > .001) steps++
        if (pose.y - land(pose.x) < .02) continue
        const count = supports(chassis, pose)
        bins[count]++
        if (count < 2) bad = true
      }
      if (bad) affected++
      stops++
    }
  }
  const hanging = bins[0] + bins[1]
  console.info('GOAT PARKING', JSON.stringify({ stops, bins, affected, hanging, inside, jumps, steps, farthest, deepest, fastest }))
  expect({ hanging, inside, jumps }).toEqual({ hanging: 0, inside: 0, jumps: 0 })
  expect(fastest, 'sidestep relative to a walk').toBeLessThanOrEqual(1 + 1e-6)
  expect(bins[4], 'goats that can still stand on the roof').toBeGreaterThan(0)
})
