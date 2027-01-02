import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { ChaseCamera, type CameraVehicle } from '../../src/core/ChaseCamera'
import { BUGGY_EYE, BUGGY_REST, CHASE_STAND } from '../../src/core/chaseStand'
import type { Game } from '../../src/core/Game'
import { faunaRange } from '../../shared/faunaParams'
import { presetCell, qualityProfile } from '../../src/core/quality'
import { spaceBaseSolids } from '../../src/world/architecture/baseFootprint'
import { Arrival, SHORT_DRIVE, type ArrivalAsk } from '../../src/world/creatures/arrival'
import { besideResidents, createCast, type CastFamily } from '../../src/world/creatures/cast'
import { planDrylands } from '../../src/world/creatures/drylandFauna/plan'
import type { GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { ICE_FAMILY, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { planLeadCrossings } from '../../src/world/creatures/iceFauna/leadPenguins'
import { planIce } from '../../src/world/creatures/iceFauna/plan'
import { newBody, newPenguinPose, penguinAt } from '../../src/world/creatures/iceFauna/pose'
import { VOLCANIC_CAST } from '../../src/world/creatures/volcanicFauna'
import { plantsLeaveBareForTortoises } from '../../src/world/creatures/volcanicFauna/leaveBare'
import { planVolcanic } from '../../src/world/creatures/volcanicFauna/plan'
import { newFamilyPose, volcanicPose } from '../../src/world/creatures/volcanicFauna/pose'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import type { Terrain } from '../../src/world/Terrain'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { plantGround, plantGrottos } from '../../tools/lib/plantGround'
import { animalGround, firePlants } from './firePlants'
import { sharedTerrain } from './sharedTerrain'
import { tortoiseDiscs } from './tortoiseShape'

// What a player would see as a bug: nobody in sight where the world has somebody to show, an animal standing on the pad, on a
// road or right where the vehicle drives off, or two players who arrive together and meet the animals in different places.
const SEED = 373048, MOMENTS = 12
const originalProfile = qualityProfile.value, originalRange = faunaRange.value
afterEach(() => {
  params.set(qualityProfile.def.id, originalProfile)
  params.set(faunaRange.def.id, originalRange)
  setDayClock(() => Date.now() / 1000)
})

function world(id: string, seed = SEED): WorldFaunaContext {
  applyPlanet(id, seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), sea = worldLavaAltitude.value
  const home = (v: number) => wrapDelta(0, v, data.size)
  const rest = (x: number, z: number) => lavaSurfaceAt(data.lava, home(x), home(z), sea)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(80, 16 / 9), clear = animalGround(data)
  const start = new Arrival(data, sampler, clear)
  camera.position.set(start.x, sampler.heightAt(start.x, start.z) + 2, start.z)
  camera.updateMatrixWorld()
  const game = { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game
  return { data, sampler, game, clear, liquidHeightAt: rest, grove: { waterAt: rest, grottos: [] } }
}

/** The animals drawn within `reach` metres of a point. */
function near(ctx: WorldFaunaContext, x: number, z: number, reach: number): Map<string, { x: number; z: number; top: number }> {
  const found = new Map<string, { x: number; z: number; top: number }>(), at = new THREE.Vector3()
  ctx.game.scene.traverse(node => {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || !mesh.visible || mesh.name.endsWith('warm-up')) return
    let root: THREE.Object3D = mesh.skeleton.bones[0], shown = true
    while (root.parent && root.parent !== mesh.parent) root = root.parent
    for (let n: THREE.Object3D | null = root; n; n = n.parent) shown &&= n.visible
    root.getWorldPosition(at)
    if (shown && Math.hypot(wrapDelta(x, at.x, ctx.data.size), wrapDelta(z, at.z, ctx.data.size)) < reach) found.set(root.name, { x: at.x, z: at.z, top: at.y })
  })
  return found
}

// Penguins that the rule called seen stood behind a rise in the game: it had the camera 16 cm too high (25 December 2026).
it('looks from where the chase camera rests behind a parked buggy', () => {
  const camera = new THREE.PerspectiveCamera(80, 16 / 9, .1, 1000), object = new THREE.Object3D(), ridePosition = new THREE.Object3D()
  object.position.y = BUGGY_REST
  ridePosition.position.y = BUGGY_EYE
  object.add(ridePosition)
  object.updateMatrixWorld(true)
  const chase = new ChaseCamera({ camera, input: { suspended: false } } as unknown as Game, { heightAt: () => 0 } as unknown as Terrain)
  chase.setVehicle({ kind: 'buggy', object, ridePosition, body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }), translation: () => object.position } } as unknown as CameraVehicle)
  for (let i = 0; i < 120; i++) chase.update(1 / 60)
  chase.dispose()
  // This ground is flat for ever. On a planet the camera stands .05 m higher (`placeCurvedCamera`), which `Arrival` adds itself.
  expect(camera.position.y).toBeCloseTo(CHASE_STAND.up, 2)
  expect(Math.hypot(camera.position.x, camera.position.z)).toBeCloseTo(CHASE_STAND.behind, 2)
})

