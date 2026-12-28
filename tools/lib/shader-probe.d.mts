/** The page and the serializable snapshot stay opaque to the renderer tests. */
export function installShaderProbe(page?: object): void
export function shaderReport(snapshot: unknown, load: { before: number; after: number; cores: number }): {
  builds: { what: string; problem: string }[]
  failures: { what: string; problem: string }[]
  lines: string[]
}
