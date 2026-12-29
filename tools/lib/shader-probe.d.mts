/** The page and the serializable snapshot stay opaque to the renderer tests. */
export function installShaderProbe(page?: object): void
type Counts = { builds: number; pipelines: number }
export function shaderReport(snapshot: unknown, load: { before: number; after: number; cores: number }, errorPass?: boolean, expected?: Counts): {
  counts: Counts
  unmeasured: boolean
  builds: { what: string; problem: string }[]
  failures: { what: string; problem: string }[]
  lines: string[]
}
export function probeVerdict(failed: boolean, unmeasured: boolean): { marker: string; code: number }
