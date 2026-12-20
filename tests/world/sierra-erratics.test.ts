import { describe, expect, it } from 'vitest'
import { InstancedMesh } from 'three/webgpu'
import { validateShaderMesh } from '../lib/shaderScope'
import { computeLayout, type TerrainData } from '../../src/world/terrain/generate'
import { SPECIES } from '../../src/world/terrain/forest'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import type { Road } from '../../src/world/terrain/roads'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, KIND_DESERT } from '../../src/world/terrain/settings'
import { buildGlacialErraticGeometry, createGlacialErraticMaterial, plantGlacialErratics, GLACIAL_ERRATIC_CAP, GLACIAL_ERRATIC_REACH, GLACIAL_SOLID_ERRATIC_CAP } from '../../src/world/terrain/MarsRocks'

function inlet(seed: number): TerrainData {
  const size = 1024, cell = 4, resolution = 1 + size / cell
  const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: 2, alpineAscent: 1, alpineRelief: 4, dry: 0 }
  const layout = { ...computeLayout(seed, settings, size), spawns: [] }
  const heights = new Float32Array(resolution ** 2)
  for (let row = 0; row < resolution; row++) for (let col = 0; col < resolution; col++) {
    const x = col * cell - size / 2, z = row * cell - size / 2
    const station = Math.max(0, Math.min(1, (-z - 9) / 351))
    const breadth = 16 + 104 * (4 * station * (1 - station)) ** 0.92
    const wet = Math.min(-z - 9, z + 360, breadth - Math.abs(x))
    heights[row * resolution + col] = wet > 0 ? -0.28 - wet * 0.09 : Math.min(18, 0.32 - wet * 0.17)
  }
  return { seed, settings, layout, size, cell, resolution, heights, roadDist: new Float32Array(heights.length).fill(64),
    volcanic: new Float32Array(heights.length), roads: [], trees: new Float32Array(0), vents: [],
    lava: { lake: null, rivers: [], pools: [] }, timings: {} }
}

