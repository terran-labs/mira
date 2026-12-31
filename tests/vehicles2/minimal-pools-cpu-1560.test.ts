/**
 * Minimal-quality headlight ground pool CPU optimization regressions (#1560).
 *
 * Bugs these catch:
 *   - parked/stationary vehicles rebuilding pool grids, calling surfaceAt/heightAt, or uploading
 *     vertex/index buffers on every frame when pose, lighting, and terrain are unchanged;
 *   - stationary cache failing to invalidate on vehicle motion, rotation, brightness/darkGround
 *     changes, terrain regeneration (`cacheEpoch` bump), `invalidate()`, or water contact;
 *   - `getActivePoolLight()` going stale or clearing on stationary cache hits;
 *   - Minimal (`coarse: true`) still running 2 m dune refinement or per-vertex `surfaceAt` queries
 *     while driving across curved dunes, or regressing Low..Ultra (`coarse: false`) 2 m refinement;
 *   - Minimal cone pre-culling or 3-point beam-axis tint interpolation leaving unlit holes or wrong
 *     colour/irradiance down the driving road.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { qualityLevel } from '../../src/core/quality'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { GroundPools, type PoolSource } from '../../src/vehicles/effects/pools'
import { headlightDarkGround } from '../../src/vehicles/effects/lampDarkGround'
import { clearActivePoolLight, getActivePoolLight } from '../../src/vehicles/effects/poolLight'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'

const savedDarkGround = headlightDarkGround.value
const savedLevel = qualityLevel.value
const savedLamps = headlightsEnabled.value

afterEach(() => {
  headlightDarkGround.value = savedDarkGround
  params.set(qualityLevel.def.id, savedLevel)
  headlightsEnabled.value = savedLamps
  clearActivePoolLight()
})

/** Curved dune surface whose 2 m midpoint bows past 0.03 m (triggers steepTerrain on non-coarse). */
function duneHeight(x: number, z: number): number {
  return 1.8 * Math.sin(x * 0.14) * Math.cos(z * 0.14) + 0.6 * Math.sin((x + z) * 0.09)
}

/** Triangle mesh elevation at world (x, z), or NaN if no pool triangle covers (x, z). */
function poolHeightAt(pools: GroundPools, x: number, z: number): number {
  const posAttr = pools.mesh.geometry.getAttribute('position')
  const idxAttr = pools.mesh.geometry.getIndex()!
  const drawCount = pools.mesh.geometry.drawRange.count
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
    if (u >= -1e-5 && v >= -1e-5 && u + v <= 1 + 1e-5) {
      return posAttr.getY(i0) + (posAttr.getY(i1) - posAttr.getY(i0)) * u + (posAttr.getY(i2) - posAttr.getY(i0)) * v
    }
  }
  return Number.NaN
}

function minEdgeStep(pools: GroundPools): number {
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
  return minStep
}

