import { beforeAll, expect, it } from 'vitest'
import { DoubleSide, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Raycaster, Vector3 } from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import { buggyTemplateSteps } from '../../src/vehicles/skins/MiraBuggySkin'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { goatAhead } from '../../shared/faunaParams'
import { applyFieldLift, comerOf, newFieldLift, stepFieldLift } from '../../src/world/creatures/fieldLift'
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
function supports(body: RAPIER.RigidBody, pose: CreaturePose, meshes: Mesh[]) {
  const centre = body.translation(), inverse = new Quaternion().copy(body.rotation()).normalize().invert()
  const down = new Vector3(0, -1, 0).applyQuaternion(inverse)
  return pose.feet.filter(foot => {
    const local = new Vector3(foot.x - centre.x, 5, foot.z - centre.z).applyQuaternion(inverse)
    const hit = new Raycaster(local, down, 0, 10).intersectObjects(meshes, false)[0]
    return hit && Math.abs(foot.y - centre.y - 5 + hit.distance) <= .02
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

it('plants all four hooves on the visible Buggy or all four on the ground', ({ onTestFinished }) => {
  const { game, terrain, world } = harness()
  const buggy = createVehicle(game, terrain, 'buggy', new Vector3(0, .69, 0), 0)
  const shape = drain(buggyTemplateSteps()), material = new MeshBasicMaterial({ side: DoubleSide })
  const meshes = [...shape.staticBodyMeshes, ...shape.canopyMeshes].map(p => new Mesh(p.geometry, material))
  onTestFinished(() => { material.dispose(); buggy.dispose(); world.free() })
  const chassis = buggy.body, under = buggy.restHeight(), dims = { ...buggy.standingPlan(), under }
  const bins = [0, 0, 0, 0, 0], dt = 1 / 30
  let stops = 0, affected = 0, inside = 0, jumps = 0, steps = 0, farthest = 0, deepest = 0, fastest = 0
  let grounded = 0, cameDown = 0, crossings = 0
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
      const places = members.map(m => ({ x: m.x, z: m.z, radius: m.spec.species.radius * m.spec.scale }))
      for (const [i, member] of members.entries()) {
        const ride = newFieldLift(), pose = newCreaturePose(4), scale = member.spec.scale
        const prior = new Vector3(member.x, land(member.x), member.z)
        const others = places.filter((_, j) => j !== i)
        const neighbours = () => others.map(p => ({ x: p.x - member.x, z: p.z - member.z, radius: p.radius }))
        for (let frame = 0; frame < 180; frame++) {
          creaturePose(plan, 0, i, frame * dt, land, pose)
          const lifted = stepFieldLift(ride, pose, scale, goatAhead.def.default, [car], dt, straight, land, () => pose, neighbours)
          if (lifted) applyFieldLift(ride, member, land, pose, frame * dt)
          const step = Math.hypot(pose.x - prior.x, pose.y - prior.y, pose.z - prior.z)
          const walk = member.spec.species.walk.speed * scale
          fastest = Math.max(fastest, Math.hypot(pose.x - prior.x, pose.z - prior.z) / (walk * dt))
          farthest = Math.max(farthest, step)
          if (step > .5) jumps++
          if (others.some(p => Math.hypot(p.x - pose.x, p.z - pose.z) < p.radius + places[i].radius - 1e-6)) crossings++
          if (!lifted) break
          prior.set(pose.x, pose.y, pose.z)
        }
        const depth = trunkDepth(chassis, pose, scale)
        deepest = Math.max(deepest, depth)
        if (depth > .25) inside++
        const distance = Math.hypot(pose.x - member.x, pose.z - member.z)
        if (distance > .001) {
          steps++
          places[i].x += (pose.x - member.x) / 2
          places[i].z += (pose.z - member.z) / 2
          places[i].radius += distance / 2
          expect(distance).toBeLessThanOrEqual(2 + 1e-6)
        }
        if (pose.feet.every(f => Math.abs(f.y - land(f.x)) <= .02)) {
          grounded++
          if (ride.roof) cameDown++
          continue
        }
        const count = supports(chassis, pose, meshes)
        bins[count]++
        if (count !== 4) bad = true
      }
      if (bad) affected++
      stops++
    }
  }
  const hanging = bins[0] + bins[1] + bins[2] + bins[3]
  console.info('GOAT PARKING', JSON.stringify({ stops, bins, onCar: bins[4], grounded, cameDown, affected, hanging, inside, jumps, crossings, steps, farthest, deepest, fastest }))
  expect(grounded + bins[4]).toBe(stops * 4)
  expect({ hanging, inside, jumps, crossings }).toEqual({ hanging: 0, inside: 0, jumps: 0, crossings: 0 })
  expect(fastest, 'sidestep relative to a walk').toBeLessThanOrEqual(1 + 1e-6)
  expect(bins[4], 'goats that can still stand on the roof').toBeGreaterThan(0)
})
