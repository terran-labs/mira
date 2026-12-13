/**
 * Waterline surface geometry, triangle weight parity, lens lifecycle and shader safety invariants.
 */
import * as THREE from 'three/webgpu'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clipmapIndices } from '../../src/world/water/clipmap'
import { cellTriangle, cellTriangleWeights, setLensCamera, setLensPlane, syncLensPatchForTest, updateDrawnSea } from '../../src/world/water/drawnSurface'
import { waterDetail } from '../../src/world/water/params'
import { VISUAL_DETAIL_MAX, cpuDetailHeight, mxPerlin3D } from '../../src/world/water/seaDetail'
import { surfacingDrops } from '../../shared/previewParams'
import { Waterline, waterLensDripSeconds, waterLensDrops } from '../../src/world/water/waterline'
import { presetFor, type QualityLevel } from '../../src/core/quality'

describe('drawn surface', () => {
  it('picks the same triangle of each cell as the clipmap draws', () => {
    const cells = 16, h = cells / 2, row = cells + 1
    const index = clipmapIndices(cells, 0, 0, false)
    const vertex = (i: number): [number, number] => [(i % row) - h, Math.floor(i / row) - h]
    const key = (t: [number, number][]) => t.map(([x, z]) => `${x},${z}`).sort().join(' ')
    let seed = 3
    const r = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
    for (let t = 0; t < index.length; t += 3) {
      const tri = [vertex(index[t]), vertex(index[t + 1]), vertex(index[t + 2])]
      const ix = Math.min(...tri.map((p) => p[0])), iz = Math.min(...tri.map((p) => p[1]))
      const local = tri.map(([x, z]) => [x - ix, z - iz] as [number, number])
      const cu = local.reduce((s, p) => s + p[0], 0) / 3 + (r() - 0.5) * 0.1
      const cv = local.reduce((s, p) => s + p[1], 0) / 3 + (r() - 0.5) * 0.1
      expect(key(cellTriangle(ix, iz, cu, cv)), `cell ${ix},${iz}`).toBe(key(local))
    }
  })

  it('interpolates the 3 active triangle corners identically to the 4-corner rule', () => {
    let seed = 17
    const r = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
    const key = (t: [number, number][]) => t.map(([x, z]) => `${x},${z}`).sort().join(' ')
    for (let n = 0; n < 200; n++) {
      const ix = Math.floor((r() - 0.5) * 40), iz = Math.floor((r() - 0.5) * 40)
      const u = r(), v = r()
      const h00 = r(), h10 = r(), h01 = r(), h11 = r()
      const grid: Record<string, number> = { '0,0': h00, '1,0': h10, '0,1': h01, '1,1': h11 }
      const odd = (((ix + iz) % 2) + 2) % 2 === 1
      const expected = odd
        ? u + v < 1
          ? h00 + u * (h10 - h00) + v * (h01 - h00)
          : h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11)
        : v > u
          ? h00 + u * (h11 - h01) + v * (h01 - h00)
          : h00 + u * (h10 - h00) + v * (h11 - h10)
      const { corners, weights } = cellTriangleWeights(ix, iz, u, v)
      expect(key(corners)).toBe(key(cellTriangle(ix, iz, u, v)))
      expect(weights[0] + weights[1] + weights[2]).toBeCloseTo(1, 12)
      for (const w of weights) {
        expect(w).toBeGreaterThanOrEqual(-1e-12)
        expect(w).toBeLessThanOrEqual(1 + 1e-12)
      }
      const actual = corners.reduce((sum, [cx, cz], i) => sum + grid[`${cx},${cz}`] * weights[i], 0)
      expect(actual).toBeCloseTo(expected, 12)
    }
  })

  it('defaults water.lensDrops to off across all quality levels while preserving manual activation', () => {
    expect(waterLensDrops.def.default).toBe(0)
    for (const level of [0, 1, 2, 3, 4, 5] as QualityLevel[]) {
      expect(presetFor(level)['water.lensDrops'], `level ${level}`).toBe(0)
    }

    const scene = new THREE.Scene()
    const wl = new Waterline(scene)
    const cam = new THREE.PerspectiveCamera(60, 0.46, 0.25, 2000)
    const tint = new THREE.Color(0x2fc4bd)
    const previousSurfacing = surfacingDrops.value
    const prevDrops = waterLensDrops.value
    const prevDrip = waterLensDripSeconds.value
    try {
      surfacingDrops.value = 0
      // With default water.lensDrops (0), surfacing shows no run-off sheet away from the crossing.
      cam.position.set(0, -0.5, 0)
      cam.updateMatrixWorld()
      wl.update(cam, 0, 'water', tint, 0.016, 0, 0, 0)
      cam.position.set(0, 5, 0)
      cam.updateMatrixWorld()
      wl.update(cam, 0, 'water', tint, 0.05, 0, 0, 0)
      expect(wl.mesh.visible).toBe(false)

      // Enabling water.lensDrops explicitly restores the surfacing drip lifecycle cleanly.
      waterLensDrops.value = 1
      waterLensDripSeconds.value = 1.5
      cam.position.set(0, -0.5, 0)
      cam.updateMatrixWorld()
      wl.update(cam, 0, 'water', tint, 0.016, 1, 0, 0)
      cam.position.set(0, 5, 0)
      cam.updateMatrixWorld()
      wl.update(cam, 0, 'water', tint, 0.1, 0, 0, 0)
      expect(wl.mesh.visible).toBe(true)

      // Advance past water.lensDripSeconds: sheet hides cleanly.
      for (let i = 0; i < 16; i++) wl.update(cam, 0, 'water', tint, 0.1, 0, 0, 0)
      expect(wl.mesh.visible).toBe(false)
    } finally {
      surfacingDrops.value = previousSurfacing
      waterLensDrops.value = prevDrops
      waterLensDripSeconds.value = prevDrip
      wl.dispose()
    }
  })

  it('keeps smoothstep bounds strictly ascending in waterline and underwater shaders', () => {
    const files = [
      'src/world/water/drawnSurface.ts',
      'src/world/water/seaDetail.ts',
      'src/world/water/waterline.ts',
      'src/world/water/underwater.ts',
    ]
    const root = resolve(import.meta.dirname, '../..')
    for (const rel of files) {
      const src = readFileSync(resolve(root, rel), 'utf8')
      expect(src).not.toMatch(/smoothstep\(\s*feather\s*,\s*feather\.negate\(\)/)
      for (const m of src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g)) {
        expect(Number(m[1]), `${rel}: ${m[0]}`).toBeLessThan(Number(m[2]))
      }
    }
  })

  it('keeps mxPerlin3D deterministic, finite, and bounded within [-1, 1]', () => {
    const samples: number[] = []
    for (let i = -12; i <= 12; i++) {
      const x = i * 0.37 - 1.25
      const y = i * 0.61 + 2.5
      const z = i * 0.19 - 0.75
      const a = mxPerlin3D(x, y, z)
      const b = mxPerlin3D(x, y, z)
      expect(Number.isFinite(a)).toBe(true)
      expect(a).toBe(b)
      expect(a).toBeGreaterThanOrEqual(-1)
      expect(a).toBeLessThanOrEqual(1)
      samples.push(a)
    }
    const min = Math.min(...samples), max = Math.max(...samples)
    expect(max - min).toBeGreaterThan(0.1)
    expect(Number.isFinite(mxPerlin3D(0, 0, 0))).toBe(true)
    expect(Number.isFinite(mxPerlin3D(-3, 7, -1))).toBe(true)
  })

  it('bounds cpuDetailHeight within VISUAL_DETAIL_MAX and honours detail toggle and 80 m fade', () => {
    const detail = waterDetail as { value: boolean }
    const prevDetail = detail.value
    try {
      detail.value = true
      for (let i = 0; i < 40; i++) {
        const vx = (i - 20) * 1.3
        const vz = (i - 15) * 1.7
        const h = cpuDetailHeight(vx, vz, 0, 0, 0.5, i * 0.25)
        expect(Number.isFinite(h)).toBe(true)
        expect(Math.abs(h)).toBeLessThanOrEqual(VISUAL_DETAIL_MAX + 1e-12)
      }
      expect(cpuDetailHeight(85, 0, 0, 0, 0.5, 4.2)).toBe(0)
      detail.value = false
      expect(cpuDetailHeight(1.5, 2.5, 0, 0, 0.5, 4.2)).toBe(0)
    } finally {
      detail.value = prevDetail
    }
  })

  // Bug (#563): unshoaled detailLift in syncPatch left a 4..10 cm waterline gap in shallow shore water,
  // and missing fov/aspect cache keys left near-plane patch bounds stale on zoom or resize.
  it('shoals detailLift with shoalVal, invalidates on fov/aspect change, and populates +1 corner bounds (#563)', () => {
    const detail = waterDetail as { value: boolean }
    const prevDetail = detail.value
    const cam = new THREE.PerspectiveCamera(45, 1.0, 0.35, 2000)
    cam.position.set(12.3, 0.1, -8.7)
    cam.updateMatrixWorld()
    try {
      detail.value = true
      setLensPlane(false)
      setLensCamera(cam)

      const cell = 0.5

      // 1. With zero swell (components = []), wind detailLift is non-zero at shoal = 1.0,
      // collapses to exact sea level at shoal = 0, and scales linearly at shoal = 0.4.
      updateDrawnSea({ level: 1.5, components: [], shoal: 1.0, lensDepth: 1.2, cell, near: true, liquid: 'water' })
      const deepDetail = syncLensPatchForTest({ frameId: 1, camera: cam })
      const [bMinX, bMinZ, endX, endZ] = deepDetail.bounds
      let maxDetail = 0
      const deepGrid: number[][] = []
      for (let gz = bMinZ; gz <= endZ; gz++) {
        const row: number[] = []
        for (let gx = bMinX; gx <= endX; gx++) {
          const d = deepDetail.heightAt(gx, gz) - 1.5
          row.push(d)
          if (Math.abs(d) > maxDetail) maxDetail = Math.abs(d)
        }
        deepGrid.push(row)
      }
      expect(maxDetail).toBeGreaterThan(1e-3)

      updateDrawnSea({ level: 1.5, components: [], shoal: 0, lensDepth: 0.1, cell, near: true, liquid: 'water' })
      const atShore = syncLensPatchForTest({ frameId: 2, camera: cam })
      for (let gz = bMinZ; gz <= endZ; gz++) {
        for (let gx = bMinX; gx <= endX; gx++) {
          expect(atShore.heightAt(gx, gz)).toBeCloseTo(1.5, 10)
        }
      }

      updateDrawnSea({ level: 1.5, components: [], shoal: 0.4, lensDepth: 1.2, cell, near: true, liquid: 'water' })
      const shallow = syncLensPatchForTest({ frameId: 3, camera: cam })
      for (let gz = bMinZ; gz <= endZ; gz++) {
        for (let gx = bMinX; gx <= endX; gx++) {
          expect(shallow.heightAt(gx, gz) - 1.5).toBeCloseTo(deepGrid[gz - bMinZ][gx - bMinX] * 0.4, 6)
        }
      }

      // 3. +1 corner bounds: bounds cover [floor((cam-r)/cell)-ox .. min(8, ceil((cam+r)/cell)-ox + 1)].
      const expectedBounds = (fov: number, aspect: number): [number, number, number, number] => {
        const invCell = 1 / cell
        const ox = Math.floor(cam.position.x * invCell) - 4
        const oz = Math.floor(cam.position.z * invCell) - 4
        const tanHalf = Math.tan((fov * Math.PI) / 360)
        const r = cam.near * Math.sqrt(1 + tanHalf * tanHalf * (1 + aspect * aspect))
        const minX = Math.max(0, Math.floor((cam.position.x - r) * invCell) - ox)
        const maxX = Math.min(8, Math.ceil((cam.position.x + r) * invCell) - ox)
        const minZ = Math.max(0, Math.floor((cam.position.z - r) * invCell) - oz)
        const maxZ = Math.min(8, Math.ceil((cam.position.z + r) * invCell) - oz)
        return [minX, minZ, Math.min(8, maxX + 1), Math.min(8, maxZ + 1)]
      }
      expect(shallow.bounds).toEqual(expectedBounds(45, 1.0))

      // 4. Changing fov and aspect on a stationary camera with the same frame/time re-bakes bounds and band.
      cam.fov = 95
      cam.aspect = 2.4
      const wider = syncLensPatchForTest({ frameId: 3, camera: cam })
      expect(wider.bounds).toEqual(expectedBounds(95, 2.4))
      expect(wider.bounds[2] - wider.bounds[0]).toBeGreaterThan(shallow.bounds[2] - shallow.bounds[0])
      expect(wider.band[1] - wider.band[0]).toBeGreaterThan(shallow.band[1] - shallow.band[0])
    } finally {
      detail.value = prevDetail
      setLensCamera(null)
      updateDrawnSea({ level: 0, components: [], shoal: 0, cell: 1, near: false, liquid: 'water' })
    }
  })
})
