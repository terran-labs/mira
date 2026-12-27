/**
 * Bug (#1067): a trunk is a sheet of bark rolled into a tube, and each of the two edges that meet took its light only
 * from the faces on its own side. The light broke there, and a pale line ran up the trunk of the Tropic and Fire tree
 * ferns, the Ember Harp and the Mire lantern.
 *
 * The trunk is found from the shape itself, not from what its builder says it drew, so a builder that leaves the step
 * out fails too.
 */
import { Vector3, type BufferGeometry } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { grow as desert } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { grow as fire } from '../../src/world/terrain/fireFlora/plants'
import { grow as ice } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { grow as mire } from '../../src/world/terrain/mireFlora/flora'
import { bloomGeometry } from '../../src/world/terrain/starBloom/bloomGeometry'
import { grow as tropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'

/** The first vertex, the step between its edges and the rings of the tallest tube that starts at the ground. */
function trunkOf(geometry: BufferGeometry) {
  const at = geometry.getAttribute('position'), a = new Vector3(), b = new Vector3()
  const same = (i: number, j: number) => a.fromBufferAttribute(at, i).distanceTo(b.fromBufferAttribute(at, j)) < 1e-3
  let best = { first: -1, step: 0, rings: 0, height: 0 }
  // Every builder draws a trunk row by row, so its edges lie one row's length apart, ring after ring.
  for (let step = 3; step <= 64; step++) for (let first = 0; first + step < at.count; first++) {
    if (at.getY(first) > .35 || !same(first, first + step) || same(first, first + 1)) continue
    let rings = 0
    // It ends before a ring drawn to a point: that is the tip of whatever hangs from it, and no edge runs through one.
    for (let i = first; i + step < at.count && same(i, i + step) && !same(i, i + 1); i += step + 1) rings++
    const height = rings < 3 ? 0 : at.getY(first + (rings - 1) * (step + 1)) - at.getY(first)
    if (height > best.height + 1e-3) best = { first, step, rings, height }
  }
  return best
}

const trunks: [string, (tier: 0 | 1 | 2) => BufferGeometry][] = [
  ['Tropic tree fern', tier => tropic(0, tier)],
  ['Tropic fig', tier => tropic(1, tier)],
  ['Sunvault', tier => desert('Sunvault', tier, 802)],
  ['Ember Harp', tier => desert('Ember Harp', tier, 802)],
  ['Dawnwheel', tier => desert('Dawnwheel', tier, 802)],
  ['Fire araucaria', tier => fire('araucaria', tier, 802)],
  ['Fire tree fern', tier => fire('fern', tier, 802)],
  ['Fire cycad', tier => fire('cycad', tier, 802)],
  ['Mire spire', tier => mire('spire', tier, 802)],
  ['Mire crown', tier => mire('crown', tier, 802)],
  ['Mire lantern', tier => mire('lantern', tier, 802)],
  ['Star bloom', tier => bloomGeometry((['hero', 'mid', 'far'] as const)[tier])],
  ['Ice tree', tier => ice('bristlecone', tier, 802)],
]

describe('light on a trunk where its bark closes (#1067)', () => {
  it.each(trunks)('%s has no line up it, near, middle or far', (name, grow) => {
    for (const tier of [0, 1, 2] as const) {
      const geometry = grow(tier), { first, step, rings, height } = trunkOf(geometry)
      expect(height, `${name} ${tier} has a trunk`).toBeGreaterThan(.8)
      // A star bloom has a second set for its open flower.
      for (const set of ['normal', 'openNormal']) {
        const normal = geometry.getAttribute(set)
        if (!normal) continue
        const a = new Vector3(), b = new Vector3()
        for (let ring = 0; ring < rings; ring++) {
          a.fromBufferAttribute(normal, first + ring * (step + 1))
          b.fromBufferAttribute(normal, first + ring * (step + 1) + step)
          expect(a.length(), `${name} ${tier}, ${set}, ring ${ring}`).toBeCloseTo(1, 3)
          expect(a.distanceTo(b), `${name} ${tier}, ${set}, ring ${ring}`).toBeLessThan(1e-3)
        }
      }
    }
  })
})
