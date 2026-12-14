/**
 * Wave 43C (#151): Buggy boot CPU optimizations.
 *
 * Verifies:
 *  1. Direct Loop limit pass + typed-array edge hashing in `src/vehicles/buggygen/cage/subdivide.ts`:
 *     exact geometric parity (`maxDelta < 1e-6`) with `applyStencil(loopStep(..., true).stencil, pos)`
 *     on `cage250` AND on synthetic cages covering smooth, crease, semi-sharp, corner, boundary,
 *     role-border, non-manifold, and isolated vertices.
 *  2. Conservative `Surface.nearBox` + bounded `Surface.ray` pre-filtering in `surface.ts`,
 *     `canopy.ts`, and `sockets.ts`: exact bit-for-bit parity (`maxDelta === 0`) against brute-force
 *     Moller-Trumbore across all canopy, seatLamp, and ductLamp rays on `cage250`.
 *  3. Cached `distantBuggyBody` (mid + far) geometry in `buggyGeometry.ts` + safe shared disposal
 *     in `MiraBuggySkin.ts`: shared folded `BufferGeometry` across instances, live per-instance
 *     colors, independent lazy copy-on-write wing deployment, and disposing one skin never disposes
 *     the shared cached geometry used by another skin.
 */
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { data as cage250Data } from '../../src/vehicles/buggygen/cage/cage250'
import { buildBody, fullCage } from '../../src/vehicles/buggygen/cage/generator'
import { applyStencil, loopStep, subdivide, type Cage } from '../../src/vehicles/buggygen/cage/subdivide'
import { Surface, type Hit, type V3 } from '../../src/vehicles/buggygen/parts/surface'
import { buildCanopy, CANOPY_STATIONS, CANOPY_TAIL } from '../../src/vehicles/buggygen/parts/canopy'
import { buildSockets, DUCT_LAMP, LAMP, seatLamp } from '../../src/vehicles/buggygen/parts/sockets'
import { distantBuggyBody } from '../../src/vehicles/skins/buggyGeometry'
import { isSharedGeometry, mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'

/** Naive reference Moller-Trumbore ray cast over all triangles (zero spatial filtering). */
function bruteForceRay(tris: Float32Array, o: V3, d: V3, max = Infinity): Hit | undefined {
  let best = max, bestI = -1
  for (let i = 0; i < tris.length; i += 9) {
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2]
    const e1x = tris[i + 3] - ax, e1y = tris[i + 4] - ay, e1z = tris[i + 5] - az
    const e2x = tris[i + 6] - ax, e2y = tris[i + 7] - ay, e2z = tris[i + 8] - az
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x
    const det = e1x * px + e1y * py + e1z * pz
    if (det > -1e-12 && det < 1e-12) continue
    const invDet = 1 / det
    const tvx = o[0] - ax, tvy = o[1] - ay, tvz = o[2] - az
    const u = (tvx * px + tvy * py + tvz * pz) * invDet
    if (u < 0 || u > 1) continue
    const qx = tvy * e1z - tvz * e1y, qy = tvz * e1x - tvx * e1z, qz = tvx * e1y - tvy * e1x
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * invDet
    if (v < 0 || u + v > 1) continue
    const s = (e2x * qx + e2y * qy + e2z * qz) * invDet
    if (s >= 0 && s < best) { best = s; bestI = i }
  }
  if (bestI < 0) return undefined
  const ax = tris[bestI], ay = tris[bestI + 1], az = tris[bestI + 2]
  const e1x = tris[bestI + 3] - ax, e1y = tris[bestI + 4] - ay, e1z = tris[bestI + 5] - az
  const e2x = tris[bestI + 6] - ax, e2y = tris[bestI + 7] - ay, e2z = tris[bestI + 8] - az
  const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x
  const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
  const invNl = 1 / nl
  return {
    point: [o[0] + d[0] * best, o[1] + d[1] * best, o[2] + d[2] * best],
    normal: [nx * invNl, ny * invNl, nz * invNl],
  }
}

function maxDelta(a: ArrayLike<number>, b: ArrayLike<number>): number {
  expect(a.length).toBe(b.length)
  let m = 0
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i])
    if (d > m) m = d
  }
  return m
}

