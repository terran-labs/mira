import { afterEach, describe, expect, it, vi } from 'vitest'
import { altitudeAboveSea } from '../../src/ui/altitude'
import { sampleInterval } from '../../src/ui/FpsMeter'
import { CameraGestures } from '../../src/ui/cameraGestures'
import { PauseOrbitController, attachPauseOrbit } from '../../src/ui/pauseOrbit'
import { DEFAULT_WIDTH, MIN_WIDTH, SIDEBAR_WIDTH_KEY, saveWidth, widthLimits } from '../../src/ui/sidebarWidth'
import { cutoutSide } from '../../src/ui/screenEdges'
import { AimTouches, TagStick } from '../../src/ui/tagStick'
import { chatLink } from '../../src/ui/chat/chatLink'
import { bugshotSections } from '../../src/ui/bugshot'
import { shotFileName } from '../../src/ui/screenshot'
import { drawShotWatermark } from '../../src/ui/shotWatermark'
import { renderSize, statusLines } from '../../src/ui/PerformancePanel'
import { applyQualityFloor, countFrame, createQualityState, easeTo, qualityScale } from '../../src/ui/quality/ladder'
import { wrappedOccluded } from '../../src/ui/nameplates/occlusion'
import { terrainOcclusion } from '../../src/ui/nameplates/terrain'
import { easeOpacity, MIN_TEXT_PX, namePx, snapPx, spring } from '../../src/ui/nameplates/layout'
import { ToastStack } from '../../src/ui/ToastStack'
import { resetAllButton } from '../../src/ui/resetControl'
import { RaceHud } from '../../src/ui/RaceHud'
import type { RaceState } from '../../shared/protocol'

function makeFakeElement(tag = 'div') {
  const attrs = new Map<string, string>()
  const classes = new Set<string>()
  const styles = new Map<string, string>()
  const listeners = new Map<string, ((e: unknown) => void)[]>()
  const el: Record<string, unknown> = {
    tagName: tag.toUpperCase(),
    className: '',
    hidden: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    dataset: {},
    children: [] as unknown[],
    style: {
      transform: '',
      setProperty: (k: string, v: string) => styles.set(k, v),
      getPropertyValue: (k: string) => styles.get(k) ?? '',
      removeProperty: (k: string) => styles.delete(k),
    },
    classList: {
      add: (...cs: string[]) => cs.forEach(c => classes.add(c)),
      remove: (...cs: string[]) => cs.forEach(c => classes.delete(c)),
      toggle: (c: string, force?: boolean) => {
        const on = force ?? !classes.has(c)
        if (on) classes.add(c); else classes.delete(c)
        return on
      },
      contains: (c: string) => classes.has(c),
    },
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    append: (...nodes: unknown[]) => { (el.children as unknown[]).push(...nodes) },
    replaceChildren: (...nodes: unknown[]) => { el.children = [...nodes] },
    remove: () => {},
    querySelector: () => makeFakeElement('span'),
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    dispatch: (type: string, event: unknown) => {
      for (const fn of listeners.get(type) ?? []) fn(event)
    },
  }
  return el
}

