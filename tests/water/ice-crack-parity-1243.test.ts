import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionWorld, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { fastNoise3, shaderF16Enabled } from '../../src/core/shaderF16'
import { createSeaIceMaterial } from '../../src/world/terrain/seaIce'
import { simplex3F16Cpu } from '../../src/world/terrain/snowCover'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  shaderF16Enabled.value = true
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

function buildSeaIce(
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  hasF16: boolean,
  options: { clipmap?: boolean; leads?: boolean } = {},
): { vertex: string; fragment: string } {
  const geo = new THREE.PlaneGeometry(10, 10)
  geo.setAttribute('iceShore', new THREE.BufferAttribute(new Float32Array(8), 2))
  const mat = createSeaIceMaterial(options)
  const mesh = new THREE.Mesh(geo, mat)
  try {
    return buildStages(mesh, Builder, [], hasF16 ? ['shader-f16'] : [])
  } finally {
    geo.dispose()
    mat.dispose()
  }
}

/** Round a JS number to IEEE-754 binary16 (half-float), matching GPU `f16` arithmetic. */
const _f32Buf = new Float32Array(1)
const _u32Buf = new Uint32Array(_f32Buf.buffer)
function f16(x: number): number {
  _f32Buf[0] = x
  const bits = _u32Buf[0]
  const sign = (bits >>> 31) ? -1 : 1
  const exp = ((bits >>> 23) & 0xff) - 127
  const frac = bits & 0x7fffff
  if (exp === 128) return frac ? NaN : sign * Infinity
  if (exp > 15) return sign * 65504
  if (exp < -24) return sign * 0
  if (exp < -14) {
    const shift = -14 - exp
    const mant = (0x800000 | frac) >>> (shift + 13)
    return sign * mant * 2 ** -24
  }
  const mant = Math.round(frac / 8192)
  return sign * (1 + mant / 1024) * 2 ** exp
}

/** Exact half-float simulation of `simplex3F16` (`src/core/shaderF16.ts`), matching WGSL f16 rounding. */
function simplex3HalfSim(px: number, py: number, pz: number): number {
  const f = Math.fround
  const px32 = f(px), py32 = f(py), pz32 = f(pz)
  const s = f(f(px32 + py32 + pz32) * f(0.33333334))
  const ix = Math.floor(f(px32 + s)), iy = Math.floor(f(py32 + s)), iz = Math.floor(f(pz32 + s))
  const t = f(f(ix + iy + iz) * f(0.16666667))
  const x0x = f16(f(px32 - ix + t)), x0y = f16(f(py32 - iy + t)), x0z = f16(f(pz32 - iz + t))

  const gx = x0y <= x0x ? 1 : 0
  const gy = x0z <= x0y ? 1 : 0
  const gz = x0x <= x0z ? 1 : 0
  const lx = 1 - gx, ly = 1 - gy, lz = 1 - gz
  const i1x = Math.min(gx, lz), i1y = Math.min(gy, lx), i1z = Math.min(gz, ly)
  const i2x = Math.max(gx, lz), i2y = Math.max(gy, lx), i2z = Math.max(gz, ly)

  const c1 = f16(0.16666667), c2 = f16(0.33333333), c3 = f16(0.5)
  const x1x = f16(f16(x0x - i1x) + c1), x1y = f16(f16(x0y - i1y) + c1), x1z = f16(f16(x0z - i1z) + c1)
  const x2x = f16(f16(x0x - i2x) + c2), x2y = f16(f16(x0y - i2y) + c2), x2z = f16(f16(x0z - i2z) + c2)
  const x3x = f16(x0x - c3), x3y = f16(x0y - c3), x3z = f16(x0z - c3)

  const corner = (dx: number, dy: number, dz: number, x: number, y: number, z: number): number => {
    const ux = ((ix | 0) + (dx | 0)) >>> 0
    const uy = ((iy | 0) + (dy | 0)) >>> 0
    const uz = ((iz | 0) + (dz | 0)) >>> 0
    const h = (Math.imul(ux, 374761393) ^ Math.imul(uy, 668265263) ^ Math.imul(uz, 2147483647)) >>> 0
    const k = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0
    const b = ((k ^ (k >>> 16)) >>> 0) & 15
    const u = b < 8 ? x : y
    const v = b < 4 ? y : (b === 12 || b === 14 ? x : z)
    const d = f16(((b & 1) !== 0 ? -u : u) + ((b & 2) !== 0 ? -v : v))
    const dot = f16(f16(f16(x * x) + f16(y * y)) + f16(z * z))
    const m = Math.max(0, f16(f16(0.6) - dot))
    const m2 = f16(m * m)
    const m4 = f16(m2 * m2)
    return f16(m4 * d)
  }

  const sum = f16(
    f16(corner(0, 0, 0, x0x, x0y, x0z) + corner(i1x, i1y, i1z, x1x, x1y, x1z)) +
    f16(corner(i2x, i2y, i2z, x2x, x2y, x2z) + corner(1, 1, 1, x3x, x3y, x3z)),
  )
  return f16(sum * 32)
}

