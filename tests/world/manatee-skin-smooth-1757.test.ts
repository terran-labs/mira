import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import { DERMAL_ROTATIONS } from '../../src/world/creatures/dermalDetail'
import { FAMILY_BONES, lengths, manateeBody, manateeSkeleton } from '../../src/world/creatures/mireFauna/manateeBody'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'

const ROOT = resolve(__dirname, '../..')

describe('Mire manatee smooth analytical dermal shader & zero grid invariants (#1757)', () => {
  it('uses exact orthonormal non-axis-aligned 3D octave rotation matrices in dermalDetail', () => {
    expect(DERMAL_ROTATIONS.length).toBe(3)
    for (const m of DERMAL_ROTATIONS) {
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          const dot = m[i][0] * m[j][0] + m[i][1] * m[j][1] + m[i][2] * m[j][2]
          expect(dot).toBeCloseTo(i === j ? 1 : 0, 10)
        }
        // None of the rotated lattice axes should align with world X, Y, or Z.
        const maxComp = Math.max(Math.abs(m[i][0]), Math.abs(m[i][1]), Math.abs(m[i][2]))
        expect(maxComp).toBeLessThan(0.95)
      }
    }
  })

  it('contains zero dFdx/dFdy/fwidth bump hacks and zero Cartesian sin*cos pebble grids in dermalDetail and manatees', () => {
    for (const rel of ['src/world/creatures/dermalDetail.ts', 'src/world/creatures/mireFauna/manatees.ts']) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(src).not.toMatch(/\.dFdx\s*\(/)
      expect(src).not.toMatch(/\.dFdy\s*\(/)
      expect(src).not.toMatch(/\.fwidth\s*\(/)
      expect(src).not.toMatch(/sin\([^)]+\)\s*\.\s*mul\(\s*cos\(/)
    }

    // Underwater caustics and Mire biofilm must use smooth interpolated normalWorld.y when
    // geometry has normals so curved underwater creatures never show flat-triangle caustic quads (#1757).
    const uw = readFileSync(resolve(ROOT, 'src/world/water/underwater.ts'), 'utf8')
    expect(uw).toContain("builder.hasGeometryAttribute?.('normal')")
    expect(uw).toContain('normalWorld.y')
  })

  it('keeps manateeBody vertex paint free of vertex-Nyquist high-frequency trig noise', () => {
    const src = readFileSync(resolve(ROOT, 'src/world/creatures/mireFauna/manateeBody.ts'), 'utf8')
    const paintMatch = src.match(/function paint\([\s\S]*?\n\}/)
    expect(paintMatch).not.toBeNull()
    const paintBody = paintMatch![0]
    expect(paintBody).not.toMatch(/\bsin\s*\(/)
    expect(paintBody).not.toMatch(/\bcos\s*\(/)

    // Verify built adult LOD 0 trunk vertex colors vary smoothly between connected vertices (no Nyquist blotches).
    const top = new T.Group(), far = new T.Group(), batch = new FaunaBatch()
    const mother = manateeSkeleton(0)
    const mat = new T.MeshStandardMaterial()
    top.add(far, mother.root)
    batch.standIn(top, mat, mat, false, FAMILY_BONES)
    drain(manateeBody(batch, far, mother, false))
    batch.build(top, mat, mat, false)
    try {
      const mesh = top.children.find((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh && m.name.includes('near coat'))
      expect(mesh).toBeDefined()
      const pos = mesh!.geometry.attributes.position
      const col = mesh!.geometry.attributes.color
      const idx = mesh!.geometry.index!
      // Sample mid-trunk triangles (x between -0.2 and +0.6 in root frame, excluding eye/whisker features).
      let maxDelta = 0
      let checked = 0
      for (let t = 0; t < idx.count; t += 3) {
        const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2)
        const ax = pos.getX(a), bx = pos.getX(b), cx = pos.getX(c)
        if (ax < -0.2 || ax > 0.6 || bx < -0.2 || bx > 0.6 || cx < -0.2 || cx > 0.6) continue
        for (const [u, v] of [[a, b], [b, c], [c, a]]) {
          const dr = Math.abs(col.getX(u) - col.getX(v))
          const dg = Math.abs(col.getY(u) - col.getY(v))
          const db = Math.abs(col.getZ(u) - col.getZ(v))
          maxDelta = Math.max(maxDelta, dr, dg, db)
          checked++
        }
      }
      expect(checked).toBeGreaterThan(500)
      expect(maxDelta).toBeLessThan(0.04)
      expect(lengths.length).toBe(4)
    } finally {
      batch.dispose()
      mat.dispose()
    }
  })
})
