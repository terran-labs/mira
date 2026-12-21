import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Vector2 } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { measureCanvasViewport, ViewFit, watchCanvasViewport, type ViewportEventSource } from '../../src/core/viewFit'

const ROOT = resolve(__dirname, '../..')

class EventHub implements ViewportEventSource {
  private readonly listeners = new Map<string, Set<() => void>>()
  addEventListener(type: string, listener: () => void, options?: { signal?: AbortSignal }): void {
    if (options?.signal?.aborted) return
    let set = this.listeners.get(type)
    if (!set) { set = new Set(); this.listeners.set(type, set) }
    set.add(listener)
    options?.signal?.addEventListener('abort', () => { set?.delete(listener) }, { once: true })
  }
  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }
}

function makeFit(width: number, height: number) {
  const size = new Vector2(width, height)
  const renderer = {
    getSize: (target: Vector2) => target.copy(size),
    setSize: vi.fn((w: number, h: number) => { size.set(w, h) }),
  }
  const camera = {
    aspect: width / height,
    updateProjectionMatrix: vi.fn(),
  }
  return { renderer, camera, fit: new ViewFit(renderer, camera, new Vector2()) }
}

describe('iPhone landscape dynamic viewport and Leave veil (#19)', () => {
  it('fixes #game to the live dynamic viewport (100dvh) instead of static 100vh', () => {
    const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8')
    const rootRule = html.match(/html,\s*body\s*\{[^}]+\}/)?.[0] ?? ''
    const canvasRule = html.match(/#game\s*\{[^}]+\}/)?.[0] ?? ''

    expect(rootRule).toContain('height: 100dvh')
    expect(canvasRule).toContain('position: fixed')
    expect(canvasRule).toContain('inset: 0')
    expect(canvasRule).toContain('height: 100dvh')
    expect(canvasRule).not.toContain('100vh')
  })

  it('keeps the Leave dialog veil full-bleed past safe areas and 100lvh', () => {
    const css = readFileSync(resolve(ROOT, 'src/ui/exploration.css'), 'utf8')
    const exitBlock = css.match(/\.mira-shell\.exploration-ui\s+\.exit-confirm\s*\{[^}]+\}/)?.[0] ?? ''

    expect(exitBlock).toContain('env(safe-area-inset-top')
    expect(exitBlock).toContain('env(safe-area-inset-bottom')
    expect(exitBlock).toContain('100lvh')
    expect(exitBlock).toContain('var(--dialog-dim)')
    expect(exitBlock).toContain('var(--dialog-blur)')
  })

  it('falls back from canvas layout to visualViewport before window inner dimensions', () => {
    const hub = new EventHub()
    const win = Object.assign(hub, { innerWidth: 844, innerHeight: 390 })
    const vv = Object.assign(new EventHub(), { width: 844, height: 330 })

    expect(measureCanvasViewport({ clientWidth: 844, clientHeight: 342 }, { window: win, visualViewport: vv }))
      .toEqual({ width: 844, height: 342 })
    expect(measureCanvasViewport({ clientWidth: 0, clientHeight: 0 }, { window: win, visualViewport: vv }))
      .toEqual({ width: 844, height: 330 })
    expect(measureCanvasViewport({ clientWidth: 0, clientHeight: 0 }, { window: win, visualViewport: null }))
      .toEqual({ width: 844, height: 390 })
  })

  it('resizes and redraws a paused scene on visualViewport changes and late-settling landscape flips', () => {
    vi.useFakeTimers()
    try {
      const { renderer, camera, fit } = makeFit(390, 844)
      fit.measure(390, 844)

      const canvas = { clientWidth: 390, clientHeight: 844 }
      const win = Object.assign(new EventHub(), { innerWidth: 390, innerHeight: 844 })
      const vv = Object.assign(new EventHub(), { width: 390, height: 844 })
      const orientation = new EventHub()
      let observerCb = (_w: number, _h: number) => {}
      const redrawPaused = vi.fn()
      let paused = true

      const stop = watchCanvasViewport(
        canvas,
        fit,
        source => {
          if (paused) {
            if (fit.fit()) redrawPaused()
          } else if (source === 'viewport') {
            fit.fit()
          }
        },
        {
          window: win,
          visualViewport: vv,
          screenOrientation: orientation,
          observeResize: cb => { observerCb = cb; return () => { observerCb = () => {} } },
          orientationSettleMs: 250,
        },
      )

      // 1. iPhone turns sideways while paused (Leave dialog / pause menu): first tick reports a
      //    stale half-settled height (240 px); 150 ms later Safari settles to full 844 x 390.
      canvas.clientWidth = 844
      canvas.clientHeight = 240
      win.innerWidth = 844
      win.innerHeight = 240
      vv.width = 844
      vv.height = 240
      win.emit('orientationchange')

      expect(renderer.setSize).toHaveBeenCalledWith(844, 240, false)
      expect(redrawPaused).toHaveBeenCalledTimes(1)

      canvas.clientHeight = 390
      win.innerHeight = 390
      vv.height = 390
      vi.advanceTimersByTime(250)

      expect(renderer.setSize).toHaveBeenLastCalledWith(844, 390, false)
      expect(camera.aspect).toBeCloseTo(844 / 390, 6)
      expect(redrawPaused).toHaveBeenCalledTimes(2)

      // 2. Safari URL bar shows in landscape without firing window.resize: visualViewport.resize
      //    shrinks dynamic height to 330 px and repaints the paused frame cleanly.
      canvas.clientHeight = 330
      vv.height = 330
      vv.emit('resize')

      expect(renderer.setSize).toHaveBeenLastCalledWith(844, 330, false)
      expect(camera.aspect).toBeCloseTo(844 / 330, 6)
      expect(redrawPaused).toHaveBeenCalledTimes(3)

      // 3. No-op repeat event with identical dimensions triggers zero redundant redraws.
      vv.emit('resize')
      expect(redrawPaused).toHaveBeenCalledTimes(3)

      // 4. ResizeObserver reports Safari URL bar collapsing back to 390 px while paused.
      canvas.clientHeight = 390
      observerCb(844, 390)
      expect(renderer.setSize).toHaveBeenLastCalledWith(844, 390, false)
      expect(redrawPaused).toHaveBeenCalledTimes(4)

      // 5. While playing, screen.orientation change updates the renderer immediately.
      paused = false
      canvas.clientWidth = 390
      canvas.clientHeight = 844
      orientation.emit('change')
      expect(renderer.setSize).toHaveBeenLastCalledWith(390, 844, false)
      expect(redrawPaused).toHaveBeenCalledTimes(4)

      stop()
      canvas.clientWidth = 844
      canvas.clientHeight = 390
      win.emit('resize')
      expect(renderer.setSize).toHaveBeenLastCalledWith(390, 844, false)
    } finally {
      vi.useRealTimers()
    }
  })
})
