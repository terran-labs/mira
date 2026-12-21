/**
 * The lakeside buttress keeps its trees off (#762): on seeded worlds no tree stands on the buttress's face, prow
 * crest or flank tops, where a narrow, nearly level crest above a sheer face would pass a slope test. Revision 0 has
 * no buttress, so its forest is untouched.
 */
import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { buttressHeight, sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { SIERRA_SEEDS } from './sierraWorlds'

const world = (seed: number, revision: number) => generateTerrain(seed,
  { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4, alpineRevision: revision })

it.each(SIERRA_SEEDS)('plants no tree on the buttress face or crest on seed %i', seed => {
  const data = world(seed, 1)
  const frame = sierraBasinFrame(data)
  const b = frame.buttress
  if (!b) return
  let perched = 0
  for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
    const local = frame.toLocal({ x: data.trees[i], z: data.trees[i + 2] })
    const l = b.local, dx = local.x - l.foot.x, dz = local.z - l.foot.z
    const along = -dx * l.facing.z + dz * l.facing.x, behind = -(dx * l.facing.x + dz * l.facing.z)
    // Inside the footprint, on rock more than 8 m above the foot: the face, the prow crest and the flank tops.
    if (Math.abs(along) <= b.width / 2 && behind <= b.depth && buttressHeight(b, local) > 8) perched++
  }
  expect(perched).toBe(0)
})

it('has no buttress at revision 0, so saved worlds keep their trees', () => {
  for (const seed of SIERRA_SEEDS) expect(sierraBasinFrame(world(seed, 0)).buttress).toBeNull()
})
