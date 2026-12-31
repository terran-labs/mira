import { expect, it } from 'vitest'
import { CHASE_STAND } from '../../src/core/chaseStand'
import { bearingAt, readArrivalView } from '../../src/world/terrain/arrivalView'
import type { HeightSampler } from '../../src/world/terrain/sampler'

// A low rise across the whole forward view hides the valley without ever reaching the wall angle.
// The other half of the pad overlooks open country. No lake, road or landmark leads towards the rise.
it('faces open country when the designed view ends at a bare crest (#1104)', () => {
  const sampler = {
    data: {
      size: 2048, roads: [], trees: new Float32Array(), layout: { volcano: { x: 0, z: 300 } },
      lava: { rivers: [], pools: [], lake: null },
    },
    heightAt: (_x: number, z: number) => 100 + CHASE_STAND.up * Math.max(0, 1 - Math.abs(z + 18) / 12),
  } as unknown as HeightSampler
  const view = readArrivalView(sampler, 0, 0, 0)
  expect(bearingAt(view, 0).closed).toBe(false)
  expect(view.kept).toBe(false)
  // The buggy can see past the crest on at least half of the new view.
  let open = 0
  for (const side of [-.3, -.15, 0, .15, .3]) {
    const dz = -Math.cos(view.heading + side), eyeZ = CHASE_STAND.behind * Math.cos(view.heading)
    if (dz >= 0 || eyeZ + dz * 60 > -6) open++
  }
  expect(open).toBeGreaterThanOrEqual(3)
  expect(readArrivalView(sampler, 0, 0, 0).heading).toBe(view.heading)

  // Give the same rise a visible subject. The first choice now stands.
  sampler.data.trees = new Float32Array([-4, 100, -40, 2, 0, 0, 100, -42, 2, 0, 4, 100, -44, 2, 0])
  expect(readArrivalView(sampler, 0, 0, 0).kept).toBe(true)
})
