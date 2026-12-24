import { createHash } from 'node:crypto'
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyStartWorld } from '../../src/core/startWorld'
import { initPhysics, createWorld, RAPIER } from '../../src/core/physics'
import { applyPlanet, applyWorldLink, encodeWorld } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'
import { lavaSurfaceAt, RIVER_LAVA_DEPTH } from '../../src/world/terrain/lava'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { distantSpring, exposeSpringBanks } from '../../src/world/terrain/caves/springBanks'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, centreline, floorAt, isSpringOutlet, rockField, rockFieldColumn, toWorld,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { springBed, springCavePoolSurfaceAt, visitSpringBed } from '../../src/world/terrain/springCaveLayout'

// The raw Float32 ground of the same worlds on beta 3524, including the sealed edge. Betas 3527 and 3528
// moved Alpine's river banks for saved worlds by mistake (#816); the pin holds the ground players saved.
const worlds = [
  ['alpine', 894493, 'fd24bf0364905695fb775048dfeffa0305d41f539efa0d6433ae37ab41cec3e6'],
  ['ice', 1, '865678a7ffe9fcf0cc89adf5363b87c449138ab1b8162e626d5b28a8c24f8970'],
  ['archipelago', 8526, '999672d5bb07625597dcda03c0cc0141b7237a4fdf8451618fd600aa6c717337'],
] as const

const defaults = params.snapshot('world')
beforeAll(initPhysics)
afterEach(() => params.applySnapshot(defaults, 'preset'))

