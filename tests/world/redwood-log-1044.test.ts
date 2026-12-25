import { expect, it } from 'vitest'
import '../../src/world/terrain/conifers/rawGeometry'
import { CONIFER_VARIANTS, growVariant } from '../../src/world/terrain/conifers/coniferVariants'
import { REDWOOD_LOG } from '../../src/world/terrain/forestKinds'

it('keeps visible fallen redwood roots and splinters inside the shapes a car hits', () => {
  const { axisY, half, radius, rootAt, rootRadius } = REDWOOD_LOG
  const logs = CONIFER_VARIANTS.filter(v => v.form === 'redwoodLog')
  expect(logs.length).toBeGreaterThan(0)
  for (const log of logs) {
    const { base, detail, far } = growVariant(log, true)
    for (const mesh of [base, detail, far]) {
      if (!mesh) continue
      const p = mesh.getAttribute('position')
      let excess = 0
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i) - axisY, z = p.getZ(i)
        const trunk = Math.hypot(Math.max(0, Math.abs(x) - half), y, z) - radius
        const roots = Math.hypot(x - rootAt, y, z) - rootRadius
        excess = Math.max(excess, Math.min(trunk, roots))
      }
      mesh.dispose()
      // Allow a centimetre for rounding and small bark irregularities.
      expect(excess, `log seed ${log.seed}, metres outside collision`).toBeLessThanOrEqual(0.01)
    }
  }
})
