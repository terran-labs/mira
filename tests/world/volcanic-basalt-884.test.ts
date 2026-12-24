import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { BUGGY_CHASSIS } from '../../src/vehicles/MiraBuggy'
import { buggyTyreSize } from '../../src/vehicles/buggyParams'
import { OutcropBatch } from '../../src/world/terrain/OutcropBatch'
import { coolingCells, MAX_SITES, siteGround } from '../../src/world/terrain/basaltColumns'
import { generateTerrain } from '../../src/world/terrain/generate'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { VOLCANIC_OUTCROP_RECIPE as basalt } from '../../src/world/terrain/volcanicBasalt'
import { rockFlatness } from '../lib/rockFlatness'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(initPhysics)

it('packs the cooling front along shared edges, including its irregular flank', () => {
  const cells = coolingCells()
  const sides = cells.map(c => c.rim.length)
  console.log('Cooling cells', sides)
  expect(sides).toContain(5)
  expect(sides.filter(n => n === 6).length).toBeGreaterThan(sides.length / 2)
  // A missing outside neighbour once extruded a spike through the fallen drums.
  for (const { centre, rim } of cells) for (const p of rim) {
    expect(Math.hypot(p.x - centre.x, p.z - centre.z)).toBeLessThan(1.9)
  }
  const key = (p: { x: number; z: number }) => [p.x.toFixed(5), p.z.toFixed(5)].join(',')
  const edges = cells.map(({ rim }) => rim.map((p, i) => [key(p), key(rim[(i + 1) % rim.length])]))
  // Carry only the outer wall to the floor. Interior walls waste the
  // phone budget and create duplicate collision surfaces at shared steps.
  const directed = new Set(edges.flat().map(([a, b]) => a + '/' + b))
  const border = edges.flat().filter(([a, b]) => !directed.has(b + '/' + a))
  const mesh = basalt.buildGeometry(0, true)
  const p = mesh.getAttribute('position')
  const floor = []
  for (let i = 0; i < p.count; i++) if (p.getY(i) === Math.fround(mesh.userData.floorY)) floor.push(i)
  expect(floor.length).toBe(border.length)
  mesh.dispose()
  for (const cell of edges) {
    const neighbours = edges.filter(other => other !== cell && other.some(([x, y]) =>
      cell.some(([a, b]) => a === y && b === x)))
    expect(neighbours.length).toBeGreaterThanOrEqual(2)
  }
})

it('keeps weathered columns closed at all four distance levels', () => {
  let last = Infinity
  let near = 0
  for (const lod of [0, 1, 2, 3] as const) {
    const mesh = basalt.buildGeometry(lod, true)
    const p = mesh.getAttribute('position'), indices = mesh.index!.array
    expect(indices.length).toBeLessThan(last)
    last = indices.length
    if (lod === 0) near = last / 3
    if (lod === 3) expect(near + (MAX_SITES - 1) * last / 3).toBeLessThanOrEqual(13_800)
    // Cap normals split at the shared rim. Check closure by position.
    const corners = new Map<string, number>()
    const welded = Array.from({ length: p.count }, (_, i) => {
      const key = [p.getX(i), p.getY(i), p.getZ(i)].join(',')
      if (!corners.has(key)) corners.set(key, corners.size)
      return corners.get(key)!
    })
    const open = new Set<number>()
    for (let i = 0; i < indices.length; i++) {
      const a = welded[indices[i]], b = welded[indices[i % 3 === 2 ? i - 2 : i + 1]]
      if (!open.delete(b * p.count + a)) open.add(a * p.count + b)
    }
    expect(open.size).toBe(0)
    const flat = rockFlatness(p, indices)
    console.log('Basalt detail', lod, flat.triangles, flat.seen)
    mesh.dispose()
  }
})

it.each([true, false])('builds the packed basalt shader on mobile=%s', mobile => {
  const { material } = basalt.createMaterial(mobile)
  const mesh = new THREE.Mesh(basalt.buildGeometry(0, mobile), material)
  try {
    expect(validateShaderMesh(mesh)).toEqual([])
  } finally {
    mesh.dispose()
    mesh.geometry.dispose()
    material.dispose()
  }
})

