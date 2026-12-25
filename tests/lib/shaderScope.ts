// Whole-shader CPU validation gate for node materials (#503, #504), built with three's own WGSL
// and GLSL builders. Catches GPU-rejection bugs before any browser or Chrome slot is spent:
//   1. Undeclared varyings or locals in WGSL/GLSL (`unresolved value 'nodeVarying3'`, #503).
//   2. WGSL reserved & future-reserved keywords used as parameter, variable, struct, field, or
//      function identifiers (e.g. `meta` in AlienSkyMesh Wave 5A, `self`, `super`, `type`, `ref`,
//      `target`, `where`, `yield`, etc., #504).
//   3. Structural WGSL syntax checks (balanced braces/parens/brackets, NaN/undefined leaks).
//   4. WebGPU vertex buffer count (`<= 8` default limit, catching #486 pebbles 12-buffer and dust
//      devils 8-buffer pipeline rejections).
//
// Reuse from any shader material's tests:
//   expect(validateShaderMesh(mesh)).toEqual([])
// or per-stage:
//   const { vertex, fragment } = buildStages(mesh, T.WGSLNodeBuilder)
//   expect(shaderScopeErrors(vertex, fragment, 'wgsl')).toEqual([])
import * as T from 'three/webgpu'

/** WebGPU guaranteed default `maxVertexBuffers` limit across browsers & mobile devices. */
export const WEBGPU_MAX_VERTEX_BUFFERS = 8

/**
 * Full W3C WGSL 1.0 reserved & future-reserved word set (§14.3) that WebGPU Tint/Naga parsers
 * reject when used as variable, parameter, struct, field, or function identifiers.
 */
export const WGSL_RESERVED_KEYWORDS: ReadonlySet<string> = new Set([
  // WGSL reserved words (§14.3, W3C WGSL spec)
  'NULL', 'Self', 'abstract', 'active', 'alignas', 'alignof', 'as', 'asm', 'asm_fragment',
  'async', 'attribute', 'auto', 'await', 'become', 'cast', 'class', 'co_await', 'co_return',
  'co_yield', 'coherent', 'column_major', 'common', 'compile', 'compile_fragment', 'concept',
  'const_cast', 'consteval', 'constexpr', 'constinit', 'crate', 'debugger', 'decltype',
  'delete', 'demote', 'demote_to_helper', 'do', 'dynamic_cast', 'enum', 'explicit', 'export',
  'extends', 'extern', 'external', 'fallthrough', 'filter', 'final', 'finally', 'friend',
  'from', 'fxgroup', 'get', 'goto', 'groupshared', 'highp', 'impl', 'implements', 'import',
  'inline', 'instanceof', 'interface', 'layout', 'lowp', 'macro', 'macro_rules', 'match',
  'mediump', 'meta', 'mod', 'module', 'move', 'mut', 'mutable', 'namespace', 'new', 'nil',
  'noexcept', 'noinline', 'nointerpolation', 'non_coherent', 'noncoherent', 'noperspective',
  'null', 'nullptr', 'of', 'operator', 'package', 'packoffset', 'partition', 'pass', 'patch',
  'pixelfragment', 'precise', 'precision', 'premerge', 'priv', 'protected', 'pub', 'public',
  'readonly', 'ref', 'regardless', 'register', 'reinterpret_cast', 'require', 'resource',
  'restrict', 'self', 'set', 'shared', 'sizeof', 'smooth', 'snorm', 'static', 'static_assert',
  'static_cast', 'std', 'subroutine', 'super', 'target', 'template', 'this', 'thread_local',
  'throw', 'trait', 'try', 'type', 'typedef', 'typeid', 'typename', 'typeof', 'union',
  'unless', 'unorm', 'unsafe', 'unsized', 'use', 'using', 'varying', 'virtual', 'volatile',
  'wgsl', 'where', 'with', 'writeonly', 'yield',
  // Core WGSL keywords invalid as user identifiers in param/var/field/fn positions
  'alias', 'break', 'case', 'const', 'const_assert', 'continue', 'continuing', 'default',
  'diagnostic', 'discard', 'else', 'enable', 'false', 'fn', 'for', 'if', 'let', 'loop',
  'override', 'requires', 'return', 'struct', 'switch', 'true', 'var', 'while',
  // Common GLSL keywords that fail if accidentally emitted as WGSL parameter/var identifiers
  'in', 'out',
])

type Built = { scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; build(): void; getUniformBufferLimit(): number; fragmentShader: string; vertexShader: string }

