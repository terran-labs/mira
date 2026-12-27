/** Apart from generate.ts, which the passes import and which imports them: a pass is made while its file loads. */
import { type SliceStep, drain } from '../../core/sliced'
import type { TerrainData, TerrainPass } from './generate'

type Steps = (data: TerrainData, working?: () => void) => Generator<SliceStep, void>

/** A pass written in pieces (TerrainPass.steps). Its `run` does them all at once, as the worker and the tests want it. */
export function slicedPass(name: string, steps: Steps): TerrainPass & { steps: Steps } {
  return { name, steps, run(data, working) { drain(steps(data, working)) } }
}