it.each([4, 373048, 894493])('seats the wall and every drum without changing Volcanic ground on %i', seed => {
  const previous = qualityProfile.value
  const world = createWorld(9.81)
  try {
    applyPlanet('volcanic', seed, { nameSeed: 1, fresh: true })
    params.set(qualityProfile.def.id, 1)
    const settings = currentTerrainSettings()
    const before = generateTerrain(seed, settings)
    expect(basalt.matches(before)).toBe(false)
    const data = generateTerrain(seed, { ...settings, volcanicBasalt: 1 })
    const sampler = new HeightSampler(data)
    const sites = basalt.plant(data, sampler)
    expect(sites.length).toBeGreaterThan(0)
    expect(sites.length).toBeLessThanOrEqual(MAX_SITES)
    expect(basalt.plant(data, sampler)).toEqual(sites)
    expect(basalt.matches({ ...data, settings: { ...data.settings, look: 2 } })).toBe(false)
    const camera = new THREE.PerspectiveCamera(58, 390 / 844, 0.2, 2400)
    const cliffs = new TerrainOutcroppings(new THREE.Scene(), world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
    try {
      expect(cliffs.stats.total).toBe(sites.length)
      const batches = cliffs.group.children as OutcropBatch[]
      const sizes = batches.map(b => {
        const g = b.geometry
        const attributes = Object.values(g.attributes).reduce((n, a) => n + a.array.byteLength, 0)
        return [g.getAttribute('position').count, attributes, g.index!.array.byteLength, b.maxTriangles]
      })
      console.log('Packed basalt vertices, attribute bytes, index bytes, max triangles', seed, sites.length, sizes)
      expect(batches[0].maxTriangles + (sites.length - 1) * batches[3].maxTriangles).toBeLessThanOrEqual(13_800)
      let start = 0, collisionBytes = 0
      const plans = new Set<number>()
      for (const site of sites) {
        const { x, y, z } = site
        expect(site.skirtBottomY).toBeLessThan(site.footMinY)
        camera.position.set(x, site.topY + 3, z + site.radius)
        camera.lookAt(x, y, z)
        camera.updateMatrixWorld()
        updateCurve(camera.position, data.size)
        cliffs.refreshVisibility()
        expect(cliffs.stats.drawCalls).toBeLessThanOrEqual(4)
        expect(cliffs.stats.visibleTriangles).toBeLessThanOrEqual(13_800)
        cliffs.syncColliders(x, z)
        const matches: RAPIER.Collider[] = []
        world.forEachCollider(c => {
          const t = c.translation()
          if (Math.hypot(t.x - x, t.z - z) < 0.001) matches.push(c)
        })
        expect(matches).toHaveLength(1)
        const collider = matches[0]
        expect(collider.shapeType()).toBe(RAPIER.ShapeType.TriMesh)
        const shell = basalt.buildSite!(site, sampler, 0)
        const local = shell.getAttribute('position')
        const { wallEnd, supports } = shell.userData
        const bed = siteGround(site, sampler)
        plans.add(local.count)
        collisionBytes += local.array.byteLength + shell.index!.array.byteLength
        expect(collider.indices()!.length).toBe(shell.index!.count)
        // Each column is part of a single solid. Its floor must be below
        // the hill at every column vertex, including the two outer returns.
        let cover = Infinity
        for (let j = 0; j < wallEnd; j++) {
          cover = Math.min(cover, bed(local.getX(j), local.getZ(j)) - shell.userData.floorY)
        }
        expect(cover).toBeGreaterThan(0)
        // No hole between drums deep enough to swallow a standard buggy
        // wheel. Each fragment rises from a buried rim below axle height.
        const hub = BUGGY_CHASSIS.wheelRadius * buggyTyreSize.def.default
        expect(supports.length).toBeGreaterThan(3)
        for (const { first, end } of supports) {
          const count = end - first === 6 ? 4 : 6
          let highest = -Infinity, edge = -Infinity
          for (let j = first; j < end; j++) {
            const clearance = (local.getY(j) - bed(local.getX(j), local.getZ(j))) * site.sy
            if (j < first + count) edge = Math.max(edge, clearance)
            highest = Math.max(highest, clearance)
          }
          expect(edge).toBeLessThan(0)
          expect(highest).toBeGreaterThan(0)
          expect(highest).toBeLessThan(hub)
        }
        // Use the actual packed vertices after culling and tile wrapping.
        const near = batches[0]
        expect(near.visibleSites).toBeGreaterThan(0)
        const p = near.geometry.getAttribute('position')
        for (let j = 0; j < local.count; j += 53) {
          const vertex = new THREE.Vector3().fromBufferAttribute(p, start + j)
          expect(vertex.distanceTo(collider.projectPoint(vertex, false)!.point)).toBeLessThan(0.00015)
        }
        start += local.count
        shell.dispose()
      }
      expect(plans.size).toBeGreaterThan(1)
      console.log('Near collision source bytes', seed, collisionBytes)
      expect(Buffer.from(data.heights.buffer).equals(Buffer.from(before.heights.buffer))).toBe(true)
    } finally { cliffs.dispose() }
  } finally {
    world.free()
    params.set(qualityProfile.def.id, previous)
  }
})
