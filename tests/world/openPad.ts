import { wrapDistance } from '../../shared/wrap'
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import type { TerrainData } from '../../src/world/terrain/generate'

/**
 * The pad of a world with the most open country round it, for a test that wants what grows there. Bases stand beside
 * pads and move when they are laid out better; nothing grows on their ground. `room`: metres it needs to the nearest base.
 */
export function openPad(data: TerrainData, room = 90): TerrainData['layout']['spawns'][number] {
  const discs = (data.spaceBases ?? []).flatMap(spaceBaseDiscs)
  const open = data.layout.spawns.map(p => Math.min(Infinity, ...discs.map(d => wrapDistance(p.x, p.z, d.x, d.z, data.size) - d.r)))
  const most = Math.max(...open)
  if (most < room) throw Error(`the most open pad of this world is ${most.toFixed(0)} m from a base (${open.map(m => m.toFixed(0))})`)
  return data.layout.spawns[open.indexOf(most)]
}
