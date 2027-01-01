/**
 * #1556: a photo was the screen's small picture, stretched. The photo camera does not pause, no animation
 * frame passes between the shutter's draws, and the upscaler, which works once a frame, skipped all of them.
 * Every draw of the shutter must be a new frame for it, and a whole cycle of its shifted samples must come in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { Game } from '../../src/core/Game'
import { TAAUNode } from '../../src/fx/post/TAAUNode'

const CSS = { w: 844, h: 390 }
type Draw = { width: number; offset: string }

/** A game whose draws go through three's own frame bookkeeping to the real upscaler; only the pixels are missing. */
function studio({ paused, ratio, refuse }: { paused: boolean; ratio: number; refuse?: 'throws' | 'empty' }) {
  // Whole pixels, as the browser gives them: at 0.9 the picture's shape differs from the page's by a hair.
  const pixels = (at: number) => ({ width: Math.floor(CSS.w * at), height: Math.floor(CSS.h * at) })
  const canvas = { ...pixels(ratio), style: {} }
  let now = ratio
  const camera = new T.PerspectiveCamera(60, CSS.w / CSS.h, 0.1, 1000)
  camera.updateMatrixWorld()
  const fake = { build() {} }
  const upscaler = new TAAUNode(fake, fake, null, camera, 0.75)
  const inner = upscaler as unknown as { _validHistory: boolean; _targets: T.RenderTarget[]; _textureNode: { value: unknown }; _historyTexNode: { value: unknown }; updateBefore: (frame: unknown) => undefined }
  const nodeFrame = new T.NodeFrame()
  nodeFrame.time = 42.5
  const resolved: Draw[] = [], sizes: number[] = []
  let offset = ''
  inner.updateBefore = () => {
    upscaler.setSize(canvas.width, canvas.height)
    inner._validHistory = true
    for (const target of inner._targets) {
      if (!known.has(target)) { known.add(target); target.addEventListener('dispose', () => { freed.add(target) }) }
      freed.delete(target)
    }
    inner._historyTexNode.value = inner._targets[0].texture
    inner._textureNode.value = inner._targets[1].texture
    resolved.push({ width: canvas.width, offset })
    return undefined
  }
  const stop = vi.fn()
  /** The empty targets each shot drew into, and every target that holds no memory now. */
  const lent: T.RenderTarget[] = [], known = new Set<T.RenderTarget>(), freed = new Set<T.RenderTarget>()
  const game = Object.assign(Object.create(Game.prototype), {
    paused, started: true, canvas, systems: [], camera, scene: new T.Scene(), frames: 7, last: 0,
    renderer: {
      backend: {}, _nodes: { nodeFrame }, _animation: { stop },
      getPixelRatio: () => now,
      setPixelRatio(next: number) {
        if (refuse === 'throws' && next > ratio) throw new Error('out of memory')
        now = next; Object.assign(canvas, pixels(next)); sizes.push(canvas.width)
      },
    },
    postChain: { startCycle: () => upscaler.startCycle(), setAside: () => { const back = upscaler.setAside(); lent.push(...inner._targets); return () => { back(); pointsAtKept() } } },
    drawPresentedWorld() {
      upscaler.setViewOffset(canvas.width * 0.75, canvas.height * 0.75)
      offset = `${camera.view!.offsetX} ${camera.view!.offsetY}`
      nodeFrame.updateBeforeNode(upscaler as never)
      upscaler.clearViewOffset()
    },
  }) as unknown as { snapshot(o: { full: boolean }): { width: number } | null; drawPresentedWorld(): void; frames: number; last: number }
  /** One frame of play: the renderer counts it, then the world is drawn. */
  const play = () => { nodeFrame.frameId++; game.drawPresentedWorld(); return resolved.at(-1)! }
  for (let i = 0; i < 40; i++) play()
  const held = play()
  expect(play(), 'a camera that stands still is held on one phase before the shutter').toEqual(held)
  resolved.length = 0
  /** Before anything draws again, no pass may still read a lent target. */
  const pointsAtKept = () => {
    const kept: unknown[] = inner._targets.map(target => target.texture)
    expect(kept.includes(inner._textureNode.value) && kept.includes(inner._historyTexNode.value), 'the passes read the kept pair').toBe(true)
  }
  /** Only the kept pair is left, and every lent target is given back. */
  const tidy = () => {
    expect(lent.length).toBeGreaterThan(0)
    for (const target of lent) expect(freed.has(target), 'a lent target is given back').toBe(true)
    for (const target of inner._targets) expect(lent.includes(target) || freed.has(target), 'the kept picture stays').toBe(false)
  }
  return { game, inner, tidy, canvas, nodeFrame, resolved, sizes, stop, play, held, empty: refuse === 'empty', full: CSS.w * 2 }
}

