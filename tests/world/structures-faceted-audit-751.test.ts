/**
 * Constructed-scenery smooth-surface audit invariants (#751).
 *
 * Catches regressions back to flat-shaded low-poly primitives on the six
 * non-starship underwater structures and the three non-glow-worm sea-grotto
 * sanctums audited under issue #751.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  SUNKEN_KIND,
  SUNKEN_KIND_HEIGHT,
  SUNKEN_KIND_RADIUS,
  buildSunkenShape,
} from '../../src/world/terrain/sunkenStructures'
import {
  buildGrottoEasterEggGeometry,
  type GrottoEasterEggPlacement,
} from '../../src/world/terrain/caves/grottoEasterEggs'
import { expectSolid } from './solidChecks'

const UPGRADED_SUNKEN_KINDS = [
  ['ringGate', SUNKEN_KIND.ringGate],
  ['beacon', SUNKEN_KIND.beacon],
  ['ribs', SUNKEN_KIND.ribs],
  ['sunkenTemple', SUNKEN_KIND.sunkenTemple],
  ['hydroObservatory', SUNKEN_KIND.hydroObservatory],
  ['sporeSpire', SUNKEN_KIND.sporeSpire],
] as const

describe('constructed scenery smooth-surface audit (#751)', () => {
  it('builds all six non-starship sunken structures with smooth shared-vertex lofts inside their placement envelopes', () => {
    for (const [name, kind] of UPGRADED_SUNKEN_KINDS) {
      const shape = buildSunkenShape({ kind, seed: 17, look: 3 })
      expectSolid(shape, name)
      const tris = shape.index.length / 3
      const verts = shape.position.length / 3
      // Unshared flat-faceted lofts emit ~2.5 to 3.0 vertices per triangle; smooth lofts share ring vertices.
      expect(verts / tris, `${name} keeps smooth shared vertices (${verts}v / ${tris}t)`).toBeLessThan(1.5)
      expect(shape.top, `${name} stays inside vertical envelope`).toBeLessThanOrEqual(SUNKEN_KIND_HEIGHT[kind])
      let reach = 0
      for (let i = 0; i < shape.position.length; i += 3) {
        reach = Math.max(reach, Math.hypot(shape.position[i], shape.position[i + 2]))
      }
      expect(reach, `${name} stays inside horizontal envelope`).toBeLessThanOrEqual(SUNKEN_KIND_RADIUS[kind])
    }
  })

  it('builds smooth shared-normal stone basins, rings, and pearl orbs for grotto sanctums', () => {
    const basePlacement = {
      x: 0,
      y: -3.5,
      z: 0,
      localX: 0,
      localY: -3.5,
      localZ: 0,
      s: 40,
      t: 3,
      yaw: 0.4,
      plinthHeight: 4.5,
      maxHeight: 9.0,
      footprintRadius: 3.4,
      glowColor: [0.65, 0.9, 0.95] as [number, number, number],
      seed: 12345,
    }
    const cases: readonly { motif: GrottoEasterEggPlacement['motif']; maxVertsPerTri: number }[] = [
      { motif: 'pearl-basin', maxVertsPerTri: 1.2 },
      { motif: 'prismatic-geode', maxVertsPerTri: 1.8 },
      { motif: 'ancient-cairn', maxVertsPerTri: 1.6 },
    ]
    for (const { motif, maxVertsPerTri } of cases) {
      const geo = buildGrottoEasterEggGeometry({ ...basePlacement, motif })
      try {
        const pos = geo.getAttribute('position') as THREE.BufferAttribute
        const nor = geo.getAttribute('normal') as THREE.BufferAttribute
        const idx = geo.getIndex()
        expect(idx, `${motif} is indexed`).not.toBeNull()
        expect(idx!.array, `${motif} fits Uint16Array`).toBeInstanceOf(Uint16Array)
        const tris = idx!.count / 3
        expect(tris, `${motif} has geometry`).toBeGreaterThan(200)
        expect(pos.count / tris, `${motif} shares smooth vertices (${pos.count}v / ${tris}t)`).toBeLessThan(maxVertsPerTri)

        const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3()
        const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3(), vn = new THREE.Vector3()
        for (let i = 0; i < pos.count; i++) {
          expect(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i))).toBe(true)
          const nLen = Math.hypot(nor.getX(i), nor.getY(i), nor.getZ(i))
          expect(nLen, `${motif} unit normal ${i}`).toBeGreaterThan(0.95)
          expect(nLen, `${motif} unit normal ${i}`).toBeLessThan(1.05)
        }
        for (let t = 0; t < idx!.count; t += 3) {
          const ia = idx!.getX(t), ib = idx!.getX(t + 1), ic = idx!.getX(t + 2)
          va.fromBufferAttribute(pos, ia); vb.fromBufferAttribute(pos, ib); vc.fromBufferAttribute(pos, ic)
          fn.crossVectors(e1.subVectors(vb, va), e2.subVectors(vc, va))
          if (fn.lengthSq() < 1e-10) continue
          vn.set(
            nor.getX(ia) + nor.getX(ib) + nor.getX(ic),
            nor.getY(ia) + nor.getY(ib) + nor.getY(ic),
            nor.getZ(ia) + nor.getZ(ib) + nor.getZ(ic),
          )
          expect(fn.dot(vn), `${motif} tri ${t / 3} outward CCW`).toBeGreaterThan(0)
        }
      } finally {
        geo.dispose()
      }
    }
  })
})
