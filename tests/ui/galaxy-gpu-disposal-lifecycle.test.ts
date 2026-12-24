import { afterEach, describe, expect, it, vi } from 'vitest'
import { WordmarkCrisp } from '../../src/ui/brand/wordmarkCrisp'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'
import { PublicPlanetList } from '../../src/ui/galaxy/PublicPlanetList'

function makeTrackingGl(options: { linkOk?: boolean } = {}) {
  const linkOk = options.linkOk ?? true
  const created = { programs: 0, vaos: 0, textures: 0, fbos: 0 }
  const deleted = { programs: 0, vaos: 0, textures: 0, fbos: 0 }
  let lost = false
  let loseCalls = 0
  const canvas = { className: 'wordmark-crisp', remove: vi.fn(), style: { cssText: '' } } as unknown as HTMLCanvasElement
  const gl = {
    canvas,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    LINK_STATUS: 0x8b82,
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_2D_ARRAY: 0x8c1a,
    RGBA32F: 0x8814,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    FLOAT: 0x1406,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    REPEAT: 0x2901,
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
    isContextLost: () => lost,
    getExtension: (name: string) => {
      if (name === 'EXT_color_buffer_float') return {}
      if (name === 'WEBGL_lose_context') return { loseContext: () => { loseCalls++; lost = true } }
      return null
    },
    getParameter: (pname: number) => (pname === 0x0d33 ? 4096 : 0),
    createShader: () => ({} as WebGLShader),
    shaderSource: () => {},
    compileShader: () => {},
    attachShader: () => {},
    deleteShader: () => {},
    createProgram: () => { created.programs++; return {} as WebGLProgram },
    linkProgram: () => {},
    getProgramParameter: (_p: WebGLProgram, pname: number) => (pname === 0x8b82 ? linkOk : 0),
    getProgramInfoLog: () => (linkOk ? '' : 'mock link failure'),
    deleteProgram: () => { deleted.programs++ },
    useProgram: () => {},
    getUniformLocation: () => ({} as WebGLUniformLocation),
    uniform1i: () => {},
    uniform2f: () => {},
    uniform4f: () => {},
    createVertexArray: () => { created.vaos++; return {} as WebGLVertexArrayObject },
    bindVertexArray: () => {},
    deleteVertexArray: () => { deleted.vaos++ },
    activeTexture: () => {},
    createTexture: () => { created.textures++; return {} as WebGLTexture },
    bindTexture: () => {},
    texImage2D: () => {},
    texStorage3D: () => {},
    texParameteri: () => {},
    deleteTexture: () => { deleted.textures++ },
    createFramebuffer: () => { created.fbos++; return {} as WebGLFramebuffer },
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    deleteFramebuffer: () => { deleted.fbos++ },
    viewport: () => {},
    disable: () => {},
    colorMask: () => {},
    drawArrays: () => {},
  } as unknown as WebGL2RenderingContext
  return { gl, canvas, created, deleted, get loseCalls() { return loseCalls } }
}

