/**
 * A finger in the lobby (issue 444; Galaxy.ts touchTap, PlanetTooltip.ts). Bugs these catch: a
 * first tap dropping the player into a world they only meant to read about (the owner's Android
 * playtest); a second tap or the button failing to enter; a tap on another planet or on empty
 * space entering something; the button showing for a mouse, or taking a press while hidden.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { touchTap } from '../../src/ui/galaxy/Galaxy'
import { PlanetTooltip } from '../../src/ui/galaxy/PlanetTooltip'

describe('a finger\'s taps', () => {
  /** Play a run of taps as Galaxy does: what was entered, and what is held open after each. */
  const play = (taps: (string | undefined)[], opens = (id: string) => id !== 'sun') => {
    let pinned: string | undefined
    const entered: string[] = [], held: (string | undefined)[] = []
    for (const found of taps) {
      const next = touchTap(pinned, found, !!found && opens(found))
      if (next.enter && found) entered.push(found)
      pinned = next.pinned
      held.push(pinned)
    }
    return { entered, held }
  }

  it('opens the card on the first tap and does not enter', () => {
    expect(touchTap(undefined, 'alpine', true)).toEqual({ pinned: 'alpine', enter: false })
    expect(play(['alpine'])).toEqual({ entered: [], held: ['alpine'] })
  })

  it('enters on a second tap of the same planet', () => {
    expect(touchTap('alpine', 'alpine', true)).toEqual({ pinned: undefined, enter: true })
    expect(play(['alpine', 'alpine'])).toEqual({ entered: ['alpine'], held: ['alpine', undefined] })
  })

  it('switches to another planet without entering either', () => {
    expect(touchTap('alpine', 'desert', true)).toEqual({ pinned: 'desert', enter: false })
    expect(play(['alpine', 'desert', 'ice'])).toEqual({ entered: [], held: ['alpine', 'desert', 'ice'] })
    // And the new one enters on its own second tap, not the first one's.
    expect(play(['alpine', 'desert', 'desert']).entered).toEqual(['desert'])
  })

  it('puts the card away on empty space and enters nothing', () => {
    expect(touchTap('alpine', undefined, false)).toEqual({ pinned: undefined, enter: false })
    expect(play(['alpine', undefined])).toEqual({ entered: [], held: ['alpine', undefined] })
    // After that, the same planet is a first tap again.
    expect(play(['alpine', undefined, 'alpine']).entered).toEqual([])
    expect(touchTap(undefined, undefined, false)).toEqual({ pinned: undefined, enter: false })
  })

  it('enters at once what has no card to open: the Sun, a forming world, cards switched off', () => {
    expect(touchTap(undefined, 'sun', false)).toEqual({ pinned: undefined, enter: true })
    // With a card held open, the Sun still opens at once and the card goes.
    expect(play(['alpine', 'sun'])).toEqual({ entered: ['sun'], held: ['alpine', undefined] })
    // Cards off: every tap enters, as it always did.
    expect(play(['alpine', 'desert'], () => false).entered).toEqual(['alpine', 'desert'])
  })
})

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
      append: () => {}, replaceChildren: () => {}, remove: () => { el.removed = true },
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
  const build = (state: { pinned?: string; coarse: boolean }) => {
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const entered: string[] = []
    const card = new PlanetTooltip(dom.host, {
      enabled: () => true, recipeOf: id => id, descending: () => false, coarse: () => state.coarse,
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
    card.layout(places)
    button.fire('click')
    expect(entered).toEqual(['alpine', 'desert'])
  })

  it('has no button for a mouse, and none while a finger only rests on a planet', () => {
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
