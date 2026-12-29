import { beforeAll, expect, it } from 'vitest'
import { Box3, Ray, Scene, Triangle, Vector3 } from 'three/webgpu'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { overlapsCylinder } from '../../src/world/architecture/supportClearance'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { MAX_WORLD_VEHICLES } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { featured } from '../../src/world/architecture/featuredBase'
import { MAX_DRIVABLE_RAMP_TAN } from '../../src/world/architecture/grammar'
import { seaFromChaseCamera } from '../../src/world/architecture/shoreLanding'
import { groundFeatures } from '../../src/world/architecture/siteGrading'
import { curveParam } from '../../src/world/curveParam'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { settingsForRecipe } from '../../src/world/planetMap'
import { lobbyOrbitPlanets, planetById } from '../../src/world/planetRecipes'
import { arrivalViewCone } from '../../src/world/terrain/arrivalView'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import {
  arrivalPlacesOf, baseParts, materializationPointOf, resolveMaterializationSpot, spawnPointAt, type MaterializationOccupant,
} from '../../src/world/terrain/spawn'
import { wrapDistance } from '../../shared/wrap'
import { cleanRecipeId } from '../../shared/recipes'
import { createNavigator } from '../../src/bots/nav/grid'
import { GROUND, terrainOf } from '../bots/nav/fixtures'
import { checkBaseRoutes } from './spaceBaseRoutes'

beforeAll(initPhysics)

it('checks the pad edge only where a sloping face crosses vehicle height', () => {
  const r = PAD_DECK_RADIUS
  const blocked = (x: number) => overlapsCylinder(
    [[x, 0, -2], [x, 0, 2], [x + 2, 2, 0]], 0, 0, r, 0.35, 2.5,
  )
  expect(blocked(r - 0.2)).toBe(false)
  expect(blocked(r - 0.5)).toBe(true)
})

