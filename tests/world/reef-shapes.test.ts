import { describe, expect, it } from 'vitest'
import { REEF_KIND, REEF_KIND_COUNT, REEF_KIND_HEIGHT, buildReefShape, reefKindIsRock } from '../../src/world/terrain/reefShapes'
import { benthicSolid } from '../../src/world/terrain/benthic'
import { expectSolid, printOf } from './solidChecks'

const SEEDS = [1, 12345, 0x9e3779b1, 4242424242, 77, 2026]

describe('generated reef formations (issue #145)', () => {
  it('builds every formation, on every seed, as closed outward-facing solids', () => {
    // Bugs this catches: a tube wound inside-out (see-through with back faces culled, which is
    // what #145 reported), an open or paper-thin tube, and a non-finite vertex.
    for (let kind = 0; kind < REEF_KIND_COUNT; kind++) {
      for (const seed of SEEDS) {
        const shape = buildReefShape(kind, seed)
        expect(shape.surf.every((v, i) => i % 2 !== 0 || v >= 0), 'Only vent lips reflect amber light').toBe(true)
        expectSolid(shape, `reef kind ${kind} seed ${seed}`)
        // The layout keeps `REEF_KIND_HEIGHT * scale` under the sea: a taller shape would breach.
        expect(shape.top, `reef kind ${kind} seed ${seed} height`).toBeLessThanOrEqual(REEF_KIND_HEIGHT[kind])
        expect(shape.top).toBeGreaterThan(1)
      }
    }
  })

  it('gives every formation a vehicle cannot pass a wrap for the physics', () => {
    // Bug this catches: a solid kind with no collider, which is driven straight through.
    for (let kind = 0; kind < REEF_KIND_COUNT; kind++) {
      const shape = buildReefShape(kind, 7)
      if (benthicSolid(kind, 2)) expect(shape.hulls.length, `kind ${kind}`).toBeGreaterThan(0)
    }
    // An arch is wrapped stretch by stretch: one wrap across it would close the way through.
    expect(buildReefShape(REEF_KIND.coralArch, 7).hulls.length).toBeGreaterThanOrEqual(8)
    expect(reefKindIsRock(REEF_KIND.rockSpire) && !reefKindIsRock(REEF_KIND.tubeCoral)).toBe(true)
  })

  it('grows different corals on different worlds, and the same ones on the same world', () => {
    // Bug this catches: shapes that differ between two builds of one world, which would put
    // their colliders somewhere else for each player in a room.
    for (let kind = 0; kind < REEF_KIND_COUNT; kind++) {
      const prints = SEEDS.map(seed => printOf(buildReefShape(kind, seed)))
      expect(new Set(prints).size, `kind ${kind} varies with the seed`).toBe(SEEDS.length)
      expect(printOf(buildReefShape(kind, SEEDS[2])), `kind ${kind} repeats`).toBe(prints[2])
    }

    // Biome palette differentiation on organic & chemical formations.
    for (const kind of [REEF_KIND.seaMushroom, REEF_KIND.crystalCluster, REEF_KIND.hydroChimney]) {
      const a = buildReefShape(kind, 77, 3)
      const b = buildReefShape(kind, 77, 8)
      let colorDiff = 0
      for (let i = 0; i < a.color.length; i++) colorDiff = Math.max(colorDiff, Math.abs(a.color[i] - b.color[i]))
      expect(colorDiff, `kind ${kind} adapts colors by biome`).toBeGreaterThan(0.08)
    }
  })
})
