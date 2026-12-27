/**
 * Alpine lake-bed underwater GroundPools regression (#1372).
 *
 * Bugs this catches:
 *   - MAX_CELLS too small for submerged full-spread (30 deg) headlight cones with
 *     underwaterReachScale (2.5x): Buggy reach 125 m spans 144.3 m wide, exceeding the old
 *     35 * 4 = 140 m cap and step-doubling GroundPools to 8 m quads so curved 4 m lake-bed
 *     bulges (e.g. Alpine 373048 alpineRevision=2 at (860, -740)) poke through as straight-edged
 *     dark patches on phones;
 *   - any vehicle kind at any heading (cardinal or diagonal) step-doubling past 4 m under water.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { waterBodyAt } from '../../src/world/water/waterBody'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { GroundPools, type PoolSource } from '../../src/vehicles/effects/pools'
import { sharedTerrain } from '../world/sharedTerrain'

const ALL_VEHICLES = ['buggy', 'omega', 'cyber', 'hovercraft', 'jet', 'tank', 'rey'] as const

afterEach(() => {
  params.set('terrain.alpineRevision', 0)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

function measurePoolGrid(pools: GroundPools) {
  const posAttr = pools.mesh.geometry.getAttribute('position')
  const idxAttr = pools.mesh.geometry.getIndex()!
  const drawCount = pools.mesh.geometry.drawRange.count
  let minStep = Infinity
  for (let k = 0; k < drawCount; k += 3) {
    const i0 = idxAttr.getX(k), i1 = idxAttr.getX(k + 1), i2 = idxAttr.getX(k + 2)
    const dx = Math.abs(posAttr.getX(i2) - posAttr.getX(i0))
    const dz = Math.abs(posAttr.getZ(i1) - posAttr.getZ(i0))
    if (dx > 1e-3 && dx < minStep) minStep = dx
    if (dz > 1e-3 && dz < minStep) minStep = dz
  }
  return { posAttr, idxAttr, drawCount, minStep }
}

/** Evaluate the pool mesh's triangle elevation at world (x, z), or NaN if outside the sheet. */
function poolHeightAt(posAttr: T.BufferAttribute | T.InterleavedBufferAttribute, idxAttr: T.BufferAttribute, drawCount: number, x: number, z: number): number {
  for (let k = 0; k < drawCount; k += 3) {
    const i0 = idxAttr.getX(k), i1 = idxAttr.getX(k + 1), i2 = idxAttr.getX(k + 2)
    const ax = posAttr.getX(i0), az = posAttr.getZ(i0)
    const bx = posAttr.getX(i1), bz = posAttr.getZ(i1)
    const cx = posAttr.getX(i2), cz = posAttr.getZ(i2)
    const det = (bx - ax) * (cz - az) - (bz - az) * (cx - ax)
    if (Math.abs(det) < 1e-9) continue
    const inv = 1 / det
    const u = ((x - ax) * (cz - az) - (z - az) * (cx - ax)) * inv
    const v = ((bx - ax) * (z - az) - (bz - az) * (x - ax)) * inv
    if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) {
      const ay = posAttr.getY(i0), by = posAttr.getY(i1), cy = posAttr.getY(i2)
      return ay + (by - ay) * u + (cy - ay) * v
    }
  }
  return Number.NaN
}

describe('Alpine lake-bed underwater GroundPools (#1372)', () => {
  it('stays at 4 m pitch and clears every lake-bed bulge on Alpine seed 373048 (alpineRevision=2) at (864, 17, -727)', () => {
    expect(applyWorldLink('alpine.373048~terrain.alpineRevision=2')).not.toBeNull()
    snapSeaLevel()
    const data = sharedTerrain(373048, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const bedAt = (x: number, z: number) => sampler.heightAt(x, z)
    const hBuggy = bedAt(864, -727)
    const body = waterBodyAt(data, 864, -727, hBuggy, seaLevel(), 0)
    expect(body, 'Alpine 373048 deepest lake water body at (864, -727)').not.toBeNull()
    const lakeLevel = body!.elevation
    expect(lakeLevel).toBeGreaterThan(hBuggy + 10)
    const waterTopAt = (x: number, z: number) => Math.max(bedAt(x, z), lakeLevel)

    const pose = LAMP_POSES.buggy
    const pools = new GroundPools(2)
    try {
      const obj = new T.Object3D()
      obj.position.set(864, Math.max(hBuggy + 0.8, 17), -727)
      obj.updateMatrixWorld(true)
      const src: PoolSource = {
        object: obj,
        pose,
        size: 1,
        strength: 0.125,
        local: true,
      }
      const camera = new T.Vector3(864, 18.3, -733)
      pools.update([src], camera, waterTopAt, (_x, _z, out) => { out.r = 0.2; out.g = 0.2; out.b = 0.2 }, data.cell, -data.size * 0.5, bedAt)
      expect(pools.drawn).toBe(1)

      const { posAttr, idxAttr, drawCount, minStep } = measurePoolGrid(pools)
      expect(minStep).toBeCloseTo(data.cell, 4)

      // Every 4 m lake-bed vertex across the #1372 patch region (including the (860, -740) bulge
      // that poked +0.188 m through the old 8 m quad) must stay cleanly covered by the pool sheet.
      let checked = 0
      for (let z = -752; z <= -732; z += 4) {
        for (let x = 852; x <= 872; x += 4) {
          const py = poolHeightAt(posAttr, idxAttr, drawCount, x, z)
          expect(Number.isFinite(py), `pool covers (${x}, ${z})`).toBe(true)
          expect(py - bedAt(x, z), `clearance at (${x}, ${z})`).toBeGreaterThanOrEqual(0.05)
          checked++
        }
      }
      expect(checked).toBe(36)
    } finally {
      pools.dispose()
    }
  })

  it.each(ALL_VEHICLES)('%s: submerged full-spread (Orbit) GroundPools never step-double past 4 m at cardinal or diagonal headings', (kind) => {
    const pose = LAMP_POSES[kind]
    const pools = new GroundPools(2)
    try {
      for (const yaw of [0, Math.PI / 4, Math.PI / 2]) {
        const obj = new T.Object3D()
        obj.position.set(0, -10, 0)
        obj.rotation.set(0, yaw, 0)
        obj.updateMatrixWorld(true)
        const src: PoolSource = {
          object: obj,
          pose,
          size: 1,
          strength: 0.125,
          local: true,
        }
        pools.update([src], new T.Vector3(0, -8, 4), () => 0, (_x, _z, out) => { out.r = 0.2; out.g = 0.2; out.b = 0.2 }, 4, 0, () => -12)
        expect(pools.drawn).toBe(1)
        const { minStep } = measurePoolGrid(pools)
        expect(minStep, `${kind} yaw=${yaw.toFixed(2)}`).toBeCloseTo(4, 4)
      }
    } finally {
      pools.dispose()
    }
  })
})
