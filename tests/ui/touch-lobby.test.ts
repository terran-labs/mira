/**
 * A selected lobby planet keeps its own Enter World action across input modes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_MARGIN, PlanetTooltip, cardCovers, placePlanetCard } from '../../src/ui/galaxy/PlanetTooltip'

/** Enough of a document for the card: elements that remember classes, attributes and listeners. */
function fakeDom() {
  const make = (): any => {
    const classes = new Set<string>(), children = new Map<string, any>(), attrs = new Map<string, string>(), listeners = new Map<string, ((event: any) => void)[]>()
    const el: any = {
      className: '', dataset: {}, textContent: '', innerHTML: '', offsetWidth: 336, offsetHeight: 300, clientWidth: 390, clientHeight: 844, removed: false, tabIndex: -1,
      style: { transform: '', vars: {} as Record<string, string>, setProperty(k: string, v: string) { this.vars[k] = v } },
      classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name) }, contains: (name: string) => classes.has(name) },
      setAttribute: (k: string, v: string) => { attrs.set(k, v) }, getAttribute: (k: string) => attrs.get(k),
      querySelector: (sel: string) => { if (!children.has(sel)) children.set(sel, make()); return children.get(sel) },
      append: () => {}, replaceChildren: () => {}, remove: () => { el.removed = true }, focus: vi.fn(),
      addEventListener: (type: string, fn: (event: any) => void) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]) },
      fire: (type: string) => { let stopped = false; for (const fn of listeners.get(type) ?? []) fn({ stopPropagation: () => { stopped = true } }); return stopped },
    }
    return el
  }
  return { host: make(), createElement: () => make() }
}

