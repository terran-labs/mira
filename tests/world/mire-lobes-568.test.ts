import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { wrapDistance } from '../../shared/wrap'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { lodFadeSeconds, LodField } from '../../src/world/lod/lodTransitions'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { grow as growPlant, species } from '../../src/world/terrain/mireFlora/flora'
import { createGrove, FOOT, MIRE_LOD } from '../../src/world/terrain/mireFlora/grove'
import { lobeGrove } from '../../src/world/terrain/mireFlora/lobeGrove'
import { lobeSites } from '../../src/world/terrain/mireFlora/lobeSites'
import { rainCatcher, ripplePad } from '../../src/world/terrain/mireFlora/lobes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpringFlora } from '../../src/world/terrain/springFlora'
import { plantTimber, timberImpact } from '../../src/world/terrain/timber'
import { bloomSites } from '../../src/world/terrain/starBloom/StarBlooms'
import { validateShaderMesh } from '../lib/shaderScope'
import { spawn } from '../vehicles/miraScenarios'
import { harness } from '../vehicles2/harness'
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
  const grove = createGrove(scene, sampler, water, grottos)!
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
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
  expect(scene.children).toHaveLength(0)
})

// The bug this catches (#568): a pair of cattails came up through the Dew Catcher's flare.
it('grows nothing small out of a trunk, whether the plants or the ground cover come first', () => {
  applyPlanet('swamp', 1)
  snapSeaLevel()
  const sampler = new HeightSampler(sharedTerrain(1, currentTerrainSettings())), normal = new T.Vector3(), scene = new T.Scene()
  const land = (x: number, z: number) => sampler.heightAt(x, z), water = () => 0
  const grottos = buildGrottoLayout(sampler.data, land, (x, z) => 1 - sampler.normalAt(x, z, normal).y,
    water, (x, z) => land(x, z) < 0, 1, 0, .5)
  const grove = createGrove(scene, sampler, water, grottos)!, camera = new T.PerspectiveCamera()
  const covers = [false, true].map(first => {
    const cover = new GroundCover(new T.Scene(), sampler, camera, () => 1, null, undefined, false)
    if (first) cover.feet = () => grove.feet
    cover.setLevel(3)
    cover.sliceMs = Infinity
    return cover
  })
  const planted = (cover: GroundCover) => (cover as unknown as {
    layers: { spec: { motes?: boolean }; activeCount: number; activeSlots: Int32Array; slotOrigin: Float32Array }[]
  }).layers.filter(l => !l.spec.motes).flatMap(l => Array.from(l.activeSlots.subarray(0, l.activeCount), s => ({ x: l.slotOrigin[s * 3], z: l.slotOrigin[s * 3 + 2] })))
  try {
    const trunks = [...grove.sites, ...grove.cups!.items.map(item => item.p)].filter(p => p.kind in FOOT)
      .map(p => ({ x: p.x, z: p.z, reach: FOOT[p.kind as keyof typeof FOOT] * p.scale }))
    const inside = (cover: GroundCover) => planted(cover).filter(q => trunks.some(p => wrapDistance(p.x, p.z, q.x, q.z, sampler.data.size) < p.reach)).length
    const { x, y, z } = grove.cups!.items.find(item => item.p.kind === 'catcher')!.p
    camera.position.set(x, y + 2, z)
    const [late, ready] = covers
    for (const cover of covers) cover.update()
    const before = planted(late).length, cut = inside(late)
    expect(cut, 'there is something to clear').toBeGreaterThan(0)
    expect(inside(ready)).toBe(0)
    // The plants arrive: what stood in a trunk goes at once, and nothing else is planted again.
    late.feet = () => grove.feet
    late.sliceMs = 0
    late.update()
    expect(inside(late)).toBe(0)
    expect(planted(late).length).toBe(planted(ready).length)
    expect(planted(late).length).toBeLessThan(before)
  } finally {
    for (const cover of covers) cover.dispose()
    grove.dispose()
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
})

it('keeps the ground clear as far out as each plant\'s wood reaches', () => {
  for (const tier of [0, 1, 2] as const) {
    const wood = [
      ...species.filter(kind => kind in FOOT).map(kind => ({ kind, shape: growPlant(kind, tier, 802), bark: (t: number) => t <= -.5 })),
      { kind: 'ripple', shape: ripplePad(tier).trunk, bark: (t: number) => t < .5 },
      ...[0, 1, 2].map(variant => ({ kind: 'catcher', shape: rainCatcher(tier, variant).trunk, bark: (t: number) => t < .5 })),
    ]
    for (const { kind, shape, bark } of wood) {
      const { position, tissue } = shape.attributes, index = shape.index!.array
      let reach = 0
      // Where the wood crosses the ground: the plants stand 4 cm deep.
      for (let i = 0; i < index.length; i++) {
        const p = index[i], q = index[i % 3 === 2 ? i - 2 : i + 1], low = position.getY(p) - .04, high = position.getY(q) - .04
        if (!bark(tissue.getZ(p)) || !bark(tissue.getZ(q)) || low >= 0 || high < 0) continue
        const f = low / (low - high)
        reach = Math.max(reach, Math.hypot(T.MathUtils.lerp(position.getX(p), position.getX(q), f), T.MathUtils.lerp(position.getZ(p), position.getZ(q), f)))
      }
      expect(reach, `${kind} at level ${tier}`).toBeGreaterThan(0)
      expect(reach, `${kind} at level ${tier}`).toBeLessThanOrEqual(FOOT[kind as keyof typeof FOOT])
      shape.dispose()
    }
  }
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
        // WebGPU draws nothing at all from a ninth vertex buffer. The grove adds each instance's place, fade and vein, and
        // Cinematic and Ultra its place a frame ago, so the shape itself may have four (#1015: Tropic's trees were gone there).
        expect(new Set(Object.values(g.attributes).map(a => 'data' in a ? a.data : a)).size).toBeLessThanOrEqual(4)
        g.dispose()
      }
    }
  })

  // Each cup is two skins. A coarse far cup once let its dark underside through the bowl.
  it(kind + ' never shows the underside of a cup through its top', () => {
    const area = (a: T.Vector3, b: T.Vector3, c: T.Vector3) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)
    const height = ([a, b, c]: T.Vector3[], q: T.Vector3) => {
      const d = area(a, b, c), u = area(q, b, c) / d, v = area(a, q, c) / d, w = 1 - u - v
      return Math.min(u, v, w) < -1e-7 ? undefined : a.y * u + b.y * v + c.y * w
    }
    for (const tier of [0, 1, 2] as const) {
      const { trunk, blade } = grow(tier), index = blade.index!.array
      const point = (i: number) => new T.Vector3().fromBufferAttribute(blade.attributes.position, index[i])
      const faces = Array.from({ length: index.length / 3 }, (_, i) => [point(3 * i), point(3 * i + 1), point(3 * i + 2)])
      const tops = faces.filter(([a, b, c]) => area(a, b, c) < -1e-9), lows = faces.filter(([a, b, c]) => area(a, b, c) > 1e-9)
      expect(Math.min(tops.length, lows.length)).toBeGreaterThan(0)
      let above = 0
      // Seen from above, the height between two faces is greatest at a corner of their overlap.
      for (const top of tops) for (const low of lows) {
        const corners = [...top, ...low]
        for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) {
          const a = top[j], b = top[(j + 1) % 3], x = area(low[k], low[(k + 1) % 3], a), y = area(low[k], low[(k + 1) % 3], b)
          if (x * y <= 0 && x !== y) corners.push(a.clone().lerp(b, x / (x - y)))
        }
        for (const q of corners) {
          const high = height(top, q), under = height(low, q)
          if (high !== undefined && under !== undefined) above = Math.max(above, under - high)
        }
      }
      expect(above, `level ${tier}`).toBeLessThan(1e-5)
      trunk.dispose()
      blade.dispose()
    }
  })

  it(kind + ' bends under a landing Buggy, leaves the trunk fixed and springs back', async () => {
    const { bed, b } = await spawn(Math.PI / 2, pad ? 4.8 : 14.1)
    const scene = new T.Scene(), world = bed.game.world, springs = new SpringFlora(world, 1024)
    const site = { kind, x: pad ? -2.65 : -1.95, y: 0, z: 0, scale: 1, yaw: 0, radius: pad ? 5.3 : 10 }
    const grove = lobeGrove(scene, [site], 1024, new T.MeshBasicMaterial(), { field: new LodField(MIRE_LOD, 1), masked: false }, springs)
    const draw = () => grove.update(FIXED_DT, site, 111)
    const step = () => springs.step(b.body, FIXED_DT, undefined, () => b.getWaterWheels())
    try {
      // Whoever is given a place to start (#1065) is kept out of the low leaves, and may stand under the high cups.
      expect(springs.solidWithin(site.x, 3.5, .5), 'a cup at the height of a car, out from the trunk').toBe(pad)
      expect(springs.solidWithin(site.x, 8, .5), 'open ground').toBe(false)
      draw()
      const item = grove.items[0], base = item.base[0].mesh
      const before = new T.Matrix4(), during = new T.Matrix4(), rest = new T.Quaternion()
      base.getMatrixAt(0, before)
      // A tilted cup can look right while a wheel hangs in the air above
      // it. Check the outside edge of every blade against its live hull.
      springs.step(b.body, 0)
      const cups = item.cups[0].mesh, p = cups.geometry.getAttribute('position')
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

  // A tree so large that it never got past its near or middle shape spent the far one's savings.
  it(kind + ' shows all three shapes before the plants end', () => {
    const scene = new T.Scene(), site = { kind, x: 0, y: 0, z: 0, scale: 1.06, yaw: 0, radius: pad ? 5.3 : 10 }
    const grove = lobeGrove(scene, [site], 4096, new T.MeshBasicMaterial(), { field: new LodField(MIRE_LOD, 1), masked: true })
    // Under a small view the reaches and the end both shorten; this is the default, long one.
    const end = 210, seen = new Set<number>()
    for (let d = end * .8; d > 1; d--) {
      grove.update(lodFadeSeconds.value, { x: d, y: 0, z: 0 }, end)
      seen.add(grove.field.level[0])
    }
    expect([...seen]).toEqual([2, 1, 0])
    grove.dispose()
  })

  // The trunk and the cups are separate meshes. If they changed apart, cups would stand on a
  // trunk that is not there yet.
  it(kind + ' hands over its trunk and every cup together', () => {
    const scene = new T.Scene(), site = { kind, x: 0, y: 0, z: 0, scale: 1, yaw: 0, radius: pad ? 5.3 : 10 }
    const grove = lobeGrove(scene, [site], 4096, new T.MeshBasicMaterial(), { field: new LodField(MIRE_LOD, 1), masked: true })
    const item = grove.items[0], n = item.leaves.length, dt = lodFadeSeconds.value / 4
    grove.update(dt, { x: 1, y: 0, z: 0 }, 1e4)
    const eye = { x: MIRE_LOD.reaches()[0] * item.size * 1.3, y: 0, z: 0 }
    for (let i = 0; i < 3; i++) grove.update(dt, eye, 1e4)
    expect(item.base.map(b => b.mesh.count)).toEqual([1, 1, 0])
    expect(item.cups.map(b => b.mesh.count)).toEqual([n, n, 0])
    for (const level of [0, 1]) {
      const share = item.base[level].fade!.array[0]
      expect(level ? share > 0 && share < 1 : share < -1).toBe(true)
      expect([...item.cups[level].fade!.array.slice(0, n)]).toEqual(Array(n).fill(share))
    }
    for (let i = 0; i < 3; i++) grove.update(dt, eye, 1e4)
    expect(item.base.map(b => b.mesh.count)).toEqual([0, 1, 0])
    grove.dispose()
    expect(scene.children).toHaveLength(0)
  })
}

// The bug this catches (#568): the low leaves and the ground were a wedge. An Omega that coasted in under one was pressed
// half a metre into the ground, and no control it has could free it. A Cyber and Rey were caught too.
it.each(['omega', 'cyber', 'buggy', 'rey'] as const)('lets a %s that drove in under a Ripple Pad back out again', async name => {
  await initPhysics()
  const { game, terrain, world, step } = harness(), springs = new SpringFlora(world, 4096)
  // Eight ways round the plant: under a leaf, between two and against the trunk.
  const sites = Array.from({ length: 8 }, (_, i) => ({ kind: 'ripple' as const, x: 128 * i - 448, y: 0, z: 0, scale: 1, yaw: i * Math.PI / 4 + .2, radius: 5.3 }))
  const grove = lobeGrove(new T.Scene(), sites, 4096, new T.MeshBasicMaterial(), { field: new LodField(MIRE_LOD, sites.length), masked: false }, springs)
  for (const p of sites) plantTimber(world, { ...p, radius: .74, height: 1.6 }, p.x, 0)
  try {
    for (const [i, { x }] of sites.entries()) {
      const car = createVehicle(game, terrain, name, new T.Vector3(x + (i % 3 - 1) * 1.5, 1, 11))
      // Driven by the throttle set here, not by the harness's keyboard.
      car.isLocal = false
      const run = (seconds: number, throttle: number) => {
        car.input.y = throttle
        for (let t = 0; t < seconds; t += FIXED_DT) {
          springs.step(car.body, FIXED_DT, undefined, () => car.getWaterWheels())
          timberImpact(world, car.body, FIXED_DT, car.zorbed)
          step(car)
          low = Math.min(low, car.body.translation().y)
        }
      }
      let low = Infinity
      run(1, 0)
      const rest = car.body.translation().y
      car.body.setLinvel({ x: 0, y: 0, z: -8 }, true)
      run(1, 1)
      run(1.5, 0)
      run(5, -1)
      const at = car.body.translation()
      expect(Math.hypot(at.x - x, at.z), `pad ${i}: metres from the trunk after 5 s of reverse`).toBeGreaterThan(6.5)
      expect(rest - low, `pad ${i}: pressed into the ground`).toBeLessThan(.2)
      car.dispose()
      world.step()
    }
  } finally {
    grove.dispose()
    springs.dispose()
    world.free()
  }
})