let empty = false
beforeEach(() => {
  empty = false
  vi.stubGlobal('devicePixelRatio', 2)
  vi.stubGlobal('innerWidth', CSS.w)
  vi.stubGlobal('innerHeight', CSS.h)
  vi.stubGlobal('document', { createElement: () => {
    const copy = { width: 0, height: 0, getContext: () => ({
      drawImage() {}, getImageData: () => ({ data: [0, 0, 0, empty && copy.width === CSS.w * 2 ? 0 : 255] }),
    }) }
    return copy
  } })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const different = (draws: Draw[]) => new Set(draws.map(d => d.offset)).size

describe('a saved photo gathers the upscaler\'s whole cycle (#1556)', () => {
  it.each([['photo camera', false], ['pause menu', true]] as const)('at full size, from the %s', (_from, paused) => {
    const s = studio({ paused, ratio: 1 })
    expect(s.game.snapshot({ full: true })!.width).toBe(s.full)
    const kept = s.resolved.filter(d => d.width === s.full)
    expect(kept).toHaveLength(16)
    expect(different(kept)).toBe(16)
    expect(s.sizes, 'one large canvas, then the old one again').toEqual([s.full, CSS.w])
    for (let i = 0; i < 9; i++) s.game.snapshot({ full: true })
    s.tidy()
  })

  it('gathers it too when play already draws at full size', () => {
    const s = studio({ paused: false, ratio: 2 })
    s.game.snapshot({ full: true })
    expect(s.resolved).toHaveLength(17)
    expect(different(s.resolved.slice(0, 16))).toBe(16)
    expect(s.resolved[16], 'then the view as it was').toEqual(s.held)
    expect(s.sizes).toEqual([])
    s.tidy()
  })

  it.each([[false, 1], [true, 1], [false, 0.9], [true, 0.9]])('leaves view, canvas, hold, frame count and clock as they were (paused %s, play at %s)', (paused, ratio) => {
    const s = studio({ paused, ratio }), wide = Math.floor(CSS.w * ratio), before = performance.now(), gathered = s.inner._targets
    s.game.snapshot({ full: true })
    expect(s.resolved.filter(d => d.width === wide), 'one draw, on the held sample').toEqual([s.held])
    expect(s.inner._targets, 'over the picture play had gathered').toBe(gathered)
    expect(gathered.map(t => t.width), 'which kept its size').toEqual([wide, wide])
    expect(s.canvas.width).toBe(wide)
    expect(s.game.frames).toBe(7)
    expect(s.nodeFrame.time).toBe(42.5)
    // Play goes on from the end of the shutter; a paused game keeps its own clock until it resumes.
    if (paused) expect(s.game.last).toBe(0)
    else expect(s.game.last).toBeGreaterThanOrEqual(before)
    expect(s.stop.mock.calls.length > 0, 'only a paused game keeps the animation loop stopped').toBe(paused)
    expect(s.play(), 'and held on').toEqual(s.held)
  })

  it.each(['throws', 'empty'] as const)('keeps a whole picture at the play size when the large one %s', refuse => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = studio({ paused: false, ratio: 1, refuse })
    empty = s.empty
    expect(s.game.snapshot({ full: true })!.width).toBe(CSS.w)
    expect(different(s.resolved.slice(-17, -1))).toBe(16)
    expect(s.resolved.at(-1)).toEqual(s.held)
    s.tidy()
    expect(s.canvas.width).toBe(CSS.w)
  })
})
