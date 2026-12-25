import { wrapDistance } from '../../shared/wrap'
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import type { TerrainData } from '../../src/world/terrain/generate'

/**
 * A world's first pad with open country round it, for a test that wants what grows there. Bases stand beside pads and
 * move when they are laid out better; nothing grows on their ground. `room`: metres from the pad to the nearest base.
 */
export function openPad(data: TerrainData, room = 180): TerrainData['layout']['spawns'][number] {
  const discs = (data.spaceBases ?? []).flatMap(spaceBaseDiscs)
  const pad = data.layout.spawns.find(p => discs.every(d => wrapDistance(p.x, p.z, d.x, d.z, data.size) > d.r + room))
  if (!pad) throw Error('every pad of this world has a base beside it')
  return pad
}
