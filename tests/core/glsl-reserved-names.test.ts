/**
 * A typed shader function's parameter names are written into the shader as they are. One named
 * `flat`, a reserved word in GLSL ES 3.00, stopped every WebGL 2 fragment shader that carried it
 * from compiling: 118 errors on entering a world, shipped in v26.12.803 and found with issue 445.
 * WebGPU's WGSL accepts the name, so nothing failed where it was written, and no test that runs
 * without a WebGL 2 driver can see it. This reads the sources instead: the one check that
 * catches it before a browser does.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

/** GLSL ES 3.00 keywords and words reserved for future use (section 3.8 of its specification). */
const RESERVED = [
  'flat', 'smooth', 'centroid', 'noperspective', 'sample', 'patch', 'invariant', 'layout', 'precision', 'lowp', 'mediump', 'highp',
  'in', 'out', 'inout', 'uniform', 'varying', 'attribute', 'const', 'struct', 'discard', 'return', 'break', 'continue', 'do', 'for', 'while',
  'if', 'else', 'switch', 'case', 'default', 'void', 'bool', 'int', 'uint', 'float', 'true', 'false',
  'filter', 'input', 'output', 'common', 'partition', 'active', 'inline', 'noinline', 'volatile', 'public', 'static', 'extern', 'external',
  'interface', 'long', 'short', 'double', 'half', 'fixed', 'unsigned', 'superp', 'namespace', 'using', 'sizeof', 'cast', 'union', 'enum',
  'typedef', 'template', 'this', 'resource', 'goto', 'subroutine', 'coherent', 'restrict', 'readonly', 'writeonly', 'atomic_uint',
  'asm', 'class', 'packed', 'hvec2', 'hvec3', 'hvec4', 'dvec2', 'dvec3', 'dvec4', 'fvec2', 'fvec3', 'fvec4',
  'sampler2D', 'sampler3D', 'samplerCube', 'sampler2DShadow', 'sampler2DArray',
]

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (name.endsWith('.ts')) out.push(path)
  }
  return out
}

/** A typed layout entry, `name: 'vec2'` and its kin, whose name is reserved. The function's own `return` entry is not a parameter. */
const entry = new RegExp(`(?<![\\w.'])(${RESERVED.filter(word => word !== 'return').join('|')}): '(?:float|int|uint|bool|[biu]?vec[234]|mat[234])'`, 'g')

it('finds a reserved name where there is one', () => {
  expect([...`{ vent: 'vec4', flat: 'vec2', return: 'float' }`.matchAll(entry)].map(m => m[1])).toEqual(['flat'])
  expect([...`{ sample: 'float', out: 'vec3' }`.matchAll(entry)].map(m => m[1])).toEqual(['sample', 'out'])
  expect([...`{ flatView: 'vec2', inputs: 'float', return: 'float' }`.matchAll(entry)]).toEqual([])
})

it('no typed shader function under src/ names a parameter with a GLSL reserved word', () => {
  const found: string[] = []
  for (const file of sources('src')) for (const hit of readFileSync(file, 'utf8').matchAll(entry)) found.push(`${file}: ${hit[0]}`)
  expect(found).toEqual([])
})
