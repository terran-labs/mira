/**
 * Blocking invariants for #773: Sidebar thruster controls and regen gauge remain visible
 * whether or not cursor input is locked (.is-focus) on desktop, while non-gauge accessory
 * rows still fade out and locked contextual help clears the visible gauge row.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AccessoryControls } from '../../src/ui/AccessoryControls'
import type { Input, InputState } from '../../src/core/Input'

const ui = (rel: string) => readFileSync(new URL('../../src/ui/' + rel, import.meta.url), 'utf8')

function makeDom() {
  const makeEl = (tag: string) => {
    const classes = new Set<string>()
    const attrs = new Map<string, string>()
    const props = new Map<string, string>()
    const el: any = {
      tagName: tag.toUpperCase(),
      className: '',
      hidden: false,
      type: '',
      innerHTML: '',
      dataset: {} as Record<string, string>,
      children: [] as any[],
      parentElement: null as any,
      firstElementChild: { textContent: '' },
      lastElementChild: { textContent: '' },
      classList: {
        toggle(cls: string, force?: boolean) {
          const next = force === undefined ? !classes.has(cls) : force
          if (next) classes.add(cls); else classes.delete(cls)
          return next
        },
        contains: (cls: string) => classes.has(cls),
      },
      style: {
        setProperty: (k: string, v: string) => props.set(k, v),
        getPropertyValue: (k: string) => props.get(k) ?? '',
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener() {},
      blur() {},
      remove() {},
      getBoundingClientRect: () => ({ right: 200, bottom: 200 }),
      append(...nodes: any[]) {
        for (const n of nodes) { n.parentElement = el; el.children.push(n) }
      },
      replaceChildren() { el.children.length = 0 },
    }
    return el
  }
  const origDoc = (globalThis as any).document
  ;(globalThis as any).document = { createElement: makeEl }
  return {
    parent: makeEl('div'),
    restore() { (globalThis as any).document = origDoc },
  }
}

function makeInput(): Input {
  const state: Partial<InputState> = { zorb: false, special: false, w: 0 }
  return {
    state: state as InputState,
    toggleZorb() {},
    pressSpecial() {},
    requestFlip() {},
  } as unknown as Input
}

describe('#773 sidebar thruster regen gauge visibility while cursor is locked', () => {
  it('keeps live-gauge accessory rows (.has-gauge) visible under .is-focus while fading non-gauge rows and the dangling spine', () => {
    const css = ui('hud-column.css')
    // Must NOT hide the whole .hud-accessories container under .is-focus.
    expect(css).not.toMatch(/\.is-focus:not\(\.has-touch\)\s*:is\([^)]*\.hud-accessories\s*,/)
    // Must fade the spine hairline as a top-level selector (pseudo-elements are invalid inside :is())
    // and fade only non-gauge rows, leaving .has-gauge visible.
    expect(css).toContain(':root .mira-shell.exploration-ui.is-focus:not(.has-touch) .hud-accessories::before,')
    expect(css).toContain(
      ':root .mira-shell.exploration-ui.is-focus:not(.has-touch) :is(.hud-accessories button.acc-row:not(.has-gauge), .hud-chat, .gear-selector .gs-detail > :not(.gs-held))'
    )
    // Contextual help anchored under the drum offsets by --acc-focus-rows so it clears Thrusters.
    const drum = /\.hud-help\[data-anchor=drum\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(drum).toContain('var(--acc-focus-rows, 0) * (var(--col-row, 24px) + var(--col-gap, 8px))')
    // Scenic Daydream still hides .hud-accessories alongside .gear-selector.
    expect(css).toContain('html:root .mira-shell.exploration-ui.is-daydream .hud-accessories')
  })

  it('tracks --acc-focus-rows and updates --acc-level as Cyber thrusters drain and regen', () => {
    const dom = makeDom()
    try {
      const controls = new AccessoryControls(dom.parent, makeInput())
      controls.update({ kind: 'cyber', hasThrusters: true, thrusterFuel: 0.42, thrusterActive: 1 }, 1000)
      const rows = Array.from(controls.element.children) as any[]
      const thrusters = rows.find((c) => c.dataset.id === 'thrusters')
      const zorb = rows.find((c) => c.dataset.id === 'zorb')
      expect(thrusters.classList.contains('has-gauge')).toBe(true)
      expect(thrusters.style.getPropertyValue('--acc-level')).toBe('0.42')
      expect(zorb.classList.contains('has-gauge')).toBe(false)
      expect(dom.parent.style.getPropertyValue('--acc-focus-rows')).toBe('1')

      // Refilling updates --acc-level in place and keeps --acc-focus-rows at 1.
      controls.update({ kind: 'cyber', hasThrusters: true, thrusterFuel: 0.86, thrusterActive: 0 }, 1500)
      expect(thrusters.style.getPropertyValue('--acc-level')).toBe('0.86')
      expect(dom.parent.style.getPropertyValue('--acc-focus-rows')).toBe('1')

      // Switching to Leviathan (no thrusters) clears --acc-focus-rows to 0.
      controls.update({ kind: 'cyber', hasThrusters: false }, 2000)
      expect(thrusters.hidden).toBe(true)
      expect(dom.parent.style.getPropertyValue('--acc-focus-rows')).toBe('0')

      // Switching to Buggy keeps --acc-focus-rows at 0.
      controls.update({ kind: 'buggy', wingState: 0 }, 2500)
      expect(dom.parent.style.getPropertyValue('--acc-focus-rows')).toBe('0')
    } finally {
      dom.restore()
    }
  })
})
