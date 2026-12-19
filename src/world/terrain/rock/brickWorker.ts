/**
 * Meshing rock bricks off the main thread (#762, stage S3a). The terrain worker
 * (../terrainWorker.ts) answers a `rockBrick` request with this: a patch of the grid round one
 * brick in (a few kilobytes, brickLayout.ts `brickPatch`), every cube of it at one level of
 * detail out, as plain arrays ready to transfer. The worker keeps no world: each request carries
 * all it needs, so a request can be answered in any order and after any world change.
 */
import type { TerrainData } from '../generate'
import { BrickPatchField, type BrickMesh, type BrickVoxel, brickSlabs, buildBrick } from './brickField'
import { BRICK_SIZE, type BrickPatch, type BrickPlacement, layoutBricks } from './brickLayout'

export interface RockBrickRequest {
  type: 'rockBrick'
  key: string
  patch: BrickPatch
  voxel: BrickVoxel
  /** Cubes to mesh, inclusive; all the brick's cubes when absent. */
  slabs?: readonly [number, number]
}

export interface RockBrickCube extends BrickMesh { slab: number }

export interface RockBrickReply {
  key: string
  cubes?: RockBrickCube[]
  ms?: number
  error?: string
}

export function isRockBrickRequest(message: unknown): message is RockBrickRequest | RockLayoutRequest {
  const type = typeof message === 'object' && message !== null ? (message as { type?: unknown }).type : undefined
  return type === 'rockBrick' || type === 'rockLayout'
}

/** What a layout needs of a world: its settings, grid and pads. A copy, so the caller keeps its own. */
export type RockLayoutWorld = Pick<TerrainData, 'seed' | 'settings' | 'size' | 'resolution' | 'cell' | 'heights' | 'roadDist'> & {
  layout: { spawns: TerrainData['layout']['spawns'] }
}

export interface RockLayoutRequest {
  type: 'rockLayout'
  key: string
  world: RockLayoutWorld
}

export interface RockLayoutReply {
  key: string
  bricks?: BrickPlacement[]
  /** 1 per chosen brick on the world's brick lattice, row major in z. */
  chosen?: Uint8Array
  candidates?: number
  ms?: number
  error?: string
}

/** Lay out a world's bricks (brickLayout.ts) from a copy of its grid. */
export function layoutRockBricks(world: RockLayoutWorld): { bricks: BrickPlacement[]; chosen: Uint8Array; candidates: number; ms: number } {
  const layout = layoutBricks(world as unknown as TerrainData)
  const count = Math.round(world.size / BRICK_SIZE)
  const chosen = new Uint8Array(count * count)
  for (let bz = 0; bz < count; bz++) for (let bx = 0; bx < count; bx++) chosen[bz * count + bx] = layout.isChosen(bx, bz) ? 1 : 0
  return { bricks: layout.bricks, chosen, candidates: layout.candidates, ms: layout.ms }
}

/** Answer either request. */
export function answerRockRequest(request: RockBrickRequest | RockLayoutRequest): { reply: RockBrickReply | RockLayoutReply; transfer: ArrayBuffer[] } {
  if (request.type === 'rockLayout') {
    const out = layoutRockBricks(request.world)
    return { reply: { key: request.key, ...out }, transfer: [out.chosen.buffer as ArrayBuffer] }
  }
  return meshRockBrick(request)
}

/** Mesh the requested cubes. Empty cubes (the surface does not cross them) are left out. */
export function meshRockBrick(request: RockBrickRequest): { reply: RockBrickReply; transfer: ArrayBuffer[] } {
  const start = performance.now()
  const field = new BrickPatchField(request.patch)
  const span = brickSlabs(request.patch)
  const first = request.slabs ? Math.max(span.first, request.slabs[0]) : span.first
  const last = request.slabs ? Math.min(span.last, request.slabs[1]) : span.last
  const cubes: RockBrickCube[] = []
  const transfer: ArrayBuffer[] = []
  for (let slab = first; slab <= last; slab++) {
    const mesh = buildBrick(request.patch, request.voxel, slab, field)
    if (!mesh.stats.triangles) continue
    cubes.push({ ...mesh, slab })
    transfer.push(mesh.positions.buffer as ArrayBuffer, mesh.normals.buffer as ArrayBuffer, mesh.rock.buffer as ArrayBuffer, mesh.indices.buffer as ArrayBuffer)
  }
  return { reply: { key: request.key, cubes, ms: performance.now() - start }, transfer }
}
