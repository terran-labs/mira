/**
 * The calm cliff wall (#830) belongs to worlds made since it.
 *
 * The bugs this catches: a saved world whose cliffs, and so its colliders, change shape under a
 * player who left a vehicle on one; and a calm wall that lifts off its neighbours or its own foot.
 */
import { expect, it } from 'vitest'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { ALPINE_OUTCROP_RECIPE } from '../../src/world/terrain/outcropRecipes'
import type { TerrainData } from '../../src/world/terrain/generate'

/** FNV-1a over the shell's vertices, to a tenth of a millimetre of a 1 m unit shell. */
const shellHash = (lod: number, calm: boolean): string => {
  const g = buildButtress(lod, { calm }), a = g.getAttribute('position').array
  let h = 0x811c9dc5
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ (Math.round(a[i] * 1e4) & 0xffff), 0x01000193)
  g.dispose()
  return (h >>> 0).toString(16)
}
/** From the code of v26.12.2309, whose every shell attribute the current code repeats exactly. */
const OLD_SHELLS = ['d4b3d911', 'd3b385b3', '4eaa4850', 'adce9bb5']
const world = (alpineCrests?: number) => ({ settings: { alpineCrests } }) as TerrainData
const shapeOf = (data: TerrainData) => ALPINE_OUTCROP_RECIPE.shapeOf!(data)

it('keeps the walls of every world made before the setting', () => {
  expect(shapeOf(world())).toBe(0)
  expect(shapeOf(world(0))).toBe(0)
  expect(shapeOf(world(1))).toBe(1)
  // The shells of v26.12.2309. Never change these: saved worlds collide with them.
  expect([0, 1, 2, 3].map(lod => shellHash(lod, false))).toEqual(OLD_SHELLS)
})

it('stands a calm wall on the same foot, closed and inside its own height', () => {
  const old = buildButtress(0).getAttribute('position'), calm = buildButtress(0, { calm: true }).getAttribute('position')
  expect(calm.count).toBe(old.count)
  for (let i = 0; i < calm.count; i++) {
    expect(Number.isFinite(calm.getX(i) + calm.getY(i) + calm.getZ(i))).toBe(true)
    expect(calm.getY(i)).toBeLessThanOrEqual(1)
    // Below the ground line nothing moved, so the buried skirt still meets the hill (#814).
    if (old.getY(i) <= -0.1) for (const v of ['getX', 'getY', 'getZ'] as const) expect(calm[v](i)).toBeCloseTo(old[v](i), 5)
  }
})
