// The terrain shade map sent to the GPU as changed 32x32 tiles on WebGPU
// (src/world/weather/terrainShade.ts TerrainShade.upload). Bugs it catches: a changed shadow tile
// left unsent (stale terrain or fog shade), a tile written from the wrong texels or to the wrong
// origin, sending the whole 512 KB map on incremental sweeps when most of the map is open sunlit
// ground, or breaking Three's full-texture uploads on WebGL 2.
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Param } from '../../shared/params'
import { SHADE_CELLS, createTerrainShade, landShadow } from '../../src/world/weather/terrainShade'

const size = 2048
const cells = SHADE_CELLS
const fullBytes = cells * cells * 8

// One localized volcano cone on a broad plain: typical Archipelago / Volcanic shadow coverage
// where only a fraction of the 256x256 map changes between consecutive sun steps.
function makeTerrain() {
  let heightScale = 1
  const listeners = new Set<() => void>()
  return {
    size,
    heightAt(x: number, z: number) {
      const r2 = (x + 260) * (x + 260) + (z - 180) * (z - 180)
      return heightScale * 140 * Math.exp(-r2 / (2 * 95 * 95)) + 12
    },
    onRegenerate(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    regenerate(scale: number) {
      heightScale = scale
      for (const fn of listeners) fn()
    },
  }
}

const sun = (degrees: number, turn = 0.25) => {
  const e = (degrees * Math.PI) / 180
  return { x: Math.cos(e) * Math.cos(turn), y: Math.sin(e), z: Math.cos(e) * Math.sin(turn) }
}

/** GPU mirror of the 256x256 RGBA16F DataTexture, applying Three's full uploads and WebGPU tile writes. */
function gpuMirror(shade: ReturnType<typeof createTerrainShade>) {
  const tex = shade.map.value as THREE.DataTexture
  const gpu = new Uint8Array(fullBytes)
  const gpuTex = {} as GPUTexture
  let version = -1
  let made = false
  let partialBytes = 0
  let partialWrites = 0
  let fullUploads = 0

  const renderer = {
    backend: {
      isWebGPUBackend: true,
      has: (obj: object) => made && obj === tex,
      get: (obj: object) => (obj === tex ? { texture: gpuTex } : {}),
      device: {
        queue: {
          writeTexture(
            dest: { texture: GPUTexture; origin: { x: number; y: number } },
            src: ArrayBufferView,
            layout: { offset?: number; bytesPerRow: number; rowsPerImage?: number },
            extent: { width: number; height: number },
          ) {
            expect(dest.texture).toBe(gpuTex)
            expect(layout.bytesPerRow).toBe(extent.width * 8)
            expect(dest.origin.x + extent.width).toBeLessThanOrEqual(cells)
            expect(dest.origin.y + extent.height).toBeLessThanOrEqual(cells)
            const bytes = new Uint8Array(src.buffer, src.byteOffset + (layout.offset ?? 0), src.byteLength - (layout.offset ?? 0))
            const rowBytes = extent.width * 8
            for (let r = 0; r < extent.height; r++) {
              const dstOff = ((dest.origin.y + r) * cells + dest.origin.x) * 8
              gpu.set(bytes.subarray(r * layout.bytesPerRow, r * layout.bytesPerRow + rowBytes), dstOff)
            }
            partialBytes += extent.width * extent.height * 8
            partialWrites++
          },
        },
      },
    },
  }

  const frame = () => {
    shade.upload(renderer)
    if (tex.version !== version) {
      version = tex.version
      const data = shade.state.data
      gpu.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      fullUploads++
      made = true
    }
  }

  return {
    gpu,
    frame,
    stats: () => ({ partialBytes, partialWrites, fullUploads }),
    expectExact() {
      const data = shade.state.data
      const cpu = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      expect(Buffer.compare(Buffer.from(gpu), Buffer.from(cpu))).toBe(0)
    },
  }
}

afterEach(() => vi.restoreAllMocks())

describe('terrain shade WebGPU partial tile uploads', () => {
  it('keeps the GPU texture byte-exact across initial, incremental, idle, and regenerated sweeps while cutting upload bytes', () => {
    const was = landShadow.value
    let clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    ;(landShadow as Param<number>).value = 1

    const terrain = makeTerrain()
    const shade = createTerrainShade(terrain)
    const mirror = gpuMirror(shade)
    try {
      // Frame 0: initial whole sweep (Three creates and uploads the full 512 KB texture).
      shade.cast(sun(18, 0.25))
      mirror.frame()
      mirror.expectExact()
      expect(shade.sweeps).toBe(1)

      // Frame 1: activates WebGPU partial uploads without rewriting clean tiles.
      clock += 16
      shade.cast(sun(18, 0.25))
      mirror.frame()
      mirror.expectExact()

      const afterInit = mirror.stats()
      expect(afterInit.fullUploads).toBe(1)
      expect(afterInit.partialWrites).toBe(0)

      // Drive several incremental sun sweeps at mid-high sun (25 -> 35 deg) where shadows cover
      // only the volcano's flank.
      let deg = 24
      let incrementalSweeps = 0
      for (let f = 0; f < 160; f++) {
        clock += 20
        deg += 0.07
        const beforeSweeps = shade.sweeps
        shade.cast(sun(deg, 0.25 + f * 0.002))
        mirror.frame()
        mirror.expectExact()
        if (shade.sweeps > beforeSweeps) incrementalSweeps++
      }
      expect(incrementalSweeps).toBeGreaterThanOrEqual(4)

      const afterInc = mirror.stats()
      // No additional Three full-texture uploads after initialization.
      expect(afterInc.fullUploads).toBe(1)
      expect(afterInc.partialWrites).toBeGreaterThan(0)
      // Sparse shadows must upload strictly less than half the bandwidth of full 512 KB sweeps.
      expect(afterInc.partialBytes).toBeLessThan(incrementalSweeps * fullBytes * 0.5)

      // Settle any in-flight staged sweep at the final sun angle, then verify idle frames write nothing.
      const finalTurn = 0.25 + 159 * 0.002
      for (let f = 0; f < 30; f++) {
        clock += 20
        shade.cast(sun(deg, finalTurn))
        mirror.frame()
        mirror.expectExact()
      }
      expect(shade.state.sweeping).toBe(false)
      expect(shade.state.blend).toBe(1)

      const beforeIdleWrites = mirror.stats().partialWrites
      for (let f = 0; f < 30; f++) {
        clock += 20
        shade.cast(sun(deg, finalTurn))
        mirror.frame()
        mirror.expectExact()
      }
      expect(mirror.stats().partialWrites).toBe(beforeIdleWrites)

      // Terrain regeneration performs a whole sweep and updates the GPU texture in one write.
      const writesBeforeRegen = mirror.stats().partialWrites
      terrain.regenerate(1.4)
      clock += 20
      shade.cast(sun(deg, finalTurn))
      mirror.frame()
      mirror.expectExact()
      expect(mirror.stats().fullUploads).toBe(1)
      expect(mirror.stats().partialWrites).toBe(writesBeforeRegen + 1)
    } finally {
      shade.dispose()
      ;(landShadow as Param<number>).value = was
    }
  })

  it('falls back to Three full-texture uploads on WebGL 2', () => {
    const was = landShadow.value
    let clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    ;(landShadow as Param<number>).value = 1

    const terrain = makeTerrain()
    const shade = createTerrainShade(terrain)
    const tex = shade.map.value as THREE.DataTexture
    try {
      expect(shade.upload({ backend: { isWebGPUBackend: false } })).toBe(false)
      shade.cast(sun(15, 0.2))
      const v1 = tex.version
      expect(shade.upload({ backend: { isWebGPUBackend: false } })).toBe(false)

      // Advance sun enough to finish an incremental sweep.
      for (let f = 0; f < 40; f++) {
        clock += 25
        shade.cast(sun(16 + f * 0.05, 0.25))
        shade.upload({ backend: { isWebGPUBackend: false } })
      }
      expect(shade.sweeps).toBeGreaterThanOrEqual(2)
      expect(tex.version).toBeGreaterThan(v1)
    } finally {
      shade.dispose()
      ;(landShadow as Param<number>).value = was
    }
  })
})
