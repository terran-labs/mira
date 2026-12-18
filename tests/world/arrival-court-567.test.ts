import { beforeAll, describe, expect, it } from 'vitest'
import { Scene } from 'three/webgpu'
import { worldArrivalCourt } from '../../shared/previewParams'
import { wrapDistance } from '../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../src/core/physics'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { ARRIVAL_COURT_RADIUS } from '../../src/world/architecture/arrivalCourt'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf, resolveMaterializationSpot, spawnPointAt } from '../../src/world/terrain/spawn'

beforeAll(() => RAPIER.init())

describe('connected arrival court', () => {
  it('defaults off in active worlds (#665), preserves the pad and secondary stations when opted in, and can rebuild off', () => {
    expect(worldArrivalCourt.def).toMatchObject({ scope: 'world', default: 0 })
    const recipe = PLANETS.find(p => p.id === 'alpine')!
    const settings = { ...settingsForRecipe(recipe), spaceBases: 1 }
    const off = generateTerrain(1042, { ...settings, arrivalCourt: 0 })
    const on = generateTerrain(1042, { ...settings, arrivalCourt: 1 })
    expect(terrainChecksum(on)).toBe(terrainChecksum(off))
    expect(on.spaceBases).toEqual(off.spaceBases)
    const sampler = new HeightSampler(on)
    expect(materializationPointOf(sampler)).toEqual(materializationPointOf(new HeightSampler(off)))

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new Scene()
    const bases = new SpaceBaseSystem(scene, world, sampler)
    try {
      const stations = on.spaceBases ?? []
      const pad = materializationPointOf(sampler)
      const arrival = scene.getObjectByName('arrival-court')!
      expect(arrival).toBeDefined()
      // Without a close camera, Hero LOD0 is deferred; LOD1 is active alongside mist and butterflies (#151).
      expect(arrival.children.filter(mesh => mesh.visible).map(mesh => mesh.name)).toEqual([
        'arrival-court-solid-lod1', 'arrival-court-glass-lod1', 'arrival-court-mist', 'arrival-court-butterflies',
      ])
      expect(arrival.children.map(mesh => mesh.name)).toEqual([
        'arrival-court-solid-lod1', 'arrival-court-glass-lod1',
        'arrival-court-solid-lod2', 'arrival-court-glass-lod2',
        'arrival-court-solid-lod3', 'arrival-court-glass-lod3',
        'arrival-court-mist', 'arrival-court-butterflies',
      ])
      // Requesting full LOD triangle counts lazily realizes Hero LOD0.
      const arrivalIdx = stations.length
      expect(bases.lodTriangleCounts(arrivalIdx)![0]).toBeGreaterThan(bases.lodTriangleCounts(arrivalIdx)![1])
      expect(arrival.children.map(mesh => mesh.name)).toContain('arrival-court-solid-lod0')
      expect(arrival.children.map(mesh => mesh.name)).toContain('arrival-court-glass-lod0')
      for (const station of stations) {
        expect(wrapDistance(pad.x, pad.z, station.x, station.z, on.size)).toBeGreaterThan(ARRIVAL_COURT_RADIUS + station.footprintRadius)
      }
      const countSurfaces = () => {
        let count = 0
        world.forEachCollider(collider => {
          if (collider.collisionGroups() === groups(GROUP_TERRAIN, GROUP_ALL)) count++
        })
        return count
      }
      expect(countSurfaces()).toBe(stations.length + 1)
      const withArrival = world.colliders.len()

      sampler.data.settings.arrivalCourt = 0
      bases.rebuild()
      expect(scene.getObjectByName('arrival-court')).toBeUndefined()
      expect(countSurfaces()).toBe(stations.length)
      // The court owns a driving surface and a separate physical guard.
      expect(world.colliders.len()).toBe(withArrival - 2)
    } finally {
      bases.dispose()
      world.free()
    }
  })

  it.each(PLANETS)('keeps 8 large vehicle arrivals and four ground exits clear on $label', recipe => {
    const data = sharedTerrain(1042, { ...settingsForRecipe(recipe), arrivalCourt: 1, spaceBases: 0 })
    const sampler = new HeightSampler(data)
    const pad = materializationPointOf(sampler)
    const cos = Math.cos(pad.heading), sin = Math.sin(pad.heading)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const bases = new SpaceBaseSystem(new Scene(), world, sampler)
    const clearance = new RAPIER.Cylinder(1.55, 3.2)
    const rotation = { x: 0, y: 0, z: 0, w: 1 }
    const checkClear = (x: number, z: number, label: string) => {
      const y = sampler.heightAt(x, z) + 1.65
      expect(Boolean(world.intersectionWithShape({ x, y, z }, rotation, clearance)), `${label}, surface ${y.toFixed(2)} m`).toBe(false)
    }
    try {
      world.step()
      const occupants: { x: number; y: number; z: number; human: boolean }[] = []
      for (let slot = 0; slot < 8; slot++) {
        const planned = spawnPointAt(sampler, slot)
        checkClear(planned.x, planned.z, `planned slot ${slot}`)
        const spot = resolveMaterializationSpot({
          pad, occupants, slot, wrapSize: data.size,
          probe: (x, z) => {
            const surfaceY = sampler.heightAt(x, z)
            return { surfaceY, baseY: surfaceY + 2 }
          },
        })!
        expect(spot, `occupied slot ${slot}`).not.toBeNull()
        checkClear(spot.x, spot.z, `occupied slot ${slot}`)
        occupants.push({ ...spot, human: true })
      }
      for (const [dx, dz] of [[0, -1], [0, 1], [1, 0], [-1, 0]]) {
        for (let distance = 10; distance <= 52; distance += 2) {
          const x = dx * distance, z = dz * distance
          checkClear(pad.x + x * cos + z * sin, pad.z - x * sin + z * cos, `exit ${dx},${dz} at ${distance} m`)
        }
      }
    } finally {
      bases.dispose()
      world.free()
    }
  })

  it('supports a vehicle from the pavilion across the lookout spur without a curb across the lane', () => {
    const recipe = PLANETS.find(p => p.id === 'alpine')!
    const sampler = new HeightSampler(sharedTerrain(1042, { ...settingsForRecipe(recipe), arrivalCourt: 1, spaceBases: 0 }))
    const pad = materializationPointOf(sampler)
    const floor = sampler.heightAt(pad.x, pad.z)
    const cos = Math.cos(pad.heading), sin = Math.sin(pad.heading)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const bases = new SpaceBaseSystem(new Scene(), world, sampler)
    const hull = new RAPIER.Cuboid(1.4, 0.85, 2.8)
    const halfYaw = (pad.heading + Math.atan2(7.8, 15.1)) / 2
    const rotation = { x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) }
    try {
      world.step()
      for (let i = -2; i <= 10; i++) {
        const localX = -36 - 7.8 * i / 8, localZ = -26.4 - 15.1 * i / 8
        const x = pad.x + localX * cos + localZ * sin
        const z = pad.z - localX * sin + localZ * cos
        const origin = { x, y: floor + 7, z }
        const ray = new RAPIER.Ray(origin, { x: 0, y: -1, z: 0 })
        const support = world.castRay(ray, 4, true)
        expect(Boolean(support), `deck support at step ${i}`).toBe(true)
        const y = origin.y - support!.timeOfImpact + 1.2
        const position = { x, y, z }
        const hit = world.intersectionWithShape(position, rotation, hull)
        const contact = hit?.contactShape(hull, position, rotation, 0)
        const detail = hit ? JSON.stringify({
          groups: hit.collisionGroups().toString(16), supportY: y - floor - 1.2,
          contact: contact && { point: contact.point1, normal: contact.normal1, distance: contact.distance },
        }) : ''
        expect(Boolean(hit), `deck clearance at step ${i} ${detail}`).toBe(false)
      }
    } finally {
      bases.dispose()
      world.free()
    }
  })
})
