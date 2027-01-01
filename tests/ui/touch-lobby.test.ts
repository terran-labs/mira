/**
 * Lobby hover tooltip invariants across pointer modes (#1668):
 * PlanetTooltip is strictly a non-interactive hover/touch preview and never pins open
 * or renders Enter World action buttons inside a compressed popover.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_MARGIN, PlanetTooltip, cardCovers, placePlanetCard } from '../../src/ui/galaxy/PlanetTooltip'

function fakeDom() {
  const make = (): any => {
    const classes = new Set<string>(), children = new Map<string, any>(), attrs = new Map<string, string>()
    const el: any = {
      className: '', dataset: {}, textContent: '', innerHTML: '', offsetWidth: 336, offsetHeight: 300, clientWidth: 390, clientHeight: 844, removed: false, tabIndex: -1,
      style: { transform: '', vars: {} as Record<string, string>, setProperty(k: string, v: string) { this.vars[k] = v } },
      classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name) }, contains: (name: string) => classes.has(name) },
      setAttribute: (k: string, v: string) => { attrs.set(k, v) }, getAttribute: (k: string) => attrs.get(k),
      querySelector: (sel: string) => { if (!children.has(sel)) children.set(sel, make()); return children.get(sel) },
      append: () => {}, replaceChildren: () => {}, remove: () => { el.removed = true },
    }
    return el
  }
  return { host: make(), createElement: () => make() }
}

describe('lobby PlanetTooltip is strictly a non-interactive preview (#1668)', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const places = [{ id: 'alpine', x: 120, y: 300, radius: 30, visible: true }, { id: 'desert', x: 280, y: 520, radius: 30, visible: true }]

  it('never renders Enter World buttons, close buttons, or pinned popover state on mouse or touch', () => {
    for (const coarse of [false, true]) {
      const dom = fakeDom()
      vi.stubGlobal('document', { createElement: dom.createElement })
      const card = new PlanetTooltip(dom.host, {
        enabled: () => true, recipeOf: id => id, descending: () => false, coarse: () => coarse,
        reducedMotion: () => true, now: () => 0,
      })
      card.point('alpine')
      card.layout(places)
      expect(card.visible).toBe(true)
      expect(card.element.classList.contains('is-pinned')).toBe(false)
      expect(card.element.classList.contains('is-strip')).toBe(coarse)
      expect(card.element.getAttribute('role')).toBe('tooltip')
      expect(card.element.innerHTML).not.toContain('pc-enter')
      expect(card.element.innerHTML).not.toContain('pc-new-world')
      expect(card.element.innerHTML).not.toContain('card-close')
      expect(card.element.innerHTML).not.toContain('Enter World')
      card.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('keeps hover card placement clear of obstacles when room exists', () => {
    const dock = (host: { width: number; height: number }, height = 148) => ({ x: host.width - 16 - 148, y: host.height - 16 - height, width: 148, height })
    const box = { width: 336, height: 300 }
    for (const host of [{ width: 1440, height: 900 }, { width: 1024, height: 700 }]) {
      const avoid = dock(host)
      let clearable = 0, cleared = 0
      for (let x = 30; x < host.width; x += 41) for (let y = 30; y < host.height; y += 43) {
        const place = { x, y, radius: 26, visible: true }
        const plain = placePlanetCard(place, host, box), steered = placePlanetCard(place, host, box, false, avoid)
        expect(steered.x).toBeGreaterThanOrEqual(Math.min(CARD_MARGIN, steered.x))
        expect(steered.x + box.width).toBeLessThanOrEqual(Math.max(host.width - CARD_MARGIN, steered.x + box.width))
        if (!cardCovers(plain, box, avoid)) { expect(steered).toEqual(plain); continue }
        clearable++
        if (!cardCovers(steered, box, avoid)) cleared++
      }
      expect(clearable).toBeGreaterThan(0)
      expect(cleared / clearable).toBeGreaterThan(0.5)
    }
  })
})