it.each(lobbyOrbitPlanets())('lands before a ramp it can drive up when dropping into $label', recipe => {
  const biome = cleanRecipeId(recipe.id)!
  const data = generateTerrain(canonicalSeed(biome), settingsForRecipe(recipe))
  const sampler = new HeightSampler(data)
  // The way to the ramp, whichever way the arrival faces.
  const pad = { ...materializationPointOf(sampler), heading: data.spaceBases![0].featured!.heading }
  const floor = sampler.heightAt(pad.x, pad.z)
  // The luminous rings are only a few centimetres above the ground.
  let relief = 0
  for (let r = PAD_DECK_RADIUS; r > 0; r -= 0.5) {
    for (let i = 0; i < 48; i++) {
      const a = i * Math.PI / 24
      const h = sampler.heightAt(pad.x + r * Math.cos(a), pad.z + r * Math.sin(a))
      relief = Math.max(relief, Math.abs(h - floor))
    }
  }
  expect(relief, 'terrain crosses the flat arrival disc').toBeLessThan(0.02)
  const site = data.spaceBases?.[0]
  expect(site?.featured?.design).toBe(featured[biome])
  if (!site?.plan) throw Error('Missing fitted district')
  const { plan, detail, name } = gardenDesign(biome, site.plan)
  expect(name).toBeTruthy()
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const ground = (x: number, z: number) =>
    sampler.heightAt(site.x + x * c + z * s, site.z - x * s + z * c) - site.y
  const { collider } = buildSpaceBaseGeometry(plan, 1, true, ground, detail)
  const { meshes } = buildSpaceBaseGeometry(plan, 0, false, ground, detail)
  // On Moon the avenue was physically clear but rendered over the vehicle.
  // Like the terrain, the road must take the curve at each vertex.
  if (biome === 'moon') {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const bases = new SpaceBaseSystem(new Scene(), world, sampler)
    try {
      const [road] = bases.precompileMeshes()
      expect(road).toBeDefined()
      for (let o = road.parent; o; o = o.parent) expect(o.userData.rigidCurveRoot).not.toBe(true)
    } finally {
      bases.dispose()
      world.free()
    }
  }
  if (biome === 'swamp') {
    for (const p of plan.primitives) {
      if (p.kind !== 'spire' || p.y < 1.5) continue
      const ring = plan.primitives.find(d => d.kind === 'deck' && d.innerRadius && d.y === p.y)
      if (ring?.kind !== 'deck') continue
      // A structural face bridges the space between the shaft and the upper deck.
      const v = meshes.trim.positions
      let joined = false
      for (let i = 0; i < v.length && !joined; i += 9) {
        let rim = false, shaft = false
        for (let j = i; j < i + 9; j += 3) {
          if (v[j + 1] < p.y - ring.thickness || v[j + 1] > p.y) continue
          rim ||= Math.hypot(v[j] - ring.x, v[j + 2] - ring.z) < ring.radius
          shaft ||= Math.hypot(v[j] - p.x, v[j + 2] - p.z) < p.baseRadius
        }
        joined = rim && shaft
      }
      expect(joined, 'beacon floats beyond the ring').toBe(true)
    }
  }
  expect(collider.guards?.indices.length).toBeGreaterThan(0)
  // A landing that looks out to sea stands apart from the base, and no ramp is before it (#1251).
  if (site.featured!.terrace) return

  // Check the actual rotated ramp mouth, on the landing's own lane.
  const dx = Math.sin(pad.heading), dz = Math.cos(pad.heading)
  const entrances = groundFeatures(plan).ramps.map(({ toe: [u, v], dir, halfWidth }) => {
    const x = pad.x - (site.x + u * c + v * s)
    const z = pad.z - (site.z - u * s + v * c)
    return { ahead: x * dx + z * dz, lateral: Math.abs(x * dz - z * dx), halfWidth,
      aligned: (dir[0] * c + dir[1] * s) * dx + (dir[1] * c - dir[0] * s) * dz }
  })
  const mouth = entrances.find(p => p.ahead > 0 && p.lateral < p.halfWidth && p.aligned > 0.99)
  if (!mouth) throw Error('No ramp before the landing')
  const land = (side: number, d: number) =>
    sampler.heightAt(pad.x - d * dx + side * dz, pad.z - d * dz - side * dx) - floor
  const face = new Triangle()
  const xyz = (v: Vector3): [number, number, number] => [v.x, v.y, v.z]
  const approach = new Box3(new Vector3(-2, -15, -3), new Vector3(2, 15, mouth.ahead + 1))
  const physical: Triangle[] = [], rendered: Triangle[] = [], near: [number, number, number][][] = []
  const disc = new Box3(new Vector3(-PAD_DECK_RADIUS, 0.35, -PAD_DECK_RADIUS),
    new Vector3(PAD_DECK_RADIUS, 2.5, PAD_DECK_RADIUS))
  const sky = new Box3(new Vector3(-10, 2.5, -10), new Vector3(10, 60, 10))
  const visible = [meshes.deck, meshes.trim].map(m => ({ vertices: m.positions, indices: m.indices }))
  for (const mesh of [collider, collider.guards!, ...visible]) {
    const vertex = (v: Vector3, i: number) => {
      v.fromArray(mesh.vertices, 3 * mesh.indices[i])
      const x = site.x + v.x * c + v.z * s, z = site.z - v.x * s + v.z * c
      v.set((x - pad.x) * dz - (z - pad.z) * dx, site.y + v.y - floor,
        (pad.x - x) * dx + (pad.z - z) * dz)
    }
    for (let i = 0; i < mesh.indices.length; i += 3) {
      vertex(face.a, i)
      vertex(face.b, i + 1)
      vertex(face.c, i + 2)
      if (approach.intersectsTriangle(face)) {
        near.push([xyz(face.a), xyz(face.b), xyz(face.c)])
        if (mesh === collider) physical.push(face.clone())
        else if (mesh !== collider.guards) rendered.push(face.clone())
      }
      // #1104: the Glacial arrival stood under its spiral's own ring road, and the Desert one under a raised road.
      if (sky.intersectsTriangle(face) && overlapsCylinder(
        [xyz(face.a), xyz(face.b), xyz(face.c)], 0, 0, sky.max.x, sky.min.y, sky.max.y,
      )) throw Error('Something of the base stands or hangs over the arrival')
      if (disc.intersectsTriangle(face) && overlapsCylinder(
        [xyz(face.a), xyz(face.b), xyz(face.c)], 0, 0, PAD_DECK_RADIUS, disc.min.y, disc.max.y,
      )) {
        const layer = mesh === collider ? 'collider' : mesh === collider.guards ? 'guard' : 'road'
        throw Error(`Arrival disc hits ${layer} face ${i / 3} at ${JSON.stringify(face)}`)
      }
    }
  }
  const ray = new Ray(new Vector3(), new Vector3(0, -1, 0))
  const hit = new Vector3()
  const surface = (faces: Triangle[], h: number) => {
    for (const t of faces) {
      if (ray.intersectTriangle(t.a, t.b, t.c, false, hit)) h = Math.max(h, hit.y)
    }
    return h
  }
  // A clear centreline alone misses a guard or support that clips one side. The lane is measured from what the wheels
  // stand on: the ground, then the foot of the ramp, which on a slope begins ahead of its toe.
  for (let d = -1; d <= mouth.ahead - 1; d += 0.5) {
    ray.origin.set(0, land(0, d) + 1, d)
    const y = surface(physical, land(0, d))
    expect(near.some(t => overlapsCylinder(t, 0, d, 1, y + 0.35, y + 2.5)), `base crosses the arrival lane ${d} m out`).toBe(false)
  }
  let separation = 0, step = 0
  for (const side of [-1, 0, 1]) {
    let previous = 0
    for (let d = -2; d <= mouth.ahead + 1; d += 0.25) {
      const height = land(side, d)
      if (height + floor <= Number(recipe.values['world.lavaAltitude'] ?? 0)) throw Error('Wet arrival')
      ray.origin.set(side, height + 1, d)
      const contact = surface(physical, height)
      separation = Math.max(separation, Math.abs(surface(rendered, height) - contact))
      step = Math.max(step, Math.abs(contact - previous))
      previous = contact
    }
  }
  // Allow the thin asphalt decal, but no floating road or curb across the ramp mouth.
  expect(separation).toBeLessThan(0.05)
  expect(step).toBeLessThan(0.2)
})

