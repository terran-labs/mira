// Whole-shader checks for node materials, built on the CPU with three's own WGSL and GLSL
// builders. A node graph can build and still be rejected by the GPU: the classic case is a
// function with an explicit layout (a real WGSL `fn`) whose body reads a varying such as
// `positionLocal` or `normalLocal` directly. WGSL varyings are parameters of the entry point,
// so the helper function names one that does not exist there ("unresolved value 'nodeVarying3'")
// and the pipeline fails on the device (#503, 9 December 2026).
//
// Reuse from any material's tests:
//   const { vertex, fragment } = buildStages(mesh, T.WGSLNodeBuilder)
//   expect(shaderScopeErrors(vertex, fragment, 'wgsl')).toEqual([])
// and the same with T.GLSLNodeBuilder and 'glsl'. `mesh` is a mesh wearing the built material;
// its scene root is lit with a hemisphere light, which most lit materials need to build.
import * as T from 'three/webgpu'

type Built = { scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; build(): void; fragmentShader: string; vertexShader: string }

/** Vertex and fragment source for a mesh's current material, as the WebGPU or WebGL 2 backend would compile it. */
export function buildStages(mesh: T.Mesh, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sky = new T.HemisphereLight()
  let top: T.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally { scene.remove(top) }
}

/** Node-generated identifiers: varyings (`nodeVarying3`) and temporaries (`nodeVar12`). */
const NODE_NAME = /(?<![.\w])(nodeVar(?:ying)?\d+)\b/g

/** WGSL: every node identifier a function reads is a parameter, a local or a module-scope declaration. */
function wgslErrors(src: string, stage: string): string[] {
  const errors: string[] = [], moduleNames = new Set<string>(), fns: { name: string; params: string; body: string }[] = []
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
  return [...missing].map(name => `${stage} reads ${name}, which is never declared`)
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

/** Scope and link errors for a built pair of stages; empty when the device would accept the names. */
export function shaderScopeErrors(vertex: string, fragment: string, lang: 'wgsl' | 'glsl'): string[] {
  const each = lang === 'wgsl' ? wgslErrors : glslErrors
  return [...each(vertex, 'vertex'), ...each(fragment, 'fragment'), ...linkErrors(vertex, fragment)]
}
