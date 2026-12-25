import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { wrapDistance } from '../../shared/wrap'
import { FIXED_DT } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { lobeGrove } from '../../src/world/terrain/mireFlora/lobeGrove'
import { lobeSites } from '../../src/world/terrain/mireFlora/lobeSites'
import { rainCatcher, ripplePad } from '../../src/world/terrain/mireFlora/lobes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpringFlora } from '../../src/world/terrain/springFlora'
import { bloomSites } from '../../src/world/terrain/starBloom/StarBlooms'
import { validateShaderMesh } from '../lib/shaderScope'
import { spawn } from '../vehicles/miraScenarios'
import { sharedTerrain } from './sharedTerrain'

it('leaves existing crowns, clearings and roads free even across the world seam', () => {
  applyPlanet('swamp', 1)
  snapSeaLevel()
  const sampler = new HeightSampler(sharedTerrain(1, currentTerrainSettings()))
  const { data } = sampler, normal = new T.Vector3(), scene = new T.Scene()
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const water = () => 0
  const grottos = buildGrottoLayout(data, land, (x, z) => 1 - sampler.normalAt(x, z, normal).y,
    water, (x, z) => land(x, z) < 0, 1, 0, .5)
  const look = createTerrainMaterial(), grove = createGrove(scene, sampler, water, grottos, water, undefined, look)!
  try {
    const sites = grove.cups!.items.map(item => item.p)
    const flowers = bloomSites(sampler, water, grottos)
    const structures = structuralOccupancy(data)
    const mushrooms = grottos.reduce((n, g) => n + g.plants.length, 0)
    expect(new Set(sites.map(p => p.kind)).size).toBe(2)
    expect(sites.length).toBeLessThanOrEqual(Math.min(48, mushrooms * .8))
    expect(lobeSites(sampler, water, [], grove.sites)).toHaveLength(0)
    for (const p of sites) {
      const clear = (q: { x: number; z: number }, radius: number) =>
        wrapDistance(p.x, p.z, q.x, q.z, data.size) >= p.radius + radius
      expect(land(p.x, p.z)).toBeGreaterThan(water())
      expect(structures.overlaps(p.x, p.z, p.radius)).toBe(false)
      expect(sites.every(q => q === p || clear(q, q.radius))).toBe(true)
      expect(grove.sites.every(q => clear(q, 4.3 * q.scale))).toBe(true)
      expect(flowers.every(q => clear(q, 3 * q.scale))).toBe(true)
      expect(grottos.every(g => g.plants.every(q => clear(q, 4 * q.scale)))).toBe(true)
    }
    const warm = [...grove.precompileMeshes(new T.PerspectiveCamera())]
    const cup = warm.find(m => m.name.includes('rain cups'))
    expect(validateShaderMesh(cup!)).toEqual([])
    grove.update(.016, sites[0], -.5)
    expect(scene.children.some(o => o.visible && o.name.endsWith('lobes'))).toBe(true)
  } finally {
    grove.dispose()
    look.dispose()
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
  expect(scene.children).toHaveLength(0)
})

it('closes every opening where an arm grows out of the trunk', () => {
  for (const variant of [0, 1, 2]) for (const tier of [0, 1, 2] as const) {
    const { trunk, blade } = rainCatcher(tier, variant)
    const index = trunk.index!.array, n = trunk.attributes.position.count
    // Each directed edge needs exactly one neighbour facing the other way.
    const edges = new Set<number>()
    for (let i = 0; i < index.length; i++) {
      const a = index[i], b = index[i % 3 === 2 ? i - 2 : i + 1]
      edges.add(a * n + b)
    }
    expect(edges.size).toBe(index.length)
    expect([...edges].every(key => edges.has((key % n) * n + Math.floor(key / n)))).toBe(true)
    trunk.dispose()
    blade.dispose()
  }
})

for (const kind of ['ripple', 'catcher'] as const) {
  const pad = kind === 'ripple', grow = pad ? ripplePad : rainCatcher
  const cap = pad ? [6400, 1440, 320] : [9600, 2400, 500]
  it(kind + ' keeps every cup and its seat through both switches', () => {
    const near = grow(0)
    for (const tier of [0, 1, 2] as const) {
      const { trunk, blade, forks } = tier ? grow(tier) : near
      expect(forks).toEqual(near.forks)
      expect((trunk.index!.count + blade.index!.count * forks.length) / 3).toBeLessThanOrEqual(cap[tier])
      for (const g of [trunk, blade]) {
        for (const a of Object.values(g.attributes)) expect(a.array.every(Number.isFinite)).toBe(true)
        g.dispose()
      }
    }
  })

  it(kind + ' bends under a landing Buggy, leaves the trunk fixed and springs back', async () => {
    const { bed, b } = await spawn(Math.PI / 2, pad ? 4.8 : 14.1)
    const scene = new T.Scene(), world = bed.game.world, springs = new SpringFlora(world, 1024)
    const site = { kind, x: pad ? -2.65 : -1.95, y: 0, z: 0, scale: 1, yaw: 0, radius: pad ? 5.3 : 10 }
    const grove = lobeGrove(scene, [site], 1024, new T.MeshBasicMaterial(), springs)
    const draw = () => grove.update(site, 15, 43, 111, 21000)
    const step = () => springs.step(b.body, FIXED_DT, undefined, () => b.getWaterWheels())
    try {
      draw()
      const item = grove.items[0], base = item.tiers[0].base
      const before = new T.Matrix4(), during = new T.Matrix4(), rest = new T.Quaternion()
      base.getMatrixAt(0, before)
      // A tilted cup can look right while a wheel hangs in the air above
      // it. Check the outside edge of every blade against its live hull.
      springs.step(b.body, 0)
      const cups = item.tiers[0].cups, p = cups.geometry.getAttribute('position')
      let edge = 0
      for (let i = 1; i < p.count; i++) if (p.getZ(i) > p.getZ(edge)) edge = i
      for (let i = 0; i < cups.count; i++) {
        const matrix = new T.Matrix4()
        cups.getMatrixAt(i, matrix)
        const point = new T.Vector3().fromBufferAttribute(p, edge).applyMatrix4(matrix)
        let nearest = Infinity
        world.forEachCollider(col => {
          if (!col.parent()?.isKinematic()) return
          const hit = col.projectPoint(point, false)
          if (hit) nearest = Math.min(nearest, point.distanceTo(hit.point))
        })
        expect(nearest).toBeLessThan(.01)
      }
      let peak = 0
      bed.run(2, () => {
        step()
        draw()
        const lean = item.leaves[0].tilt.angleTo(rest)
        if (lean > peak) { peak = lean; base.getMatrixAt(0, during) }
      })
      expect(peak).toBeGreaterThan(.005)
      expect(before.equals(during)).toBe(true)
      expect(Number.isFinite(b.body.translation().y)).toBe(true)
      b.body.setTranslation({ x: 14, y: 1, z: 0 }, true)
      b.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      bed.run(4, step)
      expect(item.leaves[0].tilt.angleTo(rest)).toBeLessThan(.02)
    } finally {
      springs.dispose()
      grove.dispose()
      b.dispose()
      world.free()
    }
  })
}