describe('UI formatting, gestures, chat, quality & nameplates edge-case audit', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('altitudeAboveSea, FpsMeter sampleInterval, renderSize, statusLines, bugshotSections, and shotFileName guard non-finite inputs', () => {
    expect(altitudeAboveSea(10, Number.NaN)).toBe(0)
    expect(altitudeAboveSea(Number.NaN, 5)).toBe(0)

    const meterState = { pendingMs: 10, lastDraws: 1 }
    expect(sampleInterval(meterState, Number.NaN, { paced: true, draws: 1 })).toBe(0)
    expect(sampleInterval(meterState, -5, { paced: true, draws: 1 })).toBe(0)
    expect(meterState.pendingMs).toBe(10)

    expect(renderSize(1280, 720, Number.NaN)).toEqual([0, 0])
    expect(renderSize(0, 720, 2)).toEqual([0, 0])

    const [main, detail] = statusLines({ name: 'High', auto: true, targetFps: Number.POSITIVE_INFINITY, post: Number.NaN })
    expect(main).not.toContain('Unavailable')
    expect(detail).toContain('Post budget Unavailable')
    expect(detail).not.toContain('Unavailable%')

    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('innerHeight', 720)
    vi.stubGlobal('devicePixelRatio', 0)
    const sections = bugshotSections(null, [], new Date('invalid'), { fps: Number.POSITIVE_INFINITY, drawCalls: Number.NaN, triangles: Number.NaN })
    const joined = sections.flat().join('\n')
    expect(joined).not.toContain('Infinity')
    expect(joined).not.toContain('NaN')

    const fileName = shotFileName('Alpine', 'Mira', new Date('invalid'))
    expect(fileName).not.toContain('NaN')
    expect(fileName).toMatch(/^mira-alpine-mira-\d{8}-\d{4}\.png$/)
  })

  it('drawShotWatermark handles non-finite dimensions and tiny 1x1 canvases without IndexSizeError', () => {
    const getImageData = vi.fn((_x: number, _y: number, w: number, h: number) => {
      expect.soft(w).toBeGreaterThanOrEqual(1)
      expect.soft(h).toBeGreaterThanOrEqual(1)
      return { data: new Uint8ClampedArray(w * h * 4) }
    })
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      measureText: () => ({ width: 20 }),
      getImageData,
      translate: vi.fn(),
      scale: vi.fn(),
      stroke: vi.fn(),
      strokeText: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
    } as unknown as CanvasRenderingContext2D

    vi.stubGlobal('Path2D', class { constructor(_d?: string) {} })
    drawShotWatermark(ctx, Number.NaN, 100)
    expect(getImageData).not.toHaveBeenCalled()

    drawShotWatermark(ctx, 1, 1)
    expect(getImageData).toHaveBeenCalledTimes(1)
  })

  it('CameraGestures, TagStick, and AimTouches reject non-finite coordinates and dt', () => {
    const zoom = vi.fn()
    const gestures = new CameraGestures(vi.fn(), zoom)
    expect(gestures.down(1, Number.NaN, 0, 100, true)).toBe(false)
    gestures.down(1, 0, 0, 100, true)
    gestures.down(2, 10, 0, 100, true)
    gestures.move(2, Number.NaN, 50)
    expect(zoom).not.toHaveBeenCalled()

    const look = vi.fn()
    const stick = new TagStick(
      { fire: vi.fn(), tap: vi.fn(), cancel: vi.fn(), look },
      () => ({ speed: 200, radius: 60, curve: 1.5 }),
    )
    expect(stick.down(1, Number.NaN, 0, 'stream', null)).toBe(false)
    expect(stick.down(1, 0, 0, 'hold', null)).toBe(true)
    stick.move(1, 30, 0)
    stick.frame(Number.POSITIVE_INFINITY)
    expect(Number.isFinite(stick.heldFor)).toBe(true)
    expect(look).toHaveBeenLastCalledWith(0, 0)

    const aimZoom = vi.fn()
    const aimLook = vi.fn()
    const aim = new AimTouches({ look: aimLook, zoom: aimZoom }, () => 1)
    expect(aim.down(1, Number.NaN, 0, true)).toBeNull()
    expect(aim.down(1, 0, 0, true)).toBe('look')
    expect(aim.move(1, Number.NaN, 20)).toBe(false)
    expect(aimLook).not.toHaveBeenCalled()
  })

  it('PauseOrbitController ignores non-finite coords and cancels active framing on hidden visibilitychange', () => {
    const onOrbit = vi.fn(() => true)
    const onFramingChange = vi.fn()
    const ctrl = new PauseOrbitController({
      isPaused: () => true,
      onOrbit,
      onZoom: () => true,
      onRedraw: vi.fn(),
      onFramingChange,
      now: () => 1000,
      scheduleFrame: () => 1,
      cancelFrame: vi.fn(),
      setTimeoutFn: () => 1,
      clearTimeoutFn: vi.fn(),
    })

    expect(ctrl.onPointerDown(1, 'mouse', 0, Number.NaN, 10)).toBe(false)
    expect(ctrl.onPointerDown(1, 'mouse', 0, 10, 10)).toBe(true)
    expect(ctrl.onPointerMove(1, Number.NaN, 50)).toBe(false)
    expect(onOrbit).not.toHaveBeenCalled()

    const docListeners = new Map<string, (() => void)[]>()
    const winListeners = new Map<string, (() => void)[]>()
    let hidden = false
    vi.stubGlobal('document', {
      get hidden() { return hidden },
      addEventListener: (t: string, fn: () => void) => {
        const list = docListeners.get(t) ?? []
        list.push(fn)
        docListeners.set(t, list)
      },
    })
    vi.stubGlobal('window', {
      addEventListener: (t: string, fn: () => void) => {
        const list = winListeners.get(t) ?? []
        list.push(fn)
        winListeners.set(t, list)
      },
    })

    const veil = makeFakeElement('div') as unknown as HTMLElement & { dispatch(type: string, e: unknown): void }
    const abort = new AbortController()
    attachPauseOrbit(veil, ctrl, abort.signal)
    ctrl.onPointerMove(1, 30, 10)
    expect(ctrl.isFraming).toBe(true)

    hidden = true
    for (const fn of docListeners.get('visibilitychange') ?? []) fn()
    expect(ctrl.isFraming).toBe(false)
    abort.abort()
  })

  it('sidebarWidth, screenEdges, and chatLink guard non-finite values', () => {
    const limits = widthLimits(Number.NaN, Number.NaN)
    expect(limits.min).toBe(MIN_WIDTH)
    expect(limits.max).toBeGreaterThanOrEqual(DEFAULT_WIDTH)

    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    }
    saveWidth(Number.NaN, storage)
    expect(store.has(SIDEBAR_WIDTH_KEY)).toBe(false)

    expect(cutoutSide(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, true, 90)).toBeNull()
    expect(cutoutSide(44, 44, true, Number.NaN)).toBeNull()

    chatLink.setUnread(Number.NaN, false)
    expect(chatLink.unread).toBe(0)
    chatLink.setUnread(-5, false)
    expect(chatLink.unread).toBe(0)
  })

  it('quality ladder guards non-finite start, floor, and frame timestamps', () => {
    const state = createQualityState(Number.NaN)
    expect(state.auto).toBe(0)
    expect(state.smooth).toBe(0)
    expect(applyQualityFloor(state, Number.NaN)).toBe(false)
    expect(countFrame(state, Number.NaN)).toBe(false)
    expect(state.lastFrame).toBe(-1)
    easeTo(state, Number.NaN)
    expect(state.smoothAt).toBe(-1)
    expect(Number.isFinite(qualityScale())).toBe(true)
  })

  it('nameplates occlusion, terrainOcclusion, and layout helpers guard non-finite and huge coords', () => {
    const hit = vi.fn(() => false)
    expect(wrappedOccluded({ x: 0, y: 0, z: 0 }, { x: Number.POSITIVE_INFINITY, y: 0, z: 0 }, 2048, hit)).toBe(true)
    expect(wrappedOccluded({ x: -1e9, y: 0, z: 0 }, { x: 1e9, y: 0, z: 0 }, 2048, hit)).toBe(true)
    expect(hit).not.toHaveBeenCalled()

    const castRay = vi.fn(() => null)
    const occ = terrainOcclusion({ castRay } as never)
    expect(occ({ x: Number.NaN, y: 0, z: 0 }, { x: 10, y: 0, z: 0 })).toBe(true)
    expect(castRay).not.toHaveBeenCalled()

    expect(namePx(Number.NaN, false)).toBe(MIN_TEXT_PX)
    expect(snapPx(Number.NaN, Number.NaN)).toBe(MIN_TEXT_PX)

    const s = { x: 4, v: 1 }
    expect(spring(s, 12, Number.NaN)).toBe(4)
    expect(Number.isFinite(s.x + s.v)).toBe(true)
    const poisoned = { x: Number.NaN, v: Number.POSITIVE_INFINITY }
    expect(spring(poisoned, 12, 1 / 60)).toBe(12)
    expect(poisoned).toEqual({ x: 12, v: 0 })

    expect(easeOpacity(0.5, Number.NaN, 1 / 60)).toBe(0.5)
    expect(easeOpacity(0.5, 1, Number.NaN)).toBe(0.5)
  })

  it('ToastStack, resetAllButton, and RaceHud reject NaN durations, negative counts, and NaN arrow angles', () => {
    vi.useFakeTimers()
    vi.stubGlobal('document', { createElement: (tag: string) => makeFakeElement(tag) })

    const container = makeFakeElement('div') as unknown as HTMLElement
    const stack = new ToastStack(container)
    stack.show('Saved', { durationMs: Number.NaN })
    vi.advanceTimersByTime(100)
    expect(stack.count).toBe(1)
    stack.dispose()

    const reset = resetAllButton({ label: n => `Reset ${n}`, confirm: n => `Confirm ${n}`, run: vi.fn(), tip: 'Tip' })
    reset.count(-3)
    expect(reset.element.disabled).toBe(true)
    reset.count(Number.NaN)
    expect(reset.element.disabled).toBe(true)

    const parent = makeFakeElement('div') as unknown as HTMLElement
    const hud = new RaceHud(parent, { leave: vi.fn(), cancel: vi.fn() })
    const race: RaceState = {
      id: 'r1',
      revision: 1,
      phase: 'running',
      remainingMs: 5000,
      updatedAt: 100,
      destination: { label: 'Peak', x: 100, y: 0, z: 0, radius: 10 },
      participants: [{ id: 1, name: 'You', status: 'racing' }],
      winnerId: null,
      winnerName: null,
    }
    hud.setState(race, () => 101, { id: 1, host: true, connected: true })
    hud.update(true, false, { x: Number.NaN, z: 0, heading: Number.NaN }, 2048)
    const arrow = (hud.element as unknown as { children: { style: { transform: string }; hidden: boolean }[] }).children[0]
    expect(arrow.hidden).toBe(true)
    expect(arrow.style.transform).not.toContain('NaN')
    hud.dispose()
  })
})