function crackSignal(noise: (x: number, y: number, z: number) => number, wx: number, wz: number): number {
  const at = (scale: number, salt: number) => noise(wx * scale * 0.5, salt * 0.5, wz * scale * 0.5) * 0.76
  const invSmooth = (d: number, w: number) => {
    const t = Math.min(1, Math.max(0, d / w))
    return 1 - t * t * (3 - 2 * t)
  }
  let c = 0
  const a1 = at(0.009, 3.7)
  if (Math.abs(a1) < 0.211) {
    const d1 = Math.abs(a1 + at(0.045, 4.7) * 0.18)
    if (d1 < 0.03) c = invSmooth(d1, 0.03)
  }
  if (c < 0.8) {
    const a2 = at(0.045, 8.3)
    if (Math.abs(a2) < 0.206) {
      const d2 = Math.abs(a2 + at(0.225, 9.3) * 0.18)
      if (d2 < 0.025) c = Math.max(c, invSmooth(d2, 0.025) * 0.8)
    }
  }
  const a3 = at(0.16, 11.9)
  if (c < 0.7 && Math.abs(a3) < 0.211) {
    const d3 = Math.abs(a3 + at(0.8, 12.9) * 0.18)
    if (d3 < 0.03) c = Math.max(c, invSmooth(d3, 0.03) * 0.7)
  }
  return c
}

