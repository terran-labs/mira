import { describe, expect, it } from 'vitest'
import { farHill } from '../../src/world/arch/farShade'
import { createTerrainShade, landShadowGround, landShadowStrength } from '../../src/world/weather/terrainShade'

// A world seen through an arch must be lit as the driver finds it on the other side. The hill's shade takes some of the
// light from below by day and none at night (#1842), so both sides have to agree on it.
describe('the light from below in a far hill\'s shade', () => {
  const key = [0.9, 0.3, 0]

  it('goes with the sun by day, and stays whole at night', () => {
    const day = farHill(key, 1, 1), night = farHill(key, 1, 0)
    expect(day[4] / day[0]).toBeCloseTo(landShadowGround.value / landShadowStrength.value, 6)
    expect(night[4]).toBe(0)
    expect(night.slice(0, 4)).toEqual(day.slice(0, 4))
  })

  it('is the share the game itself takes in full shade', () => {
    // A ridge across flat land, the sun low behind it.
    const ground = { size: 2048, heightAt: (x: number) => (Math.abs(x) < 60 ? 300 : 0), onRegenerate: () => () => {} }
    const shade = createTerrainShade(ground as unknown as Parameters<typeof createTerrainShade>[0])
    try {
      shade.cast({ x: key[0], y: key[1], z: key[2] }, 1, true)
      const left = shade.lightLeft({ x: -300, y: 0, z: 0 }), far = farHill([0.9, 0.3, 0].map(v => v / Math.hypot(0.9, 0.3)), 1, 1)
      expect(left.sun).toBeCloseTo(1 - far[0], 4)
      expect(left.ground).toBeCloseTo(1 - far[4], 4)
    } finally { shade.dispose() }
  })
})
