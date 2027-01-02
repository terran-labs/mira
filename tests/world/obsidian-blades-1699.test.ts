import { beforeAll, expect, it } from 'vitest'
import { DoubleSide, Mesh, MeshBasicMaterial, PerspectiveCamera, Raycaster, Scene, Vector3 } from 'three/webgpu'
import { GROUP_ALL, GROUP_LIQUID, GROUP_PROJECTILE, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { drain } from '../../src/core/sliced'
import { UnseenSolids } from '../../src/world/arch/unseenSolids'
import { GroundTiles } from '../../src/world/terrain/groundTiles'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { heightfieldDesc } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { shelfColliderDesc, ObsidianField, type BladeCluster, type Shelf } from '../../src/world/terrain/obsidianBlades'
import { bakeGlassSteps, glassSources } from '../../src/world/terrain/obsidianBlades/ember'
import { lavaFeeders, lavaSurfaceAt } from '../../src/world/terrain/lava'
import { fallImpacts, feederSurface, lavaFallLine } from '../../src/world/terrain/obsidianBlades/falls'
import { emberSites } from '../../src/world/terrain/LavaBankEmbers'
import { buildRiverSurface } from '../../src/world/water/surface'
import { obsidianMap } from '../../src/world/terrain/obsidianBlades/map'
import { clearOfRocks } from '../../src/world/terrain/rockClearance'

const blade: BladeCluster = {
  x: 12, z: 24, radius: 25, dirX: .48, dirZ: Math.sqrt(1 - .48 * .48), ground: 0,
  blades: [{ dx: 0, dz: 0, height: 43, width: 7, depth: 15, dirX: .48, dirZ: Math.sqrt(1 - .48 * .48), tilt: 0.24, seed: 774 }],
}
const cap: Shelf = { x: 80, z: 0, width: 30, length: 12, dirX: 0, dirZ: 1, ground: 0, rise: 8, thick: 1.4, seed: 42 }
const flat = () => 0

beforeAll(async () => { await initPhysics() })

it('meets the Rapier floor across the whole toe even when a hollow cuts through the lane', () => {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const down = (c: RAPIER.Collider, x: number, z: number) => {
    const t = c.castRay(new RAPIER.Ray({ x, y: 50, z }, { x: 0, y: -1, z: 0 }), 100, true)
    if (t < 0) throw new Error('Missing floor at the shelf entrance')
    return 50 - t
  }
  try {
    for (const cell of [2, 4]) {
      const size = 64, resolution = size / cell + 1
      const heights = new Float32Array(resolution ** 2).fill(13.37)
      heights[(heights.length - 1) / 2] = 11.29
      const data = { size, cell, resolution, heights } as TerrainData
      const ground = world.createCollider(heightfieldDesc(data))
      const sampler = new HeightSampler(data)
      for (const [dirX, dirZ] of [[1, 0], [-1, 0], [.6, .8]]) {
        const s = { ...cap, x: dirX * cap.length, z: dirZ * cap.length, dirX, dirZ, ground: 11 }
        const slab = world.createCollider(shelfColliderDesc(s, (x, z) => sampler.heightAt(x, z), cell))
        for (let j = -60; j <= 60; j++) {
          const u = j * .249
          const read = (c: RAPIER.Collider, d: number) => down(c, u * dirZ + d * dirX, -u * dirX + d * dirZ)
          const y = read(slab, .003)
          expect(Math.abs(y - read(ground, .003))).toBeLessThan(.05)
          expect(Math.abs(y - read(ground, -.003))).toBeLessThan(.1)
        }
      }
    }
  } finally {
    world.free()
  }
})

it('draws both launch levels with the living ground and leaves its material alive on disposal', () => {
  const camera = new PerspectiveCamera(68, 1, .1, 1000)
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const ground = new MeshBasicMaterial()
  let disposed = false, clipmap = true
  ground.addEventListener('dispose', () => { disposed = true })
  const field = new ObsidianField(new Scene(), world, camera, () => ({ material: ground, clipmap }))
  try {
    drain(field.rebuildSteps([], [cap], flat, 1024))
    const [blades, shadow, launches] = field.precompileMeshes()
    expect(launches.material).toBe(ground)
    const g = launches.geometry, p = g.getAttribute('position')
    expect(p).toBe(shadow.geometry.getAttribute('position'))
    expect(g.hasAttribute('normal')).toBe(false)
    const frame = g.getAttribute('insetFrame')
    const normal = new Vector3()
    for (const z of [-25, -360]) {
      camera.position.set(cap.x, 10, z)
      camera.lookAt(cap.x, 5, 0)
      camera.updateMatrixWorld()
      field.update(1)
      expect(blades.visible).toBe(false)
      expect(g.drawRange.count).toBeGreaterThan(0)
      let toes = 0, lips = 0
      for (let i = 0; i < g.drawRange.count; i++) {
        const k = g.index!.getX(i)
        if (Math.abs(p.getX(k) - cap.x) > 4) continue
        if (p.getZ(k) === -cap.length) {
          expect(frame.getW(k) % 2).toBe(1)
          toes++
        }
        if (p.getZ(k) === 0 && p.getY(k) === cap.rise && frame.getY(k) > .5) {
          expect(normal.fromBufferAttribute(frame, k).length()).toBeGreaterThan(1)
          lips++
        }
      }
      expect(toes * lips).toBeGreaterThan(0)
    }
    clipmap = false
    field.refreshGround()
    expect(g.getAttribute('normal').count).toBe(p.count)
    expect(g.getAttribute('road').getX(0)).toBeGreaterThan(100)
  } finally {
    field.dispose()
    world.free()
    expect(disposed).toBe(false)
    ground.dispose()
  }
})

it('keeps wrapped rock solid for a hook, makes room for a buried save and leaves a parked vehicle alone', () => {
  const scene = new Scene(), world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const field = new ObsidianField(scene, world, new PerspectiveCamera())
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
  world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.4, 1.8), body)
  const terrain = { heightAt: flat, rocksNear: field.rocksNear.bind(field), staticObstacles: field.obstacles.bind(field) }
  const seat = (x: number, z: number) => ({ x, y: 1, z })
  try {
    drain(field.rebuildSteps([blade], [cap], flat, 512))
    const { x, z } = blade
    const [rock] = field.rocksNear(x, z, 0)
    expect(rock.holds(x, 1, z)).toBe(true)
    const beside = clearOfRocks(body, terrain, seat(x, z), 0, seat)
    expect(beside).toBeTruthy()
    expect(rock.holds(beside!.x, 1, beside!.z)).toBe(false)
    const above = { x, z, y: rock.topAt(x, z) + 1 }
    expect(clearOfRocks(body, terrain, above, 0, seat)).toBeNull()
    field.syncColliders(x + 512, z)
    world.step()
    const hit = (u: number, v: number) => world.castRayAndGetNormal(
      new RAPIER.Ray({ x: u + 512, y: 100, z: v }, { x: 0, y: -1, z: 0 }),
      100, true, undefined, groups(GROUP_PROJECTILE, GROUP_ALL & ~GROUP_LIQUID), undefined, body)
    expect(100 - hit(x, z)!.timeOfImpact).toBeCloseTo(rock.topAt(x, z), 2)
    expect(hit(cap.x, cap.z - 1)!.timeOfImpact).toBeLessThan(100)
    expect(field.rocksNear(x, z, 0)[0].holds(x, 1, z)).toBe(true)
    // A second world can supersede the first while the cover is up.
    // Dropping it must keep the current terrain and discard its staged copy.
    const count = world.colliders.len()
    const next = field.rebuildSteps([blade], [cap], flat, 512)
    while (world.colliders.len() === count && !next.next().done) { /* step to staging */ }
    next.return()
    expect(world.colliders.len()).toBe(count)
    expect(rock.holds(x, 1, z)).toBe(true)
    drain(field.rebuildSteps([], [], flat, 512))
    expect(world.colliders.len()).toBe(1)
    expect(field.obstacles()).toHaveLength(0)
    expect(field.group.children).toHaveLength(0)
  } finally {
    field.dispose()
    world.free()
  }
})

