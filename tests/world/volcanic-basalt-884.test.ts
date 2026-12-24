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
import { basaltColumns, MAX_SITES, siteGround } from '../../src/world/terrain/basaltColumns'
import { generateTerrain } from '../../src/world/terrain/generate'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { VOLCANIC_OUTCROP_RECIPE as basalt } from '../../src/world/terrain/volcanicBasalt'
import { rockFlatness } from '../lib/rockFlatness'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(initPhysics)

const scarp = (lod: 0 | 1 | 2 | 3) => basaltColumns(lod, 884, (_, z) => Math.max(0, -z - 1) * 4)

it('keeps the columns and rubble closed at all four distance levels', () => {
  let last = Infinity
  let near = 0
  for (const lod of [0, 1, 2, 3] as const) {
    const mesh = scarp(lod)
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
  const mesh = new THREE.Mesh(scarp(0), material)
  try {
    expect(validateShaderMesh(mesh)).toEqual([])
  } finally {
    mesh.dispose()
    mesh.geometry.dispose()
    material.dispose()
  }
})

it.each([4, 373048, 894493])('seats each column and fallen drum without changing Volcanic ground on %i', seed => {
  const previous = qualityProfile.value
  const world = createWorld(9.81)
  try {
    applyPlanet('volcanic', seed, { nameSeed: 1, fresh: true })
    params.set(qualityProfile.def.id, 1)
    const settings = currentTerrainSettings()
    const before = generateTerrain(seed, { ...settings, volcanicBasalt: 0 })
    expect(basalt.matches(before)).toBe(false)
    const data = generateTerrain(seed, { ...settings, volcanicBasalt: 1 })
    const sampler = new HeightSampler(data)
    const sites = basalt.plant(data, sampler)
    console.log('Basalt sites', seed, sites.length, sites.map(p => [Math.round(p.x), Math.round(p.z)]))
    // These three fixtures have surveyed cliffs. A vacant test would never exercise Rapier.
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
      const plans = new Set<string>()
      for (const site of sites) {
        const { x, y, z } = site
        expect(sampler.normalAt(x, z, new THREE.Vector3()).y).toBeGreaterThan(0.7)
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
        const { supports } = shell.userData
        const bed = siteGround(site, sampler)
        plans.add([local.getX(0), local.getZ(0)].join(','))
        collisionBytes += local.array.byteLength + shell.index!.array.byteLength
        expect(collider.indices()!.length).toBe(shell.index!.count)
        // A rock draped over a cliff can pass a clearance check at every
        // vertex. Bound the relief under the entire piece as well.
        const hub = BUGGY_CHASSIS.wheelRadius * buggyTyreSize.def.default
        let columns = 0
        for (const { first, end, count, column } of supports) {
          if (column) columns++
          const root = local.getY(first)
          let highest = -Infinity, low = Infinity, high = -Infinity
          let cx = 0, cz = 0
          for (let j = first; j < first + count; j++) {
            cx += local.getX(j) / count
            cz += local.getZ(j) / count
          }
          for (let j = first; j < end; j++) {
            const x = local.getX(j), z = local.getZ(j), h = bed(x, z)
            highest = Math.max(highest, local.getY(j) - h)
            const mid = bed((cx + x) / 2, (cz + z) / 2)
            low = Math.min(low, h, mid)
            high = Math.max(high, h, mid)
          }
          expect(root).toBeLessThanOrEqual(low - 0.5)
          if (!column) {
            expect(highest).toBeGreaterThan(0)
            expect(highest).toBeLessThan(hub)
            expect(high - low).toBeLessThan(hub)
          }
        }
        expect(columns).toBeGreaterThan(0)
        // Use the actual packed vertices after culling and tile wrapping.
        const near = batches[0]
        expect(near.visibleSites).toBeGreaterThan(0)
        const p = near.geometry.getAttribute('position')
        for (let j = 0; j < local.count; j += 13) {
          const vertex = new THREE.Vector3().fromBufferAttribute(p, start + j)
          expect(vertex.distanceTo(collider.projectPoint(vertex, false)!.point)).toBeLessThan(0.00015)
        }
        start += local.count
        shell.dispose()
      }
      expect(plans.size).toBe(sites.length)
      console.log('Near collision source bytes', seed, collisionBytes)
      expect(Buffer.from(data.heights.buffer).equals(Buffer.from(before.heights.buffer))).toBe(true)
    } finally { cliffs.dispose() }
  } finally {
    world.free()
    params.set(qualityProfile.def.id, previous)
  }
})