// A base picked for its shelf alone stood on an isle or a ledge of its own: on the lobby's Fire and Alpine nobody could
// drive from it to the mountain, and every bot that arrived there stayed there (#1119). Of 55 Alpine worlds 9 had no
// base at all and 7 one out of reach, and so had one Glacial: the first of each kind stand here too.
const drivable = [...lobbyOrbitPlanets().map(recipe => ({ recipe, seed: canonicalSeed(cleanRecipeId(recipe.id)!) })),
  ...([['alpine', 4], ['alpine', 1], ['ice', 24]] as const).map(([id, seed]) => ({ recipe: planetById(id)!, seed }))]
it.each(drivable)('leaves a way to drive from the base to the mountain and back in $recipe.label, seed $seed', ({ recipe, seed }) => {
  const data = generateTerrain(seed, settingsForRecipe(recipe))
  expect(data.spaceBases?.[0]?.featured).toBeDefined()
  const sea = data.settings.dry > 0 ? -Infinity : Number(recipe.values['world.lavaAltitude'] ?? 0)
  const nav = createNavigator(terrainOf(data, sea))
  const base = materializationPointOf(new HeightSampler(data)), rim = data.roads.find(r => r.kind === 'rim')!.points[0]
  expect(nav.route(base, rim, GROUND)?.reached, 'to the mountain').toBe(true)
  expect(nav.route(rim, base, GROUND)?.reached, 'back to the base').toBe(true)
})