describe('Minimal headlight pool CPU optimization (#1560)', () => {
  it('serves stationary frames from cache with zero tint queries, zero vertex uploads, and live active pool light', () => {
    const pools = new GroundPools(4)
    try {
      const obj = new T.Object3D()
      const pose = LAMP_POSES.buggy
      obj.position.set(12, duneHeight(12, -20) + pose.restHeight - pose.y, -20)
      obj.rotation.set(0, Math.PI * 0.25, 0)
      obj.updateMatrixWorld(true)
      const src: PoolSource = { object: obj, pose, size: 1, strength: 0.45, local: true }
      const cam = new T.Vector3(16, obj.position.y + 3, -15)

      let heightCalls = 0
      let tintCalls = 0
      const heightAt = (x: number, z: number) => { heightCalls++; return duneHeight(x, z) }
      const tintAt = (_x: number, _z: number, out: { r: number; g: number; b: number }) => {
        tintCalls++
        out.r = 0.34; out.g = 0.25; out.b = 0.16
      }

      const posBuf = (pools.mesh.geometry.getAttribute('position') as T.InterleavedBufferAttribute).data
      const idxBuf = pools.mesh.geometry.getIndex()!

      // First frame populates cache and uploads buffers once.
      pools.update([src], cam, heightAt, tintAt, 4, -512, heightAt, undefined, undefined, { cacheEpoch: 1, coarse: true })
      expect(pools.drawn).toBe(1)
      expect(pools.cacheHits).toBe(0)
      expect(tintCalls).toBe(3)
      const v0 = posBuf.version
      const i0 = idxBuf.version

      // 10 consecutive stationary frames hit cache: 0 tintAt calls, at most 1 lamp height check per frame, 0 uploads.
      heightCalls = 0
      tintCalls = 0
      for (let f = 0; f < 10; f++) {
        pools.update([src], cam, heightAt, tintAt, 4, -512, heightAt, undefined, undefined, { cacheEpoch: 1, coarse: true })
      }
      expect(pools.drawn).toBe(1)
      expect(pools.cacheHits).toBe(10)
      expect(tintCalls).toBe(0)
      // Only the single lamp-position submersion check (heightAt + groundAt at lx, lz) runs per frame.
      expect(heightCalls).toBeLessThanOrEqual(20)
      expect(posBuf.version).toBe(v0)
      expect(idxBuf.version).toBe(i0)
      expect(getActivePoolLight().intensity).toBeGreaterThan(0)

      // Small movement (> 2 mm) invalidates cache and rebuilds immediately.
      obj.position.x += 0.05
      obj.updateMatrixWorld(true)
      tintCalls = 0
      pools.update([src], cam, heightAt, tintAt, 4, -512, heightAt, undefined, undefined, { cacheEpoch: 1, coarse: true })
      expect(pools.cacheHits).toBe(10)
      expect(tintCalls).toBe(3)
      expect(posBuf.version).toBeGreaterThan(v0)

      // Terrain regeneration (cacheEpoch bump) invalidates cache even while parked.
      const v1 = posBuf.version
      tintCalls = 0
      pools.update([src], cam, heightAt, tintAt, 4, -512, heightAt, undefined, undefined, { cacheEpoch: 2, coarse: true })
      expect(pools.cacheHits).toBe(10)
      expect(tintCalls).toBe(3)
      expect(posBuf.version).toBeGreaterThan(v1)

      // Changing headlightDarkGround invalidates cache even while parked.
      const v2 = posBuf.version
      headlightDarkGround.value = savedDarkGround + 0.05
      pools.update([src], cam, heightAt, tintAt, 4, -512, heightAt, undefined, undefined, { cacheEpoch: 2, coarse: true })
      expect(pools.cacheHits).toBe(10)
      expect(posBuf.version).toBeGreaterThan(v2)

      // Explicit invalidate() forces rebuild on next frame.
      const v3 = posBuf.version
      pools.invalidate()
      pools.update([src], cam, heightAt, tintAt, 4, -512, heightAt, undefined, undefined, { cacheEpoch: 2, coarse: true })
      expect(pools.cacheHits).toBe(10)
      expect(posBuf.version).toBeGreaterThan(v3)
    } finally {
      pools.dispose()
    }
  })

  it('bypasses stationary cache when any pool vertex touches water so moving shorelines stay live', () => {
    const pools = new GroundPools(4)
    try {
      const obj = new T.Object3D()
      const pose = LAMP_POSES.buggy
      obj.position.set(0, pose.restHeight - pose.y + 1, 0)
      obj.updateMatrixWorld(true)
      const src: PoolSource = { object: obj, pose, size: 1, strength: 0.45, local: true }
      const cam = new T.Vector3(0, 3, 5)
      // Sloping beach dipping below water level y = 0 ahead of the vehicle.
      const bedAt = (_x: number, z: number) => Math.max(-2, 1 + z * 0.1)
      const waterAt = (x: number, z: number) => Math.max(bedAt(x, z), 0)
      const tintAt = (_x: number, _z: number, out: { r: number; g: number; b: number }) => { out.r = 0.25; out.g = 0.2; out.b = 0.14 }

      pools.update([src], cam, waterAt, tintAt, 4, -512, bedAt, undefined, undefined, { cacheEpoch: 1, coarse: true })
      pools.update([src], cam, waterAt, tintAt, 4, -512, bedAt, undefined, undefined, { cacheEpoch: 1, coarse: true })
      expect(pools.drawn).toBe(1)
      expect(pools.cacheHits).toBe(0)
    } finally {
      pools.dispose()
    }
  })

  it('cuts moving-frame vertices, height queries, and tint queries dramatically on Minimal curved dunes while preserving Low..Ultra 2 m refinement', () => {
    const coarsePools = new GroundPools(4)
    const fullPools = new GroundPools(4)
    try {
      const pose = LAMP_POSES.buggy
      const obj = new T.Object3D()
      // Diagonal heading across curved Desert-like dunes (worst case for axis-aligned AABB).
      obj.position.set(14, duneHeight(14, -22) + pose.restHeight - pose.y, -22)
      obj.rotation.set(0, Math.PI * 0.25, 0)
      obj.updateMatrixWorld(true)
      const src: PoolSource = { object: obj, pose, size: 1, strength: 0.5, local: true }
      const cam = new T.Vector3(18, obj.position.y + 3, -18)

      let coarseHeights = 0, coarseTints = 0
      let fullHeights = 0, fullTints = 0
      const tint = (x: number, z: number, out: { r: number; g: number; b: number }) => {
        const rock = x + z > 0 ? 0.18 : 0.36
        out.r = rock; out.g = rock * 0.8; out.b = rock * 0.55
      }

      coarsePools.update(
        [src], cam,
        (x, z) => { coarseHeights++; return duneHeight(x, z) },
        (x, z, out) => { coarseTints++; tint(x, z, out) },
        4, -512, undefined, undefined, undefined, { cacheEpoch: 1, coarse: true },
      )
      fullPools.update(
        [src], cam,
        (x, z) => { fullHeights++; return duneHeight(x, z) },
        (x, z, out) => { fullTints++; tint(x, z, out) },
        4, -512, undefined, undefined, undefined, { cacheEpoch: 1, coarse: false },
      )

      expect(coarsePools.drawn).toBe(1)
      expect(fullPools.drawn).toBe(1)
      // Full (Low..Ultra) still refines curved dunes to 2 m pitch; Minimal stays at 4 m cell pitch.
      expect(minEdgeStep(fullPools)).toBeCloseTo(2, 4)
      expect(minEdgeStep(coarsePools)).toBeCloseTo(4, 4)

      // Massive moving-frame reduction on Minimal: >75% fewer vertices, >70% fewer heights, >95% fewer tint lookups.
      expect(coarsePools.lastVertexCount).toBeLessThan(fullPools.lastVertexCount * 0.25)
      expect(coarseHeights).toBeLessThan(fullHeights * 0.30)
      expect(coarseTints).toBe(3)
      expect(fullTints).toBeGreaterThan(100)

      // Every point along the lit driving road (5..42 m ahead and +/-25% spread sideways) remains covered.
      const fwdX = -Math.sin(Math.PI * 0.25), fwdZ = -Math.cos(Math.PI * 0.25)
      const sideX = -fwdZ, sideZ = fwdX
      for (const dist of [6, 14, 24, 34, 42]) {
        for (const frac of [-0.35, 0, 0.35]) {
          const px = obj.position.x + fwdX * dist + sideX * dist * frac
          const pz = obj.position.z + fwdZ * dist + sideZ * dist * frac
          const py = poolHeightAt(coarsePools, px, pz)
          expect(Number.isFinite(py), `coarse pool covers dist=${dist} frac=${frac}`).toBe(true)
        }
      }
    } finally {
      coarsePools.dispose()
      fullPools.dispose()
    }
  })

  it('EffectWorld at Minimal (gfx=0) caches stationary frames and invalidates on terrain regenerate and look change', () => {
    params.set(qualityLevel.def.id, 0)
    headlightsEnabled.value = false

    const systems: System[] = []
    const scene = new T.Scene()
    scene.userData.headlightLevel = 1
    const camera = new T.PerspectiveCamera()
    camera.position.set(0, 4, 10)
    camera.updateMatrixWorld(true)
    const object = new T.Group()
    object.position.set(0, duneHeight(0, 0) + LAMP_POSES.buggy.restHeight, 0)
    object.updateMatrixWorld(true)
    scene.add(object)

    const game = {
      scene,
      camera,
      frames: 1,
      renderer: { toneMappingExposure: 1 },
      add(s: System) { systems.push(s); return s },
      remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
    } as unknown as Game

    let regenCb: (() => void) | null = null
    let lookIdx = 1
    let surfaceCalls = 0
    const terrain = {
      size: 1024,
      renderCellSize: 4,
      iceSurfaceLevel: -Infinity,
      lookIndex: () => lookIdx,
      heightAt: (x: number, z: number) => duneHeight(x, z),
      renderHeightAt: (x: number, z: number) => duneHeight(x, z),
      surfaceAt: () => { surfaceCalls++; return 'sand' },
      liquidKindAt: () => null,
      liquidHeightAt: () => -Infinity,
      normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
      onRegenerate: (cb: () => void) => { regenCb = cb; return () => { regenCb = null } },
    } as unknown as Terrain

    const vehicle = {
      kind: 'buggy',
      object,
      body: { translation: () => object.position, linvel: () => ({ x: 0, y: 0, z: 0 }) },
      prevPos: new T.Vector3(),
      currPos: new T.Vector3(),
      input: { x: 0, y: 0, z: 0, brakes: false, special: false },
      colors: { accent: '#40c0ff' },
      wheelsGrounded: 4,
      wingsOpen: false,
      landedThisStep: false,
      landingImpact: 0,
      zorbed: false,
    } as unknown as Vehicle

    const detach = attachVehicleEffects(game, terrain, vehicle, { local: true })
    try {
      const world = systems[0] as unknown as { update(dt: number): void; pools: GroundPools }
      // Frame 1 (1 s dt so coneFade reaches 1): builds coarse pool with 3 beam-axis surfaceAt samples.
      world.update(1)
      expect(world.pools.drawn).toBe(1)
      expect(surfaceCalls).toBe(3)
      expect(world.pools.cacheHits).toBe(0)

      // Frames 2..6 stationary: zero surfaceAt calls and 5 cache hits.
      surfaceCalls = 0
      for (let i = 0; i < 5; i++) world.update(0.016)
      expect(surfaceCalls).toBe(0)
      expect(world.pools.cacheHits).toBe(5)

      // Terrain regenerate callback invalidates the pool cache immediately.
      expect(regenCb).not.toBeNull()
      regenCb!()
      world.update(0.016)
      expect(surfaceCalls).toBe(3)
      expect(world.pools.cacheHits).toBe(5)

      // Look index change invalidates the pool cache immediately.
      surfaceCalls = 0
      lookIdx = 2
      world.update(0.016)
      expect(surfaceCalls).toBe(3)
      expect(world.pools.cacheHits).toBe(5)
    } finally {
      detach()
    }
  })
})