/**
 * Vertex and fragment source for a mesh's current material, as the WebGPU or WebGL 2 backend would compile it.
 * `features` are the device's, for example `shader-f16`.
 */
export function buildStages(mesh: T.Mesh, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, lights: T.Light[] = [], features: readonly string[] = []): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => features.includes(name)
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sky = new T.HemisphereLight()
  let top: T.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    // There is no device to ask, and an instanced mesh asks: the limit every WebGPU device grants.
    b.getUniformBufferLimit = () => 65536
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([sky, ...lights])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally { scene.remove(top) }
}

/**
 * Shader source with three's running ids numbered by first use, so that two builds can be compared. Object ids (`name_123`)
 * differ between any two builds; the names three gives a helper function that has none (`fn12`) differ between two loads of a module.
 */
export function steadyNames(source: string): string {
  const seen = new Map<string, string>()
  return source.replace(/\b(fn|[A-Za-z]\w*?_)(\d+)\b/g, (whole, stem) => { if (!seen.has(whole)) seen.set(whole, `${stem}#${seen.size}`); return seen.get(whole)! })
}

/** Strip WGSL `//` line comments and nested `/* ... *\/` block comments cleanly. */
export function stripWgslComments(src: string): string {
  let out = '', i = 0, depth = 0
  const n = src.length
  while (i < n) {
    const c = src[i], next = i + 1 < n ? src[i + 1] : ''
    if (depth === 0 && c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      depth++; i += 2; continue
    }
    if (depth > 0 && c === '*' && next === '/') {
      depth--; i += 2; continue
    }
    if (depth === 0) out += c
    i++
  }
  return out
}

/** Remove WGSL `@attr(...)` / `@attr` decorators from a declaration snippet before identifier parsing. */
function stripWgslAttrs(snippet: string): string {
  let out = '', i = 0
  const n = snippet.length
  while (i < n) {
    if (snippet[i] === '@') {
      i++
      while (i < n && /[\w]/.test(snippet[i])) i++
      while (i < n && /\s/.test(snippet[i])) i++
      if (i < n && snippet[i] === '(') {
        let d = 1; i++
        while (i < n && d > 0) {
          if (snippet[i] === '(') d++
          else if (snippet[i] === ')') d--
          i++
        }
      }
      out += ' '
      continue
    }
    out += snippet[i++]
  }
  return out
}

/**
 * Scan generated WGSL for W3C WGSL reserved / future-reserved keywords used as function names,
 * parameter names, variable/let/const/override declarations, struct names, or struct field names.
 */
export function wgslReservedKeywordErrors(src: string, stage = 'wgsl'): string[] {
  const clean = stripWgslComments(src)
  const errors: string[] = []
  const seen = new Set<string>()
  const flag = (kind: string, name: string) => {
    if (!WGSL_RESERVED_KEYWORDS.has(name)) return
    const key = `${stage}:${kind}:${name}`
    if (seen.has(key)) return
    seen.add(key)
    errors.push(`${stage} uses WGSL reserved keyword '${name}' as ${kind}`)
  }

  // 1. Function names and parameter names: `fn name(@attr p1: T1, p2: T2)`
  const fnRe = /\bfn\s+([A-Za-z_]\w*)\s*\(/g
  for (let m = fnRe.exec(clean); m; m = fnRe.exec(clean)) {
    flag('function name', m[1])
    let p = m.index + m[0].length, depth = 1
    while (p < clean.length && depth > 0) {
      if (clean[p] === '(') depth++
      else if (clean[p] === ')') depth--
      p++
    }
    const rawParams = stripWgslAttrs(clean.slice(m.index + m[0].length, p - 1))
    for (const part of rawParams.split(',')) {
      const pm = /^\s*([A-Za-z_]\w*)\s*:/.exec(part)
      if (pm) flag('parameter name', pm[1])
    }
  }

  // 2. Variable / constant declarations: `var<...> name`, `var name`, `let name`, `const name`, `override name`
  const declRe = /\b(?:var(?:\s*<[^>]*>)?|let|const|override)\s+([A-Za-z_]\w*)\b/g
  for (let m = declRe.exec(clean); m; m = declRe.exec(clean)) {
    flag('variable name', m[1])
  }

  // 3. Struct names and struct field names: `struct Name { field: Type, ... }`
  const structRe = /\bstruct\s+([A-Za-z_]\w*)\s*\{/g
  for (let m = structRe.exec(clean); m; m = structRe.exec(clean)) {
    flag('struct name', m[1])
    let p = m.index + m[0].length, depth = 1
    while (p < clean.length && depth > 0) {
      if (clean[p] === '{') depth++
      else if (clean[p] === '}') depth--
      p++
    }
    const rawBody = stripWgslAttrs(clean.slice(m.index + m[0].length, p - 1))
    for (const field of rawBody.split(/[,;\n]/)) {
      const fm = /^\s*([A-Za-z_]\w*)\s*:/.exec(field)
      if (fm) flag('struct field', fm[1])
    }
  }

  return errors
}

/** Structural WGSL syntax checks: balanced delimiters, no NaN/undefined token leaks. */
export function wgslSyntaxErrors(src: string, stage = 'wgsl'): string[] {
  const clean = stripWgslComments(src)
  const errors: string[] = []
  let braces = 0, parens = 0, brackets = 0
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]
    if (c === '{') braces++
    else if (c === '}') { braces--; if (braces < 0) { errors.push(`${stage} has unmatched '}'`); break } }
    else if (c === '(') parens++
    else if (c === ')') { parens--; if (parens < 0) { errors.push(`${stage} has unmatched ')'`); break } }
    else if (c === '[') brackets++
    else if (c === ']') { brackets--; if (brackets < 0) { errors.push(`${stage} has unmatched ']'`); break } }
  }
  if (braces > 0) errors.push(`${stage} has ${braces} unclosed '{'`)
  if (parens > 0) errors.push(`${stage} has ${parens} unclosed '('`)
  if (brackets > 0) errors.push(`${stage} has ${brackets} unclosed '['`)
  if (/\b(?:undefined|NaN)\b/.test(clean)) {
    errors.push(`${stage} contains leaked JS 'undefined' or 'NaN' token`)
  }
  return errors
}

