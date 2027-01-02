/**
 * Fire tall conifer impostor silhouette continuity (#2139).
 *
 * Fire's umbrella-canopy araucaria has broad layered parasol tiers. When its impostor atlas baked
 * its outer ring dead level (0°) and clamped negative camera elevations to 0.02, approaching
 * drivers saw six thin flat shelves with sky between them (covering under half the crown).
 *
 * These tests verify the geometry and projection invariants:
 * - the shifted spherical-cap octahedral map round-trips cleanly across every cell and stays finite
 *   at the poles and steep upward angles, with an orthonormal camera basis above and below horizon;
 * - no ring of the atlas sits flat at the horizon (0°), while the outer ring looks up from driver
 *   height and inner rings cover overhead flight;
 * - at driver approach distances (both 3-view desktop and 2-view phone) and aerial angles, the
 *   impostor preserves the near conifer's full crown silhouette without shelf collapse.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { attribute } from 'three/tsl'
import { IMPOSTOR_GRID, impostorGeometry, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import {
  FIRE_IMPOSTOR_DROP,
  fireFrameBasis,
  fireImpostorCoord,
  fireImpostorDir,
  fireImpostorMaterial,
} from '../../src/world/terrain/fireFlora/fireImpostor'
import { grow, seatFireTree } from '../../src/world/terrain/fireFlora/plants'
import { fireSurface } from '../../src/world/terrain/fireFlora/surface'
import { lodDitherKeep } from '../../src/world/lod/lodFadeNode'
import { lodLevelMesh } from '../../src/world/lod/lodInstances'
import { validateShaderMesh } from '../lib/shaderScope'

const N = IMPOSTOR_GRID

function rasterizeCell(geo: THREE.BufferGeometry, d: THREE.Vector3, centerY: number, radius: number, size: number) {
  const { right, up } = fireFrameBasis(d)
  const pos = geo.getAttribute('position'), idx = geo.index!
  const buf = new Float32Array(size * size)
  const proj = (i: number) => {
    const x = pos.getX(i), y = pos.getY(i) - centerY, z = pos.getZ(i)
    return [
      ((x * right.x + y * right.y + z * right.z) / (2 * radius) + 0.5) * size,
      ((x * up.x + y * up.y + z * up.z) / (2 * radius) + 0.5) * size,
    ] as const
  }
  for (let t = 0; t < idx.count; t += 3) {
    const [ax, ay] = proj(idx.getX(t)), [bx, by] = proj(idx.getX(t + 1)), [cx, cy] = proj(idx.getX(t + 2))
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-9) continue
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(size - 1, Math.floor(Math.max(ax, bx, cx)))
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(size - 1, Math.floor(Math.max(ay, by, cy)))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - ax, dy = y + 0.5 - ay
        const u = (dx * (cy - ay) - dy * (cx - ax)) / area
        const v = (dy * (bx - ax) - dx * (by - ay)) / area
        if (u >= 0 && v >= 0 && u + v <= 1) buf[y * size + x] = 1
      }
    }
  }
  return buf
}

function sampleCell(buf: Float32Array, size: number, u: number, v: number): number {
  const fx = u * size - 0.5, fy = v * size - 0.5
  const x0 = Math.max(0, Math.min(size - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(size - 1, Math.floor(fy)))
  const x1 = Math.min(size - 1, x0 + 1), y1 = Math.min(size - 1, y0 + 1)
  const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0))
  return (buf[y0 * size + x0] * (1 - tx) + buf[y0 * size + x1] * tx) * (1 - ty)
       + (buf[y1 * size + x0] * (1 - tx) + buf[y1 * size + x1] * tx) * ty
}

describe('Fire tall conifer impostor elevation and silhouette (#2139)', () => {
  it('round-trips every atlas cell and keeps an orthonormal basis above and below horizon', () => {
    expect(FIRE_IMPOSTOR_DROP).toBeGreaterThan(0)
    for (let fy = 0; fy < N; fy++) {
      for (let fx = 0; fx < N; fx++) {
        const cx = fx / (N - 1), cy = fy / (N - 1)
        const d = fireImpostorDir(cx, cy)
        expect(d.length()).toBeCloseTo(1, 6)
        const [ex, ey] = fireImpostorCoord(d)
        expect(ex, `cell (${fx},${fy}) x`).toBeCloseTo(cx, 6)
        expect(ey, `cell (${fx},${fy}) y`).toBeCloseTo(cy, 6)

        // Outer rim looks up from below horizon; inner rings stay above horizon; no ring sits flat at 0°.
        const onRim = fx === 0 || fx === N - 1 || fy === 0 || fy === N - 1
        if (onRim) expect(d.y, `rim (${fx},${fy}) below horizon`).toBeLessThan(-0.15)
        else expect(d.y, `inner (${fx},${fy}) above horizon`).toBeGreaterThan(0.15)

        const { right, up } = fireFrameBasis(d)
        expect(right.length()).toBeCloseTo(1, 6)
        expect(up.length()).toBeCloseTo(1, 6)
        expect(Math.abs(right.dot(up))).toBeLessThan(1e-6)
        expect(Math.abs(right.dot(d))).toBeLessThan(1e-6)
        expect(Math.abs(up.dot(d))).toBeLessThan(1e-6)
      }
    }

    // Extreme viewing angles (zenith, nadir, steep uphill) stay finite and inside [0, 1]^2.
    for (const dir of [
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, -1, 0),
      new THREE.Vector3(1, -4, 0).normalize(),
      new THREE.Vector3(-0.5, -0.8, 0.3).normalize(),
    ]) {
      const [x, y] = fireImpostorCoord(dir)
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(1)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(1)
      const { right, up } = fireFrameBasis(dir)
      expect(Math.abs(right.dot(up))).toBeLessThan(1e-6)
      expect(Math.abs(up.dot(dir))).toBeLessThan(1e-6)
    }
  })

  it('keeps the araucaria crown full at driver distances and intact from aerial views on desktop and phone', () => {
    const geo = grow('araucaria', 0, 802)
    seatFireTree(geo)
    geo.computeBoundingBox()
    const box = geo.boundingBox!
    const centerY = (box.min.y + box.max.y) / 2
    const pos = geo.getAttribute('position'), idx = geo.index!
    let radius = 0
    for (let i = 0; i < pos.count; i++) {
      radius = Math.max(radius, Math.hypot(pos.getX(i), pos.getY(i) - centerY, pos.getZ(i)))
    }

    const cellSize = 64
    const cellCache = new Map<number, Float32Array>()
    const getCell = (fx: number, fy: number) => {
      const key = fy * N + fx
      let buf = cellCache.get(key)
      if (!buf) {
        buf = rasterizeCell(geo, fireImpostorDir(fx / (N - 1), fy / (N - 1)), centerY, radius, cellSize)
        cellCache.set(key, buf)
      }
      return buf
    }

    const compare = (camPos: THREE.Vector3, views: 2 | 3) => {
      const W = 96, H = 96
      const center = new THREE.Vector3(0, centerY, 0)
      const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 500)
      cam.position.copy(camPos)
      cam.lookAt(center)
      cam.updateMatrixWorld()
      cam.updateProjectionMatrix()
      const mvp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
      const invMvp = mvp.clone().invert()

      const real = new Uint8Array(W * H)
      const v = new THREE.Vector3()
      const proj = (i: number) => {
        v.fromBufferAttribute(pos, i).applyMatrix4(mvp)
        return [(v.x * 0.5 + 0.5) * W, (v.y * 0.5 + 0.5) * H] as const
      }
      for (let t = 0; t < idx.count; t += 3) {
        const [ax, ay] = proj(idx.getX(t)), [bx, by] = proj(idx.getX(t + 1)), [cx, cy] = proj(idx.getX(t + 2))
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if (Math.abs(area) < 1e-9) continue
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.floor(Math.max(ax, bx, cx)))
        const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.floor(Math.max(ay, by, cy)))
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const dx = x + 0.5 - ax, dy = y + 0.5 - ay
            const u = (dx * (cy - ay) - dy * (cx - ax)) / area
            const v2 = (dy * (bx - ax) - dx * (by - ay)) / area
            if (u >= 0 && v2 >= 0 && u + v2 <= 1) real[y * W + x] = 1
          }
        }
      }

      const d = camPos.clone().sub(center).normalize()
      const [px, py] = fireImpostorCoord(d)
      const gx = Math.max(0, Math.min(N - 1, px * (N - 1))), gy = Math.max(0, Math.min(N - 1, py * (N - 1)))
      const c0x = Math.min(N - 2, Math.floor(gx)), c0y = Math.min(N - 2, Math.floor(gy))
      const fx = Math.max(0, Math.min(1, gx - c0x)), fy = Math.max(0, Math.min(1, gy - c0y))
      const upper = fx + fy > 1
      const cellA = upper ? [c0x + 1, c0y + 1] : [c0x, c0y]
      const cellB = [c0x + 1, c0y], cellC = [c0x, c0y + 1]
      const wA = upper ? fx + fy - 1 : 1 - fx - fy
      const wB = upper ? 1 - fy : fx
      const wC = upper ? 1 - fx : fy

      let taps: { cell: number[]; w: number }[]
      if (views === 3) {
        taps = [{ cell: cellA, w: wA }, { cell: cellB, w: wB }, { cell: cellC, w: wC }]
      } else {
        const dropA = wA < wB && wA < wC, dropB = !dropA && wB <= wA && wB < wC
        const first = dropA ? cellB : cellA, second = dropA || dropB ? cellC : cellB
        const w1 = dropA ? wB : wA, w2 = dropA || dropB ? wC : wB
        const dropped = dropA ? wA : dropB ? wB : wC
        const fw = Math.max(1e-5, w1 - dropped), sw = Math.max(1e-5, w2 - dropped)
        const t = fw / (fw + sw)
        const w = t * t * t * (t * (t * 6 - 15) + 10)
        taps = [{ cell: first, w }, { cell: second, w: 1 - w }]
      }

      const { right, up } = fireFrameBasis(d)
      const normal = new THREE.Vector3().crossVectors(right, up).normalize()
      const imp = new Uint8Array(W * H)
      const rayPt = new THREE.Vector3(), rayDir = new THREE.Vector3()
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          rayPt.set((x + 0.5) / W * 2 - 1, (y + 0.5) / H * 2 - 1, 0.5).applyMatrix4(invMvp)
          rayDir.copy(rayPt).sub(camPos).normalize()
          const denom = rayDir.dot(normal)
          if (Math.abs(denom) < 1e-6) continue
          const tHit = center.clone().sub(camPos).dot(normal) / denom
          if (tHit <= 0) continue
          const hit = camPos.clone().addScaledVector(rayDir, tHit).sub(center)
          const u = hit.dot(right) / (2 * radius) + 0.5
          const vCoord = hit.dot(up) / (2 * radius) + 0.5
          if (u < 0 || u > 1 || vCoord < 0 || vCoord > 1) continue
          let alpha = 0
          for (const tap of taps) alpha += sampleCell(getCell(tap.cell[0], tap.cell[1]), cellSize, u, vCoord) * tap.w
          if (alpha >= 0.5) imp[y * W + x] = 1
        }
      }

      let rMinY = H, rMaxY = -1
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (real[y * W + x]) { if (y < rMinY) rMinY = y; if (y > rMaxY) rMaxY = y }
      }
      const crownStart = Math.floor(rMinY + (rMaxY - rMinY) * 0.48)
      let cInter = 0, cUnion = 0, crC = 0, ciC = 0
      for (let y = crownStart; y <= rMaxY; y++) {
        for (let x = 0; x < W; x++) {
          const a = real[y * W + x], b = imp[y * W + x]
          if (a) crC++; if (b) ciC++
          if (a && b) cInter++; if (a || b) cUnion++
        }
      }
      return { crownCov: ciC / Math.max(1, crC), crownIou: cInter / Math.max(1, cUnion) }
    }

    try {
      const checks: [string, THREE.Vector3, number, number][] = [
        ['driver 15 m', new THREE.Vector3(15, 2.2, 0), 0.85, 0.78],
        ['driver 18 m diagonal', new THREE.Vector3(17, 2.2, 6), 0.85, 0.78],
        ['driver 25 m', new THREE.Vector3(24, 2.2, 7), 0.85, 0.75],
        ['uphill approach', new THREE.Vector3(19, -3.5, 5), 0.85, 0.78],
        ['jet +30°', new THREE.Vector3(22, 20.4, 12), 0.75, 0.72],
        ['rey +65°', new THREE.Vector3(10, 31.1, 6), 0.70, 0.70],
      ]
      for (const [label, camPos, minCov, minIou] of checks) {
        for (const views of [3, 2] as const) {
          const { crownCov, crownIou } = compare(camPos, views)
          expect(crownCov, `${label} (${views}-view) crown coverage`).toBeGreaterThanOrEqual(minCov)
          expect(crownIou, `${label} (${views}-view) crown IoU`).toBeGreaterThanOrEqual(minIou)
        }
      }
    } finally {
      geo.dispose()
    }
  })

  it('compiles fireImpostorMaterial cleanly on desktop and mobile after elevation remap', () => {
    const map = new THREE.DataTexture(new Uint8Array([40, 210, 165, 255]), 1, 1)
    for (const mobile of [false, true]) {
      const { material, flatLight } = fireSurface(map, mobile, new THREE.Vector3(0.4, 0.7, 0.5).normalize())
      const baked = {
        color: map,
        normal: map,
        variants: [{ radius: 7.1, halfWidth: 7.1, centerY: 5.35, col: 0, row: 0 }],
        cols: 1,
        rows: 1,
        frame: 128,
      } as unknown as ImpostorAtlas
      const farGeo = lodLevelMesh(impostorGeometry(1), material, 1, 'far', { tinted: false }).mesh.geometry
      const uniforms = { near: { value: 0 }, band: { value: 1 }, worldSize: { value: 2048 }, far: { value: 900 } }
      const keep = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
      const farMat = fireImpostorMaterial(baked, uniforms, mobile ? 2 : 3, keep, flatLight)
      expect(validateShaderMesh(new THREE.Mesh(farGeo, farMat)), `mobile=${mobile}`).toEqual([])
      farMat.dispose()
      farGeo.dispose()
      material.dispose()
    }
    map.dispose()
  })
})