it('keeps a staged blade clear of the driver when a crossing reveals it early', () => {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const field = new ObsidianField(new Scene(), world, new PerspectiveCamera())
  const unseen = new UnseenSolids(world)
  const car = { x: blade.x, y: 1, z: blade.z }
  try {
    const steps = field.rebuildSteps([blade], [cap], flat, 512)
    let done = false
    while (!done) {
      unseen.during(() => { done = !!steps.next().done })
      if (!done && world.colliders.len()) {
        unseen.hiding = false
        unseen.wake(car, 1, false)
      }
    }
    expect(unseen.hiding).toBe(false)
    expect(unseen.wake(car, 1)).toBe(false)
    expect(unseen.wake({ ...car, x: -100 }, 1)).toBe(true)
    world.forEachCollider(c => expect(c.isEnabled()).toBe(true))
  } finally {
    field.dispose()
    world.free()
  }
})

it('marks the two banks on the map without painting over the gap or the next world', () => {
  const opposite = { ...cap, z: 16, dirZ: -1 }
  const map = obsidianMap([blade], [cap, opposite], 256, 256)!
  const at = (x: number, z: number) => map[(128 + z) * 256 + x + 128]
  expect(at(blade.x, blade.z)).toBeTruthy()
  expect(at(cap.x, -2)).toBeTruthy()
  expect(at(cap.x, 8)).toBeFalsy()
  expect(at(cap.x, 18)).toBeTruthy()
  expect(obsidianMap([], [], 256, 256)).toBeUndefined()
})

