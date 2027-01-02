import { loadavg } from 'node:os'
import type { BotTerrain } from '../../src/bots/BotBrain'
import { SolidAvoidBuffer, solidAvoidMargin } from '../../src/bots/mind/obstacleSteer'
import { beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { wrapDelta } from '../../shared/wrap'
import { params } from '../../shared/params'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { createVehicle } from '../../src/vehicles'
import { harness } from '../vehicles2/harness'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain, SPAWN_BLEND_RADIUS } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { MARS_OUTCROP_RECIPE as mars, plantMarsButtes, refreshMarsGround } from '../../src/world/terrain/marsButtes'
import { buildMarsScreeBoulderGeometry } from '../../src/world/terrain/marsBeds'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { buildSolidObstacleGrid } from '../../src/world/terrain/solidObstacleGrid'
import { OutcropBatch } from '../../src/world/terrain/OutcropBatch'
import { rockFlatness } from '../lib/rockFlatness'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(initPhysics)

// Pick an open gap under an actual overhang in the world-space drawing.
function underLedge(mesh: THREE.Mesh, sampler: HeightSampler): [number, number, number] {
  const p = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index!.array
  const triangle = new THREE.Triangle(), mid = new THREE.Vector3()
  for (let i = 0; i < mesh.geometry.drawRange.count; i += 3) {
    triangle.setFromAttributeAndIndices(p, idx[i], idx[i + 1], idx[i + 2])
    if (triangle.getNormal(mid).y > -0.5) continue
    const { x, y, z } = triangle.getMidpoint(mid)
    if (y < sampler.heightAt(x, z) + 3) continue
    const hits = new THREE.Raycaster(new THREE.Vector3(x, y - 1, z), new THREE.Vector3(0, 1, 0)).intersectObject(mesh)
    if (hits[0]?.face && hits[0].face.normal.y < 0 && hits[0].distance > 0.95) return [x, y - 1, z]
  }
  throw new Error('Missing overhang in Ares 4')
}

it('isolates Mars buttes and yardangs strictly to Mars (zero bleed onto other biomes)', () => {
  for (const id of ['volcanic', 'desert', 'alpine', 'glacial', 'moon'] as const) {
    applyPlanet(id, 4, { nameSeed: 1, fresh: true })
    const data = sharedTerrain(4, { ...currentTerrainSettings(), marsButtes: 1 })
    expect(mars.matches(data), id).toBe(false)
    expect(plantMarsButtes(data, new HeightSampler(data)), id).toHaveLength(0)
  }
  // Explicitly check every non-Mars look index 0..8 and 10.
  applyPlanet('ares', 4, { nameSeed: 1, fresh: true })
  const base = sharedTerrain(4, { ...currentTerrainSettings(), marsButtes: 1 })
  for (const look of [0, 1, 2, 3, 4, 5, 6, 7, 8, 10]) {
    expect(mars.matches({ ...base, settings: { ...base.settings, look } }), `look ${look}`).toBe(false)
  }
})

it('sculpts fallen Mars scree boulders without flat-faceted polygonal faces', () => {
  for (const [detail, limit] of [[2, 0.03], [1, 0.05]] as const) {
    for (const seed of [4, 373048, 894493]) {
      for (let i = 0; i < 6; i++) {
        const g = buildMarsScreeBoulderGeometry(seed, i, detail)
        try {
          const flat = rockFlatness(g.getAttribute('position') as THREE.BufferAttribute, g.index!.array, [2.2, 1.3, 1.8])
          expect(flat.seen, `detail ${detail} seed ${seed} boulder ${i}`).toBeLessThanOrEqual(limit)
        } finally {
          g.dispose()
        }
      }
    }
  }
})

