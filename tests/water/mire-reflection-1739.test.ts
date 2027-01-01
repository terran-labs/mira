import { expect, it } from 'vitest'
import { float, mix, vec3 } from 'three/tsl'
import { seaReflectionWeight } from '../../src/world/water/ssr'
import { LEAN_UNRES_NEAR } from '../../src/world/water/leanGlitter'
import { runShader } from '../lib/shaderSum'

it('a dark bank hit on rough sea leaves some filtered sky and a visible reflection', () => {
  const reflect = (confidence: number, variance: number) => runShader(() =>
    mix(vec3(.1, .8, .6), vec3(0), seaReflectionWeight(float(confidence), float(variance))))
  const sky = reflect(0, 0)
  expect(sky).toEqual([.1, .8, .6])
  expect(reflect(1, 0)).toEqual([0, 0, 0])
  for (const variance of [LEAN_UNRES_NEAR, 2 * LEAN_UNRES_NEAR, .1]) {
    expect(reflect(0, variance)).toEqual(sky)
    const full = reflect(1, variance)
    const edge = reflect(.5, variance)
    for (const [i, light] of full.entries()) {
      expect(light).toBeGreaterThan(0)
      expect(light).toBeLessThan(edge[i])
      expect(edge[i]).toBeLessThan(sky[i])
    }
  }
})
