/**
 * Solid Mars rocks are solid where they are drawn (#830).
 *
 * Bugs caught: the box that stood around every rock, which stopped a car on thin air in 41% of
 * the approaches measured and let bumpers into the new shapes; a change to where rocks stand,
 * which would put scenery on top of a car parked in a world somebody saved; and a rock dressed for
 * the wrong ground, with sand at its foot on the ice or its foot shaded in mid air.
 */
import { createHash } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { buildWindRock } from '../../src/world/terrain/marsRockShapes'
import { marsRockGround } from '../../src/world/terrain/marsRockSurface'
import { terrainBlendWidth } from '../../src/world/terrain/material'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { visitorGround } from './visitorGround'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1)
})

describe('solid Mars rocks', () => {
  it('stop a ray exactly where they are drawn', async () => {
    applyPlanet('ares', 4)
    const sampler = new HeightSampler(await visitorGround())
    const rocks = plantMarsRocks(sampler.data, sampler).filter(r => r.solid)
    const scene = new THREE.Scene(), world = createWorld(9.81)
    const system = new MarsRocks(scene, world, sampler, new THREE.PerspectiveCamera(), true)
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    const drawn = ([0, 1] as const).map(v => ([1, 2] as const).map(f => new THREE.Mesh(buildWindRock(v, 3, f), material)))
    const caster = new THREE.Raycaster()
    // The shape each rock is drawn in, read from the drawn instances.
    const form = new Map<string, number>(), key = (x: number, z: number) => `${x.toFixed(2)},${z.toFixed(2)}`, at = new THREE.Matrix4(), spot = new THREE.Vector3()
    scene.traverse(o => {
      const bend = o instanceof THREE.InstancedMesh && o.geometry.getAttribute('marsBend')
      if (!bend) return
      const mesh = o as THREE.InstancedMesh
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, at); spot.setFromMatrixPosition(at).add(mesh.parent!.position)
        form.set(key(spot.x, spot.z), bend.getZ(i))
      }
    })
    try {
      let compared = 0
      for (const v of [0, 1] as const) for (const r of rocks.filter(k => k.variant === v).slice(0, 6)) {
        system.syncColliders(r.x, r.z)
        const collider = world.colliders.getAll().find(c => Math.hypot(c.translation().x - r.x, c.translation().z - r.z) < 1e-3)!
        expect(collider.shapeType()).toBe(RAPIER.ShapeType.TriMesh)
        const mesh = drawn[v][form.get(key(r.x, r.z))!]
        mesh.position.set(r.x, r.y, r.z); mesh.rotation.set(r.pitch, r.yaw, r.roll, 'YXZ'); mesh.scale.set(r.sx, r.sy, r.sz); mesh.updateMatrixWorld(true)
        for (let a = 0; a < 16; a++) for (const lift of [0.13, 0.41, 0.77]) {
          const from = new THREE.Vector3(r.x + Math.cos(a * 0.39 + 0.03) * 9, r.y + lift, r.z + Math.sin(a * 0.39 + 0.03) * 9)
          const dir = new THREE.Vector3(r.x - from.x, 0, r.z - from.z).normalize()
          caster.set(from, dir)
          const seen = caster.intersectObject(mesh)[0]?.distance ?? -1
          const felt = collider.castRay(new RAPIER.Ray(from, dir), 30, false)
          expect(felt).toBeCloseTo(seen, 2)
          if (seen > 0) compared++
        }
      }
      expect(compared).toBeGreaterThan(200)
    } finally {
      system.dispose(); world.free(); material.dispose(); for (const m of drawn.flat()) m.geometry.dispose()
    }
  })

  it('carry the ground they stand on', async () => {
    applyPlanet('ares', 4)
    const sampler = new HeightSampler(await visitorGround())
    const scene = new THREE.Scene(), world = createWorld(9.81)
    const system = new MarsRocks(scene, world, sampler, new THREE.PerspectiveCamera(), true)
    const at = new THREE.Matrix4(), spot = new THREE.Vector3()
    const rocks = plantMarsRocks(sampler.data, sampler)
    const groundAt = marsRockGround(sampler.data, sampler, terrainBlendWidth.value, false)
    const ice = rocks.map(r => Math.fround(groundAt(r).ice))
    const mismatches: number[] = []
    let read = 0, off = 0
    try {
      scene.traverse(o => {
        const ground = o instanceof THREE.InstancedMesh && o.geometry.getAttribute('marsGround')
        if (!ground) return
        const mesh = o as THREE.InstancedMesh, bend = mesh.geometry.getAttribute('marsBend'), block = mesh.parent!.position
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, at); spot.setFromMatrixPosition(at)
          // Round the foot, where the surface uses it.
          for (let a = 0; a < 6; a++) {
            const x = spot.x + Math.cos(a) * 1.5, z = spot.z + Math.sin(a) * 1.5
            const under = ground.getX(i) + ground.getY(i) * x + ground.getZ(i) * z + bend.getX(i) * (x * x - z * z) + bend.getY(i) * 2 * x * z
            if (Math.abs(under - sampler.heightAt(x + block.x, z + block.z)) > 0.3) off++
            read++
          }
          // Both detail levels must carry the rim's ice, including dry canyon floors.
          const x = spot.x + block.x, z = spot.z + block.z
          const index = rocks.findIndex(r => Math.abs(r.x - x) < 1e-4 && Math.abs(r.z - z) < 1e-4)
          if (ground.getW(i) !== ice[index]) mismatches.push(index)
        }
      })
      expect(read).toBeGreaterThan(600)
      // A few stand on cliff folds that no smooth ground fits.
      expect(off / read).toBeLessThan(0.03)
      expect(ice).toContain(0)
      expect(Math.max(...ice)).toBeGreaterThan(0)
      expect(mismatches).toEqual([])
    } finally {
      system.dispose(); world.free()
    }
  })

  // Saved worlds: a rock may change its shape, never where it stands, how it is turned or its size.
  // Pre-filter matches v26.12.2600 (b06ce215f) bit-for-bit; 0 of 6,136 surviving rocks moved
  // under #1325 road finalization + #1383 cave networks, and only 22 / 33 / 45 / 18 newly roaded
  // or cut-shoulder floating rocks were cleared.
  it.each([
    [1, '67d0900fee13688d', '4c9c5e64b423f3c5'],
    [4, '8560013bab848cc5', '23f141841bd42885'],
    [42, '1860c5be220f7537', '476244a9d371f975'],
    [4242, 'f21ca62575a95d3d', '8673266da6f17c0b'],
  ])('stand exactly where they stood in world %i', (seed, preHash, finalHash) => {
    applyPlanet('ares', seed)
    const data = sharedTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const rockKey = (r: ReturnType<typeof plantMarsRocks>[number]) =>
      [r.x, r.y, r.z, r.yaw, r.pitch, r.roll, r.sx, r.sy, r.sz, r.radius, r.variant, Number(r.solid)]
    const hashOf = (rocks: ReturnType<typeof plantMarsRocks>) =>
      createHash('sha256').update(new Uint8Array(new Float64Array(rocks.flatMap(rockKey)).buffer)).digest('hex').slice(0, 16)
    const pre = plantMarsRocks(data, sampler, { unfiltered: true })
    expect(hashOf(pre), `pre-filter v26.12.2600 hash on seed ${seed}`).toBe(preHash)
    const final = plantMarsRocks(data, sampler)
    const preSet = new Set(pre.map(r => rockKey(r).join(',')))
    expect(final.every(r => preSet.has(rockKey(r).join(','))), `zero moved rocks on seed ${seed}`).toBe(true)
    expect(hashOf(final), `post-filter hash on seed ${seed}`).toBe(finalHash)
  })
})
