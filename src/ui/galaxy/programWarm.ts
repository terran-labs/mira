/**
 * The lobby's shader programs, compiled ahead on a fresh context (issue 89). The lobby gives its
 * graphics back during play, so leaving a world makes its contexts again. Each module used to
 * compile and link its programs and ask for the link status at once, and that question waits for
 * the compile: 60 to 130 ms on the first frame of the climb out of a world under WebGPU, and up to
 * 650 ms when the game also drew with WebGL 2.
 *
 * Every lobby program goes through linkProgram, which remembers its sources by the canvas it was
 * made for (the galaxy's, the crisp wordmark's). warmPrograms starts all of those on a new context
 * without asking anything, and programsReady polls KHR_parallel_shader_compile's completion status,
 * which never waits. Once ready, the modules are made as before: linkProgram hands each its
 * finished program, and their link-status checks return at once.
 *
 * The first showing after a load has nothing remembered: it compiles as it always has, behind the
 * loading veil.
 */
type Sources = readonly [vertex: string, fragment: string]
type ParallelCompileExt = { COMPLETION_STATUS_KHR: number }
const seen = new Map<string, Map<string, Sources>>()
const ahead = new WeakMap<WebGL2RenderingContext, Map<string, WebGLProgram>>()
const parallelExtCache = new WeakMap<WebGL2RenderingContext, ParallelCompileExt | null>()
const completedPrograms = new WeakSet<WebGLProgram>()
let parallelCompileSupport: boolean | null = null

const roleOf = (gl: WebGL2RenderingContext) => (gl.canvas as HTMLCanvasElement | undefined)?.className ?? ''
const keyOf = (vertex: string, fragment: string) => `${vertex}\u0000${fragment}`

function getParallelExt(gl: WebGL2RenderingContext): ParallelCompileExt | null {
  let ext = parallelExtCache.get(gl)
  if (ext === undefined) {
    ext = (gl.getExtension('KHR_parallel_shader_compile') as ParallelCompileExt | null) ?? null
    parallelExtCache.set(gl, ext)
  }
  return ext
}

/** Cached KHR_parallel_shader_compile capability once probed on any lobby WebGL2 context. */
export function hasParallelCompile(): boolean | null {
  return parallelCompileSupport
}

function attachShader(gl: WebGL2RenderingContext, program: WebGLProgram, type: number, source: string): boolean {
  const shader = gl.createShader(type)
  if (!shader) return false
  gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader); gl.deleteShader(shader)
  return true
}

/** Compiles and links without asking for the result. */
function build(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const program = gl.createProgram()
  if (!program) return null
  if (!attachShader(gl, program, gl.VERTEX_SHADER, vertex) || !attachShader(gl, program, gl.FRAGMENT_SHADER, fragment)) {
    gl.deleteProgram(program)
    return null
  }
  gl.linkProgram(program)
  return program
}

/**
 * A linked program for these sources: the one warmPrograms started, or one compiled now. The
 * caller checks LINK_STATUS as before (at once for a warmed program) and deletes it if it failed.
 */
export function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const key = keyOf(vertex, fragment), role = roleOf(gl)
  let sources = seen.get(role)
  if (!sources) seen.set(role, sources = new Map())
  sources.set(key, [vertex, fragment])
  const waiting = ahead.get(gl), program = waiting?.get(key)
  if (program) { waiting!.delete(key); return program }
  return build(gl, vertex, fragment)
}

/** True when there is something to warm for this context and the browser can report progress. */
export function canWarm(gl: WebGL2RenderingContext): boolean {
  const supported = !!getParallelExt(gl)
  parallelCompileSupport = supported
  return (seen.get(roleOf(gl))?.size ?? 0) > 0 && supported
}

/** Starts every program this context's role has used, without waiting for any. */
export function warmPrograms(gl: WebGL2RenderingContext): void {
  const sources = seen.get(roleOf(gl))
  const supported = !!getParallelExt(gl)
  parallelCompileSupport = supported
  if (!sources || !supported) return
  const waiting = ahead.get(gl) ?? new Map<string, WebGLProgram>()
  ahead.set(gl, waiting)
  for (const [key, [vertex, fragment]] of sources) if (!waiting.has(key)) { const p = build(gl, vertex, fragment); if (p) waiting.set(key, p) }
}

/** Delete any warmed programs for `gl` that acquire() did not claim (for example disabled glass). */
export function flushWarmed(gl: WebGL2RenderingContext): void {
  const waiting = ahead.get(gl)
  if (!waiting) return
  for (const program of waiting.values()) gl.deleteProgram(program)
  waiting.clear()
  ahead.delete(gl)
}

/** True once every warmed program has finished compiling and linking (a non-blocking query). */
export function programsReady(gl: WebGL2RenderingContext): boolean {
  const ext = getParallelExt(gl)
  const waiting = ahead.get(gl)
  if (!ext || !waiting || gl.isContextLost()) return true
  for (const program of waiting.values()) {
    if (completedPrograms.has(program)) continue
    if (!gl.getProgramParameter(program, ext.COMPLETION_STATUS_KHR)) return false
    completedPrograms.add(program)
  }
  return true
}