// The rule knows the camera's defaults behind a buggy, never a player's own: or two friends in one room would meet the animals in two places.
it.each([['volcanic', 982014, VOLCANIC_CAST], ['ice', 526290, ICE_FAMILY]] as const)('%s %i has one home for a player in a buggy and a friend in a jet who changed every camera setting', (id, seed, family) => {
  const home = (jet: boolean) => {
    const ctx = world(id, seed), { camera } = ctx.game
    if (jet) {
      Object.assign(ctx.game, { player: { kind: 'jet', camOffset: 9, object: camera } })
      camera.position.add(new THREE.Vector3(40, 30, -25))
      camera.updateMatrixWorld()
    }
    const cast = createCast(ctx, [family])!, { taken } = cast.arrival
    cast.dispose()
    return taken
  }
  const settings = params.all().filter(p => p.def.id.startsWith('camera.')), before = settings.map(p => p.value), buggy = home(false)
  try {
    for (const { def } of settings) params.set(def.id, typeof def.default === 'number' ? (def.default === def.max ? def.min : def.max) ?? def.default : !def.default)
    expect(params.get('camera.distance')?.value).not.toBe(params.get('camera.distance')?.def.default)
    expect(buggy).toBeDefined()
    expect(home(true)).toEqual(buggy)
  } finally { settings.forEach((p, i) => params.set(p.def.id, before[i])) }
}, 120_000)

// Nobody finds room ahead of these starts. In the Desert it is all sand of 28 to 67 in 100. There somebody lives a short drive away.
describe.each([['volcanic', 41], ['volcanic', 7], ['volcanic', 1009], ['desert', 90210], ['desert', 13], ['desert', 1009]] as const)('a start on %s, seed %i', (id, seed) => {
  it('has somebody living within a short drive', () => {
    const { data, sampler, clear } = world(id, seed), arrival = new Arrival(data, sampler, clear!), sea = worldLavaAltitude.value
    const homes = id === 'volcanic'
      ? planVolcanic(data, (x, z) => sampler.heightAt(x, z), sea, clear, arrival)!.groups[0].stops : [planDrylands({ data, sampler, clear, arrival }, sea)!]
    for (const home of homes) expect(Math.hypot(wrapDelta(arrival.x, home.x, data.size), wrapDelta(arrival.z, home.z, data.size))).toBeLessThanOrEqual(SHORT_DRIVE)
  }, 60_000)
})

