/**
 * No natural rock reads as a faceted solid (docs/ART-STYLE.md section 3; #821, #830).
 *
 * The bug this catches: a rock built from large flat planes with smooth normals, which the owner
 * saw as "poly art rock boulder styling" on beta v26.12.2305 (23 December 2026). Each builder is
 * measured as the game draws it, at every level of detail. Not here:
 *  - the Alpine boulders, erratics, talus and cobbles: tests/world/granite-boulders.test.ts;
 *  - ground-cover pebbles, lit without normals of their own: tests/world/stone-shape.test.ts;
 *  - cave rock, which is cut from a field for each world and has no fixed shape to measure;
 *  - the stone under a reef crystal cluster. Its crown is flat, but the quartz stands on it: over
 *    80 worlds an average of 0.1 square metres showed, and at most 0.42.
 *
 * Shares are of the shell without its underside. A placed cliff also hides its lower skirt in the
 * hill: on 115 walls each of seeds 894493 and 373048 (23 December 2026) the stone above ground
 * measured at most 1.8 percent near and 4.9 percent at the next level.
 *
 * The table also reports folds, the share of edges bent past 35 degrees. It blocks nothing: the live
 * cliff crests fold hard, and no limit is set until they are fixed (#830).
 */
import { BufferAttribute, type BufferGeometry } from 'three/webgpu'
import { expect, it } from 'vitest'
import { rockFlatness, type Flatness } from '../lib/rockFlatness'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { buildKnob } from '../../src/world/terrain/alpineCliffs/meadow'
import { bankStoneGeometry } from '../../src/world/terrain/LavaBankRocks'
import { buildMarsRockGeometry } from '../../src/world/terrain/MarsRocks'
import { buildMarsScreeBoulderGeometry } from '../../src/world/terrain/marsBeds'
import { buildPebbleGeometry } from '../../src/world/terrain/marsPebbleShapes'
import { REEF_KIND, buildReefShape } from '../../src/world/terrain/reefShapes'

type Level = 'near' | 'mid' | 'far'
/** The art guide's limits: the largest flat patch as a share of the rock a player can see. */
const LIMIT: Record<Level, number> = { near: 0.03, mid: 0.05, far: 0.08 }

/** Rocks allowed past the limit, each with who decides and since when. Remove a line once it is settled. */
const EXCEPTIONS: Record<string, string> = {
  'mars slab': '23 December 2026, #830: the owner decides from frames whether cleaved basalt may keep flat faces',
  'mars ventifact': '23 December 2026, #830: the owner decides from frames whether wind-cut rock may keep flat faces',
  'mars wedge and plate pebbles': '23 December 2026, #830: the same question, on stones 8 to 35 cm across',
}

const measured = (g: BufferGeometry, scale?: readonly [number, number, number], name = 'position'): Flatness => {
  try {
    return rockFlatness(g.getAttribute(name) as BufferAttribute, g.index!.array, scale)
  } finally { g.dispose() }
}

function* rocks(): Generator<{ rock: string; what: string; level: Level; flat: Flatness }> {
  // Cliff walls, at the size `composeBands` gives a full buttress: half-width, height, half-depth.
  // Level 3 is left out: an 80 triangle silhouette for the far side of a valley. Placed at 3, 10 and
  // 40 m from each of those walls, the game never chose it, phone or desktop.
  for (const [lod, level] of (['near', 'mid', 'far'] as const).entries()) {
    yield { rock: 'cliff wall', what: `lod ${lod}`, level, flat: measured(buildButtress(lod), [33, 60, 22]) }
  }
  // Meadow knobs (#1033), at the size `seatKnob` gives one on a meadow slope. The seat ring is at
  // or under the ground all round, so the buried skirt below it is not measured.
  for (const [lod, level] of (['near', 'mid', 'far'] as const).entries()) {
    const knob = buildKnob(lod)
    try {
      yield { rock: 'meadow knob', what: `lod ${lod}`, level, flat: rockFlatness(knob.getAttribute('position') as BufferAttribute, knob.index!.array, [14, 7.5, 10], 0) }
    } finally { knob.dispose() }
  }
  // The reef draws one level. Each stone of a formation is measured on its own, above half a metre
  // under the bed. The last three seeds held the flattest spires and boulders of 80 worlds.
  for (const [rock, kind, stones] of [
    ['reef spire', REEF_KIND.rockSpire, 4], ['reef boulders', REEF_KIND.boulderCluster, 4],
    ['vent chimney', REEF_KIND.hydroChimney, 3],
  ] as const) {
    for (const seed of [1, 4242, 373048, 150496, 249259, 253962]) {
      const s = buildReefShape(kind, seed)
      const position = new BufferAttribute(s.position, 3)
      for (let part = 0; part < stones; part++) {
        const indices = s.index.subarray(s.indexParts[part * 2], s.indexParts[part * 2 + 1])
        yield { rock, what: `seed ${seed} stone ${part}`, level: 'near', flat: rockFlatness(position, indices, [1, 1, 1], -0.5) }
      }
    }
  }
  for (const [detail, level] of [[3, 'near'], [1, 'far']] as const) {
    yield { rock: 'lava bank stone', what: level, level, flat: measured(bankStoneGeometry(detail)) }
    yield { rock: 'mars slab', what: level, level, flat: measured(buildMarsRockGeometry(0, detail)) }
    yield { rock: 'mars ventifact', what: level, level, flat: measured(buildMarsRockGeometry(1, detail)) }
  }
  // Mars butte scree boulders (#895): wind-worn stratified sandstone boulders around mesa feet,
  // held to the same non-faceted standard with zero exceptions.
  for (const [detail, level] of [[2, 'near'], [1, 'mid']] as const) {
    for (const [seed, index] of [[4, 0], [4, 3], [373048, 1], [894493, 5]] as const) {
      yield {
        rock: 'mars butte scree boulder',
        what: `seed ${seed} #${index} ${level}`,
        level,
        flat: measured(buildMarsScreeBoulderGeometry(seed, index, detail), [2.2, 1.3, 1.8]),
      }
    }
  }
  // A pebble blends four shapes, up to the whole of one; each is measured whole. The limits are
  // those of a granite cobble with as many triangles (80 and 20).
  for (const [detail, level] of [[1, 'mid'], [0, 'far']] as const) {
    for (const target of ['position', 'aBlockP', 'aWedgeP', 'aPlateP']) {
      const windCut = target === 'aWedgeP' || target === 'aPlateP'
      yield {
        rock: windCut ? 'mars wedge and plate pebbles' : 'mars pebble', what: `${target} ${detail === 1 ? 'near' : 'far'}`,
        level, flat: measured(buildPebbleGeometry(detail), undefined, target),
      }
    }
  }
}

it('never draws a natural rock as a faceted solid', () => {
  const percent = (n: number) => +(n * 100).toFixed(1)
  const table: Record<string, unknown>[] = [], over: string[] = []
  for (const { rock, what, level, flat } of rocks()) {
    table.push({ rock, what, triangles: flat.triangles, whole: percent(flat.whole), seen: percent(flat.seen), above: percent(flat.above), patch: +flat.patchArea.toFixed(2), folds: percent(flat.folds), limit: percent(LIMIT[level]) })
    if (flat.seen > LIMIT[level] && !(rock in EXCEPTIONS)) over.push(`${rock}, ${what}: ${percent(flat.seen)} percent`)
  }
  console.table(table)
  expect(over).toEqual([])
})
