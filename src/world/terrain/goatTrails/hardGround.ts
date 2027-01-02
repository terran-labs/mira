/**
 * Where a goat trail lies on ground too hard to wear away (#820). The coordinator, 25 December 2026, from frames
 * of a brown and green line painted across bare granite: "Hooves polish rock, they do not turf it."
 */
import { terrainBenchGround } from '../../../../shared/previewParams'
import { drain, type SliceStep } from '../../../core/sliced'
import { benchEdgeAt, benchGroundSteps } from '../alpineGeo/benchGround'
import type { TerrainData } from '../generate'
import { smoothstep } from '../noise'
import { terrainRockField } from '../rockCover'

/** How far inside the edge of a shelf's or a ledge's tread the ground is all of it grit and slab, metres. */
const TREAD_RIM = 1.5

/**
 * How hard the ground is, 0 for soil with grass on it to 1 for granite or a bench's tread: the rock as the ground
 * is painted with it, so a worn line ends where the drawn rock begins. Built in short slices for deferred trails (#1512).
 */
export function* hardGroundSteps(data: TerrainData, heightAt: (x: number, z: number) => number, sea: number,
  drawn: { pbr: boolean; useF16: boolean; shift: { x: number; y: number } }): Generator<SliceStep, (x: number, z: number) => number> {
  const bench = terrainBenchGround.value > 0 ? yield* benchGroundSteps(data) : null
  yield
  // Goats live on the granite worlds alone, whose rock takes no blend width. Its hollows move it a hand's breadth: left out.
  const rock = terrainRockField(data, { ...drawn, solid: true, cavityOn: false, blend: 0, lakes: [] })
  return (x, z) => {
    const tread = bench ? 1 - smoothstep(-TREAD_RIM, 0, benchEdgeAt(bench, data.size, x, z).edge) : 0
    return tread >= 1 ? 1 : Math.max(tread, rock(x, heightAt(x, z), z, sea))
  }
}

export function hardGround(data: TerrainData, heightAt: (x: number, z: number) => number, sea: number,
  drawn: { pbr: boolean; useF16: boolean; shift: { x: number; y: number } }): (x: number, z: number) => number {
  return drain(hardGroundSteps(data, heightAt, sea, drawn))
}
