import { afterEach, describe, expect, it, vi } from 'vitest'
import { clampLogoPanelPosition, mountMiraLogoStudyPanel } from '../../src/dev/miraLogoStudyPanel'
import { getWordmarkStudy } from '../../src/ui/brand/wordmarkStudy'

vi.mock('../../src/ui/brand/wordmarkStudy', () => {
  type Options = { depth: number; verticalFacing: boolean; dissolve: boolean }
  let options: Options | null = null
  const listeners = new Set<() => void>()
  return {
    WORDMARK_STUDY_DEPTH: { min: 1, max: 5, step: 0.05 },
    WORDMARK_STUDY_PRESETS: {
      hologram: { depth: 1, verticalFacing: false, dissolve: true },
      far: { depth: 3, verticalFacing: true, dissolve: false },
    },
    getWordmarkStudy: () => options,
    setWordmarkStudy: (next: Options | null) => {
      options = next
      for (const listener of listeners) listener()
    },
    subscribeWordmarkStudy: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
})

class Control extends EventTarget {
  dataset: Record<string, string> = {}
  attributes = new Map<string, string>()
  style: Record<string, string> = {}
  hidden = false
  disabled = false
  checked = false
  value = ''
  valueAsNumber = 1
  offsetWidth = 112
  offsetHeight = 44
  focus = vi.fn()
  setPointerCapture = vi.fn()
  setAttribute(key: string, value: string) { this.attributes.set(key, value) }
  dispatch(name: string, props = {}) {
    const event = Object.assign(new Event(name, { cancelable: true }), props)
    this.dispatchEvent(event)
    return event
  }
}

function fixture() {
  const widget = new Control(), launcher = new Control(), panel = new Control()
  const handle = new Control(), close = new Control(), reset = new Control()
  const hologram = new Control(), far = new Control(), range = new Control(), readout = new Control()
  const facing = new Control(), dissolve = new Control()
  panel.hidden = true
  hologram.dataset.preset = 'hologram'
  far.dataset.preset = 'far'
  const controls: Record<string, Control> = {
    '.mira-logo-study': widget, '.mira-logo-study-launch': launcher, '.mira-logo-study-panel': panel,
    '.mira-logo-study-move': handle, '.card-close': close, '.mira-logo-study-reset': reset,
    'input[type="range"]': range, output: readout, '[name="facing"]': facing, '[name="dissolve"]': dissolve,
  }
  let visible = true
  const area = {
    clientWidth: 260, clientHeight: 230, remove: vi.fn(), getClientRects: () => visible ? [1] : [],
    querySelector: (selector: string) => controls[selector], querySelectorAll: () => [hologram, far],
  }
  let resize = () => {}
  const disconnect = vi.fn(), parent = { append: vi.fn() }
  vi.stubGlobal('document', { createElement: () => area })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect = disconnect
  })
  const abort = new AbortController()
  const escape = mountMiraLogoStudyPanel(parent as unknown as HTMLElement, abort.signal)
  return { area, parent, panel, widget, launcher, hologram, far, range, facing, dissolve, reset, abort, disconnect, escape, hideArea: () => { visible = false }, resize: () => resize() }
}

describe('Mira logo study panel', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

  it('compares both presets, edits the current treatment and restores the standard logo', () => {
    const f = fixture()
    try {
      expect(f.panel.hidden).toBe(true)
      f.launcher.dispatch('click')
      expect(f.panel.hidden).toBe(false)
      expect(f.hologram.focus).toHaveBeenCalled()
      f.hologram.dispatch('click')
      expect(getWordmarkStudy()).toEqual({ depth: 1, verticalFacing: false, dissolve: true })
      f.far.dispatch('click')
      expect(getWordmarkStudy()).toEqual({ depth: 3, verticalFacing: true, dissolve: false })
      expect(f.far.attributes.get('aria-pressed')).toBe('true')
      f.range.valueAsNumber = 3.4
      f.range.dispatch('input')
      f.facing.checked = false
      f.facing.dispatch('change')
      f.dissolve.checked = true
      f.dissolve.dispatch('change')
      expect(getWordmarkStudy()).toEqual({ depth: 3.4, verticalFacing: false, dissolve: true })
      expect(f.far.attributes.get('aria-pressed')).toBe('false')
      f.reset.dispatch('click')
      expect(getWordmarkStudy()).toBeNull()
      expect(f.reset.disabled).toBe(true)
      const escape = f.hologram.dispatch('keydown', { key: 'Escape' })
      expect(f.escape?.(escape as KeyboardEvent)).toBe(true)
      expect(escape.defaultPrevented).toBe(true)
      expect(f.panel.hidden).toBe(true)
      expect(f.launcher.focus).toHaveBeenCalled()
    } finally {
      f.abort.abort()
    }
    expect(f.disconnect).toHaveBeenCalledOnce()
    expect(f.area.remove).toHaveBeenCalledOnce()
  })

  it('moves the closed launcher without opening it and keeps it in reach after resize', () => {
    const f = fixture()
    try {
      const pointer = { pointerId: 1, isPrimary: true, button: 0 }
      f.launcher.dispatch('pointerdown', { ...pointer, clientX: 10, clientY: 10 })
      f.launcher.dispatch('pointermove', { ...pointer, clientX: 400, clientY: 400 })
      f.launcher.dispatch('lostpointercapture')
      f.launcher.dispatch('click', { detail: 1 })
      expect(f.panel.hidden).toBe(true)
      expect(f.widget.style).toMatchObject({ left: '148px', top: '186px' })
      f.launcher.dispatch('keydown', { key: 'ArrowLeft' })
      expect(f.widget.style.left).toBe('132px')
      f.area.clientWidth = 140
      f.area.clientHeight = 100
      f.resize()
      expect(f.widget.style).toMatchObject({ left: '28px', top: '56px' })
      expect(f.widget.dispatch('pointerdown').cancelBubble).toBe(true)
      f.launcher.dispatch('click', { detail: 0 })
      expect(f.panel.hidden).toBe(false)
    } finally {
      f.abort.abort()
    }
  })

  it('leaves Escape to the overlay when the study area is hidden', () => {
    const f = fixture()
    try {
      f.launcher.dispatch('click')
      f.hideArea()
      const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
      expect(f.escape?.(escape as KeyboardEvent)).toBe(false)
      expect(escape.defaultPrevented).toBe(false)
      expect(f.panel.hidden).toBe(false)
    } finally {
      f.abort.abort()
    }
  })

  it('has no launcher outside development and keeps oversized panels reachable at the origin', () => {
    vi.stubEnv('DEV', false)
    const f = fixture()
    expect(f.parent.append).not.toHaveBeenCalled()
    expect(clampLogoPanelPosition({ x: 120, y: 30 }, { width: 120, height: 100 }, { width: 200, height: 150 })).toEqual({ x: 0, y: 0 })
  })
})
