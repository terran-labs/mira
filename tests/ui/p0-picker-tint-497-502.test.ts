/**
 * Blocking regression invariants for #497 and #502:
 *   - #497: playVehicles() and vehicleConfigs() return stable cached array references (zero per-frame
 *     allocation), and Inspector.syncVehicles() preserves exact DOM button identity across repeated
 *     updates even if a caller passes fresh structurally identical arrays.
 *   - #502: Shell.applyTintPair() immediately triggers both the live vehicle repaint (commit=false)
 *     and the room profile broadcast (commit=true), plus syncs open palette/switcher controls.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { playVehicles } from '../../src/ui/VehicleChoice'
import { registerVehicleConfigs, vehicleConfigs } from '../../src/vehicles/configs'
import { Inspector } from '../../src/ui/inspector/Inspector'
import { Shell } from '../../src/ui/Shell'
import { SIGNATURE_TINTS, TintTransition } from '../../src/vehicles/tints'
import { newTrucks } from '../../shared/previewParams'

afterEach(() => {
  newTrucks.value = newTrucks.def.default
  vi.unstubAllGlobals()
})

describe('#497 vehicle and config picker stability', () => {
  it('memoizes playVehicles() by selectability bitmask without allocating per frame', () => {
    newTrucks.value = 1
    const first = playVehicles()
    const second = playVehicles()
    expect(second).toBe(first)
    expect(first.some(v => v.id === 'omega')).toBe(true)

    newTrucks.value = 0
    const withoutTrucks = playVehicles()
    expect(withoutTrucks).not.toBe(first)
    expect(withoutTrucks.some(v => v.id === 'omega')).toBe(false)
    expect(playVehicles()).toBe(withoutTrucks)
  })

  it('caches filtered in-game vehicleConfigs() references with zero per-frame allocation', () => {
    registerVehicleConfigs('omega', [
      { id: 0, name: 'Stock' },
      { id: 1, name: 'Behemoth' },
      { id: 2, name: 'Tracks', labOnly: true },
      { id: 3, name: 'Leviathan' },
    ])
    const a = vehicleConfigs('omega')
    const b = vehicleConfigs('omega')
    expect(b).toBe(a)
    expect(a.map(c => c.name)).toEqual(['Stock', 'Behemoth', 'Leviathan'])
    expect(vehicleConfigs('buggy-syn3h')).toBe(vehicleConfigs('buggy-syn3h'))
  })

  it('keeps exact DOM button identity across repeated syncVehicles() calls even with fresh array wrappers', () => {
    type MiniEl = {
      tag: string
      className: string
      hidden: boolean
      tabIndex: number
      textContent: string
      innerHTML: string
      dataset: Record<string, string | undefined>
      attrs: Record<string, string>
      children: MiniEl[]
      replaceCount: number
      classList: { toggle: (name: string, on?: boolean) => void }
      setAttribute: (k: string, v: string) => void
      getAttribute: (k: string) => string | null
      hasAttribute: (k: string) => boolean
      removeAttribute: (k: string) => void
      append: (...nodes: MiniEl[]) => void
      replaceChildren: () => void
      querySelectorAll: (sel: string) => MiniEl[]
    }
    const makeEl = (tag: string): MiniEl => {
      const classes = new Set<string>()
      const el: MiniEl = {
        tag, className: '', hidden: false, tabIndex: 0, textContent: '', innerHTML: '',
        dataset: {}, attrs: {}, children: [], replaceCount: 0,
        classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name) } },
        setAttribute(k, v) { el.attrs[k] = v },
        getAttribute(k) { return k in el.attrs ? el.attrs[k] : null },
        hasAttribute(k) { return k in el.attrs },
        removeAttribute(k) { delete el.attrs[k] },
        append(...nodes) { el.children.push(...nodes) },
        replaceChildren() { el.replaceCount++; el.children.length = 0 },
        querySelectorAll(sel) {
          const cls = sel.replace(/^\./, '')
          return el.children.filter(c => c.className.split(/\s+/).includes(cls))
        },
      }
      return el
    }
    vi.stubGlobal('document', { createElement: (tag: string) => makeEl(tag) })

    const vehiclePickerGroup = makeEl('div')
    const configPicker = makeEl('div')
    const vehicleControl = makeEl('div')
    const vehicleNote = makeEl('p')

    let current = 'omega'
    let config = 0
    const baseOptions = [
      { id: 'buggy-syn3h', label: 'Buggy', glyph: 'M0 0' },
      { id: 'omega', label: 'Omega', glyph: 'M0 0' },
    ]
    const baseConfigs = [
      { id: 0, name: 'Stock' },
      { id: 1, name: 'Behemoth' },
      { id: 3, name: 'Leviathan' },
    ]

    const inspector = Object.assign(Object.create(Inspector.prototype), {
      vehiclePickerGroup,
      configPicker,
      vehicleControl,
      lastVehicleOptions: undefined,
      lastConfigList: undefined,
      lastVehicleCurrent: undefined,
      lastVehiclePending: undefined,
      lastVehicleNote: undefined,
      lastVehicleConfig: -1,
      liveSets: {
        cards: [],
        colourDots: [],
        vehicleOptions: vehiclePickerGroup.children,
        vehicleNotes: [vehicleNote],
      },
      options: {
        // Deliberately return fresh cloned arrays every frame to verify structural equality protection.
        vehicles: () => ({
          options: baseOptions.map(o => ({ ...o })),
          current,
          pending: undefined,
          note: undefined,
          configs: baseConfigs.map(c => ({ ...c })),
          config,
        }),
      },
    })

    inspector.syncVehicles()
    expect(vehiclePickerGroup.replaceCount).toBe(1)
    expect(configPicker.replaceCount).toBe(1)
    const vehicleBtnBefore = vehiclePickerGroup.children[1]
    const configBtnBefore = configPicker.children[1]

    for (let frame = 0; frame < 15; frame++) inspector.syncVehicles()
    expect(vehiclePickerGroup.replaceCount).toBe(1)
    expect(configPicker.replaceCount).toBe(1)
    expect(vehiclePickerGroup.children[1]).toBe(vehicleBtnBefore)
    expect(configPicker.children[1]).toBe(configBtnBefore)

    // Changing selected config updates aria-checked in place without rebuilding buttons.
    config = 1
    inspector.syncVehicles()
    expect(configPicker.replaceCount).toBe(1)
    expect(configPicker.children[1]).toBe(configBtnBefore)
    expect(configBtnBefore.getAttribute('aria-checked')).toBe('true')
    current = 'buggy-syn3h'
    inspector.syncVehicles()
    expect(vehiclePickerGroup.replaceCount).toBe(1)
    expect(vehiclePickerGroup.children[1]).toBe(vehicleBtnBefore)
  })
})

describe('#502 applying saved or signature palette repaints live 3D vehicle immediately', () => {
  it('invokes onTint(body, accent, false) before onTint(body, accent, true) and syncs modals', () => {
    const painted: { body: string; accent: string }[] = []
    const announced: { body: string; accent: string }[] = []
    const switcherSync = vi.fn()
    const paletteSync = vi.fn()
    const choice = {
      vehicleKind: 'omega' as const,
      bodyColor: '#1768b4',
      accentColor: '#49e6ff',
      vehicleTints: { omega: { body: '#cc2233', accent: '#ffee00' } },
    }
    const tintTransition = new TintTransition({ body: '#cc2233', accent: '#ffee00' })
    const shell = Object.assign(Object.create(Shell.prototype), {
      choice,
      tintTransition,
      tintTimer: undefined,
      vehicleSwitcherTintSync: switcherSync,
      colorPalette: { isOpen: true, syncLiveColors: paletteSync },
      audio: { cue: vi.fn() },
      // Matches initGameShell's exact contract in src/ui/Shell.ts.
      onTint: (body: string, accent: string, commit: boolean) => {
        if (!commit) painted.push({ body, accent })
        if (commit) announced.push({ body, accent })
      },
    })

    // 1. Apply Omega's Signature Preset (Neptune Blue & Black)
    const omegaSig = SIGNATURE_TINTS.omega
    shell.applyTintPair(omegaSig.body, omegaSig.accent, 'omega')
    expect(painted).toEqual([{ body: omegaSig.body, accent: omegaSig.accent }])
    expect(announced).toEqual([{ body: omegaSig.body, accent: omegaSig.accent }])
    expect(tintTransition.current).toEqual({ body: omegaSig.body, accent: omegaSig.accent })
    expect(switcherSync).toHaveBeenCalledTimes(1)
    expect(paletteSync).toHaveBeenCalledTimes(1)

    // 2. Apply a custom Saved Palette pair
    shell.applyTintPair('#102030', '#40ffaa')
    expect(painted[1]).toEqual({ body: '#102030', accent: '#40ffaa' })
    expect(announced[1]).toEqual({ body: '#102030', accent: '#40ffaa' })
    expect(switcherSync).toHaveBeenCalledTimes(2)
    expect(paletteSync).toHaveBeenCalledTimes(2)
  })
})
