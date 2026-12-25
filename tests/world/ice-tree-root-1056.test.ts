// The ice tree's foot (#1056): what a driver sees when they stop beside one, on level ground and on a slope.
// The same cases as in trunk-foot-1067.test.ts, for this tree's own rings. When #1067 joins, they stay here and go there.
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { glacialAtlasLevels } from '../../src/world/terrain/glacialFlora/glacialAtlasPaint'
import { buildGlacialVariants } from '../../src/world/terrain/glacialFlora/glacialSpecies'

describe("the ice tree's root stays in its ground", () => {
  // Bug: the ice tree's trunk leans where it starts, so one side of its open end hung in the air and showed the cut.
  it('leaves no cut end of an ice tree above the ground', () => {
    const tree = buildGlacialVariants().find((v) => v.kind === 'bristlecone')!
    // Each level's trunk comes first, its lowest ring first of all. A tree is planted 0.35 of its height deep.
    for (const [geometry, ring] of [[tree.hero, 36], [tree.mid, 16], [tree.far, 7]] as const) {
      const at = geometry.getAttribute('position')
      for (let i = 0; i < ring; i++) expect(at.getY(i)).toBeLessThan(0)
    }
    // Bug: that side was sent straight down from where it hung, and the root flare ended in an upright step like a
    // plinth. Up close the flare itself reaches the ground, and its end stays hidden where the ground falls away.
    for (const [geometry, ring] of [[tree.hero, 36], [tree.mid, 16]] as const) {
      const at = geometry.getAttribute('position')
      for (let i = 0; i < ring; i++) {
        // The flare runs into ground that falls away from it by 25 degrees, and its end is hidden on the steepest an
        // ice tree stands on (glacialPlacement.ts: the ground's normal is 0.72 upright or more).
        const [toe, end] = [ring + i, i].map((j) => (0.35 - at.getY(j)) / Math.hypot(at.getX(j), at.getZ(j)))
        expect(toe).toBeGreaterThan(Math.tan((25 * Math.PI) / 180))
        expect(end).toBeGreaterThan(Math.tan(Math.acos(0.72)))
      }
    }
    // Bug: on a slope the thin side roots came out of the ground again and hung in the air with their cut tips.
    // The seven of them follow the trunk, and each one's last ring is its tip.
    for (const [geometry, trunk, sides, rings] of [[tree.hero, 36 * 61, 8, 7], [tree.mid, 16 * 16, 5, 4]] as const) {
      const at = geometry.getAttribute('position')
      for (let root = 0; root < 7; root++) for (let i = 0; i < sides; i++) {
        const k = trunk + (root + 1) * sides * rings - 1 - i
        expect((0.35 - at.getY(k)) / Math.hypot(at.getX(k), at.getZ(k))).toBeGreaterThan(Math.tan(Math.acos(0.72)))
      }
    }
  })

  // Bug: the light broke where an ice trunk's bark closes on itself, a hard line up the foot at night.
  it('lights an ice trunk without a line where its bark closes', () => {
    const tree = buildGlacialVariants().find((v) => v.kind === 'bristlecone')!
    for (const [geometry, ring, rows] of [[tree.hero, 36, 61], [tree.mid, 16, 16], [tree.far, 7, 7]] as const) {
      const at = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
      const [a, b] = [new THREE.Vector3(), new THREE.Vector3()]
      for (let j = 0; j < rows; j++) {
        const [first, last] = [j * ring, j * ring + ring - 1]
        expect(a.fromBufferAttribute(at, first).distanceTo(b.fromBufferAttribute(at, last))).toBeLessThan(1e-4)
        expect(a.fromBufferAttribute(normal, first).angleTo(b.fromBufferAttribute(normal, last))).toBeLessThan(1e-3)
        expect(a.length()).toBeCloseTo(1, 3)
      }
    }
  })

  // Bug: by day the bark's painted grain stepped at the same line, by a quarter of its brightness.
  it('paints ice bark whose grain meets where it closes', () => {
    // The step at the seam is no larger than between any two neighbours. It was twice that.
    const { data, width, height } = glacialAtlasLevels()[1]
    const step = (a: number, b: number) => {
      let sum = 0
      for (let y = 0; y < height; y++) sum += Math.abs(data[(y * width + a) * 4 + 2] - data[(y * width + b) * 4 + 2])
      return sum / height
    }
    let inside = 0
    for (let x = 1; x < width; x++) inside += step(x - 1, x) / (width - 1)
    expect(step(width - 1, 0)).toBeLessThan(inside * 1.3)
  })
})
