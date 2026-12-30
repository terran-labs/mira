/**
 * Tropic's phone sea and rivers share one shader (#1571). The full sky and fog add
 * about 24,000 characters to the water test's simple haze. Shorten the text handed
 * to WebGPU, before the module cache takes its key. Keep arithmetic and bindings intact.
 */
export function mobileSeaWgsl(code: string): string {
  if (!code.includes('mobileSeaResult') || !code.includes('songLit') || !code.includes('enable f16;')) return code
  // Only Three's generated symbols. Leave an unfamiliar spelling alone if it could
  // collide with a short name or if removing line comments could eat a block comment.
  if (/\b[UVC]\d+|\/\*/.test(code)) return code
  return code
    .replace(/\bnode(Uniform|Var|Const)(\d+)(?=_sampler\b|Struct\b|\b)/g, (_, kind: string, n: string) => kind[0] + n)
    .replace(/\bvec([234])<f32>/g, 'vec$1f')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/ ?([(){},;:\[\]]) ?/g, '$1')
    // Keep the cache's function and entry point boundaries.
    .replace(/([;}])(?=fn |@fragment)/g, '$1\n')
}
