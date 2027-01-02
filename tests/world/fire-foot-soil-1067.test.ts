/**
 * A Fire tree's foot on Fire's brown soil (#1067).
 *
 * The bug this catches: the foot knew only the glass under the soil, so a tree in brown earth stood on a grey blue hem.
 */
import { afterAll, expect, it, vi } from 'vitest'
import { float, vec3 } from 'three/tsl'
import { fireGround } from '../../src/world/terrain/fireGround'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { runShader } from '../lib/shaderSum'

/** The ground's shared noise held still, so its graph can be worked out. */
vi.mock('../../src/core/shaderF16', async (load) => {
  const real = await load<typeof import('../../src/core/shaderF16')>()
  const { float: number } = await import('three/tsl')
  return { ...real, useShaderF16: () => false, fastNoise3: () => number(0) }
})

const ground = createTerrainMaterial()
ground.setLook(0, false, false, 1e6)
ground.setSea(0)
afterAll(() => { ground.dispose() })

const none = float(0), level = vec3(0, 1, 0), place = vec3(40, 30, 60)
/** The colour of a foot where `soil` of the ground is earth, 0 to 1, as the atlas holds it. */
const foot = (soil: number) => runShader(() => ground.footGround(place, {
  height: float(30), normal: level, rock: none, occlusion: float(1), cavity: none, canopy: float(soil),
}, { fire: true }))
/** The soil the ground draws there, close up under a crown, before its photographs. */
const earth = runShader(() => fireGround(none, none, none, none, none, none, none, float(0.025), float(1),
  { at: place, distance: none, litter: float(1), normal: level, shade: none }).colour)

it('is the colour of the soil the ground draws', () => {
  // The sun moves the ground's own soil by 8 percent at most.
  foot(1).forEach((v, i) => expect(Math.abs(v / earth[i] - 1)).toBeLessThan(0.1))
})

it('is brown on soil, and keeps the cool colour of glass where there is none', () => {
  const [red, , blue] = foot(1), glass = foot(0)
  expect(red).toBeGreaterThan(blue * 1.3)
  expect(glass[2]).toBeGreaterThan(glass[0])
})

it('changes by nothing on ground too thin in soil to hold a root', () => {
  // `soil` in fireGround.ts is none below 0.19.
  foot(0.15).forEach((v, i) => expect(v).toBeCloseTo(foot(0)[i], 6))
})
