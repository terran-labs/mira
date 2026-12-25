/**
 * The shaders play is using, kept through a covered climb (#932).
 *
 * three counts the objects using each node graph and pipeline and discards one with its last user.
 * A climb redraws the scene with the next level's lights, so an object at a time it lets go of the
 * shaders play was drawing with. When Resume stops the climb, those are the shaders the very next
 * frame needs, and it built them again in front of the player. A hold counts as one more user of
 * each. It is let go when the climb finishes, or, after a stopped one, when the next climb starts:
 * whatever the first frames of play do not show is still there when the camera turns to it.
 */
interface Used { usedTimes: number }
interface HeldPipeline extends Used { cacheKey: unknown; computeProgram?: Used; vertexProgram?: Used; fragmentProgram?: Used }
/** The parts of three's renderer this reads (r187 NodeManager.delete and Pipelines.delete, whose counting it follows). */
export interface HeldShadersRenderer {
  _nodes?: { nodeBuilderCache?: Map<unknown, Used> } | null
  _pipelines?: {
    caches?: Map<unknown, HeldPipeline>
    _releasePipeline?(pipeline: HeldPipeline): void
    _releaseProgram?(program: Used): void
  } | null
}

const held = new WeakMap<Used, number>()
/** How many of a graph's or pipeline's uses are holds and not objects (retire.ts looks for the last object). */
export const heldUses = (shader: Used): number => held.get(shader) ?? 0
const count = (shader: Used, by: number) => { shader.usedTimes += by; held.set(shader, heldUses(shader) + by) }
const programsOf = (p: HeldPipeline) => [p.computeProgram, p.vertexProgram, p.fragmentProgram].filter(program => program !== undefined)

/** Hold every graph and pipeline in use now. Returns the call that lets them go, safe to repeat. */
export function holdShaders(renderer: HeldShadersRenderer): () => void {
  const graphs = [...(renderer._nodes?.nodeBuilderCache ?? [])]
  const pipelines = [...(renderer._pipelines?.caches?.values() ?? [])]
  for (const [, graph] of graphs) count(graph, 1)
  for (const pipeline of pipelines) { count(pipeline, 1); for (const program of programsOf(pipeline)) count(program, 1) }
  let holding = true
  return () => {
    if (!holding) return
    holding = false
    const cache = renderer._nodes?.nodeBuilderCache
    for (const [key, graph] of graphs) {
      count(graph, -1)
      if (graph.usedTimes === 0 && cache?.get(key) === graph) cache.delete(key)
    }
    const owner = renderer._pipelines
    for (const pipeline of pipelines) {
      count(pipeline, -1)
      for (const program of programsOf(pipeline)) count(program, -1)
      // A renderer disposed meanwhile has already freed these.
      if (owner?.caches?.get(pipeline.cacheKey) !== pipeline) continue
      if (pipeline.usedTimes === 0) owner._releasePipeline?.(pipeline)
      for (const program of programsOf(pipeline)) if (program.usedTimes === 0) owner._releaseProgram?.(program)
    }
  }
}