// #1119: the places for everyone after the first stayed at the old pad, 1 km from the base. A bot appeared at the base
// while a friend stood at the pad, and a stuck bot hopped back to where nobody was. Whoever joined while the arrival was
// taken got a place on a ring round it that knew nothing of the base: in Mire the sixth stood inside it.
it.each(lobbyOrbitPlanets())('sets a full room down together, on level clear ground, beside the base in $label', recipe => {
  const data = generateTerrain(canonicalSeed(cleanRecipeId(recipe.id)!), settingsForRecipe(recipe))
  const sampler = new HeightSampler(data), arrival = materializationPointOf(sampler), up = { x: 0, y: 0, z: 0 }
  expect(data.spaceBases?.[0]?.featured).toBeDefined()
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), bases = new SpaceBaseSystem(new Scene(), world, sampler)
  const slots = Array.from({ length: MAX_WORLD_VEHICLES }, (_, slot) => spawnPointAt(sampler, slot))
  // The same room joining one by one, before anyone has driven off.
  const joining: MaterializationOccupant[] = []
  for (const slot of slots.keys()) {
    const at = resolveMaterializationSpot({
      pad: arrival, occupants: joining, slot, wrapSize: data.size, allowStackAboveBots: false, places: arrivalPlacesOf(sampler),
      probe: (x, z) => { const y = sampler.heightAt(x, z); return { surfaceY: y, baseY: y + 1 } },
    })
    if (!at) throw Error(`Nowhere for vehicle ${slot + 1}`)
    joining.push({ ...at, human: true })
  }
  try {
    bases.syncColliders(arrival.x, arrival.z)
    world.step()
    for (const [how, spots] of [['slot', slots], ['joining', joining]] as const) spots.forEach(({ x, z }, i) => {
      expect(wrapDistance(x, z, arrival.x, arrival.z, data.size), `${how} ${i} from the arrival`).toBeLessThan(40)
      expect(sampler.normalAt(x, z, up).y, `${how} ${i} stands level`).toBeGreaterThan(0.99)
      const body = new RAPIER.Cylinder(1.55, 3.2), at = { x, y: sampler.heightAt(x, z) + 1.65, z }
      expect(Boolean(world.intersectionWithShape(at, { x: 0, y: 0, z: 0, w: 1 }, body)), `${how} ${i} is inside the base`).toBe(false)
      for (const other of spots.slice(0, i)) expect(Math.hypot(x - other.x, z - other.z), `${how} ${i} on another`).toBeGreaterThan(6)
    })
  } finally { bases.dispose(); world.free() }
})

// Mire paved the very lane picked for the pad. Include the merged Obsidian recipe
// here and reuse the other worlds below to check every planet without rebuilding it.
it.each(['swamp', 'obsidian'])('keeps the arrival off roads and elevated routes connected on %s 886002 (#1379)', id => {
  checkBaseRoutes(generateTerrain(886002, settingsForRecipe(planetById(id)!)))
})

// #1119: only the landing was asked for a clear view. The second to join public Ice faced a column ten metres away.
const FRIENDS = 8
const views = lobbyOrbitPlanets().flatMap(recipe => [[recipe, canonicalSeed(cleanRecipeId(recipe.id)!)], [recipe, 7]] as const)
  .concat(([['ares', 102488], ['badlands', 45190]] as const).map(([id, seed]) => [planetById(id)!, seed] as const))
it.each(views)('gives the first friends who join as clear a view as the first arrival: $0.label, seed $1', (recipe, seed) => {
  const data = generateTerrain(seed, settingsForRecipe(recipe)), sampler = new HeightSampler(data)
  checkBaseRoutes(data)
  const { x: px, z: pz, heading } = materializationPointOf(sampler), places = arrivalPlacesOf(sampler)
  if (!places) throw Error('Not entered at its base')
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), bases = new SpaceBaseSystem(new Scene(), world, sampler)
  // Everything of the base over a driver's eyes: all round close by, and in the middle of the view further out.
  const eyes = 3.5, sky = 60, over = new RAPIER.Cylinder((sky - eyes) / 2, 9)
  const wedge = new RAPIER.ConvexPolyhedron(new Float32Array([eyes, sky].flatMap(y => [0, y, 0, -4.6, y, -13, 4.6, y, -13])), null)
  const turn = { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) }
  const blocked = (shape: RAPIER.Shape, at: RAPIER.Vector) =>
    world.intersectionWithShape(at, turn, shape, undefined, undefined, undefined, undefined, c => c.shape.type !== RAPIER.ShapeType.HeightField) !== null
  try {
    bases.syncColliders(px, pz)
    world.step()
    const faults = places.slice(0, FRIENDS).flatMap(({ x, z }, i) => {
      const y = sampler.heightAt(x, z)
      return [blocked(over, { x, y: y + (eyes + sky) / 2, z }) && `${i} has the base over it`, blocked(wedge, { x, y, z }) && `${i} faces the base`]
    }).filter(Boolean)
    expect(faults).toEqual([])
  } finally { bases.dispose(); world.free() }
})

