import { beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { stepSpaceBaseVehicle } from '../../src/dev/theLab/spaceBasesSimulation'
import { harness } from '../vehicles2/harness'
import { isParallelRoom } from '../../src/net/parallel'
import { roomFromQuery } from '../../src/core/roomAddress'
import {
  SPACE_BASE_DESIGNS,
  SPACE_BASE_DESIGN_IDS,
  SPACE_BASE_VEHICLE_IDS,
  parseSpaceBasesState,
  spaceBaseSpawnPose,
  spaceBaseWorldPlaytestURL,
} from '../../src/dev/theLab/spaceBasesState'
import { spaceBaseBiome, spaceBaseSite } from '../../src/dev/theLab/spaceBasesTerrain'
import { heightfieldDesc } from '../../src/world/terrain/collider'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS } from '../../src/world/architecture/grammar'
import { featured } from '../../src/world/architecture/featuredBase'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, removeSpaceBaseCollider } from '../../src/world/architecture/meshBuilder'
import { featured } from '../../src/world/architecture/featuredBase'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf, SPAWN_CLEARANCE } from '../../src/world/terrain/spawn'

beforeAll(() => RAPIER.init())

const GROUP_BASE_GUARD = 0x0010

describe('Space Bases on and off & Solar Lab workbench (#665)', () => {
  it('builds nothing in a world with Space Bases and Arrival Court off, and both when they are on', () => {
    const recipe = PLANETS.find(p => p.id === 'alpine')!
    const offSettings = {
      ...settingsForRecipe(recipe),
      spaceBases: 0,
      arrivalCourt: 0,
    }
    const offData = generateTerrain(42, offSettings)
    expect(offData.spaceBases ?? []).toEqual([])

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new Scene()
    const sampler = new HeightSampler(offData)
    const bases = new SpaceBaseSystem(scene, world, sampler)
    try {
      expect(bases.drawCallCount()).toBe(0)
      expect(world.colliders.len()).toBe(0)
      expect(scene.getObjectByName('arrival-court')).toBeUndefined()

      // Opting back in restores both secondary stations and Arrival Court cleanly.
      const onData = generateTerrain(42, { ...offSettings, spaceBases: 1, arrivalCourt: 1 })
      expect((onData.spaceBases ?? []).length).toBeGreaterThanOrEqual(1)
      const onSampler = new HeightSampler(onData)
      const onBases = new SpaceBaseSystem(new Scene(), world, onSampler)
      try {
        expect(onBases.drawCallCount()).toBeGreaterThan(0)
        const pad = materializationPointOf(onSampler)
        const arrival = { ...pad, y: pad.y - SPAWN_CLEARANCE, yaw: pad.heading }
        const expected = [
          ...(onData.spaceBases ?? []).map(base => ({ ...base, isArrival: false })),
          { ...arrival, look: onData.settings.look, seed: onData.seed, archetype: 'geodesic-overpass' as const, plan: undefined, isArrival: true },
        ]
        const collidersAt = (x: number, y: number, z: number) => {
          const colliders: RAPIER.Collider[] = []
          world.forEachCollider(collider => {
            const pos = collider.translation()
            if (Math.hypot(pos.x - x, pos.y - y, pos.z - z) < 0.01) colliders.push(collider)
          })
          return colliders
        }
        let expectedCount = 0
        for (const base of expected) {
          const cos = Math.cos(base.yaw), sin = Math.sin(base.yaw)
          const ground = (x: number, z: number) =>
            onSampler.heightAt(base.x + x * cos + z * sin, base.z - x * sin + z * cos) - base.y
          const plan = base.isArrival ? buildArrivalCourtPlan(base.look, base.seed, ground)
            : base.plan ?? generateWorldSpaceBase(base.archetype, base.look, base.seed)
          const guards = Boolean(buildSpaceBaseGeometry(plan, 1, true, base.isArrival ? undefined : ground).collider.guards)
          const memberships = collidersAt(base.x, base.y, base.z).map(collider => collider.collisionGroups())
          const layers = [groups(GROUP_TERRAIN, GROUP_ALL)]
          if (guards) layers.push(groups(GROUP_BASE_GUARD, GROUP_ALL))
          expect(memberships.sort(), base.isArrival ? 'arrival-court' : base.archetype).toEqual(layers.sort())
          expectedCount += layers.length
        }
        expect(world.colliders.len()).toBe(expectedCount)
        const { x, y, z } = arrival
        const handlesAt = (wx: number, wz: number) => collidersAt(wx, y, wz).map(collider => collider.handle).sort()
        const handles = handlesAt(x, z)
        expect(handles).toHaveLength(2)
        for (const [wx, wz] of [[x + onData.size, z], [x, z - onData.size]]) {
          onBases.syncColliders(wx, wz)
          world.step()
          expect(handlesAt(wx, wz)).toEqual(handles)
          expect(handlesAt(x, z)).toEqual([])
          onBases.syncColliders(x, z)
          world.step()
          expect(handlesAt(x, z)).toEqual(handles)
          expect(handlesAt(wx, wz)).toEqual([])
        }
      } finally {
        onBases.dispose()
      }
      expect(world.colliders.len()).toBe(0)
    } finally {
      bases.dispose()
      world.free()
    }
  })

  it('covers every Space Base design and all 6 fleet vehicles with valid geometry, colliders, and clear apron spawn poses', () => {
    expect(SPACE_BASE_DESIGN_IDS).toContain('tropic-harbour')
  it('covers all 8 Space Base designs and all 6 fleet vehicles with valid geometry, colliders, and clear apron spawn poses', () => {
    expect(SPACE_BASE_DESIGNS).toHaveLength(9)
    // Every id the game can place, however many planets have their own design.
    const placeable = new Set<string>([...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, ...Object.values(featured), 'arrival-court'])
    expect(SPACE_BASE_DESIGNS).toHaveLength(placeable.size)
    for (const id of placeable) expect(SPACE_BASE_DESIGN_IDS).toContain(id)
    // Every design a planet can feature, and every one the random picker can draw, is in the lab.
    const designs = new Set<string>([...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, ...Object.values(featured)])
    expect(SPACE_BASE_DESIGNS).toHaveLength(designs.size)
    for (const id of designs) expect(SPACE_BASE_DESIGN_IDS).toContain(id)
    expect(SPACE_BASE_DESIGN_IDS).toContain('arrival-court')
    for (const id of BASE_ARCHETYPE_IDS) expect(SPACE_BASE_DESIGN_IDS).toContain(id)
    for (const id of DESERT_SANCTUARY_IDS) expect(SPACE_BASE_DESIGN_IDS).toContain(id)
    expect(SPACE_BASE_DESIGN_IDS).toContain('shard-crown')
    // Every archetype and every planet's featured design is offered, each once.
    const designs = new Set<string>([...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, ...Object.values(featured)])
    expect(SPACE_BASE_DESIGNS).toHaveLength(designs.size)
    for (const id of designs) expect(SPACE_BASE_DESIGN_IDS).toContain(id)
    expect([...SPACE_BASE_VEHICLE_IDS]).toEqual(['buggy', 'omega', 'cyber', 'hovercraft', 'jet', 'rey'])

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const design of SPACE_BASE_DESIGNS) {
        const plan =
          design.id === 'arrival-court'
            ? buildArrivalCourtPlan(4, 42, () => 0)
            : generateWorldSpaceBase(design.id, design.group === 'Desert Sanctuary' ? 2 : 5, 42)
        const built = buildSpaceBaseGeometry(plan, 1, true, () => 0)
        expect(built.triangleCount, design.id).toBeGreaterThan(0)
        const collider = attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 }, 0)
        expect(collider.isValid(), design.id).toBe(true)
        removeSpaceBaseCollider(world, collider)
        expect(world.colliders.len(), design.id).toBe(0)

        const spawn = spaceBaseSpawnPose(plan, design.id)
        expect(Number.isFinite(spawn.x) && Number.isFinite(spawn.z) && Number.isFinite(spawn.heading), design.id).toBe(true)
        expect(spawn.y).toBe(0)
      }
    } finally {
      world.free()
    }
  })

  it('seats every home design on real biome terrain and keeps wheels above the sea at entry', () => {
    const worlds = new Map<string, ReturnType<typeof spaceBaseBiome>>()
    const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const design of SPACE_BASE_DESIGNS) {
        let biome = worlds.get(design.defaultBiome)
        if (!biome) {
          biome = spaceBaseBiome(design.defaultBiome, 42)
          worlds.set(design.defaultBiome, biome)
        }
        const site = spaceBaseSite(biome.data, design.id, biome.sea)
        expect(site, design.id).not.toBeNull()
        if (!site) continue
        // The harbour's crescent is its whole road plan. Every other design adds an outer district.
        if (design.id !== 'tropic-harbour') {
          expect(site.plan.primitives.length, design.id).toBeGreaterThan(site.core.primitives.length)
        }
        const spawn = spaceBaseSpawnPose(site.core, design.id)
        const cos = Math.cos(site.yaw), sin = Math.sin(site.yaw)
        const x = spawn.x * cos + spawn.z * sin, z = -spawn.x * sin + spawn.z * cos
        const groundY = site.sampler.heightAt(site.x + x, site.z + z)
        const collider = physics.createCollider(heightfieldDesc(site.data, 0).setTranslation(-site.x, 0, -site.z))
        const ray = new RAPIER.Ray({ x, y: groundY + 6, z }, { x: 0, y: -1, z: 0 })
        expect(collider.castRay(ray, 12, true), design.id).toBeCloseTo(6, 3)
        expect(groundY, design.id).toBeGreaterThan(biome.sea)
        physics.removeCollider(collider, true)
      }
    } finally {
      physics.free()
    }
    // Generating all seven home biome terrains and Rapier heightfields in one test can exceed 30 s
    // during a release's full parallel suite under load; match the 60 s world-generation headroom.
  }, 60_000)

  it('draws the vehicle at its stepped physics position', () => {
    const { world, game, terrain } = harness()
    const start = new Vector3(0, 3, 0)
    const vehicle = createVehicle(game, terrain, 'buggy', start, 0, 0, false)
    try {
      for (let i = 0; i < 15; i++) stepSpaceBaseVehicle(world, vehicle)
      vehicle.update(0, 1)
      const position = vehicle.body.translation()
      expect(position.y).toBeLessThan(start.y)
      expect(vehicle.object.position.distanceTo(new Vector3(position.x, position.y, position.z))).toBeCloseTo(0, 5)
    } finally {
      vehicle.dispose()
      world.free()
    }
  })

  it('parses and sanitizes workbench query state and builds a private full-world playtest link with Space Bases opted in', () => {
    expect(parseSpaceBasesState(new URLSearchParams())).toEqual({
      archetype: 'arrival-court',
      biome: 'alpine',
      seed: 42,
      vehicle: 'buggy',
      config: 0,
      mode: 'preview',
      lod: 0,
      lighting: 'day',
    })

    const parsed = parseSpaceBasesState(new URLSearchParams(
      'archetype=celestial-onion-citadel&biome=mire&seed=123&vehicle=rey&mode=drive&lod=2&lighting=night',
    ))
    expect(parsed).toEqual({
      archetype: 'celestial-onion-citadel',
      biome: 'swamp',
      seed: 123,
      vehicle: 'rey',
      config: 0,
      mode: 'drive',
      lod: 2,
      lighting: 'night',
    })

    // The Leviathan is kept for the vehicles that offer it, and dropped for one that does not.
    expect(parseSpaceBasesState(new URLSearchParams('vehicle=omega&config=3')).config).toBe(3)
    expect(parseSpaceBasesState(new URLSearchParams('vehicle=cyber&config=3')).config).toBe(3)
    expect(parseSpaceBasesState(new URLSearchParams('vehicle=buggy&config=3')).config).toBe(0)

    expect(parseSpaceBasesState(new URLSearchParams('archetype=pavilion-hangar')).biome).toBe('ares')
    expect(parseSpaceBasesState(new URLSearchParams('archetype=pavilion-hangar&biome=volcanic')).biome).toBe('volcanic')

    const entry = new URL('https://beta.mira.cc/v/26.12.1307/assets/creation-build/lab.html?room=secret&webgl=1&gfx=3')
    const url = spaceBaseWorldPlaytestURL(parsed, entry)
    expect(url.origin).toBe('https://beta.mira.cc')
    expect(url.pathname).toBe('/')
    expect(url.searchParams.get('autoplay')).toBe('1')
    expect(url.searchParams.get('vehicle')).toBe('rey')
    expect(url.searchParams.get('v')).toBe('26.12.1307')
    expect(url.searchParams.get('webgl')).toBe('1')
    expect(url.searchParams.get('gfx')).toBe('3')
    expect(url.searchParams.get('world')).toContain('swamp.123~')
    expect(url.searchParams.get('world')).toContain('world.spaceBases=1')
    expect(url.searchParams.get('world')).toContain('world.arrivalCourt=1')
    expect(isParallelRoom(roomFromQuery(url.searchParams))).toBe(true)
  })
})