it('lights the face toward the nearest hot bank across the seam and leaves the tip and back dark', () => {
  const pool = { x: -125, z: 0, surface: 3, radius: 2 }
  const site = { x: 123, z: 0, radius: 8, topY: 100, bottom: -2 }
  const position = new Float32Array([123, 3, 0, 123, 3, 0, 123, 100, 0])
  const normal = new Float32Array([1, 0, 0, -1, 0, 0, 1, 0, 0])
  const light = new Float32Array(3)
  const sources = glassSources({ lava: { lake: null, pools: [pool], rivers: [] }, sea: 0 })
  drain(bakeGlassSteps(sources, 256, site, 0, 3, position, normal, light))
  expect(light[0]).toBeGreaterThan(0)
  expect(light[1]).toBe(0)
  expect(light[2]).toBe(0)
})

it('carries a steep feeder over the last bed triangle without a dry break', () => {
  const points = [
    { x: 0, z: -18, y: 26 }, { x: 0, z: -5, y: 16 }, { x: 0, z: 0, y: 11 },
    { x: 0, z: 4, y: 2 }, { x: 0, z: 10, y: 2 },
  ]
  const ground = { heightAt: (_x: number, z: number) => z < 0 ? 10 - z * .85 : 1 }
  const river = { points, width: 14, glassLips: [2], drops: [],
    pool: { x: 0, z: 10, surface: 2, radius: 3 }, bounds: { minX: 0, minZ: -18, maxX: 0, maxZ: 10 } }
  const line = lavaFallLine(ground, river, points, 0)
  const feeder = feederSurface(line)!
  lavaFeeders.set(points, { ribbon: line, surface: feeder })
  const lava = { lake: null, rivers: [river], pools: [] }
  expect(feeder(0, 2)).toBe(-Infinity)
  const geometry = buildRiverSurface(ground, line, 16.5, () => 0, 2.5,
    { bankTucked: true, alongSurface: true, lavaBanks: { cell: 4 } })
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }))
  try {
    // A normalized fraction stretches the curtain over the entire hillside.
    // Each upstream row must report its surface distance back from the lip.
    const pos = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
    const blend = geometry.getAttribute('confluence')
    const lip = Array.from({ length: pos.count }, (_, i) => i).find(i => pos.getZ(i) === 0)!
    expect(blend.getY(lip)).toBe(0)
    for (let i = 0; i < lip; i++) expect(blend.getY(i)).toBeCloseTo(uv.getY(i) - uv.getY(lip), 4)
    const ray = new Raycaster(new Vector3(), new Vector3(0, -1, 0))
    for (let z = -12; z < 0; z += .25) {
      ray.ray.origin.set(0, 30, z)
      const hit = ray.intersectObject(mesh, false)[0]
      expect(hit?.point.y).toBeGreaterThan(ground.heightAt(0, z))
      const liquid = lavaSurfaceAt(lava, 0, z, 0, [points], ground.heightAt(0, z))
      expect(Math.abs(hit!.point.y - liquid)).toBeLessThan(.25)
    }
  } finally {
    geometry.dispose()
    mesh.material.dispose()
  }
})

