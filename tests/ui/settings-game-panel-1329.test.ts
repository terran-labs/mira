/**
 * Regression invariants for #1329 (Settings & Game panel polish):
 * 1. Settings no longer carries the leftover mid-card "This device..." blurb.
 * 2. Game's Me and Game internal sections are static (non-collapsible) headings.
 * 3. Phone home button syncs .is-busy and aria-busy cleanly alongside ready/busy copy.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildTree, SECTIONS, SETTINGS_TITLE, type PropertyDef } from '../../src/ui/inspector/model'
import { bindPhoneHomeButton } from '../../src/ui/inspector/Inspector'

const controller = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of listeners) listener() }
  const state = {
    available: true, busy: false, accept: true,
    call: () => {
      if (!state.accept) return false
      state.busy = true
      emit()
      return true
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return { state, listeners, emit }
})

vi.mock('../../src/world/ufo/phoneHome', () => ({ phoneHome: controller.state }))

beforeEach(() => {
  controller.listeners.clear()
  Object.assign(controller.state, { available: true, busy: false, accept: true })
  vi.restoreAllMocks()
})

describe('#1329 Settings & Game panel cleanup', () => {
  it('omits the leftover mid-Settings "This device..." blurb', () => {
    const settings = SECTIONS.find(s => s.id === 'performance')
    expect(settings?.title).toBe(SETTINGS_TITLE)
    expect(settings?.blurb).toBe('')
  })

  it('marks Me and Game inside the Game card as static non-collapsible headings', () => {
    const gameSpec = SECTIONS.find(s => s.id === 'game')!
    expect(gameSpec.parts.map(p => [p.title, Boolean(p.static), Boolean(p.open)])).toEqual([
      ['Me', true, true],
      ['Game', true, true],
    ])
    const defs: PropertyDef[] = [
      { id: 'bots.playWithMe', label: 'Bots play with me', group: 'Bots', scope: 'client', default: true },
      { id: 'game.mode', label: 'Mode', group: 'Game', scope: 'world', default: 0, min: 0, max: 2, step: 1 },
    ]
    const gameNode = buildTree(defs).find(s => s.id === 'game')!
    expect(gameNode.parts.map(p => [p.title, p.static])).toEqual([
      ['Me', true],
      ['Game', true],
    ])
  })

  it('toggles is-busy and aria-busy on Phone home button while preserving copy and click gating', () => {
    const lifetime = new AbortController()
    const classes = new Set<string>()
    const attrs = new Map<string, string>()
    const button = Object.assign(new EventTarget(), {
      disabled: false,
      hidden: false,
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force === undefined) { if (classes.has(name)) classes.delete(name); else classes.add(name) }
          else if (force) classes.add(name)
          else classes.delete(name)
        },
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
    }) as unknown as HTMLButtonElement
    const label = { firstChild: null, textContent: '' } as unknown as HTMLElement

    bindPhoneHomeButton(button, label, lifetime.signal)
    expect(label.textContent).toBe('Phone home')
    expect(classes.has('is-busy')).toBe(false)
    expect(attrs.get('aria-busy')).toBe('false')

    button.dispatchEvent(new Event('click'))
    expect(label.textContent).toBe('Friends are on their way.')
    expect(button.disabled).toBe(true)
    expect(classes.has('is-busy')).toBe(true)
    expect(attrs.get('aria-busy')).toBe('true')

    controller.state.busy = false
    controller.emit()
    expect(label.textContent).toBe('Phone home')
    expect(button.disabled).toBe(false)
    expect(classes.has('is-busy')).toBe(false)
    expect(attrs.get('aria-busy')).toBe('false')
    lifetime.abort()
  })

  it('uses unified pillbox chrome for Name and keeps Phone home SVG procedural', () => {
    const meCss = readFileSync('src/ui/inspector/me-card.css', 'utf8')
    expect(meCss).toMatch(/\.wi-pill-field\s*\{[^}]*border-radius:\s*999px/)
    expect(meCss).toMatch(/\.wi-person-name\s*>\s*button\.wi-name-roll\s*\{[^}]*border-left:\s*1px solid/)
    const inspectorTs = readFileSync('src/ui/inspector/Inspector.ts', 'utf8')
    expect(inspectorTs).not.toContain("'🚀'")
    expect(inspectorTs).toContain('wi-phone-home-icon')
  })
})