// Seeds 2 and 3 had a trunk, a cycad and rosettes in the bank the herd walked (25 December 2026).
describe.each([2, 3, 373048])('the herd on Fire, seed %i', seed => {
  it('lives on a bank where no plant grows', () => {
    const { data, sampler, clear } = world('volcanic', seed), arrival = new Arrival(data, sampler, clear!), sea = worldLavaAltitude.value, { size } = data
    const plants = firePlants(sampler, sea)
    expect(plants.length).toBeGreaterThan(100)
    const [a, b] = planVolcanic(data, (x, z) => sampler.heightAt(x, z), sea, clear, arrival, plants)!.groups[0].stops
    for (let t = 0; t <= 1; t += .1) for (const p of plants) {
      expect(Math.hypot(wrapDelta(p.x, a.x + (b.x - a.x) * t, size), wrapDelta(p.z, a.z + (b.z - a.z) * t, size))).toBeGreaterThan(p.reach + 3.5)
    }
  }, 60_000)
})

// Nobody saw the herd from the start on 41 worlds of 41 (25 December 2026): it stood behind the vehicle or a ridge. 982014 is the public Fire.
it('Fire keeps its herd beside the vehicle in the first picture, off every plant, the lava and the way the vehicle drives off', () => {
  const shown: number[] = []
  for (const seed of [982014, 1, 2, 3, 41, 4242, 90210]) {
    const { data, sampler, clear } = world('volcanic', seed), sea = worldLavaAltitude.value, { lava, size } = data
    const land = (x: number, z: number) => sampler.heightAt(x, z)
    const plants = firePlants(sampler, sea), arrival = new Arrival(data, sampler, clear!, plants)
    const plan = planVolcanic(data, land, sea, clear, arrival, plants)!, { members, cycle } = plan.groups[0], frame = newFamilyPose()
    if (!arrival.taken || arrival.taken.away > 38) continue
    let seen = 0, moments = 0
    const last = members.map(() => [NaN, NaN])
    for (let t = 0; t < cycle; t += .5) {
      let best = 0
      for (let i = 0; i < members.length; i++) {
        volcanicPose(plan, i, t, 12, land, frame)
        const { x, z } = frame.body, { scale } = members[i].spec, where = `seed ${seed}, tortoise ${i} at ${t} s`
        for (const d of tortoiseDiscs(frame.body, scale)) {
          if (!arrival.open(d.x, d.z, d.r)) expect.fail(`${where} stands on the pad, a road, a building or the way ahead`)
          for (const p of plants) if (Math.hypot(wrapDelta(p.x, d.x, size), wrapDelta(p.z, d.z, size)) < p.reach + d.r) expect.fail(`${where} walks through a plant`)
        }
        expect(land(x, z), `${where} is in the lava`).toBeGreaterThan(lavaSurfaceAt(lava, x, z, sea))
        if (t) expect(Math.hypot(x - last[i][0], z - last[i][1]), `${where} jumped`).toBeLessThan(1)
        last[i] = [x, z]
        best = Math.max(best, arrival.points(x, z, 1.7 * scale, .6 * scale))
      }
      moments++
      if (best >= 20) seen++
    }
    expect(seen / moments, `seed ${seed}: the share of the round in which one of them is made out`).toBeGreaterThan(.6)
    shown.push(seed)
  }
  // How many other starts have one is reported, not held: tools/near-homes-report.ts.
  expect(shown).toContain(982014)
}, 120_000)

