/**
 * World arch (#993): builds the far world off the main thread, so looking at the arch never costs
 * a frame. One request at a time, answered with the arrays transferred. Generation is pure, so the
 * answer is the same one `buildFarWorld` gives on the main thread.
 */
import '../../core/clientDefaults'
import type { ArchDestination } from './contract'
import { buildFarMesh, type FarMesh } from './farMesh'
import { buildFarWorld, farWorldTransfers, type FarWorld } from './farWorld'

export interface FarWorldRequest {
  id: number
  dest: ArchDestination
  /** World (x, z) of the far arch: the ground is built about it. */
  centre: [number, number]
  /** The destination's hour of day; absent, the hour its recipe opens at. */
  hour?: number
}
export type FarWorldResponse = { id: number; world: FarWorld; mesh: FarMesh; ms: number } | { id: number; error: string }

const scope = self as unknown as { onmessage: ((event: MessageEvent<FarWorldRequest>) => void) | null; postMessage(message: FarWorldResponse, transfer?: Transferable[]): void }
scope.onmessage = event => {
  const { id, dest, centre, hour } = event.data
  try {
    const t = performance.now()
    const world = buildFarWorld(dest, hour)
    const mesh = buildFarMesh(world, centre[0], centre[1])
    const ms = performance.now() - t
    scope.postMessage({ id, world, mesh, ms }, [...farWorldTransfers(world), mesh.positions.buffer as ArrayBuffer, mesh.normals.buffer as ArrayBuffer, mesh.colors.buffer as ArrayBuffer])
  } catch (error) {
    scope.postMessage({ id, error: String(error) })
  }
}
