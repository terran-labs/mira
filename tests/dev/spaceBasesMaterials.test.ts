import { describe, expect, it } from 'vitest'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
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
        const finish = merged.getAttribute('aFinish')
        const surface = merged.getAttribute('aSurface')
        expect(finish.count).toBe(merged.getAttribute('position').count)
        expect(surface.count).toBe(finish.count)
        expect(built.meshes.deck.positions.length).toBeGreaterThan(0)

        let cursor = 0
        for (const role of OPAQUE_ARCH_ROLES) {
          const count = built.meshes[role].positions.length / 3
          const expected = role === 'deck' ? SPACE_BASE_FINISH.concrete
            : role === 'shell' ? SPACE_BASE_FINISH.shell
              : role === 'trim' ? SPACE_BASE_FINISH.trim : SPACE_BASE_FINISH.plain
          const assignedToRole = Array.from({ length: count }, (_, i) => finish.getX(cursor + i))
          expect(assignedToRole.every(value => value === expected)).toBe(true)
          if (role === 'deck') {
            expect(Array.from({ length: count }, (_, i) => surface.getY(cursor + i)).every(value => value === 0)).toBe(true)
          }
          cursor += count
        }
      } finally {
        merged.dispose()
      }
    }
  })
})