// The glass country's plants (#1093) want the same ground beside the start. 1 has no room in the first picture, so its herd lives further off.
it.each([982014, 4242, 1])('Fire %i keeps its herd in the same place when plants grow on all the ground that is not left bare for them', seed => {
  const { data, sampler, clear } = world('volcanic', seed), sea = worldLavaAltitude.value, { size } = data, plants = firePlants(sampler, sea)
  const home = (all: typeof plants) => {
    const arrival = new Arrival(data, sampler, clear!, all), plan = planVolcanic(data, (x, z) => sampler.heightAt(x, z), sea, clear, arrival, all)
    return { arrival, plan }
  }
  const { arrival, plan } = home(plants), bare = plantsLeaveBareForTortoises(data, sampler, sea, clear!, plants), more = [...plants], [a, b] = plan!.groups[0].stops
  for (const [cx, cz] of [[arrival.x, arrival.z], [(a.x + b.x) / 2, (a.z + b.z) / 2]]) for (let i = -45; i <= 45; i += 1.5) for (let j = -45; j <= 45; j += 1.5) {
    const x = cx + i, z = cz + j, reach = .9
    if (bare.every(c => Math.hypot(wrapDelta(c.x, x, size), wrapDelta(c.z, z, size)) >= c.radius + reach)) more.push({ x, z, reach, trunkRadius: 0 })
  }
  expect(more.length - plants.length, 'plants added').toBeGreaterThan(1000)
  expect(home(more).plan).toEqual(plan)
  // Low plants may fill the way to them. Where the herd is seen, there is such a way, and it starts under the camera.
  const walk = bare.filter(c => c.radius > 5), lines = bare.filter(c => c.radius <= 5), seen = Boolean(arrival.taken && arrival.taken.away <= 38)
  expect(walk.every(c => c.under === 0)).toBe(true)
  expect(lines.length > 0).toBe(seen)
  for (const c of lines) expect(Number.isFinite(c.under) && c.under >= 0, `${c.under} m`).toBe(true)
  if (seen) expect(Math.max(...lines.map(c => c.under))).toBeGreaterThan(1.5)
}, 60_000)

// The nearest file lived 380 to 1100 m from the start of the public Glacial, 526290 (25 December 2026).
it('Glacial brings its last file of penguins beside the vehicle, and moves nobody else', () => {
  const shown: number[] = []
  for (const seed of [526290, SEED, 1, 4242, 90210]) {
    applyPlanet('ice', seed)
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), keeper = new LeadKeeper(), { size } = data
    keeper.sync(data, 1, true)
    const grottos = plantGrottos(sampler, plantGround(sampler, seaLevel()).liquid)
    const leads = keeper.plan, forest = forestOccupancy(data), plants = planGlacialFlora(sampler, { grottos }).map(glacialFootprint)
    const plans = planResidents(data, sampler, 1, undefined, undefined, plants, leads), homes = [plans.yeti, ...plans.bears]
    const { clear } = besideResidents({ data, clear: (x, z, r) => !forest.overlaps(x, z, r) } as WorldFaunaContext, { plans } as GlacialResidentsHandle)
    const ice = iceWorldOf(data, sampler, seaLevel(), clear, leads), crossings = planLeadCrossings(ice, leads)
    const meet = () => { const arrival = new Arrival(data, sampler, (x, z, r) => !forest.overlaps(x, z, r), plants); return { arrival, plan: planIce(ice, crossings, arrival, plants) } }
    const before = planIce(ice, crossings), { arrival, plan } = meet()
    expect(meet().plan, 'the same for everybody').toEqual(plan)
    // Again on the same arrival, as when a lead opens.
    expect(planIce(ice, crossings, arrival, plants)).toEqual(plan)
    expect(plan.files.slice(0, -1)).toEqual(before.files.slice(0, -1))
    expect([plan.seals, plan.foxes, plan.files.length]).toEqual([before.seals, before.foxes, before.files.length])
    const file = plan.files[plan.files.length - 1]
    if (!file.near) { expect(file).toEqual(before.files[before.files.length - 1]); continue }
    shown.push(seed)
    expect(file.members).toEqual(before.files[before.files.length - 1].members)
    expect(arrival.taken!.away).toBeLessThanOrEqual(90)
    const body = newBody(), pose = newPenguinPose(), { x: mx, z: mz } = arrival.taken!, [dx, dz] = file.down
    let seen = 0, moments = 0
    const last = file.members.map(() => [NaN, NaN])
    for (let t = 0; t < file.period; t += .1) {
      let some = false
      for (let m = 0; m < file.members.length; m++) {
        penguinAt(file, m, ice, t, body, pose)
        const { x, z } = body, where = `seed ${seed}, penguin ${m} at ${t.toFixed(1)} s (${body.act})`, px = wrapDelta(mx, x, size), pz = wrapDelta(mz, z, size)
        if (Math.abs(px * dx + pz * dz) > 9.2 || Math.abs(pz * dx - px * dz) > 4.5) expect.fail(`${where} left its ground`)
        if (!arrival.open(x, z, .3)) expect.fail(`${where} stands on the pad, a road, a building or the way ahead`)
        if (leadEdgeAt(leads, x, z) < 0) expect.fail(`${where} is over open water`)
        if (!clear!(x, z, .2)) expect.fail(`${where} is in something solid or on the residents' ground`)
        for (const p of plants) if (Math.hypot(wrapDelta(p.x, x, size), wrapDelta(p.z, z, size)) < p.reach) expect.fail(`${where} is in a plant`)
        for (const home of homes) if (home && Math.hypot(wrapDelta(x, home.x, size), wrapDelta(z, home.z, size)) < home.spec.home.radius) expect.fail(`${where} is at the Yeti's or the bears'`)
        if (t && Math.hypot(x - last[m][0], z - last[m][1]) > 1) expect.fail(`${where} jumped`)
        last[m] = [x, z]
        if (!some && arrival.points(x, z, .7, .35) > 0) some = true
      }
      moments++
      if (some) seen++
    }
    expect(seen / moments, `seed ${seed}: the share of the round in which half of one of them at least is in the picture`).toBeGreaterThan(.8)
  }
  // How many other starts have one is reported, not held: tools/near-homes-report.ts.
  expect(shown).toContain(526290)
}, 240_000)