describe('Sierra glacial erratics', () => {
  it.each([1, 373048])('seats seeded rocks with bounded contacts and keeps the inlet open on seed %i', seed => {
    const data = inlet(seed), sampler = new HeightSampler(data)
    const rocks = plantGlacialErratics(data, sampler)
    expect(rocks).toEqual(plantGlacialErratics(data, sampler))
    expect(rocks.length).toBeGreaterThan(0)
    expect(rocks.length).toBeLessThanOrEqual(GLACIAL_ERRATIC_CAP)
    const solid = rocks.filter(rock => rock.solid)
    expect(solid.length).toBeGreaterThan(0)
    expect(solid.length).toBeLessThanOrEqual(GLACIAL_SOLID_ERRATIC_CAP)
    const inletBlocks = rocks.filter(rock => rock.z >= -46 && rock.z <= -9 && Math.abs(rock.x) < 46)
    expect(inletBlocks.some(rock => rock.x < 0)).toBe(true)
    expect(inletBlocks.some(rock => rock.x > 0)).toBe(true)
    for (const rock of rocks) {
      expect(Object.values(rock).filter(value => typeof value === 'number').every(Number.isFinite)).toBe(true)
      expect(rock.y - 0.55 * rock.sy).toBeLessThan(rock.footMinY)
      expect(Math.hypot(rock.x, rock.z - 24) - rock.radius).toBeGreaterThanOrEqual(26)
      const dx = Math.max(-15.6 - rock.x, rock.x - 14.6, 0)
      const dz = Math.max(-65 - rock.z, rock.z + 12, 0)
      expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(rock.radius)
    }

    const first = solid[0]
    const treeData = { ...data, trees: new Float32Array([first.x, first.y, first.z, 1, SPECIES.conifer]) }
    const treeX = treeData.trees[0], treeZ = treeData.trees[2]
    const replanted = plantGlacialErratics(treeData, new HeightSampler(treeData))
    expect(replanted.every(rock => Math.hypot(rock.x - treeX, rock.z - treeZ) > rock.radius)).toBe(true)

    const road: Road = { kind: 'plain', closed: false, width: 15, fords: [], points: [
      { x: first.x - 12, y: first.y, z: first.z }, { x: first.x + 12, y: first.y, z: first.z },
    ] }
    const roadData = { ...data, roads: [road] }
    for (const rock of plantGlacialErratics(roadData, new HeightSampler(roadData))) {
      const shoulder = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + rock.radius
      expect(distanceToPolylineCapped(road.points, false, rock.x, rock.z, shoulder)).toBeGreaterThanOrEqual(shoulder)
    }
  })

  it('plants erratics only in the fresh glacial basin', () => {
    const data = inlet(1)
    for (const settings of [
      { ...data.settings, alpineRelief: 0 }, { ...data.settings, alpineRelief: 2 }, { ...data.settings, alpineRelief: 3 },
      { ...data.settings, alpineAscent: 0 }, { ...data.settings, kind: KIND_DESERT },
    ]) {
      const other = { ...data, settings }
      expect(plantGlacialErratics(other, new HeightSampler(other))).toEqual([])
    }
  })

  it.each([1, 373048])('keeps wet leads and seats dry front faces where both fit on seed %i', seed => {
    const data = inlet(seed)
    const { resolution, cell, size, heights } = data
    for (let row = 0; row < resolution; row++) {
      const z = row * cell - size / 2
      if (z < -48 || z > -8) continue
      for (let col = 0; col < resolution; col++) {
        const x = Math.abs(col * cell - size / 2)
        heights[row * resolution + col] = Math.max(-0.38, Math.min(1.45, (x - 20) * 0.305 - 0.38))
      }
    }
    const sampler = new HeightSampler(data)
    const rocks = plantGlacialErratics(data, sampler)
    const near = rocks.filter(rock =>
      rock.solid && rock.sx >= 2.58 && Math.abs(rock.x) < 30 && rock.z >= -40 && rock.z <= -14)
    for (const side of [-1, 1]) {
      const lead = near.find(rock => Math.sign(rock.x) === side)!
      expect(lead).toBeDefined()
      expect(sampler.heightAt(lead.x, lead.z)).toBeGreaterThanOrEqual(0.18)
      expect(lead.y - lead.sy * 0.55).toBeLessThan(0)

      const face = rocks.find(rock => rock.solid && rock.variant === 1 && rock.sx >= 2.65 &&
        Math.sign(rock.x) === side && Math.abs(rock.x) < 30 && rock.z > -18 && rock.z < -5)
      expect(face).toBeDefined()
      expect(face!.z).toBeGreaterThan(lead.z)
      expect(face!.footMinY).toBeGreaterThan(0)
      expect(face!.y - 0.55 * face!.sy).toBeLessThan(face!.footMinY)
      const flank = face!.sz * GLACIAL_ERRATIC_REACH + 0.65
      const ground = sampler.heightAt(face!.x + Math.sin(face!.yaw) * flank, face!.z + Math.cos(face!.yaw) * flank)
      expect(ground).toBeLessThan(face!.y + 0.5 * face!.sy)
    }

    // Flood the candidate face without moving the rest of the inlet.
    for (let row = 0; row < resolution; row++) {
      const z = row * cell - size / 2
      if (z < -20 || z > -4) continue
      for (let col = 0; col < resolution; col++) {
        const x = Math.abs(col * cell - size / 2)
        if (x >= 16 && x <= 32) heights[row * resolution + col] = -0.4
      }
    }
    const flooded = plantGlacialErratics(data, new HeightSampler(data))
    expect(flooded.some(rock => rock.sx >= 2.65 && Math.abs(rock.x) <= 28 &&
      rock.z >= -16 && rock.z <= -6)).toBe(false)
  })

  it('builds the instanced wet granite shader on both rendering backends', () => {
    const geometry = buildGlacialErraticGeometry(0, 1)
    const material = createGlacialErraticMaterial()
    const rocks = new InstancedMesh(geometry, material, 2)
    try {
      expect(validateShaderMesh(rocks)).toEqual([])
    } finally {
      rocks.dispose()
      geometry.dispose()
      material.dispose()
    }
  })

  it('keeps both welded shapes inside the reserved footprint in both tiers', () => {
    for (const variant of [0, 1] as const) for (const detail of [1, 3] as const) {
      const geometry = buildGlacialErraticGeometry(variant, detail)
      try {
        const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal')
        expect(geometry.index?.count).toBeGreaterThan(p.count)
        expect(p.array.every(Number.isFinite) && n.array.every(Number.isFinite)).toBe(true)
        let radius = 0, base = Infinity
        for (let i = 0; i < p.count; i++) {
          radius = Math.max(radius, Math.hypot(p.getX(i), p.getZ(i)))
          base = Math.min(base, p.getY(i))
        }
        expect(radius).toBeLessThanOrEqual(GLACIAL_ERRATIC_REACH)
        expect(base).toBeLessThan(-0.55)
      } finally {
        geometry.dispose()
      }
    }
  })
})