it('splits the ribbon over the lip and buries the two banks in solid glass', () => {
  const points = [
    { x: 0, y: 11, z: -8 }, { x: 0, y: 11, z: 0 },
    { x: 0, y: 2, z: 4 }, { x: 0, y: 2, z: 12 },
  ]
  const river = { points, width: 14, glassLips: [1], drops: [],
    pool: { x: 0, z: 12, surface: 2, radius: 4 }, bounds: { minX: -10, minZ: -8, maxX: 10, maxZ: 12 } }
  const ground = { heightAt: (_x: number, z: number) => z < 0 ? 10 : 1 }
  const draped = [points[0], { x: 0, y: 6, z: 0 }, { x: 0, y: 3, z: 2 }, points[2], points[3]]
  const line = lavaFallLine(ground, river, draped, 0)
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const field = new ObsidianField(new Scene(), world, new PerspectiveCamera())
  const mesh = buildRiverSurface(ground, line, river.width + 2.5, () => 0, 2,
    { bankTucked: true, alongSurface: true, lavaBanks: { cell: 4 } })
  try {
    drain(field.rebuildSteps([], [], ground.heightAt, 256, { lava: { lake: null, pools: [], rivers: [river] }, sea: 0 }))
    const [rock] = field.rocksNear(0, 0, 0)
    expect(rock.topAt(0, -1)).toBeGreaterThan(10)
    const pos = mesh.getAttribute('position'), edge = mesh.getAttribute('edge')
    let left = 0, right = 0
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
      if (z < 0 || z > 4) continue
      expect(Math.abs(y - (11 - 9 * (z / 4) ** 2))).toBeLessThan(.1)
      if (edge.getX(i) > .001) continue
      expect(rock.holds(x, y, z)).toBe(true)
      if (x < 0) left++
      else right++
    }
    expect(left).toBeGreaterThan(2)
    expect(right).toBe(left)
    // No triangle in flight may span the exposed rock between streams.
    const uv = mesh.getAttribute('uv'), blend = mesh.getAttribute('confluence')
    const index = mesh.getIndex()!
    const sides = new Set<number>()
    for (let i = 0; i < index.count; i += 3) {
      const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
      if (!ids.every(j => blend.getX(j) < 0 && blend.getY(j) > 0 && blend.getY(j) < 1)) continue
      const side = ids.map(j => {
        const row = line.find(r => Math.abs(r.z - pos.getZ(j)) < .0001)!
        if (!('fall' in row)) throw new Error('Missing fall section')
        return Math.sign(uv.getX(j) - row.fall.split * row.fall.half)
      })
      expect(new Set(side).size).toBe(1)
      sides.add(side[0])
    }
    expect(sides).toEqual(new Set([-1, 1]))
    const impacts = fallImpacts(line)
    expect(impacts).toHaveLength(1)
    expect(impacts[0].z).toBeCloseTo(4)
    const sparks = emberSites({ strips: [{ points, impacts, half: 7 }], discs: [], worldSize: 256 }, 0, 4, 10, 32)
    expect(sparks.some(s => s.z > 4 && Math.abs(s.x) < impacts[0].half)).toBe(true)
    const buried = lavaFallLine({ heightAt: () => 15 }, river, draped, 0)
    expect(buried).toEqual(draped)
    expect(fallImpacts(buried)).toHaveLength(0)

    // On a shallow coast the seated river can reach sea level before
    // the planned toe. It must leave neither a dry gate nor a hidden hull.
    const short = [points[0], points[1], { x: 0, y: 0, z: 1 }]
    expect(lavaFallLine(ground, river, short, 0)).toEqual(short)
    drain(field.rebuildSteps([], [], ground.heightAt, 256, {
      lava: { lake: null, pools: [], rivers: [river] }, rivers: [short], sea: 0,
    }))
    expect(field.active).toBe(false)
    expect(world.colliders.len()).toBe(0)
  } finally {
    mesh.dispose()
    field.dispose()
    world.free()
  }
})