// The last Desert has room only past the first dunes, 48 m along the view.
describe.each([['desert', SEED], ['desert', 100028], ['badlands', SEED], ['swamp', SEED]] as const)('the first animal on %s, seed %i', (id, seed) => {
  it('is in sight at every moment, off the pad, the roads and the way ahead, and in one place for a desktop and a phone', () => {
    let clock = 1_800_000_000
    setDayClock(() => clock)
    params.set(qualityProfile.def.id, 1)
    const phone = createCast(world(id, seed))!, there = phone.arrival.taken
    phone.dispose()
    params.set(qualityProfile.def.id, 2)
    const ctx = world(id, seed), cast = createCast(ctx)!, { arrival } = cast
    expect(arrival.taken, 'somebody lives in the first view').toBeDefined()
    expect(there).toEqual(arrival.taken)
    const { x, z, away, dx, dz } = arrival.taken!
    expect(away).toBeGreaterThan(26)
    expect(away).toBeLessThanOrEqual(80)
    const ahead = away * (dx * arrival.hx + dz * arrival.hz), side = Math.abs(away * (dz * arrival.hx - dx * arrival.hz))
    expect(side / (ahead + 10), 'inside the picture of a phone held upright, from the chase camera').toBeLessThan(Math.tan(40 * Math.PI / 180) * 390 / 844)
    for (const base of ctx.data.spaceBases ?? []) for (const { x: bx, z: bz, r } of spaceBaseSolids(base)) for (let s = 0; s < 1; s += .02) {
      const px = arrival.x - arrival.hx * 10 * (1 - s) + away * dx * s, pz = arrival.z - arrival.hz * 10 * (1 - s) + away * dz * s
      expect(Math.hypot(wrapDelta(bx, px, ctx.data.size), wrapDelta(bz, pz, ctx.data.size)), 'nothing built in front of them').toBeGreaterThan(r)
    }
    for (let k = 0; k < MOMENTS; k++) {
      clock += 97
      for (let i = 1; i <= 2; i++) { clock += 1 / 60; cast.update(1 + k * 97 + i / 60) }
      const here = near(ctx, x, z, 20)
      let seen = 0
      for (const [name, animal] of here) {
        // Moths and birds may cross the way ahead. Nobody on foot may stand in it.
        if (animal.top < ctx.sampler.heightAt(animal.x, animal.z) + .3 && !arrival.open(animal.x, animal.z, 0)) throw Error(`${name} stands in the way at moment ${k}`)
        if (arrival.sees(animal.x, animal.z, .5)) seen++
      }
      expect(seen, `animals in sight at moment ${k}, of ${[...here.keys()].join(', ') || 'nobody'}`).toBeGreaterThan(0)
    }
    cast.dispose()
  }, 60_000)
})

