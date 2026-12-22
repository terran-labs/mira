/**
 * Lifecycle, GPU disposal, extreme resize, and error-isolation regression tests
 * for src/liquid-glass/ and src/diagnostics/.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { createGlassGaussian } from '../../src/liquid-glass/gaussian'
import { GlassMotionClock, paintedInset } from '../../src/liquid-glass/paintedSurface'
import { ScrollFaces } from '../../src/liquid-glass/scrollFaces'
import { observeCheckDraws } from '../../src/diagnostics/checkDraws'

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

describe('liquid-glass and diagnostics lifecycle hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('ScrollFaces zeroes canvas backing stores, clears drawn/ports DOM refs, and clamps copy extent to live GPUTexture size', () => {
    const created: any[] = []
    const copies: any[] = []
    const submits: any[] = []
    const device = {
      createCommandEncoder: () => ({
        copyTextureToTexture: (...args: any[]) => copies.push(args),
        finish: () => ({ ok: true }),
      }),
      queue: { submit: (cmds: any[]) => submits.push(cmds) },
    } as unknown as GPUDevice

    vi.stubGlobal('document', {
      createElement: () => {
        const c = fakeElement(rect(0, 0, 0, 0))
        c.width = 0
        c.height = 0
        c.gpuCtx = {
          configure: vi.fn(),
          unconfigure: vi.fn(),
          getCurrentTexture: () => ({ width: 50, height: 40 }),
        }
        c.getContext = (kind: string) => (kind === 'webgpu' ? c.gpuCtx : null)
        created.push(c)
        return c
      },
    })

    const source = fakeElement(rect(0, 0, 400, 400))
    source.width = 400
    source.height = 400
    // Simulate mid-resize swapchain texture smaller than DOM source.width/height.
    const smallSrcCtx = {
      getCurrentTexture: () => ({ format: 'bgra8unorm', width: 120, height: 100 }),
    } as unknown as GPUCanvasContext

    const sf = new ScrollFaces()
    const stack = fakeElement(rect(0, 0, 300, 300))
    const card = fakeElement(rect(10, 10, 250, 200))
    const hosts = new Map<HTMLElement, HTMLElement>([[card, stack]])

    sf.draw(source, hosts, { device, context: smallSrcCtx })
    expect(created).toHaveLength(1)
    expect(copies).toHaveLength(1)
    const [srcCopy, , copySize] = copies[0]
    expect(srcCopy.origin[0] + copySize[0]).toBeLessThanOrEqual(120)
    expect(srcCopy.origin[1] + copySize[1]).toBeLessThanOrEqual(100)
    // Temporary per-frame DOM sets/maps are cleared immediately after draw().
    expect((sf as unknown as { drawn: Set<unknown> }).drawn.size).toBe(0)
    expect((sf as unknown as { ports: Map<unknown, unknown> }).ports.size).toBe(0)

    // Throwing getCurrentTexture (lost/unconfigured context) degrades without throwing.
    const throwingCtx = { getCurrentTexture: () => { throw new Error('unconfigured') } } as unknown as GPUCanvasContext
    expect(() => sf.draw(source, hosts, { device, context: throwingCtx })).not.toThrow()

    // clear() zeroes backing store dimensions and releases all DOM refs.
    sf.clear()
    for (const c of created) {
      expect(c.width).toBe(0)
      expect(c.height).toBe(0)
      expect(c.parentElement).toBeNull()
    }
    expect((sf as unknown as { drawn: Set<unknown> }).drawn.size).toBe(0)
    expect((sf as unknown as { ports: Map<unknown, unknown> }).ports.size).toBe(0)
  })

  it('createGlassGaussian clamps non-finite/non-positive dimensions and makes dispose() idempotent', () => {
    const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const src = texture(tex)
    const viewport = uniform(new THREE.Vector4(1280, 720, 1, 0))
    const blur = createGlassGaussian(at => src.sample(at).rgb, viewport)
    const [h, v] = blur.passes
    const hSetSize = vi.spyOn(h, 'setSize')
    const vSetSize = vi.spyOn(v, 'setSize')
    const hDispose = vi.spyOn(h, 'dispose')
    const vDispose = vi.spyOn(v, 'dispose')

    blur.update(Number.NaN, -50, true)
    expect(hSetSize).toHaveBeenCalledWith(1, 1)
    expect(vSetSize).toHaveBeenCalledWith(1, 1)

    blur.update(0, 0, true)
    expect(hSetSize).toHaveBeenCalledTimes(1)

    blur.dispose()
    blur.dispose()
    expect(hDispose).toHaveBeenCalledTimes(1)
    expect(vDispose).toHaveBeenCalledTimes(1)
    expect(h.autoUpdate).toBe(false)
    expect(v.autoUpdate).toBe(false)

    // Subsequent update after dispose is a safe no-op.
    blur.update(1280, 720, true)
    expect(hSetSize).toHaveBeenCalledTimes(1)
    tex.dispose()
  })

  it('paintedInset rejects NaN inset tokens and GlassMotionClock drops detached or reversed animations', () => {
    const base = { left: 10, top: 20, right: 110, bottom: 80, width: 100, height: 60 } as DOMRect
    expect(paintedInset(base, 'inset(calc(10px + 2%) 0px)', 1, 1)).toBe(base)
    expect(paintedInset(base, 'inset(auto)', 1, 1)).toBe(base)

    class FakeKeyframeEffect {
      target: { isConnected: boolean }
      constructor(target: { isConnected: boolean }) { this.target = target }
      getComputedTiming() { return { endTime: 300 } }
      getKeyframes() { return [{ opacity: '0' }, { opacity: '1' }] }
    }
    vi.stubGlobal('KeyframeEffect', FakeKeyframeEffect)

    const clock = new GlassMotionClock()
    const target = { isConnected: true }
    const anim: any = {
      playState: 'running',
      playbackRate: 1,
      currentTime: 0,
      effect: new FakeKeyframeEffect(target),
      pause() { this.playState = 'paused' },
      play() { this.playState = 'running' },
      finish: vi.fn(() => { anim.playState = 'finished' }),
    }
    const host = { getAnimations: () => [anim] } as unknown as Element
    clock.follow(host, 100)
    expect(clock.active).toBe(true)

    // Non-finite clock timestamp does not corrupt currentTime or throw.
    expect(clock.advance(Number.NaN)).toBe(false)
    expect(anim.currentTime).toBe(0)

    // Detaching element drops the tracked animation instead of keeping clock.active stuck true.
    target.isConnected = false
    clock.advance(150)
    expect(clock.active).toBe(false)
  })

  it('observeCheckDraws dispose() is idempotent and does not clobber a newer observer', () => {
    const origBuilder = vi.fn(() => ({ build: vi.fn() }))
    const origPipeline = vi.fn()
    const origDraw = vi.fn()
    const backend = {
      createNodeBuilder: origBuilder,
      createRenderPipeline: origPipeline,
      draw: origDraw,
    }
    const game = { frames: 1, renderer: { backend } } as any

    const first = observeCheckDraws(game, () => false)
    expect(backend.draw).not.toBe(origDraw)
    first.dispose()
    expect(backend.draw).toBe(origDraw)

    const second = observeCheckDraws(game, () => false)
    const secondDraw = backend.draw
    expect(secondDraw).not.toBe(origDraw)

    // Calling first.dispose() a second time must NOT overwrite second's hook.
    first.dispose()
    expect(backend.draw).toBe(secondDraw)

    second.dispose()
    expect(backend.draw).toBe(origDraw)
  })
})
