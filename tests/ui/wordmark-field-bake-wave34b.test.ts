import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FIELD_BOUNDS,
  HALO_FIELD_DENSITY,
  shouldSyncFieldBake,
  WordmarkField,
} from '../../src/ui/brand/wordmarkField'

interface FakeGlCapture {
  gl: WebGL2RenderingContext
  texSizes: Array<{ width: number; height: number; internalFormat: number }>
  readPixelsCalls: number
  boundsUniforms: number[][]
}

function makeFakeGl(): FakeGlCapture {
  const capture: FakeGlCapture = {
    gl: null as unknown as WebGL2RenderingContext,
    texSizes: [],
    readPixelsCalls: 0,
    boundsUniforms: [],
  }
  const uBoundsLoc = { name: 'uBounds' } as unknown as WebGLUniformLocation
  const gl = {
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    RGBA32F: 0x8814,
    RGBA: 0x1908,
    FLOAT: 0x1406,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    R16F: 0x822d,
    R8: 0x8229,
    RED: 0x1903,
    HALF_FLOAT: 0x140b,
    UNSIGNED_BYTE: 0x1401,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    BLEND: 0x0be2,
    SCISSOR_TEST: 0x0c11,
    TRIANGLES: 0x0004,
    getExtension: (name: string) => (name === 'EXT_color_buffer_float' ? {} : null),
    getParameter: (pname: number) => (pname === 0x0d33 ? 4096 : 0),
    getUniformLocation: (_prog: WebGLProgram, name: string) => (name === 'uBounds' ? uBoundsLoc : ({ name } as unknown as WebGLUniformLocation)),
    activeTexture: () => {},
    createTexture: () => ({} as WebGLTexture),
    bindTexture: () => {},
    texImage2D: (_target: number, _level: number, internalFormat: number, width: number, height: number) => {
      if (height > 1) capture.texSizes.push({ width, height, internalFormat })
    },
    texParameteri: () => {},
    createFramebuffer: () => ({} as WebGLFramebuffer),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    viewport: () => {},
    disable: () => {},
    colorMask: () => {},
    useProgram: () => {},
    uniform1i: () => {},
    uniform2f: () => {},
    uniform4f: (loc: WebGLUniformLocation | null, x: number, y: number, z: number, w: number) => {
      if (loc === uBoundsLoc) capture.boundsUniforms.push([x, y, z, w])
    },
    drawArrays: () => {},
    readPixels: () => { capture.readPixelsCalls++ },
    deleteProgram: () => {},
    deleteTexture: () => {},
    deleteFramebuffer: () => {},
  } as unknown as WebGL2RenderingContext
  capture.gl = gl
  return capture
}

const fakeCompile = () => ({} as WebGLProgram)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WordmarkField Wave 34B boot bake optimization (#151)', () => {
  it('never invokes synchronous gl.readPixels during ordinary cold boot', () => {
    vi.stubGlobal('location', { search: '?world=volcanic' })
    vi.stubGlobal('document', { documentElement: { dataset: { boot: 'loading' } } })

    const cap = makeFakeGl()
    const field = new WordmarkField(cap.gl, fakeCompile, 4)
    expect(field.ensure(120, null)).toBe(true)
    expect(cap.readPixelsCalls).toBe(0)
    expect(shouldSyncFieldBake('')).toBe(false)
    expect(shouldSyncFieldBake('?room=test&world=archipelago')).toBe(false)
  })

  it('still syncs cold-boot bake only when ?diag=1 or ?gpuTrace is active before boot finishes', () => {
    expect(shouldSyncFieldBake('?diag=1')).toBe(true)
    expect(shouldSyncFieldBake('?gpuTrace=1')).toBe(true)
    expect(shouldSyncFieldBake('?gpuTrace')).toBe(true)

    vi.stubGlobal('location', { search: '?diag=1' })
    vi.stubGlobal('document', { documentElement: { dataset: { boot: 'loading' } } })
    const capDiag = makeFakeGl()
    const fieldDiag = new WordmarkField(capDiag.gl, fakeCompile, 4)
    expect(fieldDiag.ensure(120, null)).toBe(true)
    expect(capDiag.readPixelsCalls).toBe(1)

    // Once boot is done, never stall even with ?diag=1 (issue 89).
    vi.stubGlobal('document', { documentElement: { dataset: { boot: 'done' } } })
    expect(fieldDiag.ensure(300, null)).toBe(true)
    expect(capDiag.readPixelsCalls).toBe(1)
  })

  it('caps crisp-frame halo bake to 64 density and upgrades seamlessly on a later non-crisp frame', () => {
    vi.stubGlobal('location', { search: '' })
    vi.stubGlobal('document', { documentElement: { dataset: { boot: 'loading' } } })

    const cap = makeFakeGl()
    const field = new WordmarkField(cap.gl, fakeCompile, 4)

    // Crisp frame: halo-only bake at HALO_FIELD_DENSITY (64).
    expect(HALO_FIELD_DENSITY).toBe(64)
    expect(field.ensure(120, null, HALO_FIELD_DENSITY)).toBe(true)
    expect(field.density).toBe(64)
    expect(field.bakes).toBe(1)
    expect(cap.texSizes).toHaveLength(1)
    const haloSize = cap.texSizes[0]
    expect(haloSize.width).toBe(Math.ceil(FIELD_BOUNDS[2] * 64))
    expect(haloSize.height).toBe(Math.ceil(FIELD_BOUNDS[3] * 64))
    expect(haloSize.width).toBeLessThanOrEqual(340)
    expect(haloSize.height).toBeLessThanOrEqual(128)
    expect(cap.boundsUniforms[0]).toEqual([...FIELD_BOUNDS])

    // Subsequent crisp frames reuse the cached 64-density halo field with no rebake.
    expect(field.ensure(140, null, HALO_FIELD_DENSITY)).toBe(false)
    expect(field.bakes).toBe(1)

    // Non-crisp frame (e.g. dive/smear/glass): automatically upgrades to full density with identical bounds.
    expect(field.ensure(120, null)).toBe(true)
    expect(field.density).toBe(192)
    expect(field.bakes).toBe(2)
    expect(cap.texSizes).toHaveLength(2)
    expect(cap.texSizes[1].width).toBe(Math.ceil(FIELD_BOUNDS[2] * 192))
    expect(cap.texSizes[1].height).toBe(Math.ceil(FIELD_BOUNDS[3] * 192))
    expect(cap.boundsUniforms[1]).toEqual([...FIELD_BOUNDS])

    // Returning to crisp keeps the upgraded texture without downgrading or rebaking.
    expect(field.ensure(120, null, HALO_FIELD_DENSITY)).toBe(false)
    expect(field.density).toBe(192)
    expect(field.bakes).toBe(2)
    expect(cap.readPixelsCalls).toBe(0)
  })

  it('guards main-pass letter shading with uMarkCrisp < 0.5 and passes HALO_FIELD_DENSITY on crisp frames', () => {
    const galaxy = readFileSync(new URL('../../src/ui/galaxy/Galaxy.ts', import.meta.url), 'utf8')
    expect(galaxy).toContain('if (cover > 0.0 && uMarkCrisp < 0.5)')
    const crispIdx = galaxy.indexOf('const crisp = !smear && this.dive <= 0')
    const ensureIdx = galaxy.indexOf('this.logo!.distanceField!.ensure(mark.pixelsPerUnit, null,')
    expect(crispIdx).toBeGreaterThan(-1)
    expect(ensureIdx).toBeGreaterThan(crispIdx)
    expect(galaxy).toContain('HALO_FIELD_DENSITY')
  })
})