it('preserves glass buffers and unrelated hulls on a stroke, cancellation and piece undo', () => {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const field = new ObsidianField(new Scene(), world, new PerspectiveCamera())
  const size = 512, changed = new GroundTiles(size)
  const colliders = () => {
    const list: RAPIER.Collider[] = []
    world.forEachCollider(c => list.push(c))
    return list
  }
  try {
    drain(field.rebuildSteps([blade], [cap], flat, size))
    const old = colliders()
    const [colour, shadow] = field.precompileMeshes()
    const buffer = colour.geometry.getAttribute('position')
    const vertices = buffer.array.slice()
    const slab = old.find(c => c.shapeType() === RAPIER.ShapeType.TriMesh)!
    const shards = old.filter(c => c !== slab)
    expect(shards.length).toBeGreaterThan(0)
    const top = () => field.rocksNear(blade.x, blade.z, 0)[0].topAt(blade.x, blade.z)
    const height = top()
    changed.mark(-165, -170)
    drain(field.rebuildSteps([structuredClone(blade)], [{ ...cap }], () => {
      throw new Error('A distant edit sampled a glass site')
    }, size, undefined, changed))
    expect(colliders()).toEqual(old)
    expect(buffer.array).toEqual(vertices)

    changed.mark(blade.x, blade.z)
    const raised = (x: number) => x < 45 ? 3 : 0
    const edit = () => field.rebuildSteps([blade], [cap], raised, size, undefined, changed)
    const interrupted = edit()
    while (world.colliders.len() === old.length && !interrupted.next().done) { /* cancel during staging */ }
    interrupted.return()
    expect(world.colliders.len()).toBe(old.length)
    expect(top()).toBe(height)
    expect(slab.isValid()).toBe(true)
    drain(edit())
    expect(shards.every(c => !c.isValid())).toBe(true)
    expect(top()).toBeCloseTo(height + 3, 3)
    expect(buffer.array).not.toEqual(vertices)
    expect(slab.isValid()).toBe(true)

    // A filtered plan removes the whole cluster. Restoring the plan
    // fills its old ranges without disturbing the shelf.
    drain(field.rebuildSteps([], [cap], raised, size, undefined, changed))
    expect(colliders()).toEqual([slab])
    expect(field.rocksNear(blade.x, blade.z, 0)).toHaveLength(0)
    drain(edit())
    expect(top()).toBeCloseTo(height + 3, 3)
    expect(world.colliders.len()).toBe(old.length)
    expect(slab.isValid()).toBe(true)
    const [after, caster] = field.precompileMeshes()
    expect(after).toBe(colour)
    expect(caster).toBe(shadow)
    expect(after.geometry.getAttribute('position')).toBe(buffer)
    expect(caster.geometry.getAttribute('position')).toBe(buffer)
  } finally {
    field.dispose()
    world.free()
  }
})
