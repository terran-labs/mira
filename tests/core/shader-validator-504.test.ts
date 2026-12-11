/**
 * Automated CPU WGSL/GLSL Shader Validator Gate (#504).
 *
 * Catches every major GPU pipeline rejection class on CPU before any Chrome slot is spent:
 *   1. WGSL reserved & future-reserved keywords (`meta`, `self`, `super`, `type`, `ref`, `in`,
 *      `out`, `target`, `where`, `yield`, etc.) as fn/param/var/struct/field names (reproducing
 *      the Wave 5A `AlienSkyMesh` `meta` parameter crash on real WebGPU Chrome!).
 *   2. Undeclared WGSL/GLSL varyings & locals (`unresolved value 'nodeVarying3'`, #503).
 *   3. Unbalanced delimiters & leaked JS `undefined`/`NaN` tokens in shader source.
 *   4. WebGPU vertex buffer slot limit (`<= 8`, catching #486 Mars pebbles 12-buffer & dust-devil
 *      8-buffer pipeline rejections) while properly grouping interleaved attributes.
 *   5. Validates real Mira TSL shaders (godRays, sunOptics, AlienSkyMesh, etc.) across WGSL & GLSL.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { Fn, dot, float, uniform, vec3, vec4 } from 'three/tsl'
import {
  WEBGPU_MAX_VERTEX_BUFFERS,
  WGSL_RESERVED_KEYWORDS,
  countVertexBuffers,
  shaderScopeErrors,
  validateShaderMesh,
  wgslReservedKeywordErrors,
  wgslSyntaxErrors,
} from '../lib/shaderScope'
import {
  createGodRayUniforms,
  godRayCloudOpen,
  godRayEmitter,
  godRayShade,
} from '../../src/fx/post/godRays'
import { iceHaloSky } from '../../src/world/sky/sunOpticsNodes'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'

describe('CPU WGSL reserved-keyword, syntax, scope & vertex-buffer validator (#504)', () => {
  it('immediately rejects a TSL shader using WGSL reserved keyword `meta` (Wave 5A regression)', () => {
    expect(WGSL_RESERVED_KEYWORDS.has('meta')).toBe(true)

    // Reproduce the exact Wave 5A AlienSkyMesh failure: a TSL Fn with explicit layout param named `meta`.
    const badFn = Fn(([meta]: [any]) => {
      return vec3(meta.x, meta.y, meta.z)
    }, { meta: 'vec4', return: 'vec3' })

    const mat = new T.MeshBasicNodeMaterial()
    mat.colorNode = badFn(uniform(new T.Vector4(1, 0.5, 0.25, 1)))
    const geo = new T.PlaneGeometry(2, 2)
    const mesh = new T.Mesh(geo, mat)
    try {
      const errs = validateShaderMesh(mesh)
      expect(errs.some(e => e.includes("'meta'") && e.includes('parameter name'))).toBe(true)
    } finally {
      mat.dispose()
      geo.dispose()
    }
  })

  it('flags reserved WGSL keywords across fn, parameter, variable, struct, and field positions without false-positiving comments', () => {
    const badWgsl = `
      // Comment mentioning meta, self, super, target, ref, yield — must be ignored!
      /* Block comment with /* nested meta and type */ still ignored */
      struct target {
        @location(0) ref: vec3<f32>,
        okField: f32,
      }
      fn yield(@location(0) self: vec3<f32>, where: f32, goodParam: f32) -> f32 {
        let super = self.x + where;
        var<function> in: f32 = super;
        const type = 1.0;
        return in + type + goodParam;
      }
    `
    const errs = wgslReservedKeywordErrors(badWgsl, 'fragment')
    for (const kw of ['target', 'ref', 'yield', 'self', 'where', 'super', 'in', 'type']) {
      expect(errs.some(e => e.includes(`'${kw}'`)), `expected reserved keyword '${kw}' to be flagged`).toBe(true)
    }
    expect(errs.some(e => e.includes('okField') || e.includes('goodParam'))).toBe(false)

    // Clean WGSL with reserved words ONLY inside comments passes cleanly.
    const cleanWgsl = `
      // meta self super target ref where yield type in out
      struct CleanData { @location(0) albedo: vec3<f32>, }
      fn shadeClean(bodyMeta: vec4<f32>, worldPos: vec3<f32>) -> vec3<f32> {
        let strength = bodyMeta.x;
        return worldPos * strength;
      }
    `
    expect(wgslReservedKeywordErrors(cleanWgsl, 'fragment')).toEqual([])
  })

  it('catches unbalanced WGSL delimiters, leaked NaN/undefined tokens, and undeclared varyings (#503)', () => {
    expect(wgslSyntaxErrors('fn main() { let x = (1.0 + 2.0; }', 'fragment').length).toBeGreaterThan(0)
    expect(wgslSyntaxErrors('fn main() { let x = undefined; }', 'fragment').length).toBeGreaterThan(0)
    expect(wgslSyntaxErrors('fn main() { let x = NaN; }', 'fragment').length).toBeGreaterThan(0)

    // #503 hex-paint fault: fragment fn reads undeclared nodeVarying3
    const brokenVert = '@vertex fn main() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }'
    const brokenFrag = 'fn helper() -> f32 { return nodeVarying3; } @fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(helper()); }'
    const scopeErrs = shaderScopeErrors(brokenVert, brokenFrag, 'wgsl')
    expect(scopeErrs.some(e => e.includes('nodeVarying3'))).toBe(true)
  })

  it('enforces the WebGPU 8-vertex-buffer limit (#486) while deduplicating interleaved buffers', () => {
    const geoBad = new T.BufferGeometry()
    for (let i = 0; i < 9; i++) {
      geoBad.setAttribute(i === 0 ? 'position' : `aExtra${i}`, new T.BufferAttribute(new Float32Array(9), 3))
    }
    const mat = new T.MeshBasicNodeMaterial()
    const badMesh = new T.Mesh(geoBad, mat)
    try {
      expect(countVertexBuffers(badMesh).count).toBe(9)
      const errs = validateShaderMesh(badMesh, { backends: [] })
      expect(errs.some(e => e.includes('exceeding WebGPU limit 8'))).toBe(true)
    } finally {
      geoBad.dispose()
    }

    // Interleaved attributes sharing one InterleavedBuffer count as a single vertex buffer.
    const geoInterleaved = new T.BufferGeometry()
    const ib = new T.InterleavedBuffer(new Float32Array(18), 6)
    geoInterleaved.setAttribute('position', new T.InterleavedBufferAttribute(ib, 3, 0))
    geoInterleaved.setAttribute('normal', new T.InterleavedBufferAttribute(ib, 3, 3))
    const goodMesh = new T.Mesh(geoInterleaved, mat)
    try {
      expect(countVertexBuffers(goodMesh).count).toBe(1)
      expect(WEBGPU_MAX_VERTEX_BUFFERS).toBe(8)
      expect(validateShaderMesh(goodMesh, { backends: [] })).toEqual([])
    } finally {
      geoInterleaved.dispose()
      mat.dispose()
    }
  })

  it('validates real Mira TSL shaders (godRays, sunOptics, AlienSkyMesh) across both WGSL and GLSL', () => {
    const plane = new T.PlaneGeometry(2, 2)
    const sphere = new T.SphereGeometry(1, 8, 6)
    try {
      // 1. Reworked crepuscular godRays composite + emitter + cloud open nodes (#494)
      const g = createGodRayUniforms()
      const rayMat = new T.MeshBasicNodeMaterial()
      const em = godRayEmitter(float(0.95), g)
      const open = godRayCloudOpen(float(0.35), g)
      rayMat.colorNode = godRayShade(vec3(0.4, 0.5, 0.7), vec4(em.mul(open), open, em, 1), float(1), float(0.95), g)
      const rayMesh = new T.Mesh(plane, rayMat)
      expect(validateShaderMesh(rayMesh), 'godRays nodes').toEqual([])
      rayMat.dispose()

      // 2. Ice halo & sundogs sky shader (#470 / #494)
      const haloMat = new T.MeshBasicNodeMaterial()
      const ray = uniform(new T.Vector3(0.3, 0.2, 0.93).normalize())
      const sun = uniform(new T.Vector3(0, 0.2, 0.98).normalize())
      haloMat.colorNode = iceHaloSky(ray, sun, dot(ray, sun), uniform(1), uniform(0.75), uniform(0.9), uniform(0.384))
      const haloMesh = new T.Mesh(sphere, haloMat)
      expect(validateShaderMesh(haloMesh), 'iceHaloSky').toEqual([])
      haloMat.dispose()

      // 3. Full AlienSkyMesh (sky dome + sun optics + planets)
      const sky = new AlienSkyMesh()
      expect(validateShaderMesh(sky), 'AlienSkyMesh').toEqual([])
      sky.dispose()
    } finally {
      plane.dispose()
      sphere.dispose()
    }
  })
})
