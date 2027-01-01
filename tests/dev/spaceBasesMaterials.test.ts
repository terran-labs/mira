import { Color } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { paintOf } from '../world/basePaint'
import {
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
  OPAQUE_ARCH_ROLES,
  SPACE_BASE_FINISH,
} from '../../src/world/architecture/meshBuilder'

describe('Solar Lab merged architecture material', () => {
  it('keeps the finish on the intended faces from close drive to distant orbit', () => {
    const plan = buildArrivalCourtPlan(0, 42, () => 0)
    for (const lod of [0, 3] as const) {
      const built = buildSpaceBaseGeometry(plan, lod, false)
      const merged = buildMergedSolidBuffer(built)
      try {
        const paint = paintOf(merged)
        expect(merged.getAttribute('aPaint').count).toBe(merged.getAttribute('position').count)
        expect(built.meshes.deck.positions.length).toBeGreaterThan(0)

        let cursor = 0
        for (const role of OPAQUE_ARCH_ROLES) {
          const count = built.meshes[role].positions.length / 3
          const expected = role === 'deck' ? SPACE_BASE_FINISH.concrete
            : role === 'shell' ? SPACE_BASE_FINISH.shell
              : role === 'trim' ? SPACE_BASE_FINISH.trim : SPACE_BASE_FINISH.plain
          const wears = Array.from({ length: count }, (_, i) => paint(cursor + i)), color = new Color(plan.palette[role])
          expect(wears.every(v => v.finish === expected)).toBe(true)
          // The colour a palette names, as near as anybody could see.
          expect(wears.every(v => (['r', 'g', 'b'] as const).every(c => Math.abs(v[c] - color[c]) < 0.004))).toBe(true)
          if (role === 'deck') {
            expect(wears.every(v => v.surface[1] === 0)).toBe(true)
          }
          cursor += count
        }
      } finally {
        merged.dispose()
      }
    }
  })
})
