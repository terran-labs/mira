/**
 * Wave 5A UI tests:
 *  - #540: Unified floating toast stack with keyed in-place replacement (camera/headlights/vehicle)
 *  - #544: Preserve matching vehicle loadout/config names when switching vehicles
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ToastStack, cameraModeToastText, headlightsToastText, vehicleSwitchToastText,
} from '../../src/ui/ToastStack'
import { carryOverVehicleConfig } from '../../src/ui/vehicleLoadoutCarryover'
import '../../src/vehicles/cyber/Cyber'
import '../../src/vehicles/omega/omegaChassis'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'

interface FakeEl {
  tagName: string
  className: string
  hidden: boolean
  dataset: Record<string, string>
  children: FakeEl[]
  parent: FakeEl | null
  _text: string
  textContent: string
  classList: {
    add(...cls: string[]): void
    remove(...cls: string[]): void
    toggle(cls: string, force?: boolean): boolean
    contains(cls: string): boolean
  }
  append(...nodes: FakeEl[]): void
  replaceChildren(...nodes: unknown[]): void
  remove(): void
}

function makeFakeElement(tag: string): FakeEl {
  const classes = new Set<string>()
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    get className() { return [...classes].join(' ') },
    set className(v: string) { classes.clear(); for (const c of v.split(/\s+/)) if (c) classes.add(c) },
    hidden: false,
    dataset: {},
    children: [],
    parent: null,
    _text: '',
    get textContent() {
      return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text
    },
    set textContent(v: string) { this._text = v; this.children.length = 0 },
    classList: {
      add(...cls: string[]) { for (const c of cls) classes.add(c) },
      remove(...cls: string[]) { for (const c of cls) classes.delete(c) },
      toggle(cls: string, force?: boolean) {
        const on = force === undefined ? !classes.has(cls) : force
        if (on) classes.add(cls); else classes.delete(cls)
        return on
      },
      contains(cls: string) { return classes.has(cls) },
    },
    append(...nodes: FakeEl[]) {
      for (const n of nodes) { n.parent = el; el.children.push(n) }
    },
    replaceChildren(...nodes: unknown[]) {
      el.children.length = 0
      el._text = nodes.map((n) => (typeof n === 'string' ? n : String((n as { textContent?: string })?.textContent ?? ''))).join('')
    },
    remove() {
      if (!el.parent) return
      const idx = el.parent.children.indexOf(el)
      if (idx >= 0) el.parent.children.splice(idx, 1)
      el.parent = null
    },
  }
  return el
}

afterEach(() => {
  vi.useRealTimers()
})

describe('#540 unified floating toast stack', () => {
  it('replaces keyed camera toasts in place without flooding or reordering siblings', () => {
    vi.useFakeTimers()
    const prevDoc = globalThis.document
    globalThis.document = { createElement: (tag: string) => makeFakeElement(tag) } as unknown as Document
    try {
      const container = makeFakeElement('div')
      container.className = 'shell-toast'
      container.hidden = true
      const latest: string[] = []
      const stack = new ToastStack(container as unknown as HTMLElement, (t) => latest.push(t))

      expect(container.hidden).toBe(true)
      stack.show('Player joined', { durationMs: 4000 })
      const camId1 = stack.show(cameraModeToastText(0), { key: 'camera', durationMs: 2600 })
      expect(stack.count).toBe(2)
      expect(container.hidden).toBe(false)
      const camNode = container.children.find((c) => c.dataset.toastKey === 'camera')!
      expect(camNode.textContent).toBe('Switched camera to Orbit')

      // Rapidly tapping C updates the existing camera toast DOM node in place.
      const camId2 = stack.show(cameraModeToastText(1), { key: 'camera', durationMs: 2600 })
      const camId3 = stack.show(cameraModeToastText(3), { key: 'camera', durationMs: 2600 })
      expect(camId2).toBe(camId1)
      expect(camId3).toBe(camId1)
      expect(stack.count).toBe(2)
      expect(container.children.filter((c) => c.dataset.toastKey === 'camera')).toHaveLength(1)
      expect(container.children.find((c) => c.dataset.toastKey === 'camera')).toBe(camNode)
      expect(camNode.textContent).toBe('Switched camera to Stationary')
      expect(stack.activeTexts()).toEqual(['Player joined', 'Switched camera to Stationary'])
      expect(latest.at(-1)).toBe('Switched camera to Stationary')

      // Urgent toast tags container and item; auto-dismiss hides container once stack empties.
      stack.show('You tagged Nova!', { urgent: true, durationMs: 1000 })
      expect(container.classList.contains('is-shot-toast')).toBe(true)

      vi.advanceTimersByTime(5000)
      expect(stack.count).toBe(0)
      expect(container.hidden).toBe(true)
      expect(container.classList.contains('is-shot-toast')).toBe(false)
      stack.dispose()
    } finally {
      globalThis.document = prevDoc
    }
  })

  it('formats camera, headlights, and vehicle loadout toast labels cleanly', () => {
    expect(cameraModeToastText(0)).toBe('Switched camera to Orbit')
    expect(cameraModeToastText(1)).toBe('Switched camera to Ride')
    expect(cameraModeToastText(2)).toBe('Switched camera to Orbit')
    expect(cameraModeToastText(3)).toBe('Switched camera to Stationary')
    expect(cameraModeToastText(4)).toBe('Switched camera to Roam')
    expect(headlightsToastText(true)).toBe('Headlights on')
    expect(headlightsToastText(false)).toBe('Headlights off')
    expect(vehicleSwitchToastText('Omega', 'Leviathan')).toBe('Switched to Omega · Leviathan')
    expect(vehicleSwitchToastText('Omega', 'Stock')).toBe('Switched to Omega')
    expect(vehicleSwitchToastText('Cyber', 'Standard')).toBe('Switched to Cyber')
  })
})

describe('#544 preserve matching vehicle loadout/config names on vehicle switch', () => {
  it('carries Leviathan across Cyber <-> Omega', () => {
    expect(carryOverVehicleConfig('cyber', CYBER_CONFIG.leviathan, 'omega', 1)).toBe(3)
    expect(carryOverVehicleConfig('omega', 3, 'cyber', CYBER_CONFIG.knobby)).toBe(CYBER_CONFIG.leviathan)
  })

  it('carries Tracks when lab-only configs are included and Stock <-> Standard as base builds', () => {
    expect(carryOverVehicleConfig('cyber', CYBER_CONFIG.tracks, 'omega', 1, { includeLabOnly: true })).toBe(2)
    expect(carryOverVehicleConfig('omega', 2, 'cyber', CYBER_CONFIG.knobby, { includeLabOnly: true })).toBe(CYBER_CONFIG.tracks)
    expect(carryOverVehicleConfig('omega', 0, 'cyber', CYBER_CONFIG.knobby)).toBe(CYBER_CONFIG.standard)
    expect(carryOverVehicleConfig('cyber', CYBER_CONFIG.standard, 'omega', 1)).toBe(0)
  })

  it('carries Behemoth across Cyber <-> Omega and falls back cleanly when no matching loadout exists', () => {
    expect(carryOverVehicleConfig('omega', 1, 'cyber', CYBER_CONFIG.knobby)).toBe(CYBER_CONFIG.knobby)
    expect(carryOverVehicleConfig('omega', 1, 'cyber', 0)).toBe(CYBER_CONFIG.knobby)
    expect(carryOverVehicleConfig('cyber', CYBER_CONFIG.knobby, 'omega', 0)).toBe(1)
    expect(carryOverVehicleConfig('cyber', CYBER_CONFIG.leviathan, 'jet', 0)).toBe(0)
    expect(carryOverVehicleConfig('omega', 3, 'buggy', 0)).toBe(0)
  })
})