describe('lobby galaxy and wordmark GPU disposal lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('deletes every WebGL2 object in WordmarkCrisp (including VAO) and is idempotent on double dispose', () => {
    const mock = makeTrackingGl({ linkOk: true })
    const pass = new WordmarkCrisp('#version 300 es\nvoid main(){}', '#version 300 es\nvoid main(){}', ['uMaps', 'uClose'], { canvas: mock.canvas, gl: mock.gl })
    expect(pass.ok).toBe(true)
    expect(mock.created.vaos).toBe(1)
    expect(mock.created.programs).toBe(2)
    expect(mock.created.textures).toBe(2)
    expect(mock.created.fbos).toBe(1)

    pass.dispose()
    expect(mock.deleted).toEqual(mock.created)
    expect(mock.loseCalls).toBe(1)
    expect(mock.canvas.remove).toHaveBeenCalledTimes(1)

    // Second dispose is a safe no-op.
    pass.dispose()
    expect(mock.deleted).toEqual(mock.created)
    expect(mock.loseCalls).toBe(1)
  })

  it('disposes partial resources immediately when WordmarkCrisp shader linking fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mock = makeTrackingGl({ linkOk: false })
    const pass = new WordmarkCrisp('#version 300 es\nvoid main(){}', '#version 300 es\nvoid main(){}', ['uMaps', 'uClose'], { canvas: mock.canvas, gl: mock.gl })
    expect(pass.ok).toBe(false)
    expect(mock.deleted).toEqual(mock.created)
    expect(mock.loseCalls).toBe(1)
    expect(mock.canvas.remove).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('explicitly deletes Galaxy WebGL2 textures, FBO, VAO, and programs on release() and clears chromeTimer', () => {
    vi.useFakeTimers()
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    try {
      const mock = makeTrackingGl({ linkOk: true })
      const fakeGalaxy = Object.create(Galaxy.prototype) as Record<string, unknown>
      const timerFired = vi.fn()
      Object.assign(fakeGalaxy, {
        gl: mock.gl,
        canvas: mock.canvas,
        array: mock.gl.createTexture(),
        close: mock.gl.createTexture(),
        reliefArray: mock.gl.createTexture(),
        reliefClose: mock.gl.createTexture(),
        target2: mock.gl.createTexture(),
        fbo: mock.gl.createFramebuffer(),
        vao: mock.gl.createVertexArray(),
        program: mock.gl.createProgram(),
        blurProgram: mock.gl.createProgram(),
        prepareFrame: 0,
        frame: 0,
        queue: [],
        pointers: new Map(),
        markRig: { pose: { yaw: 0, pitch: 0, reach: 10, target: [0, 0, 0] } },
        options: { onLogo: vi.fn() },
        chromeTimer: setTimeout(timerFired, 600),
        pointAt: vi.fn(),
        clearTwinLayout: vi.fn(),
        home: vi.fn(),
        chrome: vi.fn(),
      })

      ;(fakeGalaxy as { release(): void }).release()
      expect(mock.deleted).toEqual(mock.created)
      expect(mock.loseCalls).toBe(1)
      expect(mock.canvas.remove).toHaveBeenCalledTimes(1)
      expect(fakeGalaxy.gl).toBeNull()
      expect(fakeGalaxy.vao).toBeNull()
      expect(fakeGalaxy.program).toBeNull()
      expect(fakeGalaxy.blurProgram).toBeNull()

      vi.advanceTimersByTime(1000)
      expect(timerFired).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('evicts superseded seed maps in Galaxy when a new painted map arrives and cancels obsolete queued jobs', () => {
    const fakeGalaxy = Object.create(Galaxy.prototype) as Record<string, unknown>
    const world = { id: 'alpine', recipe: 'alpine', seed: 1, forming: false }
    const maps = new Map<string, unknown>([
      ['alpine:alpine:1::512', { data: new Uint8Array(4), width: 512, height: 256, paintedAt: 1 }],
      ['alpine:alpine:1::1024', { data: new Uint8Array(4), width: 1024, height: 512, paintedAt: 1 }],
      ['volcanic:volcanic:7::512', { data: new Uint8Array(4), width: 512, height: 256, paintedAt: 1 }],
    ])
    const reliefRefused = new Set<string>(['alpine:alpine:1::512'])
    const queue = [
      { kind: 'planetMap', key: 'alpine:alpine:1::512', worldId: 'alpine', id: 'alpine', seed: 1, width: 512, height: 256, relief: false },
      { kind: 'planetMap', key: 'volcanic:volcanic:7::512', worldId: 'volcanic', id: 'volcanic', seed: 7, width: 512, height: 256, relief: false },
    ]
    let postedJob: Record<string, unknown> | undefined
    const fakeWorker = {
      onmessage: null as ((event: { data: Record<string, unknown> }) => void) | null,
      onerror: null as (() => void) | null,
      postMessage: (job: Record<string, unknown>) => { postedJob = job },
      terminate: vi.fn(),
    }
    vi.stubGlobal('Worker', class {
      constructor() { return fakeWorker }
    })

    Object.assign(fakeGalaxy, {
      active: true,
      chosen: -1,
      savedTarget: false,
      wake: 0,
      painting: false,
      paintingJob: undefined,
      worker: null,
      queue,
      maps,
      reliefRefused,
      options: { worlds: [world], quality: () => ({ relief: { worlds: 0 } }) },
    })

    ;(fakeGalaxy as { setSeed(id: string, seed: number): void }).setSeed('alpine', 4)
    // Obsolete queued job for alpine seed 1 was removed; volcanic stayed; new alpine seed 4 was dispatched.
    expect(queue.map(j => j.key)).toEqual(['volcanic:volcanic:7::512'])
    expect(postedJob?.key).toBe('alpine:alpine:4::512')
    // Old alpine seed 1 map stays visible until seed 4 finishes painting.
    expect(maps.has('alpine:alpine:1::512')).toBe(true)

    // Deliver the painted map for alpine seed 4.
    fakeWorker.onmessage?.({
      data: { key: 'alpine:alpine:4::512', data: new Uint8Array(4), width: 512, height: 256, site: null, relief: null },
    })
    expect(maps.has('alpine:alpine:4::512')).toBe(true)
    expect(maps.has('alpine:alpine:1::512')).toBe(false)
    expect(reliefRefused.has('alpine:alpine:1::512')).toBe(false)
    // Unrelated sizes and other worlds remain untouched.
    expect(maps.has('alpine:alpine:1::1024')).toBe(true)
    expect(maps.has('volcanic:volcanic:7::512')).toBe(true)
  })

  it('removes PublicPlanetList dialog from host when its AbortSignal fires', () => {
    const listeners = new Map<string, () => void>()
    const dialog = {
      open: false,
      className: '',
      tabIndex: 0,
      innerHTML: '',
      setAttribute: vi.fn(),
      querySelector: () => ({ addEventListener: vi.fn() }),
      addEventListener: (type: string, fn: () => void) => { listeners.set(type, fn) },
      close: vi.fn(),
      remove: vi.fn(),
    }
    vi.stubGlobal('document', { createElement: () => dialog })
    const host = { append: vi.fn() } as unknown as HTMLElement
    const abort = new AbortController()
    new PublicPlanetList(host, abort.signal, () => 'World', () => {}, () => {})
    expect(host.append).toHaveBeenCalledWith(dialog)
    abort.abort()
    expect(dialog.remove).toHaveBeenCalledTimes(1)
  })
})