describe('the card a tap holds open', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const places = [{ id: 'alpine', x: 120, y: 300, radius: 30, visible: true }, { id: 'desert', x: 280, y: 520, radius: 30, visible: true }]
  const build = (state: { pinned?: string; coarse: boolean; hover?: boolean }) => {
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const entered: string[] = []
    const card = new PlanetTooltip(dom.host, {
      enabled: () => state.hover ?? true, recipeOf: id => id.split('#')[0], descending: () => false, coarse: () => state.coarse,
      reducedMotion: () => true, now: () => 0, pinned: () => state.pinned, onEnter: id => { entered.push(id) },
    })
    const el = card.element as any, button = el.querySelector('.pc-enter')
    return { card, el, button, entered }
  }

  it('stands beside its planet with its tail and the button, on a phone', () => {
    const state = { pinned: 'alpine' as string | undefined, coarse: true }
    const { card, el, button } = build(state)
    card.point('alpine')
    card.layout(places)
    expect(card.visible).toBe(true)
    expect(card.pinnedOpen).toBe(true)
    expect(el.classList.contains('is-pinned')).toBe(true)
    // Not the strip a resting finger gets: the full card, with a tail toward the planet.
    expect(el.classList.contains('is-strip')).toBe(false)
    expect(el.dataset.tail).not.toBe('none')
    expect(button.tabIndex).toBe(0)
  })

  it('enters the held world when the button is pressed, and the press goes no further', () => {
    const state = { pinned: 'alpine' as string | undefined, coarse: true }
    const { card, button, entered } = build(state)
    card.point('alpine')
    card.layout(places)
    expect(button.fire('click')).toBe(true)
    expect(entered).toEqual(['alpine'])
    // Switched to another planet: the button enters that one.
    state.pinned = 'desert'
    card.point('desert')
    button.fire('click')
    expect(entered).toEqual(['alpine'])
    card.layout(places)
    button.fire('click')
    expect(entered).toEqual(['alpine', 'desert'])
  })

  it('opens a selected exact planet without a globe even when hover previews are off', () => {
    const { card, el, button, entered } = build({ pinned: 'alpine#4', coarse: false, hover: false })
    card.point('alpine#4')
    card.layout([])
    expect(card.pinnedOpen).toBe(true)
    expect(el.getAttribute('role')).toBe('dialog')
    expect(el.dataset.tail).toBe('none')
    expect(button.focus).toHaveBeenCalledOnce()
    expect(entered).toEqual([])
    button.fire('click')
    expect(entered).toEqual(['alpine#4'])
  })

  it('has no button during mouse hover or a touch preview', () => {
    // A mouse hovering: the card, as it always was.
    const mouse = build({ coarse: false })
    mouse.card.point('alpine')
    mouse.card.layout(places)
    expect(mouse.card.visible).toBe(true)
    expect(mouse.el.classList.contains('is-pinned')).toBe(false)
    expect(mouse.card.pinnedOpen).toBe(false)
    mouse.button.fire('click')
    expect(mouse.entered).toEqual([])
    expect(mouse.button.tabIndex).toBe(-1)
    // A finger down on a planet that is not the held one: the strip, and no button.
    const state = { pinned: 'alpine' as string | undefined, coarse: true }
    const finger = build(state)
    finger.card.point('desert')
    finger.card.layout(places)
    expect(finger.el.classList.contains('is-strip')).toBe(true)
    expect(finger.el.classList.contains('is-pinned')).toBe(false)
    finger.button.fire('click')
    expect(finger.entered).toEqual([])
  })

  it('lets go when the tap that held it is undone', () => {
    const state = { pinned: 'alpine' as string | undefined, coarse: true }
    const { card, el, button, entered } = build(state)
    card.point('alpine')
    card.layout(places)
    // Empty space was tapped: Galaxy unpins and points at nothing.
    state.pinned = undefined
    card.point(undefined)
    card.layout(places)
    expect(card.visible).toBe(false)
    expect(card.pinnedOpen).toBe(false)
    button.fire('click')
    expect(entered).toEqual([])
    expect(el.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('a held card and the lobby\'s own buttons', () => {
  // The lobby's button column: 148 px wide, 16 px in from the right and bottom edges.
  const dock = (host: { width: number; height: number }, height = 148) => ({ x: host.width - 16 - 148, y: host.height - 16 - height, width: 148, height })
  const box = { width: 336, height: 300 }
  const overDisc = (at: { x: number; y: number }, p: { x: number; y: number; radius: number }) => {
    const nx = Math.max(at.x, Math.min(p.x, at.x + box.width)), ny = Math.max(at.y, Math.min(p.y, at.y + box.height))
    return Math.hypot(nx - p.x, ny - p.y) < p.radius
  }

  it('stands clear of them wherever there is room, without covering its planet or leaving the view', () => {
    for (const host of [{ width: 1440, height: 900 }, { width: 1024, height: 700 }, { width: 390, height: 844 }]) {
      const avoid = dock(host)
      let clearable = 0, cleared = 0
      for (let x = 30; x < host.width; x += 41) for (let y = 30; y < host.height; y += 43) {
        const place = { x, y, radius: 26, visible: true }
        const plain = placePlanetCard(place, host, box), held = placePlanetCard(place, host, box, false, avoid)
        // Inside the view either way.
        expect(held.x).toBeGreaterThanOrEqual(Math.min(CARD_MARGIN, held.x))
        expect(held.x + box.width).toBeLessThanOrEqual(Math.max(host.width - CARD_MARGIN, held.x + box.width))
        // Where the plain spot was already clear, nothing changes for the buttons' sake.
        if (!cardCovers(plain, box, avoid)) { expect(held).toEqual(plain); continue }
        clearable++
        if (!cardCovers(held, box, avoid)) { cleared++; expect(overDisc(held, place), `${host.width}x${host.height} planet ${x},${y}`).toBe(false) }
      }
      // There is somewhere else to stand for some of the planets the buttons would have covered: most of them
      // on a desktop, fewer on a phone held upright, where the card is nearly as wide as the screen. The rest
      // are the cases the lobby is told about (the next two tests).
      expect(clearable).toBeGreaterThan(0)
      expect(cleared, `${host.width}x${host.height}`).toBeGreaterThan(0)
      if (host.width >= 1024) expect(cleared / clearable, `${host.width}x${host.height}`).toBeGreaterThan(0.5)
    }
  })

  it('knows when it cannot: a phone on its side', () => {
    const host = { width: 844, height: 390 }, avoid = dock(host)
    // The planet the owner's phone showed: left of centre, the card to its right, reaching under the buttons.
    const at = placePlanetCard({ x: 370, y: 190, radius: 22, visible: true }, host, { width: 336, height: 320 }, false, avoid)
    expect(cardCovers(at, { width: 336, height: 320 }, avoid)).toBe(true)
    // Nothing to avoid, or an empty rect: never covering.
    expect(cardCovers(at, box, undefined)).toBe(false)
    expect(cardCovers(at, box, { x: 0, y: 0, width: 0, height: 0 })).toBe(false)
  })

  it('tells the lobby to step its buttons out while it lies over them, and back when it goes', () => {
    const told: boolean[] = []
    const state = { pinned: 'alpine' as string | undefined, tight: true }
    const dom = fakeDom()
    dom.host.clientWidth = 844; dom.host.clientHeight = 390
    vi.stubGlobal('document', { createElement: dom.createElement })
    const card = new PlanetTooltip(dom.host, {
      enabled: () => true, recipeOf: id => id, descending: () => false, coarse: () => true, reducedMotion: () => true, now: () => 0,
      pinned: () => state.pinned, avoid: () => (state.tight ? dock({ width: 844, height: 390 }) : undefined), onCover: over => { told.push(over) },
    })
    const places = [{ id: 'alpine', x: 370, y: 190, radius: 22, visible: true }]
    card.point('alpine')
    card.layout(places)
    card.layout(places)
    // Told once, not every frame.
    expect(told).toEqual([true])
    // The card is put away: the buttons come back.
    state.pinned = undefined
    card.point(undefined)
    card.layout(places)
    expect(told).toEqual([true, false])
    // A mouse hovering never asks for the buttons to move, whatever the card covers.
    const hover: boolean[] = []
    const mouse = new PlanetTooltip(dom.host, {
      enabled: () => true, recipeOf: id => id, descending: () => false, coarse: () => false, reducedMotion: () => true, now: () => 0,
      avoid: () => dock({ width: 844, height: 390 }), onCover: over => { hover.push(over) },
    })
    mouse.point('alpine')
    mouse.layout(places)
    expect(hover).toEqual([])
    vi.unstubAllGlobals()
  })
})