// The owner, 24 December 2026, asked whether you may arrive facing a base: "Face open country" (#1119). Every landing
// looked up its ramp. In the lobby's Glacial the only way off its old landing that was not the base was a cliff.
it.each(views)('faces open country, with the base beside or behind: $0.label, seed $1', (recipe, seed) => {
  const data = generateTerrain(seed, settingsForRecipe(recipe)), sampler = new HeightSampler(data)
  const { x: px, z: pz, heading } = materializationPointOf(sampler), floor = sampler.heightAt(px, pz)
  expect(arrivalPlacesOf(sampler), 'entered at its base').toBeDefined()
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), bases = new SpaceBaseSystem(new Scene(), world, sampler)
  try {
    bases.syncColliders(px, pz)
    world.step()
    const met: string[] = [], cone = arrivalViewCone.def.default
    for (let turn = -cone; turn <= cone; turn += 2) for (const up of [1, 3, 8]) {
      const a = heading + turn * Math.PI / 180, ray = new RAPIER.Ray({ x: px, y: floor + up, z: pz }, { x: -Math.sin(a), y: 0, z: -Math.cos(a) })
      const hit = world.castRay(ray, 120, true, undefined, undefined, undefined, undefined, c => c.shape.type !== RAPIER.ShapeType.HeightField)
      if (hit) met.push(`the base ${hit.timeOfImpact.toFixed(0)} m ahead, ${turn} degrees aside, ${up} m up`)
    }
    expect(met).toEqual([])
    // The planet's bend only lowers what is far off, so ground this much over the eyes is a wall on any screen.
    for (let d = 6; d <= 100; d += 2) {
      const rise = sampler.heightAt(px - Math.sin(heading) * d, pz - Math.cos(heading) * d) - floor - 3
      expect(rise / d, `wall ${d} m ahead`).toBeLessThan(0.5)
    }
    for (const side of [-1, 1]) for (let k = 0; k <= 36; k++) {
      const on = (d: number) => sampler.heightAt(px - Math.sin(heading) * d + Math.cos(heading) * side, pz - Math.cos(heading) * d - Math.sin(heading) * side)
      expect(Math.abs(on(k + 4) - on(k)) / 4, `grade ${k} m from the landing`).toBeLessThan(MAX_DRIVABLE_RAMP_TAN + 0.05)
    }
  } finally { bases.dispose(); world.free() }
})

// Every stroke read each solid part of the base again, to say where the next friend lands: a stop of the picture on a phone (#1557).
it('reads the base beside the arrival once, however often the ground is shaped, and still turns from a new hill', () => {
  const recipe = planetById('ice')!, settings = settingsForRecipe(recipe), seed = canonicalSeed(cleanRecipeId(recipe.id)!)
  const plain = generateTerrain(seed, settings), before = new HeightSampler(plain), parts = baseParts(before)
  const { x, z, heading } = materializationPointOf(before)
  expect(parts.length).toBeGreaterThan(20)
  const shaped = (d: number, made = plain) => {
    const stroke = { t: SCULPT.raise, x: x - Math.sin(heading) * d, z: z - Math.cos(heading) * d, r: 40, a: 60 }
    return new HeightSampler(Object.assign(generateTerrain(seed, settings, { sculpt: [stroke] }), { made }))
  }
  const far = shaped(900)
  expect(baseParts(far)).toBe(parts)
  expect(arrivalPlacesOf(far)).toEqual(arrivalPlacesOf(before))
  // A hill in front of the arrival: the answer of somebody who enters this world only now.
  const near = shaped(90), fresh = shaped(90, structuredClone(plain))
  expect(baseParts(near)).toBe(parts)
  expect(materializationPointOf(near).heading, 'turned from the hill').not.toBeCloseTo(heading, 1)
  expect(materializationPointOf(near)).toEqual(materializationPointOf(fresh))
  expect(arrivalPlacesOf(near)).toEqual(arrivalPlacesOf(fresh))
  expect(arrivalPlacesOf(before), 'and the made world keeps its own').toEqual(arrivalPlacesOf(far))
})

