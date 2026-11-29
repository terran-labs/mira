import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScrollFaces } from '../../src/liquid-glass/scrollFaces'

interface Rect { left: number; top: number; right: number; bottom: number; width: number; height: number }
const rect = (left: number, top: number, right: number, bottom: number): Rect =>
  ({ left, top, right, bottom, width: right - left, height: bottom - top })

function fakeElement(initialRect: Rect) {
  let r = initialRect
  const children: any[] = []
  const el: any = {
    style: {},
    className: '',
    clientLeft: 0,
    clientTop: 0,
    scrollLeft: 0,
    scrollTop: 0,
    parentElement: null as any,
    setRect(next: Rect) { r = next },
    getBoundingClientRect: () => r,
    setAttribute: vi.fn(),
    append(child: any) { child.parentElement = el; if (!children.includes(child)) children.push(child) },
    remove() { if (el.parentElement) el.parentElement.removeChild?.(el); el.parentElement = null },
    removeChild(child: any) { const i = children.indexOf(child); if (i >= 0) children.splice(i, 1) },
    get children() { return children },
  }
  return el
}

describe('ScrollFaces', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  function setup(mode: 'gpu' | '2d' = 'gpu') {
    const created: any[] = []
    const submits: any[] = []
    const copies: any[] = []
    const draws: any[] = []
    const makeDevice = () => ({
      createCommandEncoder: () => ({
        copyTextureToTexture: (...args: any[]) => copies.push(args),
        finish: () => ({ cmd: copies.length }),
      }),
      queue: { submit: (cmds: any[]) => submits.push(cmds) },
    })
    const makeSourceCtx = (format: string) => ({ getCurrentTexture: () => ({ format }) })

    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        expect(tag).toBe('canvas')
        const c = fakeElement(rect(0, 0, 0, 0))
        c.width = 0
        c.height = 0
        c.gpuCtx = {
          configured: [] as any[],
          unconfigured: 0,
          configure: vi.fn((opts: any) => c.gpuCtx.configured.push(opts)),
          unconfigure: vi.fn(() => { c.gpuCtx.unconfigured++ }),
          getCurrentTexture: () => ({ canvas: c }),
        }
        c.ctx2d = { drawImage: (...args: any[]) => draws.push(args) }
        c.getContext = (kind: string) => (kind === 'webgpu' && mode === 'gpu' ? c.gpuCtx : kind === '2d' ? c.ctx2d : null)
        created.push(c)
        return c
      },
    })

    const source = fakeElement(rect(0, 0, 400, 400))
    source.width = 400
    source.height = 400
    const device1 = makeDevice() as unknown as GPUDevice
    const srcCtx1 = makeSourceCtx('bgra8unorm') as unknown as GPUCanvasContext
    return { source, device1, srcCtx1, makeDevice, makeSourceCtx, created, submits, copies, draws }
  }

  it('removes and unconfigures a card canvas as soon as the card scrolls out of the viewport', () => {
    const { source, device1, srcCtx1, created, copies, submits } = setup('gpu')
    const sf = new ScrollFaces()
    const stack = fakeElement(rect(0, 0, 200, 200))
    const card = fakeElement(rect(10, 20, 190, 80))
    const hosts = new Map<HTMLElement, HTMLElement>([[card, stack]])

    sf.draw(source, hosts, { device: device1, context: srcCtx1 })
    expect(created).toHaveLength(1)
    expect(stack.children).toHaveLength(1)
    expect(copies).toHaveLength(1)
    expect(submits).toHaveLength(1)

    // Scroll card past the port bottom (+14 px reach): width/height clamped inside port < 1 while card remains in hosts.
    card.setRect(rect(10, 230, 190, 290))
    sf.draw(source, hosts, { device: device1, context: srcCtx1 })
    expect(stack.children).toHaveLength(0)
    expect(created[0].gpuCtx.unconfigured).toBe(1)
    expect(submits).toHaveLength(1) // no empty command submission
  })

  it('clears faces safely without NaN or GPU submissions on zero-size source or rect', () => {
    const { source, device1, srcCtx1, created, submits } = setup('gpu')
    const sf = new ScrollFaces()
    const stack = fakeElement(rect(0, 0, 200, 200))
    const card = fakeElement(rect(10, 20, 190, 80))
    const hosts = new Map<HTMLElement, HTMLElement>([[card, stack]])

    sf.draw(source, hosts, { device: device1, context: srcCtx1 })
    expect(stack.children).toHaveLength(1)

    source.setRect(rect(0, 0, 0, 0))
    sf.draw(source, hosts, { device: device1, context: srcCtx1 })
    expect(stack.children).toHaveLength(0)
    expect(created[0].gpuCtx.unconfigured).toBe(1)
    expect(submits).toHaveLength(1)
  })

  it('reconfigures when GPUDevice or texture format changes', () => {
    const { source, device1, srcCtx1, makeDevice, makeSourceCtx, created } = setup('gpu')
    const sf = new ScrollFaces()
    const stack = fakeElement(rect(0, 0, 200, 200))
    const card = fakeElement(rect(10, 20, 190, 80))
    const hosts = new Map<HTMLElement, HTMLElement>([[card, stack]])

    sf.draw(source, hosts, { device: device1, context: srcCtx1 })
    expect(created[0].gpuCtx.configured).toHaveLength(1)

    const device2 = makeDevice() as unknown as GPUDevice
    const srcCtx2 = makeSourceCtx('rgba16float') as unknown as GPUCanvasContext
    sf.draw(source, hosts, { device: device2, context: srcCtx2 })
    expect(created).toHaveLength(1)
    expect(created[0].gpuCtx.unconfigured).toBe(1)
    expect(created[0].gpuCtx.configured).toHaveLength(2)
    expect(created[0].gpuCtx.configured[1]).toMatchObject({ device: device2, format: 'rgba16float' })
  })
})
