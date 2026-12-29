/** The page and the serializable snapshot stay opaque to the renderer tests. */
export function installShaderProbe(page?: object): void
type Counts = { builds: number; pipelines: number }
type PriorDraw = { exposed: boolean; phase: string; frame: number; ms: number; worldScene: boolean; material?: string; pipelineId?: number }
type Build = { what: string; kind: string; via?: string; pipelineId?: number; priorDraw?: PriorDraw; problem: string }
export function waitForProbeEntry(page: object, label: string, errors: string[]): Promise<void>
export function shaderReport(snapshot: unknown, load: { before: number; after: number; cores: number }, errorPass?: boolean, expected?: Counts): {
  counts: Counts
  unmeasured: boolean
  builds: Build[]
  failures: Build[]
  lines: string[]
}
export function probeVerdict(failed: boolean, unmeasured: boolean): { marker: string; code: number }