/** Node-generated identifiers: varyings (`nodeVarying3`) and temporaries (`nodeVar12`). */
const NODE_NAME = /(?<![.\w])(nodeVar(?:ying)?\d+)\b/g

/** WGSL: every node identifier a function reads is a parameter, a local or a module-scope declaration. */
function wgslErrors(src: string, stage: string): string[] {
  const errors: string[] = [
    ...wgslReservedKeywordErrors(src, stage),
    ...wgslSyntaxErrors(src, stage),
  ]
  const moduleNames = new Set<string>(), fns: { name: string; params: string; body: string }[] = []
  let depth = 0, top = ''
  for (let i = 0; i < src.length; i++) {
    if (depth === 0) {
      const m = /^fn\s+(\w+)\s*\(/.exec(src.slice(i, i + 200))
      if (m) {
        // Parameters run to the matching parenthesis, the body to the matching brace.
        let p = i + m[0].length, d = 1
        while (p < src.length && d > 0) { if (src[p] === '(') d++; else if (src[p] === ')') d--; p++ }
        const params = src.slice(i + m[0].length, p - 1)
        let b = src.indexOf('{', p), e = b + 1
        d = 1
        while (e < src.length && d > 0) { if (src[e] === '{') d++; else if (src[e] === '}') d--; e++ }
        fns.push({ name: m[1], params, body: src.slice(b + 1, e - 1) })
        moduleNames.add(m[1]); i = e - 1; continue
      }
    }
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (depth === 0) top += c
  }
  for (const m of top.matchAll(/\b(?:var(?:<[^>]*>)?|const|override|alias|struct|let)\s+(\w+)/g)) moduleNames.add(m[1])
  for (const fn of fns) {
    const scope = new Set(moduleNames)
    for (const m of fn.params.matchAll(/(\w+)\s*:/g)) scope.add(m[1])
    for (const m of fn.body.matchAll(/\b(?:var(?:<[^>]*>)?|let|const)\s+(\w+)/g)) scope.add(m[1])
    const missing = new Set<string>()
    for (const m of fn.body.matchAll(NODE_NAME)) if (!scope.has(m[1])) missing.add(m[1])
    for (const name of missing) errors.push(`${stage} fn ${fn.name} reads ${name}, which is not in its scope`)
  }
  return errors
}

/** GLSL: every node identifier is declared somewhere in the stage (globals, parameters or locals). */
function glslErrors(src: string, stage: string): string[] {
  const declared = new Set<string>()
  for (const m of src.matchAll(/\b(?:in|out|uniform|flat|highp|mediump|lowp|const)?\s*(?:float|int|uint|bool|[biu]?vec[234]|mat[234](?:x[234])?|\w+Struct|\w+)\s+(nodeVar(?:ying)?\d+)\b/g)) declared.add(m[1])
  const missing = new Set<string>()
  for (const m of src.matchAll(NODE_NAME)) if (!declared.has(m[1])) missing.add(m[1])
  const errors = [...missing].map(name => `${stage} reads ${name}, which is never declared`)
  if (/\b(?:undefined|NaN)\b/.test(stripWgslComments(src))) {
    errors.push(`${stage} contains leaked JS 'undefined' or 'NaN' token`)
  }
  return errors
}

/** Varyings the fragment stage reads that the vertex stage does not write. */
function linkErrors(vertex: string, fragment: string): string[] {
  const out = new Set<string>(), errors: string[] = []
  for (const m of vertex.matchAll(/\b(nodeVarying\d+)\b/g)) out.add(m[1])
  const read = new Set<string>()
  for (const m of fragment.matchAll(/\b(nodeVarying\d+)\b/g)) read.add(m[1])
  for (const name of read) if (!out.has(name)) errors.push(`fragment reads ${name}, which the vertex stage never writes`)
  return errors
}

/** Scope, reserved-keyword, syntax, and link errors for a built pair of stages; empty when valid. */
export function shaderScopeErrors(vertex: string, fragment: string, lang: 'wgsl' | 'glsl'): string[] {
  const each = lang === 'wgsl' ? wgslErrors : glslErrors
  return [...each(vertex, 'vertex'), ...each(fragment, 'fragment'), ...linkErrors(vertex, fragment)]
}

/**
 * Count the distinct vertex buffers a WebGPU pipeline will bind for `mesh` (grouping
 * interleaved attributes by their shared `InterleavedBuffer` and deduplicating shared arrays).
 */
export function countVertexBuffers(mesh: T.Mesh): { count: number; names: string[] } {
  const geom = mesh.geometry
  const buffers = new Set<unknown>()
  const names: string[] = []
  for (const [name, attr] of Object.entries(geom.attributes)) {
    const a = attr as T.BufferAttribute | T.InterleavedBufferAttribute
    const key = 'isInterleavedBufferAttribute' in a && a.isInterleavedBufferAttribute
      ? (a as T.InterleavedBufferAttribute).data
      : a.array
    if (!buffers.has(key)) {
      buffers.add(key)
      names.push(name)
    }
  }
  const inst = mesh as Partial<T.InstancedMesh>
  if (inst.isInstancedMesh && inst.instanceMatrix && !buffers.has(inst.instanceMatrix.array)) {
    buffers.add(inst.instanceMatrix.array)
    names.push('instanceMatrix')
  }
  if (inst.isInstancedMesh && inst.instanceColor && !buffers.has(inst.instanceColor.array)) {
    buffers.add(inst.instanceColor.array)
    names.push('instanceColor')
  }
  return { count: buffers.size, names }
}

export interface ValidateShaderOptions {
  /** Maximum distinct vertex buffers allowed (WebGPU default limit is 8). */
  readonly maxVertexBuffers?: number
  /** Backends to validate (default: both WGSL and GLSL). */
  readonly backends?: readonly ('wgsl' | 'glsl')[]
  /** Device features to report on WGSL builds, for example `['shader-f16']`. */
  readonly features?: readonly string[]
}

/**
 * Shared CPU shader validation gate (#504): builds both WGSL and GLSL stages for `mesh`,
 * checks declared identifiers, WGSL reserved keywords, syntax balance, stage varying linkage,
 * and WebGPU vertex buffer count (`<= maxVertexBuffers`, default 8). Returns an array of errors
 * (empty when ready for real WebGPU & WebGL 2 hardware).
 */
export function validateShaderMesh(mesh: T.Mesh, opts: ValidateShaderOptions = {}): string[] {
  const maxBuffers = opts.maxVertexBuffers ?? WEBGPU_MAX_VERTEX_BUFFERS
  const backends = opts.backends ?? (['wgsl', 'glsl'] as const)
  const wgslFeatures = opts.features ?? []
  const errors: string[] = []

  const vb = countVertexBuffers(mesh)
  if (vb.count > maxBuffers) {
    errors.push(`geometry binds ${vb.count} vertex buffers (${vb.names.join(', ')}), exceeding WebGPU limit ${maxBuffers}`)
  }

  for (const lang of backends) {
    const Builder = lang === 'wgsl' ? T.WGSLNodeBuilder : T.GLSLNodeBuilder
    const { vertex, fragment } = buildStages(mesh, Builder, [], lang === 'wgsl' ? wgslFeatures : [])
    for (const err of shaderScopeErrors(vertex, fragment, lang)) {
      errors.push(`[${lang}] ${err}`)
    }
  }
  return errors
}
