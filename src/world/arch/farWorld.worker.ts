/**
 * World arch (#993): builds the far world off the main thread, so looking at the arch never costs
 * a frame. One request at a time, answered with the arrays transferred. Generation is pure, so the
 * answer is the same one `buildFarWorld` gives on the main thread.
 */
import '../../core/clientDefaults'
import type { ArchDestination, ArchSite } from './contract'
import { buildFarDeck, buildFarFineMesh, buildFarMesh, type FarDeck, type FarMesh } from './farMesh'
import { farWorldRows, type FarRows } from './farLayers'
import { buildFarWorld, farPlanetRadius, farRecipe, farWorldTransfers, type FarWorld } from './farWorld'

export interface FarWorldRequest {
  id: number
  dest: ArchDestination
  /** Where the far arch stands, when the caller knows. Absent: the site found on that world's own ground. */
  site?: ArchSite
  /** The destination's hour of day; absent, the hour its recipe opens at. */
  hour?: number
}
export type FarWorldResponse = { id: number; world: FarWorld; mesh: FarMesh; fine: FarMesh; deck: FarDeck; rows: [FarRows, FarRows]; ms: number } | { id: number; error: string }

const scope = self as unknown as { onmessage: ((event: MessageEvent<FarWorldRequest>) => void) | null; postMessage(message: FarWorldResponse, transfer?: Transferable[]): void }
scope.onmessage = event => {
  const { id, dest, hour } = event.data
  try {
    const t = performance.now()
    const world = buildFarWorld(dest, hour, undefined, event.data.site), { site } = world, [cx, , cz] = site.pose.p
    const mesh = buildFarMesh(world, cx, cz), fine = buildFarFineMesh(world, cx, cz, site), deck = buildFarDeck(world, site), rows = farWorldRows(world, mesh, fine, deck, farPlanetRadius(farRecipe(dest)))
    const ms = performance.now() - t
    scope.postMessage({ id, world, mesh, fine, deck, rows, ms }, [...farWorldTransfers(world), ...[mesh, fine].flatMap(m => [m.positions.buffer as ArrayBuffer, m.normals.buffer as ArrayBuffer, m.colors.buffer as ArrayBuffer, m.rocks.buffer as ArrayBuffer]), ...[deck.positions, deck.normals, deck.local, deck.bed, deck.indices].map(a => a.buffer as ArrayBuffer)])
  } catch (error) {
    scope.postMessage({ id, error: String(error) })
  }
}