// A world of islands set you down behind the crest of the beach, with no water in sight whichever way you turned (#1251).
it.each([canonicalSeed('archipelago'), 7, 1009])('shows the sea to whoever lands on Tropic: seed %i', seed => {
  const data = generateTerrain(seed, settingsForRecipe(planetById('archipelago')!)), sampler = new HeightSampler(data)
  const { x, z, heading } = materializationPointOf(sampler), bend = curveParam.def.default * Math.sqrt(Math.PI) / data.size
  const floor = sampler.heightAt(x, z), carDx = -Math.sin(heading), carDz = -Math.cos(heading)
  const turns = [-15, -7.5, 0, 7.5, 15].map(turn => {
    const a = heading + turn * Math.PI / 180
    return seaFromChaseCamera((u, v) => sampler.heightAt(u, v), x, z, floor, carDx, carDz, 0, bend, false, undefined, -Math.sin(a), -Math.cos(a))?.shown ?? 0
  })
  expect(turns.reduce((sum, shown) => sum + shown, 0) / turns.length, 'degrees of sea ahead from chase camera').toBeGreaterThan(1.6)
})

/** The foot of the ramp a landing stands before, in the world, and the way there. */
function rampAhead(site: NonNullable<ReturnType<typeof generateTerrain>['spaceBases']>[number]) {
  const pad = site.featured!, c = Math.cos(site.yaw), s = Math.sin(site.yaw), dx = -Math.sin(pad.heading), dz = -Math.cos(pad.heading)
  const [foot] = groundFeatures(site.plan!).ramps
    .map(({ toe: [u, v], halfWidth, pts }) => ({ x: site.x + u * c + v * s, z: site.z - u * s + v * c, y: site.y + pts[0][1], halfWidth }))
    .map(at => ({ ...at, ahead: (at.x - pad.x) * dx + (at.z - pad.z) * dz, aside: Math.abs((at.x - pad.x) * dz - (at.z - pad.z) * dx) }))
    .filter(({ ahead, aside }) => ahead > 0 && ahead < 45 && aside < 1).sort((a, b) => a.ahead - b.ahead)
  if (!foot) throw Error('No ramp before the landing')
  return { foot, dx, dz }
}
const desert = () => settingsForRecipe(lobbyOrbitPlanets().find(r => cleanRecipeId(r.id) === 'desert')!)

// Two Deserts set you down at the foot of a sand bank ten metres high, as steep as 45 degrees, with the ramp on top (#1119).
it.each([42, 1042])('lands where a car can drive up to its ramp: Desert %i', seed => {
  const data = generateTerrain(seed, desert()), sampler = new HeightSampler(data), site = data.spaceBases![0], pad = site.featured!
  const { foot, dx, dz } = rampAhead(site)
  for (const side of [-1, 1]) for (let k = 0; k + 4 <= foot.ahead; k++) {
    const on = (d: number) => sampler.heightAt(pad.x + dx * d + dz * side, pad.z + dz * d - dx * side)
    expect(Math.abs(on(k + 4) - on(k)) / 4, `grade ${k} m from the landing`).toBeLessThan(MAX_DRIVABLE_RAMP_TAN + 0.05)
  }
})

// The level ground of a landing set lower than its ramp took the ground from under the ramp's foot (#1119). In this
// Mire it left a ledge of half a metre between the arrival and the base.
it('keeps the ground up to the foot of the ramp before a landing', () => {
  const data = generateTerrain(1, settingsForRecipe(lobbyOrbitPlanets().find(r => cleanRecipeId(r.id) === 'swamp')!))
  const sampler = new HeightSampler(data), { foot, dx, dz } = rampAhead(data.spaceBases![0])
  for (const side of [-1, 0, 1]) {
    const edge = side * foot.halfWidth
    expect(foot.y - sampler.heightAt(foot.x + edge * dz, foot.z - edge * dx), 'ledge at the foot of the ramp').toBeLessThan(0.3)
  }
})
