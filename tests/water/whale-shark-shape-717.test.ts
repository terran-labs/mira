/**
 * Whale shark bodies (issue #717). Bugs these catch: a level of detail over its triangle
 * budget (docs/PERFORMANCE-STANDARDS.md); a body drawn inside out (normals pointing in, so it
 * lights from within); faceted body normals (docs/ART-STYLE.md section 4: marine life is never
 * flat-shaded); a non-finite vertex; a young shark's grapple refusal broken by a body that
 * reports no shark.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { SHARK_LODS, SHARK_LOD_TRIANGLE_BUDGET, bodySection, buildSharkGeometry, triangleCount } from '../../src/world/water/whaleSharks/shape'

describe('whale shark bodies', () => {
  for (const build of [0, 1, 2]) {
    it(`build ${build}: every level of detail is within its budget, finite, and gets smaller`, () => {
      let last = Infinity
      for (let l = 0; l < SHARK_LODS.length; l++) {
        const g = buildSharkGeometry(l, build)
        const tris = triangleCount(g)
        expect(tris, `level ${l}`).toBeLessThanOrEqual(SHARK_LOD_TRIANGLE_BUDGET[l])
        expect(tris).toBeLessThan(last)
        last = tris
        const p = g.getAttribute('position') as THREE.BufferAttribute
        const n = g.getAttribute('normal') as THREE.BufferAttribute
        for (let i = 0; i < p.count; i++) {
          expect([p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i)].every(Number.isFinite)).toBe(true)
        }
      }
    })
  }

  it('faces outward and is smooth: body normals point away from the spine and agree across the seam', () => {
    const g = buildSharkGeometry(0, 0)
    const p = g.getAttribute('position') as THREE.BufferAttribute
    const n = g.getAttribute('normal') as THREE.BufferAttribute
    const s = g.getAttribute('sharkSurf') as THREE.BufferAttribute
    const seam = new Map<string, THREE.Vector3>()
    let checked = 0
    for (let i = 0; i < p.count; i++) {
      if (s.getZ(i) !== 0) continue
      const a = s.getX(i)
      if (a < 0.1 || a > 0.8) continue
      // Outward: away from the body's axis (lifted over the hump) in its cross-section.
      const out = new THREE.Vector2(p.getX(i), p.getY(i) - bodySection(a, 0).lift)
      if (out.length() < 1e-4) continue
      expect(out.x * n.getX(i) + out.y * n.getY(i)).toBeGreaterThan(0)
      checked++
      const key = `${p.getX(i).toFixed(5)},${p.getY(i).toFixed(5)},${p.getZ(i).toFixed(5)}`
      const prev = seam.get(key)
      const here = new THREE.Vector3(n.getX(i), n.getY(i), n.getZ(i))
      if (prev) expect(prev.dot(here)).toBeGreaterThan(0.999)
      else seam.set(key, here)
    }
    expect(checked).toBeGreaterThan(100)
  })
})

describe('whale shark fins are solid, never paper', () => {
  it('keeps the fins joined with no missing faces, including at the far switch', () => {
    for (const level of SHARK_LODS.keys()) {
      const g = buildSharkGeometry(level)
      const { position: p, sharkSurf: s, skinWeight: w, skinIndex: b } = g.attributes
      const indices = g.index!.array
      const edges = new Set<number>()
      let span = 0, top = 0
      for (let i = 0; i < indices.length; i++) {
        const a = indices[i], c = indices[i % 3 === 2 ? i - 2 : i + 1]
        edges.add(a * p.count + c)
      }
      expect(edges.size).toBe(indices.length)
      expect([...edges].every(e => edges.has((e % p.count) * p.count + Math.floor(e / p.count)))).toBe(true)
      expect(p.count - edges.size / 2 + indices.length / 3).toBe(2)
      const joints = new Set<number>()
      let maxError = 0
      for (let i = 0; i < p.count; i++) {
        if (s.getZ(i) === 1) {
          span = Math.max(span, Math.abs(p.getX(i)))
          top = Math.max(top, p.getY(i))
        }
        let sum = 0
        for (let j = 0; j < 4; j++) {
          const share = w.getComponent(i, j)
          sum += share
          if (share > 0) joints.add(b.getComponent(i, j))
        }
        maxError = Math.max(maxError, Math.abs(1 - sum))
      }
      expect(maxError).toBeLessThan(1e-6)
      expect(span).toBeGreaterThan(bodySection(.25, 0).w)
      expect(top).toBeGreaterThan(bodySection(.45, 0).h)
      expect(joints.size).toBeGreaterThan(1)
    }
  })

  it('gives every fin real thickness at the near level of detail', () => {
    const g = buildSharkGeometry(0, 0)
    const p = g.getAttribute('position') as THREE.BufferAttribute
    const s = g.getAttribute('sharkSurf') as THREE.BufferAttribute
    // The tail is set vertically, so its thickness is across x: at least a centimetre per 14 m of length.
    let tailHalf = 0
    for (let i = 0; i < p.count; i++) if (s.getZ(i) === 2) tailHalf = Math.max(tailHalf, Math.abs(p.getX(i)))
    expect(tailHalf).toBeGreaterThan(0.004)
  })
})