describe('a cave drawn as an object on the hill (#819)', () => {
  it('keeps the same rock under a parked vehicle as the camera crosses the draw distance', () => {
    applyPlanet('ice', 4, { fresh: true, nameSeed: 165886336, resetWorld: true })
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const c = data.caverns!.find(isSpringOutlet)!
    data.caverns = [c]
    const world = createWorld(9.81)
    const camera = new THREE.PerspectiveCamera()
    const mat = new THREE.MeshStandardNodeMaterial()
    const terrain = new Caverns(new THREE.Scene(), world, new HeightSampler(data), camera,
      { material: mat } as ConstructorParameters<typeof Caverns>[4],
      { material: mat } as ConstructorParameters<typeof Caverns>[5], true, false, () => mat)
    try {
      const s = c.portal + 1
      const { x, z } = toWorld(c, s, centreline(c, s), { x: 0, z: 0 })
      const halfYaw = Math.atan2(c.dirX, c.dirZ) * 0.5
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, floorAt(c, s) + 1, z)
        .lockRotations().setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) }))
      world.createCollider(RAPIER.ColliderDesc.cuboid(0.8, 0.5, 1.5).setFriction(1), body)
      for (let i = 0; i < 180; i++) world.step()
      const y = body.translation().y
      expect(y).toBeGreaterThan(floorAt(c, s))
      const ground = () => world.castRay(new RAPIER.Ray({ x, y: y + 1, z }, { x: 0, y: -1, z: 0 }),
        4, true, undefined, undefined, undefined, body)?.collider.handle
      const handle = ground()
      expect(handle).toBeDefined()
      for (const distance of [0, 400, 0, 400, 0]) {
        camera.position.set(x + distance, y + 2, z)
        terrain.syncColliders(x + distance, z, [body])
        terrain.update()
        world.step()
        expect(ground()).toBe(handle)
        expect(Math.abs(body.translation().y - y)).toBeLessThan(0.01)
      }
    } finally {
      terrain.dispose()
      mat.dispose()
      world.free()
    }
  }, 60_000)

  for (const [planet, seed, hash] of worlds) {
    it(`${planet} ${seed} keeps saved ground byte for byte and draws no roof over an old pool`, () => {
      applyPlanet(planet, seed, { fresh: true, nameSeed: 165886336, resetWorld: true })
      const fresh = encodeWorld()
      expect(fresh).not.toContain('terrain.springRevision')
      expect(applyWorldLink(fresh)?.['terrain.springRevision']).toBe(1)
      const link = fresh.replace(/[~,]v=\d+$/, '')
      expect(applyWorldLink(link)).not.toBeNull()
      expect(encodeWorld()).not.toMatch(/(?:~|,)(?:v|terrain\.springRevision)=/)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      expect(data.settings.springRevision).toBe(0)
      expect(createHash('sha256').update(new Uint8Array(data.heights.buffer)).digest('hex')).toBe(hash)
      const worldValues = params.snapshot('world')
      delete worldValues['terrain.springRevision']
      const save = JSON.stringify({
        version: 1, savedAt: Date.now(), room: 'lobby', seed, wasHost: true, world: worldValues, kind: 'buggy',
        colors: { body: '#123456', accent: '#abcdef' }, p: [10, 12, 20], q: [0, 0, 0, 1],
        v: [0, 0, 0], w: [0, 0, 0], wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
      })
      params.set('terrain.springRevision', 1, 'preset')
      expect(applyStartWorld(new URLSearchParams(), { getItem: () => save }).source).toBe('resume')
      const resumed = generateTerrain(seed, currentTerrainSettings())
      sealSeam(resumed)
      expect(createHash('sha256').update(new Uint8Array(resumed.heights.buffer)).digest('hex')).toBe(hash)
      const ground = new HeightSampler(data)
      const world = createWorld(9.81)
      const banks = new SpringCaves(new THREE.Scene(), world, ground)
      try {
        expect(banks.group.children.length).toBeGreaterThan(0)
        expect(world.colliders.len()).toBe(banks.group.children.length)
        for (const mesh of banks.group.children as THREE.Mesh[]) {
          expect(mesh.name).toBe('spring-talus')
          const p = mesh.geometry.attributes.position
          let clearance = Infinity
          for (let i = 0; i < p.count; i++) {
            const x = p.getX(i) + mesh.position.x, z = p.getZ(i) + mesh.position.z
            const wet = springCavePoolSurfaceAt(data.caves, x, z, lavaSurfaceAt(data.lava, x, z, -Infinity))
            clearance = Math.min(clearance, ground.heightAt(x, z) - wet)
          }
          expect(clearance).toBeGreaterThan(0)
        }
      } finally {
        banks.dispose()
        world.free()
      }
    }, 60_000)

    it(`${planet} ${seed} keeps the actual spring lining below the slope and the channel open`, () => {
      applyPlanet(planet, seed, { fresh: true, nameSeed: 165886336, resetWorld: true })
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      expect(data.settings.springRevision).toBe(1)
      expect(data.caves).toEqual([])
      applyRealHoleOpenings(data)
      const outlets = data.caverns?.filter(isSpringOutlet) ?? []
      expect(outlets.length).toBeGreaterThan(0)
      const sampler = new HeightSampler(data)
      const physics = createWorld(9.81)
      const banks = new SpringCaves(new THREE.Scene(), physics, sampler)
      try {
        for (const mesh of banks.group.children) expect(mesh.name).toBe('spring-talus')
      } finally {
        banks.dispose()
        physics.free()
      }
      const bed = springBed(sampler)
      const gpuBed = new Map<number, number>()
      visitSpringBed(data, (i, h) => gpuBed.set(i, h))
      for (const { source } of data.lava.rivers) {
        if (!source || !outlets.some(c => Math.hypot(source.x - c.centreX, source.z - c.centreZ) < c.clearRadius)) continue
        const ix = Math.round((source.x + data.size / 2) / data.cell)
        const iz = Math.round((source.z + data.size / 2) / data.cell)
        expect(gpuBed.get(iz * (data.resolution - 1) + ix)).toBeLessThan(source.surface)
      }
      // No two mouths in one world are siblings: each is cut in different rock, and the openings
      // that result differ by more than a player could miss (the owner, 23 December 2026).
      for (const [i, a] of outlets.entries()) for (const b of outlets.slice(i + 1)) {
        expect(Math.abs(a.springSurvey!.jointing - b.springSurvey!.jointing)).toBeGreaterThan(0.2)
        expect(Math.abs(a.tunnelHeight - b.tunnelHeight) + Math.abs(a.tunnelHalf - b.tunnelHalf)).toBeGreaterThan(2.5)
      }
      for (const c of outlets) {
        expect(c.realHole).toBe(true)
        // A lip cut with a different field from the lining leaves a daylight slit.
        // Check solid versus void across the banks, throat and crown.
        const column = new Float32Array(37)
        const sample = { value: 0, skin: 0 }
        let mismatches = 0
        for (let s = 0; s <= c.portal + 2; s += 0.75) {
          const y0 = floorAt(c, s) - 0.25
          for (let offset = -c.tunnelHalf - 4; offset <= c.tunnelHalf + 4; offset += 0.75) {
            const t = centreline(c, s) + offset
            const p = toWorld(c, s, t, { x: 0, z: 0 })
            const h = terrainSurfaceAt(data, p.x, p.z)
            rockFieldColumn(c, s, t, y0, 0.4, column.length, h, column, 0, 1)
            for (let i = 0; i < column.length; i++) {
              const value = rockField(c, s, t, y0 + i * 0.4, h, sample).value
              if ((value < 0) !== (column[i] < 0)) mismatches++
            }
          }
        }
        expect(mismatches).toBe(0)
        const volume = buildCavernVolume(data, c)
        const distant = distantSpring(volume)
        expect(distant.collider).toBe(volume.collider)
        expect(distant.rock.positions).toBe(volume.rock.positions)
        expect(distant.ground).toBe(volume.ground)
        const { rock, collider, ground } = volume
        expect(collider.vertices).toEqual(rock.positions)
        expect(collider.indices).toEqual(rock.indices)
        // Changing a bank's material must not duplicate a surface,
        // delete a triangle or change the solid beneath the vehicle.
        const drawn = exposeSpringBanks(volume, 0.14)
        expect(drawn.collider).toBe(collider)
        expect(drawn.rock.indices.subarray(0, rock.indices.length)).toEqual(collider.indices)
        expect(drawn.rock.indices.length + drawn.ground.indices.length)
          .toBe(rock.indices.length + ground.indices.length)
        let over = -Infinity
        for (const p of [rock.positions, ground.positions]) {
          for (let i = 0; i < p.length; i += 3) {
            const h = terrainSurfaceAt(data, c.centreX + p[i], c.centreZ + p[i + 2])
            over = Math.max(over, p[i + 1] - h)
          }
        }
        // World and local vertex buffers each round to Float32.
        expect(over).toBeLessThanOrEqual(0.001)
        const world = createWorld(9.81)
        try {
          world.createCollider(RAPIER.ColliderDesc.trimesh(collider.vertices, collider.indices))
          world.createCollider(RAPIER.ColliderDesc.trimesh(ground.positions, ground.indices))
          world.step()
          // Test the whole drive lane above the stream, including
          // the raised surface which supports a vehicle on ice.
          const yaw = Math.atan2(c.dirX, c.dirZ)
          const rot = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }
          const roof = RIVER_LAVA_DEPTH + CLEAR_LANE_TOP
          const lane = new RAPIER.Cuboid(CLEAR_LANE_HALF, (roof - 0.45) / 2, 0.51)
          for (let s = 0; s <= c.length; s++) {
            const centre = toWorld(c, s, centreline(c, s), { x: 0, z: 0 })
            const position = {
              x: centre.x - c.centreX, y: floorAt(c, s) + (roof + 0.45) / 2, z: centre.z - c.centreZ,
            }
            expect(world.intersectionWithShape(position, rot, lane), `obstructed exit at ${s}`).toBeNull()
            for (const offset of [-2, 0, 2]) {
              const p = toWorld(c, s, centreline(c, s) + offset, { x: 0, z: 0 })
              const y = floorAt(c, s) + 0.35
              const origin = { x: p.x - c.centreX, y, z: p.z - c.centreZ }
              const hit = world.castRay(new RAPIER.Ray(origin, { x: 0, y: 1, z: 0 }), 3.25, true)
              expect(hit, `blocked drive at ${s}, ${offset}`).toBeNull()
            }
          }
        } finally {
          world.free()
        }
        for (let s = c.portal; s <= c.length; s++) {
          const p = toWorld(c, s, centreline(c, s), { x: 0, z: 0 })
          expect(bed.heightAt(p.x, p.z)).toBeLessThan(floorAt(c, s) + 0.5)
          expect(terrainSurfaceAt(data, p.x, p.z)).toBeGreaterThan(floorAt(c, s) + 4)
        }
      }
    }, 60_000)
  }
})
