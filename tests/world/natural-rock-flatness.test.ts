/**
 * No natural rock reads as a faceted solid (docs/ART-STYLE.md section 3; #821, #830).
 *
 * The bug this catches: a rock built from large flat planes with smooth normals, which the owner
 * saw as "poly art rock boulder styling" on beta v26.12.2305 (23 December 2026). Each builder is
 * measured as the game draws it, at every level of detail. Not here:
 *  - the Alpine boulders, erratics, talus and cobbles: tests/world/granite-boulders.test.ts;
 *  - ground-cover pebbles, lit without normals of their own: tests/world/stone-shape.test.ts;
 *  - cave rock, which is cut from a field for each world and has no fixed shape to measure.
 */
import { BufferAttribute, type BufferGeometry } from 'three/webgpu'
import { expect, it } from 'vitest'
import { rockFlatness, type Flatness } from '../lib/rockFlatness'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { bankStoneGeometry } from '../../src/world/terrain/LavaBankRocks'
import { buildMarsRockGeometry } from '../../src/world/terrain/MarsRocks'
import { buildPebbleGeometry } from '../../src/world/terrain/marsPebbleShapes'
import { REEF_KIND, buildReefShape } from '../../src/world/terrain/reefShapes'

type Level = 'near' | 'mid' | 'far'
/** The art guide's limits: the largest flat patch as a share of the rock a player can see. */
const LIMIT: Record<Level, number> = { near: 0.03, mid: 0.05, far: 0.08 }

/** Rocks allowed past the limit, each with who decides and since when. Remove a line once it is settled. */
const EXCEPTIONS: Record<string, string> = {
  'mars slab': '23 December 2026, #830: the owner decides from frames whether cleaved basalt may keep flat faces',
  'mars ventifact': '23 December 2026, #830: the owner decides from frames whether wind-cut rock may keep flat faces',
}

const measured = (g: BufferGeometry, scale?: readonly [number, number, number], name = 'position'): Flatness => {
  try {
    return rockFlatness(g.getAttribute(name) as BufferAttribute, g.index!.array, scale)
  } finally { g.dispose() }
}

function* rocks(): Generator<{ rock: string; what: string; level: Level; flat: Flatness }> {
  // Cliff walls, at the size `composeBands` gives a full buttress: half-width, height, half-depth.
  for (const [lod, level] of (['near', 'mid', 'far', 'far'] as const).entries()) {
    yield { rock: 'cliff wall', what: `lod ${lod}`, level, flat: measured(buildButtress(lod), [33, 60, 22]) }
  }
  // The reef draws one level. Each stone of a formation is measured on its own.
  for (const [rock, kind] of [['reef spire', REEF_KIND.rockSpire], ['reef boulders', REEF_KIND.boulderCluster]] as const) {
    for (const seed of [1, 4242, 373048]) {
      const s = buildReefShape(kind, seed)
      const position = new BufferAttribute(s.position, 3)
      for (let part = 0; part < s.indexParts.length; part += 2) {
        const indices = s.index.subarray(s.indexParts[part], s.indexParts[part + 1])
        yield { rock, what: `seed ${seed} stone ${part / 2}`, level: 'near', flat: rockFlatness(position, indices) }
      }
    }
  }
  for (const [detail, level] of [[3, 'near'], [1, 'far']] as const) {
    yield { rock: 'lava bank stone', what: level, level, flat: measured(bankStoneGeometry(detail)) }
    yield { rock: 'mars slab', what: level, level, flat: measured(buildMarsRockGeometry(0, detail)) }
    yield { rock: 'mars ventifact', what: level, level, flat: measured(buildMarsRockGeometry(1, detail)) }
  }
  // Pebbles 8 to 35 cm across blend between four shapes; each corner of the blend is measured.
  for (const target of ['position', 'aBlockP', 'aWedgeP', 'aPlateP']) {
    yield { rock: 'mars pebble', what: target, level: 'far', flat: measured(buildPebbleGeometry(1), undefined, target) }
  }
}

it('never draws a natural rock as a faceted solid', () => {
  const percent = (n: number) => +(n * 100).toFixed(1)
  const table: Record<string, unknown>[] = [], over: string[] = []
  for (const { rock, what, level, flat } of rocks()) {
    table.push({ rock, what, triangles: flat.triangles, whole: percent(flat.whole), seen: percent(flat.seen), patch: +flat.patchArea.toFixed(2), limit: percent(LIMIT[level]) })
    if (flat.seen > LIMIT[level] && !(rock in EXCEPTIONS)) over.push(`${rock}, ${what}: ${percent(flat.seen)} percent`)
  }
  console.table(table)
  expect(over).toEqual([])
})
