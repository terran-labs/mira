/**
 * Objects a rebuild throws away, freed in the renderer once nothing would be rebuilt for it.
 *
 * three keeps a render object for every (object, material, pass) it has drawn, holding the
 * object's uniform buffer, its bindings and a use of its node graph and pipeline. It frees one
 * only when the object, its material or the lights are disposed: disposing the geometry is not
 * enough (r187 RenderObject.onGeometryDispose only clears the vertex state). A mesh dropped by a
 * rebuild that keeps its shared material therefore stayed in the renderer for the life of the
 * page: about 170 uniform buffers per quality cycle at phone size (the volcanics water and lava,
 * the clipmap rings, ground cover, the vent sprites, the arrival ghosts).
 *
 * Those leaked render objects were also, by accident, the only thing keeping some graphs and
 * pipelines: three counts each by use and discards it with its last user, and a level left
 * behind (Minimal's water, say) has no live user until the player returns to it. Freeing them
 * all made every return to such a level build shaders in play. So a retired object is disposed
 * (Object3D.dispose, the 'dispose' event three listens for) only when none of its render objects
 * is the last user of a graph or pipeline; one that is stays retired and is looked at again with
 * the next batch, when a rebuild may have given its graph a new user. What stays is one object
 * per graph or pipeline that would otherwise be lost: bounded by the levels and passes, not by
 * how often the player changes level. A retired object also waits RETIRE_FRAMES drawn frames
 * first, so that its replacement has drawn and holds the same graph and pipeline. Geometry and
 * materials stay with the caller: shared materials must outlive their meshes.
 *
 * A graph that holds its object's own buffers can never have another user (#1247, the merged ground
 * cover). Such an object says so with `userData.ownGraph`: it is then held for its pipeline alone,
 * which the next one does share, and not for the life of the page.
 *
 * Hand a mesh here instead of calling its dispose(). Disposed first, it takes its shader with it before the
 * replacement has drawn, and the player watches the shader being built again (#1058).
 *
 * This only helps where two meshes can share a shader at all. three (r187, canReferenceInstanceData in
 * nodes/accessors/Instance.js) shares an instanced one only while the geometry's attributes plus the instance's
 * own data (its matrix, its colour if it has one, last frame's matrix while motion vectors are drawn) fit in
 * eight vertex buffers. One attribute past that gives every mesh a shader of its own, built when it is first
 * seen, so count them before adding an attribute to scenery that is planted again and again.
 */
import type { Object3D } from 'three/webgpu'

/** Drawn frames a retired object waits, so its replacement has drawn in every pass first. */
export const RETIRE_FRAMES = 3
/** Drawn frames between re-checks of `kept` when no new retirements arrive, so stale keepers evict promptly. */
export const KEPT_SWEEP_FRAMES = 60

/** The parts of three's renderer this reads: its render objects, and their graph and pipeline. */
export interface RetireRenderer {
  _objects?: { _renderObjects?: Set<RenderObjectLike> } | null
  _nodes?: (UseMap<{ nodeBuilderState?: Used }> & { nodeBuilderCache?: Map<string, Used> }) | null
  _pipelines?: UseMap<{ pipeline?: Used }> | null
}
interface RenderObjectLike { object: Object3D }
interface Used { usedTimes: number }
interface UseMap<T> { has(o: object): boolean; get(o: object): T }

const pending: { objects: Object3D[]; frames: number }[] = []
/** Retired objects kept because one of their render objects is the last user of a graph or pipeline. */
let kept: Object3D[] = []
let idleSweepFrames = 0

/** Queue these objects and all their descendants to be freed in the renderer. Call once they are out of the scene. */
export function retire(...roots: (Object3D | null | undefined)[]): void {
  const objects: Object3D[] = []
  for (const root of roots) root?.traverse(o => { objects.push(o) })
  if (objects.length) pending.push({ objects, frames: RETIRE_FRAMES })
}

const EMPTY_USED: ReadonlySet<Used> = new Set()

/** Called once after each drawn frame (Game.step). */
export function freeRetired(renderer: RetireRenderer): void {
  let due: Set<Object3D> | null = null
  if (pending.length > 0) {
    idleSweepFrames = 0
    for (let i = pending.length - 1; i >= 0; i--) {
      const batch = pending[i]
      if (--batch.frames > 0) continue
      if (i === pending.length - 1) pending.pop()
      else pending.splice(i, 1)
      due ??= new Set<Object3D>()
      for (let j = 0; j < batch.objects.length; j++) due.add(batch.objects[j])
    }
    if (!due) return
  } else {
    if (kept.length === 0) { idleSweepFrames = 0; return }
    if (++idleSweepFrames < KEPT_SWEEP_FRAMES) return
    idleSweepFrames = 0
    due = new Set<Object3D>()
  }
  // The objects kept last time are looked at again: a rebuild may have given their graphs new users.
  for (let i = 0; i < kept.length; i++) due.add(kept[i])
  kept.length = 0
  // Drop any object put back into a scene before indexing render objects.
  for (const o of due) if (inScene(o)) due.delete(o)
  if (due.size === 0) return
  const all = renderer._objects?._renderObjects
  const byObject = new Map<Object3D, RenderObjectLike[]>()
  if (all) {
    for (const ro of all) {
      if (!due.has(ro.object)) continue
      const list = byObject.get(ro.object)
      if (list) list.push(ro)
      else byObject.set(ro.object, [ro])
    }
  }
  // Only graphs in three's shared cache can be lost and rebuilt; one built for a single object never is.
  const cache = renderer._nodes?.nodeBuilderCache
  const shared: ReadonlySet<Used> = cache && cache.size > 0 ? new Set<Used>(cache.values()) : EMPTY_USED
  for (const o of due) {
    const ros = byObject.get(o)
    let isLast = false
    if (ros) {
      for (let i = 0; i < ros.length; i++) {
        if (lastUser(renderer, ros[i], shared)) { isLast = true; break }
      }
    }
    if (isLast) kept.push(o)
    else o.dispose()
  }
}

/** Dispose and drop every pending and kept object (for Game.dispose teardown). */
export function clearRetired(): void {
  idleSweepFrames = 0
  const all = new Set<Object3D>()
  for (let i = 0; i < pending.length; i++) {
    const objs = pending[i].objects
    for (let j = 0; j < objs.length; j++) all.add(objs[j])
  }
  pending.length = 0
  for (let i = 0; i < kept.length; i++) all.add(kept[i])
  kept.length = 0
  for (const o of all) if (!inScene(o)) o.dispose()
}

/** Objects waiting to be freed and objects kept for their graphs, for tests and diagnostics. */
export function retiredCounts(): { pending: number; kept: number } {
  let count = 0
  for (let i = 0; i < pending.length; i++) count += pending[i].objects.length
  return { pending: count, kept: kept.length }
}

/** Whether this render object is the only user of its shared node graph or its pipeline. */
function lastUser(renderer: RetireRenderer, ro: RenderObjectLike, shared: ReadonlySet<Used>): boolean {
  const nodes = renderer._nodes, pipelines = renderer._pipelines
  const graph = !ro.object.userData?.ownGraph && nodes?.has(ro) ? nodes.get(ro).nodeBuilderState : undefined
  const pipeline = pipelines?.has(ro) ? pipelines.get(ro).pipeline : undefined
  return (!!graph && shared.has(graph) && graph.usedTimes <= 1) || (!!pipeline && pipeline.usedTimes <= 1)
}

function inScene(o: Object3D): boolean {
  let p: Object3D | null = o
  while (p) { if ((p as { isScene?: boolean }).isScene) return true; p = p.parent }
  return false
}
