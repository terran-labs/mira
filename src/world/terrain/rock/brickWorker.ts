/**
 * Meshing rock bricks off the main thread (#762, stage S3a). The terrain worker
 * (../terrainWorker.ts) answers a `rockBrick` request with this: a patch of the grid round one
 * brick in (a few kilobytes, brickLayout.ts `brickPatch`), every cube of it at one level of
 * detail out, as plain arrays ready to transfer. The worker keeps no world: each request carries
 * all it needs, so a request can be answered in any order and after any world change.
 */
import { BrickPatchField, type BrickMesh, type BrickVoxel, brickSlabs, buildBrick } from './brickField'
import type { BrickPatch } from './brickLayout'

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

export function isRockBrickRequest(message: unknown): message is RockBrickRequest {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'rockBrick'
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