// On v26.12.2504 a phone at Medium drew nobody on arrival in three of these worlds: the family stood past its draw distance (25 December 2026).
describe.each([['volcanic', 107947, /^Basalt tortoise \d$/], ['volcanic', SEED, /^Basalt tortoise \d$/], ['desert', SEED, /^(Fennec fox|Jerboa)$/],
  ['badlands', SEED, /^(Prairie dog (sentinel|west|east)|Burrowing owl)$/], ['swamp', SEED, /^Capybara( calf| with a passenger)?$/]] as const)('the family ahead on %s, seed %i, on a phone', (id, seed, kin) => {
  it('is drawn from the chase camera on arrival at every graphics level that draws animals, and not when animals are off', () => {
    params.set(qualityProfile.def.id, 1)
    const ctx = world(id, seed), cast = createCast(ctx)!, { arrival } = cast, { camera, scene } = ctx.game, { taken } = arrival
    expect(taken, 'somebody lives in the first view').toBeDefined()
    // Where the camera of a parked buggy stands.
    const x = arrival.x - CHASE_STAND.behind * arrival.hx, z = arrival.z - CHASE_STAND.behind * arrival.hz
    camera.position.set(x, ctx.sampler.heightAt(arrival.x, arrival.z) + CHASE_STAND.up, z)
    camera.updateMatrixWorld()
    const at = new THREE.Vector3(), family: THREE.Object3D[] = []
    scene.traverse(o => {
      if ((o as THREE.Mesh).isMesh || !kin.test(o.name)) return
      o.getWorldPosition(at)
      if (Math.hypot(wrapDelta(taken!.x, at.x, ctx.data.size), wrapDelta(taken!.z, at.z, ctx.data.size)) <= taken!.room + 1) family.push(o)
    })
    expect(family.length).toBeGreaterThan(0)
    let clock = 1
    for (const level of [0, 1, 2, 3, 4, 5] as const) {
      params.set(faunaRange.def.id, Number(presetCell('fauna.range', level, 'mobile') ?? faunaRange.def.default))
      cast.update(clock += 1 / 60)
      expect(family.filter(o => !o.visible).map(o => o.name), `not drawn at level ${level}`).toEqual([])
    }
    params.set(faunaRange.def.id, 0)
    cast.update(clock += 1 / 60)
    for (const o of family) expect(o.visible && o.parent!.visible, `${o.name} with animals off`).toBe(false)
    cast.dispose()
  }, 60_000)
})

describe('choosing who lives in the first view', () => {
  const ask: ArrivalAsk = { size: 2, room: 2, drawn: 100, tries: 3 }
  const family = (id: string, arrival: number | undefined, suits: boolean, asked: string[]): CastFamily => ({
    id, arrival, matches: () => true,
    create(ctx) {
      asked.push(id)
      if (arrival) ctx.arrival!.settle(id, ask, place => suits ? place : undefined)
      return { update() {}, dispose() {}, round: () => undefined }
    },
  })

  it('asks the largest animal first, passes to the next when the ground does not suit it, and gives the place once', () => {
    const asked: string[] = [], ctx = world('swamp')
    const cast = createCast(ctx, [family('birds', undefined, true, asked), family('small', .5, true, asked), family('middling', 1, true, asked), family('large', 3, false, asked)])!
    expect(asked).toEqual(['large', 'middling', 'small', 'birds'])
    expect(cast.arrival.taken?.family).toBe('middling')
    // Tools and tests read the families in the order they are listed.
    expect(cast.ids).toEqual(['birds', 'small', 'middling', 'large'])
  })

  it('leaves a start alone where no home can be seen, and the world keeps its animals', () => {
    const ctx = world('desert')
    const cast = createCast({ ...ctx, arrival: new Arrival(ctx.data, ctx.sampler, () => false) })!
    expect(cast.arrival.taken).toBeUndefined()
    expect(cast.ids).toContain('drylands-cast')
    cast.dispose()
  })
})
