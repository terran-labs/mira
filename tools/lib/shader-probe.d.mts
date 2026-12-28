/** The page and the serializable snapshot stay opaque to the renderer tests. */
export function installShaderProbe(page?: object): void
type Counts = { builds: number; pipelines: number }
type Build = { what: string; kind: string; via?: string; pipelineId?: number; problem: string }
export function shaderReport(snapshot: unknown, load: { before: number; after: number; cores: number }, errorPass?: boolean, expected?: Counts): {
  counts: Counts
  unmeasured: boolean
  builds: Build[]
  failures: Build[]
  lines: string[]
}
export function probeVerdict(failed: boolean, unmeasured: boolean): { marker: string; code: number }
