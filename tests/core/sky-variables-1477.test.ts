/**
 * The sky's shader with its working variables inside its main function (#1477, src/core/skyVariables.ts). A wrong move
 * here is a sky that does not build, or one that lost a value another function reads.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { installShaderModuleCache } from '../../src/core/shaderModuleCache'
import { mainOwnVariables, skyOwnVariables } from '../../src/core/skyVariables'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const loose = (code: string): string[] => [...code.matchAll(/^[ \t]*var<private> (\w+)/gm)].map(m => m[1])

const SHARED = `var<private> shared0 : f32;
var<private> alone : vec3<f32>;

fn helper ( x : f32 ) -> f32 { shared0 = x; return shared0 * 2.0; }

@fragment
fn main( @location( 0 ) place : vec3<f32> ) -> @location( 0 ) vec4<f32> {
	alone = place;
	return vec4<f32>( alone, helper( alone.x ) + shared0 );
}
`

describe('the sky with its own variables', () => {
  it('leaves a variable that a second function uses where that function finds it', () => {
    const text = mainOwnVariables(SHARED)
    expect(loose(text)).toEqual(['shared0'])
    expect(text).toMatch(/fn main\([^{]*\{\s*var alone : vec3<f32>;/)
    expect(shaderScopeErrors('', text, 'wgsl')).toEqual([])
    expect(mainOwnVariables(text)).toBe(text)
  })

  it('declares nearly all of the real sky\'s variables inside, changes no other line, and is still whole', () => {
    const sky = new AlienSkyMesh()
    try {
      const { vertex, fragment } = buildStages(sky as unknown as THREE.Mesh, THREE.WGSLNodeBuilder, [], ['shader-f16'])
      const text = mainOwnVariables(fragment), before = loose(fragment), after = loose(text)
      expect(before.length).toBeGreaterThan(20)
      expect(after.length).toBeLessThan(before.length / 10)
      // Against the untouched text's own list: the half precision helper names a local `out`, which this check calls reserved.
      expect(shaderScopeErrors(vertex, text, 'wgsl')).toEqual(shaderScopeErrors(vertex, fragment, 'wgsl'))
      const rest = (code: string): string[] => code.split('\n').filter(line => line.trim() && !/^\s*var(?:<private>)? \w+ : [^=]+;\s*$/.test(line))
      expect(rest(text)).toEqual(rest(fragment))
      const declared = (code: string): string[] => [...code.matchAll(/^\s*var(?:<private>)? (\w+ : [^=;]+);/gm)].map(m => m[1].trim()).sort()
      expect(declared(text)).toEqual(declared(fragment))
    } finally { sky.geometry.dispose(); (sky.material as THREE.Material).dispose() }
  })

  it('hands back any other text as it was', () => {
    for (const text of ['', 'void main() { gl_FragColor = vec4( 1.0 ); }', SHARED.replace('@fragment', '@vertex'), SHARED.replace('fn main', 'fn other')]) expect(mainOwnVariables(text)).toBe(text)
    expect(skyOwnVariables(SHARED, 'fragment', 'terrain')).toBe(SHARED)
    expect(skyOwnVariables(SHARED, 'vertex', 'sky-dome')).toBe(SHARED)
    expect(skyOwnVariables(SHARED, 'fragment', 'sky-dome')).toBe(mainOwnVariables(SHARED))
  })

  it('gives the device the new text and three its own', () => {
    const sent: string[] = [], made = new Map<object, { module?: unknown }>()
    const backend = {
      isWebGPUBackend: true, device: {},
      get(key: object) { let entry = made.get(key); if (!entry) made.set(key, entry = {}); return entry },
      createProgram(program: { code: string }) { sent.push(program.code); backend.get(program).module = { module: {}, entryPoint: 'main' } },
    }
    installShaderModuleCache({ backend } as never, skyOwnVariables)
    const program = { code: SHARED, stage: 'fragment', name: 'sky-dome' }
    backend.createProgram(program)
    expect(sent).toEqual([mainOwnVariables(SHARED)])
    expect(program.code).toBe(SHARED)
  })
})
