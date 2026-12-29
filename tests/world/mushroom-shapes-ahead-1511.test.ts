/** The solid shapes of the giant mushrooms are made ahead of the driver, one at a time (#1511). */
import * as THREE from 'three/webgpu'
import { beforeAll, expect, it, vi } from 'vitest'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { Grottos } from '../../src/world/terrain/Grottos'
import { buildGrottoContactShape } from '../../src/world/terrain/grottoShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

vi.mock('../../src/world/terrain/grottoShapes', async original => {
  const real = await original<typeof import('../../src/world/terrain/grottoShapes')>()
  return { ...real, buildGrottoContactShape: vi.fn(real.buildGrottoContactShape) }
})

beforeAll(initPhysics)

it('has every mushroom solid before the driver is there, and never makes two shapes in one step', () => {
  applyPlanet('swamp', 562949)
  const data = sharedTerrain(562949, currentTerrainSettings()), sampler = new HeightSampler(data)
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), made = vi.mocked(buildGrottoContactShape).mock.calls
  const wrap = (v: number) => v - data.size * Math.round(v / data.size)
  const planted = () => new Grottos(new THREE.Scene(), world, sampler, new THREE.PerspectiveCamera(), () => 0, (x, z) => sampler.heightAt(x, z) < 0, true)
  type Inside = { stands: { x: number; z: number; boundRadius: number; physicsBuilt: boolean }[] }
  let grottos = planted()
  try {
    const { stands } = grottos as unknown as Inside, goal = stands[0]
    const apart = (s: { x: number; z: number }, x: number, z: number) => Math.hypot(wrap(s.x - x), wrap(s.z - z))
    // From the first place on a ring round it with no stand in reach, so that nothing is made on arrival.
    const start = [700, 600, 500, 400].flatMap(r => Array.from({ length: 36 }, (_, k) => ({ x: goal.x + r * Math.cos(k * Math.PI / 18), z: goal.z + r * Math.sin(k * Math.PI / 18) })))
      .find(p => stands.every(s => apart(s, p.x, p.z) > s.boundRadius + 165))!
    grottos.syncColliders(start.x, start.z)
    expect(made).toHaveLength(0)
    const way = apart(goal, start.x, start.z)
    let most = 0
    for (let d = 0; d <= way; d += 2) {
      const x = start.x + (goal.x - start.x) * d / way, z = start.z + (goal.z - start.z) * d / way, before = made.length
      grottos.syncColliders(wrap(x), wrap(z))
      most = Math.max(most, made.length - before)
      for (const s of stands) if (apart(s, x, z) < s.boundRadius + 50) expect(s.physicsBuilt, `${d} m on the way`).toBe(true)
    }
    expect(made.length).toBeGreaterThan(1)
    expect(most).toBe(1)

    // Somebody who stops with one shape made gets the others where they stand, still one at a time. A stand by itself:
    // others in reach on the way there have shapes in common with it.
    const from = (s: { x: number; z: number }, a: number, d: number) => ({ x: wrap(s.x + d * Math.cos(a)), z: wrap(s.z + d * Math.sin(a)) })
    const out = (p: { x: number; z: number }, but = -1) => stands.every((s, i) => i === but || apart(s, p.x, p.z) > s.boundRadius + 165)
    const lone = stands.flatMap((s, i) => Array.from({ length: 36 }, (_, k) => ({ i, far: from(s, k * Math.PI / 18, s.boundRadius + 170), stop: from(s, k * Math.PI / 18, s.boundRadius + 110) })))
      .find(p => out(p.far) && out(p.stop, p.i))
    expect(lone, 'a stand by itself').toBeDefined()
    grottos.dispose(); grottos = planted()
    const waited = (grottos as unknown as Inside).stands[lone!.i], to = (p: { x: number; z: number }) => grottos.syncColliders(p.x, p.z)
    to(lone!.far); to(lone!.stop)
    expect(waited.physicsBuilt, 'on the way').toBe(false)
    for (let i = 0, before = made.length; i < 900 && !waited.physicsBuilt; i++, before = made.length) { to(lone!.stop); expect(made.length - before).toBeLessThanOrEqual(1) }
    expect(waited.physicsBuilt, 'standing there').toBe(true)

    // A jump to the edge of its reach is behind a cover, and waits for nothing.
    grottos.dispose(); grottos = planted()
    const again = (grottos as unknown as Inside).stands[0]
    grottos.syncColliders(start.x, start.z)
    grottos.syncColliders(wrap(goal.x + (start.x - goal.x) * (goal.boundRadius + 120) / way), wrap(goal.z + (start.z - goal.z) * (goal.boundRadius + 120) / way))
    expect(again.physicsBuilt).toBe(true)
  } finally { grottos.dispose(); world.free(); applyPlanet('volcanic', 1) }
})
