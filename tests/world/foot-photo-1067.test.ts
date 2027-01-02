/**
 * A plant's foot on photographed ground (#1067).
 *
 * The bug this catches: the ground lays the photographs' own colours over its generated one, and a foot knew only the
 * generated one. A palm's root was a grey ring on a warm white beach.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { float, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { vegFootPhoto } from '../../shared/previewParams'
import { createTerrainMaterial, type GroundNode } from '../../src/world/terrain/material'
import { TERRAIN_PBR_PACKS, type TerrainPbrPackId } from '../../src/world/terrain/pbrTerrainPackRegistry'
import { terrainPbrPackReady } from '../../src/world/terrain/pbrTerrainPacks'
import { runShader } from '../lib/shaderSum'

/** The ground's shared noise held still, so its graph can be worked out. */
vi.mock('../../src/core/shaderF16', async (load) => {
  const real = await load<typeof import('../../src/core/shaderF16')>()
  const { float: number } = await import('three/tsl')
  return { ...real, useShaderF16: () => false, fastNoise3: () => number(0) }
})

const saved = params.snapshot('all')
const ground = createTerrainMaterial()
beforeEach(() => { params.applySnapshot(saved) })
afterAll(() => { ground.dispose(); params.applySnapshot(saved) })

const LOOKS = { tropic: 3, mire: 8, desert: 1, mars: 9 } as const
/** The colour of a foot `height` metres over the sea on ground that leans by `slope` (1 - normal.y), with the photographs `here` or still on their way. */
function foot(world: keyof typeof LOOKS, height: number, slope = 0, here = 1): number[] {
  ground.setLook(LOOKS[world], false, false, 1e6)
  ground.setSea(0)
  terrainPbrPackReady(world as TerrainPbrPackId).value = here
  const up = 1 - slope
  return runShader(() => ground.footGround(vec3(40, height, 60), {
    normal: vec3(Math.sqrt(1 - up * up), up, 0), rock: float(0), cavity: float(0), canopy: float(0),
  } as never, { shore: true }))
}
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]))
const look = (world: TerrainPbrPackId) => {
  const { ground: laid } = TERRAIN_PBR_PACKS[world]
  if (laid.kind !== 'layered') throw Error(world)
  return laid.look
}

describe('a foot on photographed ground (#1067)', () => {
  it('takes the beach it stands on', () => {
    const { colour: [, , sand], share: [, , share] } = look('tropic')
    // Sand, with a trace of damp left in it, and no turf yet.
    const before = foot('tropic', 1, 0, 0), after = foot('tropic', 1)
    before.forEach((own, i) => expect(after[i]).toBeCloseTo(own + (sand[i] - own) * share, 2))
    expect(gap(after, before)).toBeGreaterThan(0.05)
  })

  it('takes the rubble on a bank, and the generated colour of turf and cliffs', () => {
    const { colour: [, rubble], looseStrength } = look('tropic')
    const before = foot('tropic', 30, 0.165, 0)
    expect(looseStrength).toBeGreaterThan(0.5)
    expect(gap(foot('tropic', 30, 0.165), rubble)).toBeLessThan(gap(before, rubble))
    for (const slope of [0, 0.6]) expect(gap(foot('tropic', 30, slope), foot('tropic', 30, slope, 0))).toBeLessThan(1e-6)
  })

  it('stays as it was on the Mire, whose moss keeps the generated colour down to the water', () => {
    for (const height of [0.2, 1, 5]) expect(gap(foot('mire', height), foot('mire', height, 0, 0))).toBeLessThan(1e-6)
  })

  it('has the shade of the plants over the photographs too', () => {
    const open = foot('tropic', 1)
    ground.setCoverShade((_: GroundNode, colour: GroundNode) => vec3(colour).mul(0.5))
    try { foot('tropic', 1).forEach((v, i) => expect(v).toBeCloseTo(open[i] / 2, 5)) }
    finally { ground.setCoverShade(null) }
  })

  it('follows its setting', () => {
    const before = foot('tropic', 1, 0, 0)
    params.set(vegFootPhoto.def.id, 0)
    expect(gap(foot('tropic', 1), before)).toBeLessThan(1e-6)
  })
})
