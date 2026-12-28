import { expect, it } from 'vitest'
import { behindBoughs, boughsOf, type Stood } from '../../src/world/terrain/conifers/boughs'
import { CONIFER_VARIANTS } from '../../src/world/terrain/conifers/coniferVariants'
import { coniferVariants } from '../../src/world/terrain/conifers/coniferForest'

// The black bears' link opened with a fir's boughs across the whole picture, because every tree was taken for one round crown:
// a lens behind a fir passed for free, and one in the open beside a bare pine did not (27 December 2026, #1065).
it('says a fir hides what stands behind it, and a bare pine or an open meadow does not', () => {
  const near = (d: number) => d
  const hidden = (form: string, from: [number, number], to: [number, number]) => {
    const { base, detail } = coniferVariants()[CONIFER_VARIANTS.findIndex(one => one.form === form)], boughs = boughsOf(base, detail)
    let sum = 0
    for (let turn = 0; turn < 12; turn++) {
      const tree: Stood = { x: 0, y: -.4, z: 0, yaw: turn * Math.PI / 6, girth: 1, height: 1, boughs }
      sum += behindBoughs([tree], { x: from[0], y: 1.2, z: from[1] }, { x: to[0], y: .7, z: to[1] }, near) / 12
    }
    return sum
  }
  // Past the trunk on one side of it, 1.5 m off: right through the crown.
  expect(hidden('fir', [-7, 1.5], [7, 1.5])).toBeGreaterThan(.6)
  expect(hidden('hemlock', [-7, 1.5], [7, 1.5])).toBeGreaterThan(.6)
  expect(hidden('sierraPine', [-7, 1.5], [7, 1.5])).toBeLessThan(.1)
  expect(hidden('fir', [-7, 6.5], [7, 6.5])).toBe(0)
  // No tree lets anybody look through its trunk.
  expect(hidden('sierraPine', [-7, 0], [7, 0])).toBe(1)
})