describe('Wave 43C: Buggy boot CPU optimizations (#151)', () => {
  it('subdivide direct limit pass matches loopStep(..., limit=true) stencil within 1e-6 on cage250', () => {
    const cage = fullCage(cage250Data)
    const fast = subdivide(cage, 1, true)

    // Reference path: explicit loopStep(false) -> applyStencil -> loopStep(true) -> applyStencil
    let pos: Float32Array = Float32Array.from(cage.positions)
    const step1 = loopStep(pos.length / 3, cage.faces, cage.tags, cage.creases, false, cage.sharpness)
    pos = applyStencil(step1.stencil, pos)
    const stepLimit = loopStep(pos.length / 3, step1.faces, step1.tags, step1.creases, true, step1.sharpness)
    const refPos = applyStencil(stepLimit.stencil, pos)

    expect(fast.positions.length).toBe(refPos.length)
    expect(fast.faces).toEqual(step1.faces)
    expect(fast.tags).toEqual(step1.tags)
    expect(maxDelta(fast.positions, refPos)).toBeLessThan(1e-6)
  })

  it('subdivide direct limit pass matches stencil on semi-sharp creases, corners, role borders, non-manifold, and isolated verts', () => {
    // Construct a small cage exercising every branch:
    // - Open boundary edges & interior smooth vertices
    // - Role border between face 0 (tag 0) and face 1 (tag 1)
    // - Fractional semi-sharp crease (0.4) at s === 2 and s === 3
    // - Non-manifold edge (shared by 3 faces: 0, 1, and extra fin 4)
    // - Isolated vertex (vertex 7 with k === 0)
    const cage: Cage = {
      positions: [
        0, 0, 0,       // 0: centre
        1, 0, 0,       // 1
        0.5, 0.9, 0.1, // 2
        -0.5, 0.9, 0,  // 3
        -1, 0, 0.1,    // 4
        -0.5, -0.8, 0, // 5
        0.5, -0.8, 0.2,// 6
        9, 9, 9,       // 7: isolated
        0.5, 0.4, 1.0, // 8: non-manifold fin tip
      ],
      faces: [
        0, 1, 2,
        0, 2, 3,
        0, 3, 4,
        0, 4, 5,
        0, 5, 6,
        0, 6, 1,
        0, 1, 8, // 3rd face on edge (0, 1) -> non-manifold
      ],
      tags: [0, 1, 0, 0, 0, 0, 0],
      creases: [0, 3, 0, 4, 0, 5],
      sharpness: [0.4, 0.6, 0.5],
    }

    for (const levels of [0, 1] as const) {
      const fast = subdivide(cage, levels, true)
      let pos: Float32Array = Float32Array.from(cage.positions)
      let faces: Uint32Array = Uint32Array.from(cage.faces)
      let tags: Uint8Array = Uint8Array.from(cage.tags)
      let creases: Uint32Array = Uint32Array.from(cage.creases)
      let sharpness: Float32Array = Float32Array.from(cage.sharpness!)
      for (let l = 0; l < levels; l++) {
        const st = loopStep(pos.length / 3, faces, tags, creases, false, sharpness)
        pos = applyStencil(st.stencil, pos); faces = st.faces; tags = st.tags; creases = st.creases; sharpness = st.sharpness!
      }
      const refLimit = loopStep(pos.length / 3, faces, tags, creases, true, sharpness)
      const refPos = applyStencil(refLimit.stencil, pos)

      expect(maxDelta(fast.positions, refPos)).toBeLessThan(1e-6)
      // Isolated vertex stays put
      expect(fast.positions[7 * 3]).toBe(9)
      expect(fast.positions[7 * 3 + 1]).toBe(9)
      expect(fast.positions[7 * 3 + 2]).toBe(9)
    }
  })

  it('Surface.nearBox and bounded Surface.ray match brute-force Moller-Trumbore bit-for-bit across canopy and lamp rays', () => {
    const bodyPieces = buildBody(cage250Data, 1)
    const surface = Surface.from(bodyPieces.map(p => p.geometry))
    try {
      // 1. Canopy rays (full detail = 15 rings x 2 sides + nose + tail)
      const tailZ = (z: number) => {
        const end = CANOPY_STATIONS[CANOPY_STATIONS.length - 1][0]
        return z <= CANOPY_TAIL.from ? z : CANOPY_TAIL.from + (z - CANOPY_TAIL.from) * (CANOPY_TAIL.reach - CANOPY_TAIL.from) / (end - CANOPY_TAIL.from)
      }
      const canopySub = surface.nearBox(-0.62, 0.35, -0.89, 0.62, 1.4, 1.04)
      expect(canopySub.tris.length).toBeLessThan(surface.tris.length * 0.5)
      for (const s of CANOPY_STATIONS) {
        const z = tailZ(s[0])
        for (const x of [s[1] * 0.97, -s[1] * 0.97]) {
          const o: V3 = [x, s[2] + 0.4, z]
          const d: V3 = [0, -1, 0]
          const ref = bruteForceRay(surface.tris, o, d, 0.6)
          const fast = canopySub.ray(o, d, 0.6)
          const fullFast = surface.ray(o, d, 0.6)
          expect(fast).toEqual(ref)
          expect(fullFast).toEqual(ref)
        }
      }

      // 2. seatLamp rays (both sides)
      for (const side of [1, -1]) {
        const cx = LAMP.seat[0] * side, cy = LAMP.seat[1]
        const rx = LAMP.rx * 1.15, rz = LAMP.rz * 1.15
        const lampSub = surface.nearBox(cx - rx - 1e-4, cy - rz - 1e-4, -4, cx + rx + 1e-4, cy + rz + 1e-4, 4)
        expect(lampSub.tris.length).toBeLessThan(surface.tris.length * 0.1)
        for (let k = 0; k < 12; k++) {
          const a = (2 * Math.PI * k) / 12
          const o: V3 = [cx + rx * Math.cos(a), cy + rz * Math.sin(a), -4]
          const ref = bruteForceRay(surface.tris, o, [0, 0, 1], 8)
          const fast = lampSub.ray(o, [0, 0, 1], 8)
          expect(fast).toEqual(ref)
        }
        expect(seatLamp(surface, side)).toBeDefined()
      }

      // 3. ductLamp rays (both sides)
      const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
      const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
      const unit3 = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
      for (const side of [1, -1]) {
        const n = unit3([DUCT_LAMP.axis[0] * side, DUCT_LAMP.axis[1], DUCT_LAMP.axis[2]])
        const maj = unit3([DUCT_LAMP.major[0] * side, DUCT_LAMP.major[1], DUCT_LAMP.major[2]])
        const dmn = dot3(maj, n)
        const u = unit3([maj[0] - n[0] * dmn, maj[1] - n[1] * dmn, maj[2] - n[2] * dmn])
        const w = cross3(n, u)
        const c: V3 = [DUCT_LAMP.centre[0] * side, DUCT_LAMP.centre[1], DUCT_LAMP.centre[2]]
        const negN: V3 = [-n[0], -n[1], -n[2]]
        const hx = DUCT_LAMP.a * 0.9 * Math.abs(u[0]) + DUCT_LAMP.b * 0.9 * Math.abs(w[0]) + 0.2 * Math.abs(n[0]) + 1e-4
        const hy = DUCT_LAMP.a * 0.9 * Math.abs(u[1]) + DUCT_LAMP.b * 0.9 * Math.abs(w[1]) + 0.2 * Math.abs(n[1]) + 1e-4
        const hz = DUCT_LAMP.a * 0.9 * Math.abs(u[2]) + DUCT_LAMP.b * 0.9 * Math.abs(w[2]) + 0.2 * Math.abs(n[2]) + 1e-4
        const ductSub = surface.nearBox(c[0] - hx, c[1] - hy, c[2] - hz, c[0] + hx, c[1] + hy, c[2] + hz)
        expect(ductSub.tris.length).toBeLessThan(surface.tris.length * 0.05)
        for (let k = 0; k <= 12; k++) {
          const r = k ? 0.9 : 0, a = (2 * Math.PI * (k % 12)) / 12
          const uScale = DUCT_LAMP.a * r * Math.cos(a), wScale = DUCT_LAMP.b * r * Math.sin(a)
          const o: V3 = [
            c[0] + u[0] * uScale + w[0] * wScale + n[0] * 0.2,
            c[1] + u[1] * uScale + w[1] * wScale + n[1] * 0.2,
            c[2] + u[2] * uScale + w[2] * wScale + n[2] * 0.2,
          ]
          expect(ductSub.ray(o, negN, 0.3)).toEqual(bruteForceRay(surface.tris, o, negN, 0.3))
        }
      }

      // 4. Verify buildCanopy & buildSockets produce valid non-empty geometries on the surface
      const canopy = buildCanopy(0, surface)
      const sockets = buildSockets(0, surface)
      expect(canopy[0].geometry.attributes.position.count).toBeGreaterThan(100)
      expect(sockets.pieces).toHaveLength(3)
      expect(sockets.shockTops).toHaveLength(4)
      for (const p of canopy) p.geometry.dispose()
      for (const p of sockets.pieces) p.geometry.dispose()
    } finally {
      for (const p of bodyPieces) p.geometry.dispose()
    }
  })

  it('caches distantBuggyBody template with independent cloned wing buffers, live colors, and safe MiraBuggySkin disposal', async () => {
    const bodyA = new THREE.Color(0x1144ff), accentA = new THREE.Color(0x00ffff)
    const bodyB = new THREE.Color(0xff2244), accentB = new THREE.Color(0xffee00)

    for (const far of [false, true]) {
      const g1 = distantBuggyBody(bodyA, accentA, far)
      const g2 = distantBuggyBody(bodyB, accentB, far)
      const m1 = g1.children[0] as THREE.Mesh
      const m2 = g2.children[0] as THREE.Mesh

      // Each instance receives an independent clone of the cached folded template so wing deformation
      // and disposal stay completely isolated while skipping hull/Box/Cylinder/mergeStatic rebuilds.
      expect(m1.geometry).not.toBe(m2.geometry)
      expect(isSharedGeometry(m1.geometry)).toBe(false)
      expect(m1.geometry.attributes.position.array).toEqual(m2.geometry.attributes.position.array)

      // Materials stay per-instance and keep live Color identity.
      expect(m1.material).not.toBe(m2.material)
      const s1 = mergedSurfaces.get(m1.material as THREE.Material)!
      const s2 = mergedSurfaces.get(m2.material as THREE.Material)!
      expect(s1[0].color).toBe(bodyA)
      expect(s2[0].color).toBe(bodyB)
      bodyA.set(0x22cc88)
      expect(s1[0].color.getHex()).toBe(0x22cc88)
      expect(s2[0].color.getHex()).toBe(0xff2244)
      bodyA.set(0x1144ff)

      // Deploying wings on g1 leaves g2 folded.
      g1.userData.setWings(1)
      expect(new THREE.Box3().setFromObject(g1).max.x).toBeCloseTo(7.9728508)
      expect(new THREE.Box3().setFromObject(g2).max.x).toBeLessThan(1.4)

      // Folding g1 back restores the folded silhouette.
      g1.userData.setWings(0)
      expect(new THREE.Box3().setFromObject(g1).max.x).toBeLessThan(1.4)

      m1.geometry.dispose()
      m2.geometry.dispose()
      ;(m1.material as THREE.Material).dispose()
      ;(m2.material as THREE.Material).dispose()
      for (const s of s1) s.dispose()
      for (const s of s2) s.dispose()
    }

    // Disposing MiraBuggySkin #1 leaves MiraBuggySkin #2's geometries and future instances intact.
    const skin1 = new MiraBuggySkin()
    const skin2 = new MiraBuggySkin()
    await Promise.all([skin1.ready, skin2.ready])
    const mid2 = skin2.object.getObjectByName('Box arm mid body')!.children[0] as THREE.Mesh
    const far2 = skin2.object.getObjectByName('Box arm silhouette')!.children[0] as THREE.Mesh

    const midDisposeSpy = vi.spyOn(mid2.geometry, 'dispose')
    const farDisposeSpy = vi.spyOn(far2.geometry, 'dispose')
    skin1.dispose()
    expect(midDisposeSpy).not.toHaveBeenCalled()
    expect(farDisposeSpy).not.toHaveBeenCalled()
    expect(mid2.geometry.attributes.position.count).toBeGreaterThan(0)
    expect(far2.geometry.attributes.position.count).toBeGreaterThan(0)

    midDisposeSpy.mockRestore()
    farDisposeSpy.mockRestore()
    skin2.dispose()
  })
})
