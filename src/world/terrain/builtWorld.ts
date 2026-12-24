/**
 * One world as the terrain worker answers with it: the ground, its seam correction, the real
 * cave openings and the far chunks. Here, apart from the worker's message handling, so the
 * world store's test (tests/world/world-store-872.test.ts) builds exactly what the worker does.
 */
import { generateTerrain } from './generate'
import { sealSeam } from './sampler'
import type { TerrainSettings } from './settings'
import { buildRtinChunks } from './rtin/rtinMesh'
import { rtinTransfers } from './rtin/rtinWorkerClient'
import { insetHoleCells } from './terrainInsets'
import { applyRealHoleOpenings, realHoleTransfers, serializeRealHoleState } from './caves/realHoles'
import type { BuiltWorld } from './worldStore'

/** `working`: told each stage as it is finished, so a slow phone is not taken for a silent worker (#840). */
export function buildWorld(seed: number, settings: TerrainSettings, rtinLevels?: readonly number[], working: (stage: string) => void = () => {}): BuiltWorld {
  const start = performance.now()
  const data = generateTerrain(seed, settings, { onPass: working })
  const seam = sealSeam(data)
  const holeState = applyRealHoleOpenings(data)
  const realHoles = holeState ? serializeRealHoleState(holeState) : null
  const ms = performance.now() - start
  // The far chunks in the same job, before the heights are transferred away: the world arrives with
  // them, so entry never waits on a second request (#762, RtinTerrain.offer). A failure here costs
  // only the chunks: the main thread asks again.
  let rtin = null
  working('openings')
  if (rtinLevels?.length) {
    try { rtin = buildRtinChunks(data, rtinLevels, insetHoleCells(data)) } catch (error) { console.warn('Far terrain build failed in the worker', error) }
  }
  return { data, seam, ms, rtin, realHoles }
}

/** Every buffer of a built world, to hand it to the page without a copy. */
export function builtWorldTransfers(built: BuiltWorld): Transferable[] {
  const { data, rtin, realHoles } = built
  const transfer: Transferable[] = [data.heights.buffer, data.volcanic.buffer, data.roadDist.buffer, data.trees.buffer]
  if (data.treeOriginalSlots) transfer.push(data.treeOriginalSlots.buffer)
  // The tree plan (#917) travels with the ground, and is kept with it (worldStore.ts).
  if (data.treePlan) transfer.push(data.treePlan.buffer)
  if (realHoles) transfer.push(...realHoleTransfers(realHoles))
  if (rtin) transfer.push(...rtinTransfers(rtin))
  return transfer
}