describe('ice field crack parity across WebGPU f16, WebGPU f32, and WebGL 2 (#1243)', () => {
  it('keeps level ice and faceted ice in separate material caches (#1509)', () => {
    params.set(qualityProfile.def.id, 1)
    const phone = createSeaIceMaterial()
    params.set(qualityProfile.def.id, 2)
    const desktop = createSeaIceMaterial()
    try {
      expect(phone.customProgramCacheKey()).not.toBe(desktop.customProgramCacheKey())
    } finally {
      phone.dispose()
      desktop.dispose()
    }
  })
  it.each([
    ['sheet', { clipmap: true, leads: true }],
    ['apron', { clipmap: false, leads: true }],
    ['whole', { clipmap: false, leads: false }],
  ] as const)('emits matching simplex3 noise across all three renderers with zero texture bindings (%s)', (_label, opts) => {
    const wgslF16 = buildSeaIce(THREE.WGSLNodeBuilder, true, opts)
    const wgslF32 = buildSeaIce(THREE.WGSLNodeBuilder, false, opts)
    const glsl = buildSeaIce(THREE.GLSLNodeBuilder, false, opts)

    expect(shaderScopeErrors(wgslF16.vertex, wgslF16.fragment, 'wgsl'), 'WGSL f16').toEqual([])
    expect(shaderScopeErrors(wgslF32.vertex, wgslF32.fragment, 'wgsl'), 'WGSL f32').toEqual([])
    expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), 'GLSL').toEqual([])

    // WebGPU with shader-f16 keeps simplex3F16 unchanged.
    expect(wgslF16.fragment).toContain('enable f16;')
    expect(wgslF16.fragment.match(/fn simplex3F16\s*\(/g)).toHaveLength(1)
    expect(wgslF16.fragment).not.toContain('simplex3F32')
    expect(wgslF16.fragment).not.toContain('mx_perlin_noise')

    // WebGPU without shader-f16 emits simplex3F32 (no f16 directive, no MaterialX Perlin).
    expect(wgslF32.fragment).not.toContain('enable f16;')
    expect(wgslF32.fragment).not.toContain('simplex3F16')
    expect(wgslF32.fragment.match(/fn simplex3F32\s*\(/g)).toHaveLength(1)
    expect(wgslF32.fragment).not.toContain('mx_perlin_noise')

    // WebGL 2 emits GLSL ES 3.00 simplex3F32 with explicit highp unsigned integer hashes and no MaterialX Perlin.
    expect(glsl.fragment).not.toContain('enable f16')
    expect(glsl.fragment).not.toContain('simplex3F16')
    expect(glsl.fragment.match(/float simplex3F32\s*\(/g)).toHaveLength(1)
    expect(glsl.fragment).toContain('highp uint')
    expect(glsl.fragment).not.toContain('mx_perlin_noise')

    // Zero extra texture / sampler bindings added to any stage on any backend
    // (compare against a plain MeshStandardNodeMaterial under the same lights, which carries Three's built-in DFG LUT).
    const baseGeo = new THREE.PlaneGeometry(1, 1)
    const baseMat = new THREE.MeshStandardNodeMaterial()
    const baseMesh = new THREE.Mesh(baseGeo, baseMat)
    try {
      const baseWgsl = buildStages(baseMesh, THREE.WGSLNodeBuilder, [], [])
      const baseGlsl = buildStages(baseMesh, THREE.GLSLNodeBuilder, [], [])
      const wgslTextures = (s: string) => (s.match(/var\s+\w+\s*:\s*texture_/g) ?? []).length
      const glslSamplers = (s: string) => (s.match(/uniform\s+\w*sampler\w*\s/g) ?? []).length
      expect(wgslTextures(wgslF16.vertex + wgslF16.fragment)).toBe(wgslTextures(baseWgsl.vertex + baseWgsl.fragment))
      expect(wgslTextures(wgslF32.vertex + wgslF32.fragment)).toBe(wgslTextures(baseWgsl.vertex + baseWgsl.fragment))
      expect(glslSamplers(glsl.vertex + glsl.fragment)).toBe(glslSamplers(baseGlsl.vertex + baseGlsl.fragment))
    } finally {
      baseGeo.dispose()
      baseMat.dispose()
    }
  })

  it('uses simplex3F32 on WebGPU when gfx.shaderF16 is disabled', () => {
    shaderF16Enabled.value = false
    const disabled = buildSeaIce(THREE.WGSLNodeBuilder, true, { clipmap: true, leads: true })
    expect(shaderScopeErrors(disabled.vertex, disabled.fragment, 'wgsl')).toEqual([])
    expect(disabled.fragment).not.toContain('enable f16;')
    expect(disabled.fragment).not.toContain('simplex3F16')
    expect(disabled.fragment.match(/fn simplex3F32\s*\(/g)).toHaveLength(1)
    expect(disabled.fragment).not.toContain('mx_perlin_noise')
  })

  it('compiles cleanly on the mobile quality profile across all three renderers', () => {
    params.set(qualityProfile.def.id, 1)
    const wgslF16 = buildSeaIce(THREE.WGSLNodeBuilder, true, { clipmap: true, leads: true })
    const wgslF32 = buildSeaIce(THREE.WGSLNodeBuilder, false, { clipmap: true, leads: true })
    const glsl = buildSeaIce(THREE.GLSLNodeBuilder, false, { clipmap: true, leads: true })
    expect(shaderScopeErrors(wgslF16.vertex, wgslF16.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(wgslF32.vertex, wgslF32.fragment, 'wgsl')).toEqual([])
    expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    expect(glsl.fragment).toMatch(/float simplex3F32\s*\(/)
  })

  it('leaves fastNoise3 on non-ice surfaces untouched', () => {
    const geo = new THREE.BoxGeometry()
    const mat = new THREE.MeshBasicNodeMaterial()
    mat.colorNode = vec3(fastNoise3(positionWorld))
    const mesh = new THREE.Mesh(geo, mat)
    try {
      const wgslF32 = buildStages(mesh, THREE.WGSLNodeBuilder, [], [])
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder, [], [])
      expect(wgslF32.fragment).not.toContain('simplex3F32')
      expect(wgslF32.fragment).not.toContain('simplex3F16')
      expect(glsl.fragment).not.toContain('simplex3F32')
      expect(glsl.fragment).not.toContain('simplex3F16')
    } finally {
      geo.dispose()
      mat.dispose()
    }
  })

  it('produces matching simplex3 values and crack locations across f16 and f32 including negative world coordinates', () => {
    let maxNoiseDiff = 0
    let crackSamples = 0
    let crackHitsF16 = 0
    let crackHitsF32 = 0
    let crackAgree = 0
    let sumAbsCrackDiff = 0

    for (let ix = -25; ix <= 25; ix++) {
      for (let iz = -25; iz <= 25; iz++) {
        const wx = ix * 17.3 - 420.5
        const wz = iz * 19.7 + 135.2
        const n16 = simplex3HalfSim(wx * 0.045 * 0.5, 4.7 * 0.5, wz * 0.045 * 0.5)
        const n32 = simplex3F16Cpu(wx * 0.045 * 0.5, 4.7 * 0.5, wz * 0.045 * 0.5)
        maxNoiseDiff = Math.max(maxNoiseDiff, Math.abs(n16 - n32))

        const c16 = crackSignal(simplex3HalfSim, wx, wz)
        const c32 = crackSignal(simplex3F16Cpu, wx, wz)
        crackSamples++
        sumAbsCrackDiff += Math.abs(c16 - c32)
        const h16 = c16 > 0.25
        const h32 = c32 > 0.25
        if (h16) crackHitsF16++
        if (h32) crackHitsF32++
        if (h16 && h32) crackAgree++
      }
    }

    expect(maxNoiseDiff).toBeLessThan(0.01)
    expect(crackHitsF16).toBeGreaterThan(20)
    expect(crackHitsF32).toBeGreaterThan(20)
    // Jaccard overlap of crack pixels between f16 and f32 must be near-perfect.
    const union = crackHitsF16 + crackHitsF32 - crackAgree
    expect(crackAgree / union).toBeGreaterThan(0.95)
    expect(sumAbsCrackDiff / crackSamples).toBeLessThan(0.005)
  })
})
