import { describe, expect, it } from 'vitest'
import {
  SUNKEN_KIND,
  SUNKEN_KIND_HEIGHT,
  SUNKEN_KIND_RADIUS,
  buildSunkenShape,
} from '../../src/world/terrain/sunkenStructures'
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
})
