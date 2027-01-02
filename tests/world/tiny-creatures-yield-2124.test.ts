/**
 * Invariant tests for #2124:
 * Tiny creatures across all biomes (Fire cinder moths, Obsidian glasswings, Mire tree frogs,
 * Drylands burrowing owls / jerboas / prairie dogs / fennec foxes, Alpine chipmunks /
 * cottontails / pond turtles, Tropic white terns / frigatebirds) must NEVER bounce, push,
 * or flash a blocking Zorb shield on approaching vehicles, and tiny flyers/critters must
 * smoothly evade out of the vehicle's velocity corridor while large fauna stay shielded.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { faunaRange, faunaShield } from '../../shared/faunaParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { Arrival } from '../../src/world/creatures/arrival'
import { DRYLANDS_CAST } from '../../src/world/creatures/drylandFauna'
import { MIRE_CAST } from '../../src/world/creatures/mireFauna'
import { atBank } from '../../src/world/creatures/obsidianFauna/fireBirds'
import { sampleBirds } from '../../src/world/creatures/obsidianFauna/birdEncounter'
import { planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import { createTinyEvadeState, glasswingCorridorAvoid, stepTinyFlyerEvade, stepTinyGroundEvade } from '../../src/world/creatures/tinyYield'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import { VOLCANIC_CAST } from '../../src/world/creatures/volcanicFauna'
import { createAlpineFauna, type WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { setVehicleDeflector, setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE, worldSeaKind } from '../../src/world/terrain/settings'
import { tropicFloraAt } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { sharedTerrain } from './sharedTerrain'

const savedParams = [qualityProfile, qualityLevel, worldSeaKind, faunaRange, faunaShield]
  .map(p => [p.def.id, p.value] as const)

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
  setVehicleDeflector(() => false)
  for (const [id, value] of savedParams) params.set(id, value)
})

function hasVisibleShield(scene: THREE.Scene): boolean {
  let found = false
  scene.traverse(obj => {
    if (obj.name === 'creature-zorb-shield' && obj.visible) found = true
  })
  return found
}

describe('tinyYield evasion primitives (#2124)', () => {
  it('lifts and darts tiny flyers out of an approaching velocity corridor across the wrap seam, then settles back', () => {
    const state = createTinyEvadeState(0)
    const wrapSize = 2048
    // Creature sits near -1022 while vehicle approaches from +1020 across the wrap seam.
    const car: WorldPerson = { id: 1, x: 1020, y: 1.0, z: 0, vx: 12, vy: 0, vz: 0, radius: 1.8 }

    // Frozen dt = 0 holds state unchanged.
    stepTinyFlyerEvade(state, -1022, 1.8, 0, [car], 0, wrapSize)
    expect(state.ox).toBe(0)
    expect(state.oy).toBe(0)
    expect(state.oz).toBe(0)

    for (let i = 0; i < 30; i++) {
      stepTinyFlyerEvade(state, -1022, 1.8, 0, [car], 1 / 60, wrapSize)
    }
    expect(Number.isFinite(state.ox + state.oy + state.oz + state.flare)).toBe(true)
    expect(state.oy).toBeGreaterThan(1.5)
    expect(Math.hypot(state.ox, state.oz)).toBeGreaterThan(1.5)
    expect(state.flare).toBeGreaterThan(0.5)

    // Non-finite vehicle input never poisons the state.
    stepTinyFlyerEvade(state, -1022, 1.8, 0, [{ id: 2, x: NaN, y: Infinity, z: 0, vx: NaN, vz: 0 }], 1 / 60, wrapSize)
    expect(Number.isFinite(state.ox + state.oy + state.oz + state.flare)).toBe(true)

    // Once the vehicle has passed, the flyer settles back smoothly to rest.
    for (let i = 0; i < 360; i++) {
      stepTinyFlyerEvade(state, -1022, 1.8, 0, [], 1 / 60, wrapSize)
    }
    expect(Math.hypot(state.ox, state.oy, state.oz)).toBeLessThan(0.05)
    expect(state.flare).toBeLessThan(0.05)
  })

  it('darts tiny ground critters laterally and ducks burrow critters cleanly', () => {
    const darter = createTinyEvadeState(1)
    const ducker = createTinyEvadeState(2)
    const car: WorldPerson = { id: 3, x: -5, y: 0.8, z: 0, vx: 10, vy: 0, vz: 0, radius: 1.6 }
    for (let i = 0; i < 30; i++) {
      stepTinyGroundEvade(darter, 0, 0.2, 0, [car], 1 / 60, 0, 'dart')
      stepTinyGroundEvade(ducker, 0, 0.2, 0, [car], 1 / 60, 0, 'duck')
    }
    expect(Math.hypot(darter.ox, darter.oz)).toBeGreaterThan(1.2)
    expect(darter.oy).toBe(0)
    expect(ducker.oy).toBeLessThan(-0.15)
    expect(Math.hypot(ducker.ox, ducker.oz)).toBe(0)
  })

  it('computes stateless glasswing corridor avoidance only for moving vehicles', () => {
    const out = { dx: 0, dz: 0, lift: 0, flare: 0 }
    glasswingCorridorAvoid(0, 0, 0, 2048, [{ id: 1, x: -4, y: 0.8, z: 0, vx: 0.5, vz: 0, radius: 1.8 }], 0, out)
    expect(out.flare).toBe(0)
    expect(out.dx).toBe(0)
    expect(out.dz).toBe(0)

    glasswingCorridorAvoid(0, 0, 0, 2048, [{ id: 1, x: -6, y: 0.8, z: 0, vx: 12, vz: 0, radius: 1.8 }], 0, out)
    expect(out.flare).toBeGreaterThan(0.5)
    expect(out.lift).toBeGreaterThan(3.0)
    expect(Math.hypot(out.dx, out.dz)).toBeGreaterThan(1.5)
  })
})

describe('Fire / Volcanic cinder moths yield while Basalt tortoises keep shields (#2124)', () => {
  it('imparts zero bounce from Cinder moths, actively lifts/scatters them, and keeps Basalt tortoises shielded', () => {
    params.set(faunaRange.def.id, 1)
    params.set(faunaShield.def.id, 1)
    const recipe = PLANETS.find(p => p.id === 'volcanic')!
    const data = sharedTerrain(373048, settingsForRecipe(recipe))
    const sampler = new HeightSampler(data)
    const liquidHeightAt = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, 0)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let now = 1_800_000_000
    setDayClock(() => now)
    const game = { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game

    // Run a reference handle with zero vehicles to compare moth lift/evasion cleanly.
    const baseline = drain(VOLCANIC_CAST.create({ data, sampler, liquidHeightAt, game: { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game }))
    const handle = drain(VOLCANIC_CAST.create({ data, sampler, liquidHeightAt, game }))

    let bounces = 0
    setVehicleDeflector(() => { bounces++; return true })

    try {
      // Find a timestamp where at least one moth is flying well clear of all three tortoises (> 5 m away)
      // so driving straight through the moth cannot accidentally clip a tortoise's shield.
      let testNow = 1_800_000_000
      let targetFamily = 0
      let targetMoth = 0
      let foundClear = false
      for (let step = 0; step < 60 && !foundClear; step++) {
        testNow = 1_800_000_000 + step * 1800
        now = testNow
        setWorldVehicles(() => [])
        baseline.update(1 + step * 0.1)
        const frames = baseline.frames!
        for (let f = 0; f < frames.length && !foundClear; f++) {
          for (let m = 0; m < frames[f].moths.length && !foundClear; m++) {
            const moth = frames[f].moths[m]
            const farFromTortoises = frames.every(t =>
              Math.hypot(t.body.x - moth.x, t.body.z - moth.z) > 4.5,
            )
            if (farFromTortoises) {
              targetFamily = f
              targetMoth = m
              foundClear = true
            }
          }
        }
      }
      expect(foundClear, 'should find a night/plume moment where a moth flies clear of tortoises').toBe(true)

      now = testNow
      setWorldVehicles(() => [])
      const mothStart = baseline.frames![targetFamily].moths[targetMoth]
      camera.position.set(mothStart.x + 4, mothStart.y + 1, mothStart.z + 4)
      handle.update(10)
      baseline.update(10)

      // Drive an Omega-sized vehicle straight through the cinder moth's exact airspace.
      let sim = 10
      for (let i = 0; i < 30; i++) {
        sim += 1 / 60
        now += 1 / 60
        setWorldVehicles(() => [])
        baseline.update(sim)
        const refMoth = baseline.frames![targetFamily].moths[targetMoth]
        setWorldVehicles(() => [{
          id: 11, x: refMoth.x - 1.2, y: refMoth.y - 0.3, z: refMoth.z,
          vx: 12, vy: 0, vz: 0, radius: 1.8,
        }])
        handle.update(sim)
      }

      const evadingMoth = handle.frames![targetFamily].moths[targetMoth]
      const baseMoth = baseline.frames![targetFamily].moths[targetMoth]
      expect(bounces).toBe(0)
      expect(hasVisibleShield(scene)).toBe(false)
      expect(Number.isFinite(evadingMoth.x + evadingMoth.y + evadingMoth.z)).toBe(true)
      expect(evadingMoth.y - baseMoth.y).toBeGreaterThan(1.0)
      expect(Math.hypot(evadingMoth.x - baseMoth.x, evadingMoth.z - baseMoth.z)).toBeGreaterThan(1.0)
      expect(evadingMoth.wings.spread).toBeGreaterThan(0.5)

      // Now drive straight into Basalt tortoise 0: large fauna MUST still bounce and flash its Zorb shield.
      const tortoise = handle.frames![0].body
      camera.position.set(tortoise.x + 4, tortoise.y + 2, tortoise.z + 4)
      setWorldVehicles(() => [{
        id: 12, x: tortoise.x + 1.5, y: tortoise.y + 0.5, z: tortoise.z,
        vx: -12, vy: 0, vz: 0, radius: 1.5,
      }])
      sim += 0.05
      now += 0.05
      handle.update(sim)
      expect(bounces).toBeGreaterThanOrEqual(1)
      expect(hasVisibleShield(scene)).toBe(true)
    } finally {
      handle.dispose()
      baseline.dispose()
    }
  })
})

describe('Fire / Obsidian glasswings yield and actively evade without bouncing (#2124)', () => {
  it('never bounces vehicles from perched or flying Glasswings and lifts/darts them out of approaching corridors', () => {
    const bank = { x: 0, z: 0, hx: 1, hz: 0, phase: 0, warmth: 1, shore: 12 }
    const land = (x: number, z: number) => 0.02 * x + 0.01 * z
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let warm: { precompileMeshes(): Iterable<THREE.Mesh> } | undefined
    const game = {
      scene, camera, isPaused: false, worldInView: true, isApplyingQuality: false,
      quality: { isUltraCapturing: false, preparePostChange(_label: string, fn: () => void) { fn() } },
      add(c: { precompileMeshes(): Iterable<THREE.Mesh> }) { warm = c },
      remove() {},
    }
    const ctx = { game, sampler: { heightAt: land }, liquidHeightAt: () => -10, data: { seed: 982014, size: 2048 } } as unknown as WorldFaunaContext
    const family = atBank(ctx, bank)
    family.skins.bodies.now()
    const pane = [...warm!.precompileMeshes()].find(m => m instanceof THREE.SkinnedMesh && !Array.isArray(m.material) && m.material.transparent)!
    Reflect.apply(pane.onAfterRender, pane, [])
    camera.position.set(0, 2, 16)

    let bounces = 0
    setVehicleDeflector(() => { bounces++; return true })

    try {
      const pack = planEmberlings(bank, 982014)
      // At t = 22 the glasswings are perched on their roosts (!airborne).
      sampleBirds(bank, pack, 2048, 22, land, family.frames)
      const perch = { x: family.frames.wings[0].x, y: family.frames.wings[0].y, z: family.frames.wings[0].z }
      expect(family.frames.wings[0].airborne).toBe(false)

      // Ram straight into the perched glasswing at 12 m/s: ZERO bounce and ZERO Zorb shield flash.
      const ramCar: WorldPerson = { id: 21, x: perch.x - 0.1, y: perch.y, z: perch.z, vx: 12, vy: 0, vz: 0, radius: 1.8 }
      family.skins.draw(22, 0.02, 22, [ramCar])
      expect(bounces).toBe(0)
      expect(hasVisibleShield(scene)).toBe(false)

      // With active evasion through sampleBirds, the glasswing proactively lifts upward and darts laterally.
      const approaching: WorldPerson = { id: 21, x: perch.x - 5.5, y: perch.y, z: perch.z, vx: 12, vy: 0, vz: 0, radius: 1.8 }
      for (let i = 1; i <= 30; i++) {
        sampleBirds(bank, pack, 2048, 22 + i / 60, land, family.frames, undefined, undefined, [approaching], undefined, 1 / 60)
      }
      const evaded = family.frames.wings[0]
      expect(Number.isFinite(evaded.x + evaded.y + evaded.z)).toBe(true)
      expect(evaded.airborne).toBe(true)
      expect(evaded.y - perch.y).toBeGreaterThan(2.0)
      expect(Math.hypot(evaded.x - perch.x, evaded.z - perch.z)).toBeGreaterThan(1.2)
    } finally {
      family.dispose()
    }
  })
})

describe('Mire tree frogs yield without bouncing while Capybaras stay shielded (#2124)', () => {
  it('imparts zero vehicle bounce from Mire tree frogs and keeps Capybaras shielded', () => {
    params.set(worldSeaKind.def.id, 1)
    params.set(faunaRange.def.id, 1)
    params.set(faunaShield.def.id, 1)
    const mire = PLANETS.find(p => p.id === 'swamp')!
    const sampler = new HeightSampler(sharedTerrain(373048, settingsForRecipe(mire)))
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let now = 1_800_000_000
    setDayClock(() => now)
    const game = { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game
    const family = drain(MIRE_CAST.create({ sampler, data: sampler.data, game, liquidHeightAt: () => 0 }))

    let bounces = 0
    setVehicleDeflector(() => { bounces++; return true })

    try {
      const large = family.roots.slice(0, 5)
      const frogs = family.roots.filter(r => r.name.startsWith('Tree frog'))
      expect(frogs.length).toBeGreaterThan(0)
      // Pick the frog furthest from capybaras and herons so the vehicle only contacts the frog.
      const frog = frogs.reduce((best, f) => {
        const minD = (r: THREE.Object3D) => Math.min(...large.map(l => l.position.distanceTo(r.position)))
        return minD(f) > minD(best) ? f : best
      })
      camera.position.set(frog.position.x + 2, frog.position.y + 1, frog.position.z + 2)
      family.update(1)

      setWorldVehicles(() => [{
        id: 31, x: frog.position.x + 0.4, y: frog.position.y, z: frog.position.z,
        vx: -12, vy: 0, vz: 0, radius: 1.0,
      }])
      now += 0.05
      family.update(1.05)
      expect(bounces).toBe(0)
      expect(hasVisibleShield(scene)).toBe(false)

      // Capybara (large Mire fauna) still deflects a fast incoming vehicle.
      const capybara = family.roots.find(r => r.name === 'Capybara')!
      camera.position.set(capybara.position.x + 3, capybara.position.y + 1, capybara.position.z + 3)
      setWorldVehicles(() => [{
        id: 32, x: capybara.position.x + 1.0, y: capybara.position.y + 0.3, z: capybara.position.z,
        vx: -12, vy: 0, vz: 0, radius: 1.5,
      }])
      now += 0.05
      family.update(1.1)
      expect(bounces).toBeGreaterThanOrEqual(1)
      expect(hasVisibleShield(scene)).toBe(true)
    } finally {
      family.dispose()
    }
  })
})

describe('Drylands tiny creatures yield and evade without bouncing (#2124)', () => {
  it.each(['desert', 'badlands'] as const)('imparts zero bounce and actively evades for all tiny Drylands species on %s', biome => {
    params.set(faunaRange.def.id, 1)
    params.set(faunaShield.def.id, 1)
    const recipe = PLANETS.find(r => r.id === biome)!
    const data = sharedTerrain(373048, settingsForRecipe(recipe))
    const sampler = new HeightSampler(data)
    let now = 1_800_000_000
    setDayClock(() => now)

    const make = () => {
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      const game = { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game
      const handle = drain(DRYLANDS_CAST.create({ data, sampler, arrival: new Arrival(data, sampler), game, liquidHeightAt: () => 0 }))
      return { scene, camera, handle }
    }
    const base = make(), live = make()
    let bounces = 0
    setVehicleDeflector(() => { bounces++; return true })

    try {
      const site = live.handle.site!
      expect(site).toBeDefined()
      live.camera.position.set(site.x + 3, site.floor + 2, site.z + 3)
      base.camera.position.copy(live.camera.position)
      live.handle.update(1)
      base.handle.update(1)

      let sim = 1
      for (const animal of live.handle.animals) {
        const ref = base.handle.animals.find(a => a.role === animal.role)!
        for (let i = 0; i < 30; i++) {
          sim += 1 / 60
          now += 1 / 60
          setWorldVehicles(() => [])
          base.handle.update(sim)
          setWorldVehicles(() => [{
            id: 41, x: ref.root.position.x - 1.2, y: ref.root.position.y + 0.3, z: ref.root.position.z,
            vx: 12, vy: 0, vz: 0, radius: 1.6,
          }])
          live.handle.update(sim)
        }
        expect(bounces).toBe(0)
        expect(hasVisibleShield(live.scene)).toBe(false)
        const p = animal.root.position
        expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
        if (animal.role === 'owl') {
          expect(p.y - ref.root.position.y).toBeGreaterThan(1.0)
          expect(Math.hypot(p.x - ref.root.position.x, p.z - ref.root.position.z)).toBeGreaterThan(1.0)
          expect(animal.frame.look.open).toBeGreaterThan(0.5)
        } else if (animal.role === 'jerboa' || animal.role === 'fox') {
          expect(Math.hypot(p.x - ref.root.position.x, p.z - ref.root.position.z)).toBeGreaterThan(1.0)
        } else {
          expect(p.y - ref.root.position.y).toBeLessThan(-0.1)
        }
      }
    } finally {
      live.handle.dispose()
      base.handle.dispose()
    }
  })
})

describe('Alpine tiny critters yield while Mule deer stay shielded (#2124)', () => {
  it('imparts zero bounce from Chipmunk, Cottontails, and Pond turtles while Mule deer keep shields', () => {
    params.set(faunaRange.def.id, 1)
    params.set(faunaShield.def.id, 1)
    const terrain = generateTerrain(373048, {
      ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
    })
    const sampler = new HeightSampler(terrain)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let now = 1_800_000_000
    setDayClock(() => now)
    const animals = createAlpineFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
    let bounces = 0
    setVehicleDeflector(() => { bounces++; return true })

    try {
      let sim = 0
      const step = (dt = 0.05) => { sim += dt; now += dt; animals.update(sim) }
      step(0.5)

      for (const name of ['Chipmunk', 'Cottontail', 'Young cottontail', 'Painted pond turtle']) {
        const root = scene.getObjectByName(name)!
        expect(root, `${name} must exist`).toBeDefined()
        camera.position.set(root.position.x + 2, root.position.y + 1, root.position.z + 2)
        step(0.05)
        const startPos = root.position.clone()
        for (let i = 0; i < 15; i++) {
          setWorldVehicles(() => [{
            id: 51, x: startPos.x - 0.8, y: startPos.y + 0.2, z: startPos.z,
            vx: 10, vy: 0, vz: 0, radius: 1.5,
          }])
          step(1 / 60)
        }
        expect(bounces, `${name} must never bounce a vehicle`).toBe(0)
        expect(hasVisibleShield(scene), `${name} must not flash a vehicle shield`).toBe(false)
        expect(Number.isFinite(root.position.x + root.position.y + root.position.z)).toBe(true)
      }

      // Mule deer doe keeps her protective Zorb shield intact.
      const doe = scene.getObjectByName('Mule deer doe')!
      camera.position.set(doe.position.x + 5, doe.position.y + 2, doe.position.z + 5)
      setWorldVehicles(() => [{
        id: 52, x: doe.position.x + 1.8, y: doe.position.y + 0.7, z: doe.position.z,
        vx: -14, vy: 0, vz: 0, radius: 1.5,
      }])
      step(0.05)
      expect(bounces).toBeGreaterThanOrEqual(1)
      expect(hasVisibleShield(scene)).toBe(true)
    } finally {
      animals.dispose()
    }
  })
})

describe('Tropic tiny birds yield while Blue-footed boobies stay shielded (#2124)', () => {
  it('lifts/evades White tern with zero bounce and keeps Blue-footed booby shielded', async () => {
    params.set(faunaRange.def.id, 1)
    params.set(faunaShield.def.id, 1)
    const publicSeed = canonicalSeed('archipelago')
    applyPlanet('archipelago', publicSeed, { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(publicSeed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    tropicFloraAt(data, seaLevel())
    let now = 1_800_000_000
    setDayClock(() => now)

    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(70, 1)
    const game = { scene, camera, isPaused: false, worldInView: false }
    const birds = TROPIC_SHORE_BIRDS.create({
      data, sampler, clear: () => true,
      liquidHeightAt: (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, seaLevel()),
      game,
    } as unknown as WorldFaunaContext)
    let bounces = 0
    setVehicleDeflector(() => { bounces++; return true })

    try {
      await birds.prepare()
      game.worldInView = true
      const ternRoot = birds.roots.find(r => r.name === 'White tern')!
      const frigateRoot = birds.roots.find(r => r.name === 'Frigatebird')!
      const boobyRoot = birds.roots.find(r => r.name === 'Blue-footed booby')!
      expect(ternRoot).toBeDefined()
      expect(frigateRoot).toBeDefined()
      expect(boobyRoot).toBeDefined()

      // Position camera beside the tern and capture its resting lookout position.
      const perch = birds.plan()!.perch
      camera.position.set(perch.x + 3, perch.y + 1.5, perch.z + 3)
      birds.update(1)
      const rest = ternRoot.position.clone()

      let sim = 1
      for (let i = 0; i < 30; i++) {
        sim += 1 / 60
        now += 1 / 60
        setWorldVehicles(() => [{
          id: 61, x: rest.x - 1.2, y: rest.y + 0.3, z: rest.z,
          vx: 12, vy: 0, vz: 0, radius: 1.4,
        }])
        birds.update(sim)
      }
      expect(bounces).toBe(0)
      expect(hasVisibleShield(scene)).toBe(false)
      expect(Number.isFinite(ternRoot.position.x + ternRoot.position.y + ternRoot.position.z)).toBe(true)
      expect(ternRoot.position.y - rest.y).toBeGreaterThan(1.0)
      expect(Math.hypot(ternRoot.position.x - rest.x, ternRoot.position.z - rest.z)).toBeGreaterThan(1.0)

      // Airborne frigatebird also imparts zero mid-air vehicle bounce.
      const fPos = frigateRoot.position.clone()
      camera.position.set(fPos.x + 3, fPos.y + 1, fPos.z + 3)
      setWorldVehicles(() => [{
        id: 63, x: fPos.x - 0.5, y: fPos.y, z: fPos.z,
        vx: 18, vy: 0, vz: 0, radius: 1.6,
      }])
      sim += 0.05
      now += 0.05
      birds.update(sim)
      expect(bounces).toBe(0)
      expect(hasVisibleShield(scene)).toBe(false)

      // Blue-footed booby keeps its Zorb shield against a fast incoming vehicle.
      const boobySeat = birds.plan()!.pair[0]
      camera.position.set(boobySeat.x + 4, boobySeat.y + 1.5, boobySeat.z + 4)
      setWorldVehicles(() => [{
        id: 62, x: boobySeat.x + 1.2, y: boobySeat.y + 0.3, z: boobySeat.z,
        vx: -12, vy: 0, vz: 0, radius: 1.5,
      }])
      sim += 0.05
      now += 0.05
      birds.update(sim)
      expect(bounces).toBeGreaterThanOrEqual(1)
      expect(hasVisibleShield(scene)).toBe(true)
    } finally {
      birds.dispose()
    }
  })
})