it.each(['buried', 'sheltered'])('handles a %s saved buggy on Ares 4 via clearOfRocks without trapping it', state => {
  applyPlanet('ares', 4, { fresh: true })
  const data = sharedTerrain(4, { ...currentTerrainSettings(), marsButtes: 1 })
  const sampler = new HeightSampler(data), h = harness(3.71, false)
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(457.662, 25, -233.391)
  camera.updateMatrixWorld()
  updateCurve(camera.position, data.size)
  const outcroppings = new TerrainOutcroppings(h.game.scene, h.world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
  const terrain = Object.assign(h.terrain, {
    data, size: data.size,
    heightAt: sampler.heightAt.bind(sampler),
    rocksNear: outcroppings.rocksNear.bind(outcroppings),
    staticObstacles: outcroppings.obstacles.bind(outcroppings),
  })
  const mesh = outcroppings.group.children[0] as OutcropBatch
  const drawing = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  const vehicle = createVehicle(h.game, terrain, 'buggy', new THREE.Vector3(0, 2, 0))
  const p: ResumeSnapshot['p'] = state === 'buried' ? [457.662, 17.638, -263.391] : underLedge(drawing, sampler)
  const [x, y, z] = p
  const saved: ResumeSnapshot = {
    version: 1, savedAt: Date.now(), room: 'lobby', seed: 4, wasHost: true, world: {}, kind: 'buggy',
    colors: { body: '#123456', accent: '#abcdef' }, p, q: [0, 0, 0, 1], v: [8, 0, 3], w: [0, 1, 0],
    wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
  }
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  const session = new ResumeSession({ game: h.game, terrain, player: vehicle, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
  try {
    expect(session.restoreOnEntry(true)).toBe(true)
    const at = vehicle.body.translation()
    if (state === 'sheltered') {
      expect(at.x).toBeCloseTo(x, 4)
      expect(at.y).toBeCloseTo(y, 4)
      expect(at.z).toBeCloseTo(z, 4)
      expect(vehicle.body.linvel().x).toBe(8)
      return
    }
    // Buried vehicle must be moved cleanly outside every Mars rock shell onto open dry ground.
    const rocks = outcroppings.rocksNear(at.x, at.z, 2)
    expect(rocks.some(r => r.holds(at.x, at.y, at.z))).toBe(false)
    expect(Number.isFinite(at.x + at.y + at.z)).toBe(true)
    outcroppings.syncColliders(at.x, at.z)
    h.step(vehicle, 60)
    const after = vehicle.body.translation()
    expect(Number.isFinite(after.x + after.y + after.z)).toBe(true)
    expect(after.y).toBeGreaterThanOrEqual(sampler.heightAt(after.x, after.z) - 0.5)
  } finally {
    session.dispose()
    vi.unstubAllGlobals()
    drawing.material.dispose()
    outcroppings.dispose()
    h.world.free()
  }
})

it('keeps all four fitted Mars meshes aligned when the arch removes a prepared butte', () => {
  applyPlanet('ares', 4, { fresh: true })
  const data = generateTerrain(4, { ...currentTerrainSettings(), marsButtes: 1 })
  const sampler = new HeightSampler(data), world = createWorld(3.71)
  const rocks = new TerrainOutcroppings(new THREE.Scene(), world, sampler, new THREE.PerspectiveCamera(), [mars], true, true)
  try {
    const prepared = rocks.prepareSites(data)!
    const butte = prepared.items.find(it => it.archetype !== 2)!
    data.worldArch = { pose: { p: [butte.x, butte.y, butte.z], n: [1, 0, 0], up: [0, 1, 0] }, groundY: butte.y, wet: false }
    const positions = () => rocks.group.children.filter((m): m is OutcropBatch => m instanceof OutcropBatch)
      .map(m => m.geometry.getAttribute('position').array.slice())
    rocks.rebuild(prepared)
    const fitted = positions()
    expect(fitted).toHaveLength(4)
    expect(rocks.obstacles().some(it => it.x === butte.x && it.z === butte.z)).toBe(false)
    rocks.rebuild()
    const fresh = positions()
    expect(fresh).toHaveLength(4)
    fitted.forEach((points, i) => expect(points.length === fresh[i].length && points.every((v, j) => v === fresh[i][j])).toBe(true))
  } finally {
    rocks.dispose()
    world.free()
  }
})

it('stops a driven buggy solidly against a Mars butte wall without tunnelling through', () => {
  applyPlanet('ares', 4, { fresh: true })
  const data = sharedTerrain(4, { ...currentTerrainSettings(), marsButtes: 1 })
  const sampler = new HeightSampler(data), h = harness(3.71, false)
  const camera = new THREE.PerspectiveCamera()
  const outcroppings = new TerrainOutcroppings(h.game.scene, h.world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
  const sites = plantMarsButtes(data, sampler)
  const butte = sites.find(s => s.archetype !== 2)!
  expect(butte).toBeDefined()
  try {
    createTerrainCollider(h.world, data, butte.x, butte.z)
    // Place buggy outside the butte apron facing directly toward the butte centre and drive straight in.
    const approachDist = butte.radius + 14
    const startX = butte.x
    const startZ = butte.z + approachDist
    const startY = sampler.heightAt(startX, startZ) + 1.2
    const terrain = Object.assign(h.terrain, { data, size: data.size, heightAt: sampler.heightAt.bind(sampler) })
    const vehicle = createVehicle(h.game, terrain, 'buggy', new THREE.Vector3(startX, startY, startZ))
    vehicle.teleport(new THREE.Vector3(startX, startY, startZ), 0)
    outcroppings.syncColliders(butte.x, butte.z)
    h.game.input.state.y = 1
    vehicle.input.y = 1
    h.step(vehicle, 240)
    const end = vehicle.body.translation()
    expect(Number.isFinite(end.x + end.y + end.z)).toBe(true)
    // Must not tunnel past the butte centre along -Z.
    expect(end.z).toBeGreaterThan(butte.z + 2)
    // Must stay outside the solid interior of the rock shell.
    const rocks = outcroppings.rocksNear(end.x, end.z, 2)
    expect(rocks.some(r => r.holds(end.x, end.y, end.z))).toBe(false)
  } finally {
    outcroppings.dispose()
    h.world.free()
  }
})

it('keeps each rock closed, grounded and inside the avoidance footprint at all four levels', () => {
  let worstMs = 0, slowest = 0
  for (const seed of [4, 373048, 894493]) {
    applyPlanet('ares', seed, { nameSeed: 1, fresh: true })
    const data = sharedTerrain(seed, { ...currentTerrainSettings(), marsButtes: 1 })
    const sampler = new HeightSampler(data)
    const start = performance.now()
    const sites = plantMarsButtes(data, sampler)
    const ms = performance.now() - start
    if (ms > worstMs) { worstMs = ms; slowest = seed }
    console.log('Mars plant', seed, sites.length, ms.toFixed(2), 'ms, load', loadavg()[0].toFixed(2))
    // Both buttes and wind-cut yardangs should be present on Mars seeds.
    expect(sites.some(s => s.archetype !== 2)).toBe(true)
    expect(sites.some(s => s.archetype === 2)).toBe(true)
    // A client's collision mesh cannot depend on which other sites were
    // visited first. Rebuild in the opposite order with a fresh sampler.
    const replaySampler = new HeightSampler(data)
    expect(plantMarsButtes(data, replaySampler)).toEqual(sites)
    const replay = sites.map(site => mars.buildSite!(site, replaySampler, 0))
    const printed = new Set<number>()
    for (const site of sites.slice().reverse()) {
      const { x, z, radius: reach } = site
      for (const pad of data.layout.spawns) {
        expect(Math.hypot(wrapDelta(x, pad.x, data.size), wrapDelta(z, pad.z, data.size))).toBeGreaterThan(reach + SPAWN_BLEND_RADIUS)
      }
      for (const dx of [-data.size, 0, data.size]) for (const dz of [-data.size, 0, data.size]) {
        for (const road of data.roads) {
          const limit = reach + road.width / 2
          expect(distanceToPolylineCapped(road.points, road.closed, x + dx, z + dz, limit)).toBeGreaterThanOrEqual(limit)
        }
        for (const river of data.lava.rivers) {
          const limit = reach + river.width
          expect(distanceToPolylineCapped(river.points, false, x + dx, z + dz, limit)).toBeGreaterThanOrEqual(limit)
        }
      }
      let nearShells = 0
      for (const lod of [0, 1, 2, 3] as const) {
        const geo = mars.buildSite!(site, sampler, lod)
        if (lod === 1) expect(geo.index!.count / 3).toBeLessThanOrEqual(2500)
        if (lod >= 2) expect(geo.index!.count / 3).toBeLessThanOrEqual(500)
        const p = geo.getAttribute('position'), idx = geo.index!.array
        const edges = new Set<number>()
        // A single buried tower vertex cannot rule out a floating block.
        // Track connected shells independently, including loose scree.
        const parent = Uint32Array.from({ length: p.count }, (_, i) => i)
        const root = (i: number) => {
          while (parent[i] !== i) {
            parent[i] = parent[parent[i]]
            i = parent[i]
          }
          return i
        }
        for (const attribute of Object.values(geo.attributes)) expect(attribute.array.every(Number.isFinite)).toBe(true)
        let radius = 0
        for (let i = 0; i < idx.length; i++) {
          const a = idx[i], b = idx[i % 3 === 2 ? i - 2 : i + 1]
          radius = Math.max(radius, Math.hypot(p.getX(a) * site.sx, p.getZ(a) * site.sz))
          parent[root(a)] = root(b)
          if (!edges.delete(b * p.count + a)) edges.add(a * p.count + b)
        }
        expect(radius).toBeLessThanOrEqual(site.radius)
        expect(edges.size).toBe(0)
        const airborne = new Set(parent.map((_, i) => root(i)))
        // The first switch used to drop the smaller stones beside the buggy.
        if (lod === 0) nearShells = airborne.size
        if (lod === 1) expect(airborne.size).toBe(nearShells)
        const cos = Math.cos(site.yaw), sin = Math.sin(site.yaw)
        for (let i = 0; i < p.count && airborne.size; i++) {
          if (!airborne.has(root(i))) continue
          const u = p.getX(i) * site.sx, v = p.getZ(i) * site.sz
          const ground = sampler.heightAt(x + u * cos + v * sin, z + v * cos - u * sin)
          if (site.y + p.getY(i) * site.sy <= ground) airborne.delete(root(i))
        }
        // An embedded stone can be above the original heightfield. An
        // odd number of exits puts a vertex inside a grounded shell.
        // Track parity per shell. A chip sunk into both a fan and a
        // slab has one exit from each, which would cancel if summed.
        const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 1, 0))
        const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3()
        const inside = new Set<number>()
        for (let i = 0; i < p.count && airborne.size; i++) {
          if (!airborne.has(root(i))) continue
          ray.origin.fromBufferAttribute(p, i)
          inside.clear()
          for (let j = 0; j < idx.length; j += 3) {
            const shell = root(idx[j])
            if (airborne.has(shell)) continue
            a.fromBufferAttribute(p, idx[j])
            b.fromBufferAttribute(p, idx[j + 1])
            c.fromBufferAttribute(p, idx[j + 2])
            if (ray.intersectTriangle(a, b, c, false, hit) && !inside.delete(shell)) inside.add(shell)
          }
          if (inside.size) airborne.delete(root(i))
        }
        expect(airborne.size).toBe(0)
        if (lod === 0) {
          const first = replay.pop()!
          expect(Buffer.from(first.getAttribute('position').array.buffer).equals(Buffer.from(p.array.buffer))).toBe(true)
          expect(Buffer.from(first.index!.array.buffer).equals(Buffer.from(idx.buffer))).toBe(true)
          first.dispose()
        }
        if (!printed.has(site.archetype)) {
          const flat = rockFlatness(p, idx, [site.sx, site.sy, site.sz])
          console.log('Mars kind, level, triangles, largest patch', site.archetype, lod, flat.triangles, flat.seen)
        }
        geo.dispose()
      }
      printed.add(site.archetype)
    }
  }
  console.log('Slowest Mars planting', slowest, worstMs.toFixed(2), 'ms')
})

it('preserves ground heights and lets a rover touch the visible wall at the phone budget', () => {
  const previous = qualityProfile.value
  const world = createWorld(9.81)
  try {
    applyPlanet('ares', 4, { nameSeed: 1, fresh: true })
    params.set(qualityProfile.def.id, 1)
    const settings = currentTerrainSettings()
    const off = sharedTerrain(4, { ...settings, marsButtes: 0 })
    const data = sharedTerrain(4, { ...settings, marsButtes: 1 })
    expect(mars.matches(off)).toBe(false)
    expect(mars.matches({ ...data, settings: { ...data.settings, look: 2 } })).toBe(false)
    const sampler = new HeightSampler(data)
    const camera = new THREE.PerspectiveCamera(62, 390 / 844, 0.2, 2400)
    const system = new TerrainOutcroppings(new THREE.Scene(), world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
    try {
      const sites = plantMarsButtes(data, sampler)
      expect(sites.length).toBeGreaterThan(0)
      expect(system.stats.solid).toBe(sites.length)
      const batches = system.group.children as OutcropBatch[]
      const ranges = batches.map(batch => batch.geometry.drawRange.count)
      expect(ranges).toContain(0)
      system.prepareCoveredDraw()
      for (const batch of batches) {
        expect(batch.visible).toBe(true)
        expect(batch.geometry.drawRange.count).toBeGreaterThan(0)
      }
      system.update()
      expect(batches.map(batch => batch.geometry.drawRange.count)).toEqual(ranges)
      expect(batches[0].maxTriangles + (sites.length - 1) * batches[3].maxTriangles).toBeLessThanOrEqual(13_800)
      // A clipmap replacement must release the old ground material.
      const ground = new THREE.MeshStandardNodeMaterial()
      const originals = batches.map(batch => batch.geometry.getAttribute('normal'))
      refreshMarsGround(system, ground)
      refreshMarsGround(system, ground)
      for (const batch of batches) {
        expect(batch.material).toBe(ground)
        expect(batch.geometry.hasAttribute('normal')).toBe(false)
        expect(batch.geometry.getAttribute('insetFrame').count).toBe(batch.geometry.getAttribute('position').count)
      }
      refreshMarsGround(system, null)
      for (const [i, batch] of batches.entries()) {
        expect(batch.material).not.toBe(ground)
        expect(batch.geometry.getAttribute('normal')).toBe(originals[i])
      }
      ground.dispose()
      const grid = buildSolidObstacleGrid({ ...data, trees: new Float32Array() }, true, system.obstacles())
      const terrain = { forEachSolidObstacleNear: grid.forEachNear.bind(grid) } as BotTerrain
      const steer = new SolidAvoidBuffer()
      const near = batches[0], p = near.geometry.getAttribute('position')
      for (const mobile of [true, false]) {
        const { material } = mars.createMaterial(mobile)
        try {
          expect(validateShaderMesh(new THREE.Mesh(near.geometry, material))).toEqual([])
        } finally {
          material.dispose()
        }
      }
      const vertex = new THREE.Vector3()
      let offset = 0, maxGap = 0
      for (const site of sites) {
        const { x, y, z } = site
        camera.position.set(x, y + site.sy / 2, z + site.sz * 1.3)
        camera.lookAt(x, y, z)
        camera.updateMatrixWorld()
        updateCurve(camera.position, data.size)
        system.refreshVisibility()
        expect(system.stats.drawCalls).toBeLessThanOrEqual(4)
        expect(system.stats.visibleTriangles).toBeLessThanOrEqual(13_800)
        system.syncColliders(x, z)
        const colliders: RAPIER.Collider[] = []
        world.forEachCollider(c => {
          const t = c.translation()
          if (Math.hypot(t.x - x, t.z - z) < 0.001) colliders.push(c)
        })
        expect(colliders).toHaveLength(1)
        // Mind uses this sweep for roaming bots and Daydream. The approach
        // must see the wall, with a traversable gap between inflated discs.
        steer.collect(terrain, x, z - site.radius - 6, 12, solidAvoidMargin('buggy'))
        expect(Number.isFinite(steer.firstHit(0, 1, 12))).toBe(true)
        for (const other of sites) {
          if (site === other) continue
          const distance = Math.hypot(wrapDelta(x, other.x, data.size), wrapDelta(z, other.z, data.size))
          expect(distance - site.radius - other.radius).toBeGreaterThan(2 * solidAvoidMargin('buggy'))
        }

        expect(near.visibleSites).toBeGreaterThan(0)
        const count = colliders[0].vertices()!.length / 3
        for (let j = 0; j < count; j++) {
          vertex.fromBufferAttribute(p, offset + j)
          maxGap = Math.max(maxGap, vertex.distanceTo(colliders[0].projectPoint(vertex, false)!.point))
        }
        offset += count
      }
      expect(offset).toBe(p.count)
      console.log('Mars collider vertices and maximum gap in mm', offset, maxGap * 1000)
      expect(maxGap).toBeLessThan(0.0002)
      expect(
        Buffer.from(data.heights.buffer, data.heights.byteOffset, data.heights.byteLength).equals(
          Buffer.from(off.heights.buffer, off.heights.byteOffset, off.heights.byteLength),
        ),
      ).toBe(true)
    } finally { system.dispose() }
  } finally {
    world.free()
    params.set(qualityProfile.def.id, previous)
  }
})
