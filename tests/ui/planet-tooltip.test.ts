/**
 * The lobby's planet card (src/ui/galaxy/PlanetTooltip.ts, issue #411). Bugs these catch: the
 * card showing in production, where the setting is off; lingering over a descent; covering the
 * planet it describes or hanging off the screen; and a card for a world that has none.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lobbyPlanetCards } from '../../shared/previewParams'
import { CARD_GAP, CARD_MARGIN, FACT_ICONS, PlanetTooltip, SUN_CLEAR, placePlanetCard, planetCardShown } from '../../src/ui/galaxy/PlanetTooltip'
import { PLANETS } from '../../src/world/planets'

const place = { x: 400, y: 300, radius: 40, visible: true }

describe('when the card shows', () => {
  it('ships off in production and on in the beta, as the player\'s own setting', () => {
    expect(lobbyPlanetCards.def.default).toBe(false)
    expect(lobbyPlanetCards.def.betaDefault).toBe(true)
    expect(lobbyPlanetCards.def.scope).toBe('client')
  })

  it('needs the setting, a planet with a card in view, and no descent', () => {
    const on = { enabled: true, hasCard: true, descending: false, place }
    expect(planetCardShown(on)).toBe(true)
    for (const off of [{ enabled: false }, { hasCard: false }, { descending: true }, { place: undefined }, { place: { ...place, visible: false } }]) {
      expect(planetCardShown({ ...on, ...off }), JSON.stringify(off)).toBe(false)
    }
  })
})

describe('where the card stands', () => {
  const overlapsDisc = (at: { x: number; y: number }, box: { width: number; height: number }, p: typeof place) => {
    const nx = Math.max(at.x, Math.min(p.x, at.x + box.width)), ny = Math.max(at.y, Math.min(p.y, at.y + box.height))
    return Math.hypot(nx - p.x, ny - p.y) < p.radius
  }

  it('is beside the planet, clear of its disc and inside the view, wherever the planet is', () => {
    for (const host of [{ width: 1440, height: 900 }, { width: 1024, height: 700 }, { width: 390, height: 844 }]) for (const box of [{ width: 336, height: 300 }, { width: 336, height: 380 }]) {
      for (let x = 20; x < host.width; x += 37) for (let y = 20; y < host.height; y += 41) for (const radius of [8, 30, 70]) {
        const p = { x, y, radius, visible: true }
        const at = placePlanetCard(p, host, box)
        const label = `${host.width}x${host.height} planet ${x},${y} r${radius}`
        expect(at.x, label).toBeGreaterThanOrEqual(CARD_MARGIN)
        expect(at.x + box.width, label).toBeLessThanOrEqual(host.width - CARD_MARGIN)
        // On a view too small to hold both, staying on screen wins; otherwise the planet is never covered.
        const room = host.width >= box.width + 2 * (radius + CARD_GAP + CARD_MARGIN) || host.height >= box.height + 2 * (radius + CARD_GAP + CARD_MARGIN)
        if (room && (at.side === 'left' || at.side === 'right')) expect(overlapsDisc(at, box, p), label).toBe(false)
        expect(Number.isFinite(at.x) && Number.isFinite(at.y), label).toBe(true)
      }
    }
  })

  it('stands on the side away from the sun at the centre, and flips when that side is full', () => {
    const host = { width: 1440, height: 900 }, box = { width: 336, height: 300 }
    expect(placePlanetCard({ x: 1000, y: 450, radius: 30, visible: true }, host, box).side).toBe('right')
    expect(placePlanetCard({ x: 440, y: 450, radius: 30, visible: true }, host, box).side).toBe('left')
    // Hard against the right edge there is no room outside it.
    expect(placePlanetCard({ x: 1400, y: 450, radius: 30, visible: true }, host, box).side).toBe('left')
    expect(placePlanetCard({ x: 40, y: 450, radius: 30, visible: true }, host, box).side).toBe('right')
  })

  it('never lies over the sun at the centre of the view when anywhere else fits', () => {
    const box = { width: 336, height: 350 }
    // A window too short to hold the card over or under a planet level with the sun is the case where nowhere else fits.
    for (const host of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
      const cx = host.width / 2, cy = host.height / 2
      for (let x = 30; x < host.width; x += 23) for (let y = 30; y < host.height; y += 29) {
        // A planet is never drawn on the sun itself.
        if (Math.hypot(x - cx, y - cy) < 80) continue
        const at = placePlanetCard({ x, y, radius: 22, visible: true, caption: 100 }, host, box)
        const over = cx > at.x - SUN_CLEAR && cx < at.x + box.width + SUN_CLEAR && cy > at.y - SUN_CLEAR && cy < at.y + box.height + SUN_CLEAR
        expect(over, `${host.width}x${host.height} planet ${x},${y} card ${at.side}`).toBe(false)
      }
    }
  })

  it('starts clear of the planet\'s own name under it', () => {
    const host = { width: 1440, height: 900 }, box = { width: 336, height: 300 }
    const bare = placePlanetCard({ x: 800, y: 450, radius: 20, visible: true }, host, box)
    const named = placePlanetCard({ x: 800, y: 450, radius: 20, visible: true, caption: 90 }, host, box)
    expect(bare.x).toBe(800 + 20 + CARD_GAP)
    expect(named.x).toBe(800 + 90 + CARD_MARGIN)
  })

  it('under a finger is a strip at the far edge from the planet, never under the finger', () => {
    const host = { width: 390, height: 844 }, box = { width: 366, height: 170 }
    const top = placePlanetCard({ x: 200, y: 200, radius: 40, visible: true }, host, box, true)
    const bottom = placePlanetCard({ x: 200, y: 640, radius: 40, visible: true }, host, box, true)
    expect(top.y).toBeGreaterThan(200 + 40 + 100)
    expect(bottom.y + box.height).toBeLessThan(640 - 40 - 100)
    for (const at of [top, bottom]) { expect(at.x).toBeGreaterThanOrEqual(CARD_MARGIN); expect(at.x + box.width).toBeLessThanOrEqual(host.width - CARD_MARGIN) }
  })

  it('draws an icon for every fact, as a path and never a file', () => {
    for (const [key, path] of Object.entries(FACT_ICONS)) {
      expect(path, key).toMatch(/^M[\d\s.,a-zA-Z-]+$/)
      expect(path, key).not.toMatch(/url|http|\.png|\.svg/)
    }
  })
})

/** The least of a DOM the card touches. */
function fakeDom() {
  const make = (): any => {
    const classes = new Set<string>(), children = new Map<string, any>(), attrs = new Map<string, string>()
    const el: any = {
      className: '', dataset: {}, textContent: '', innerHTML: '', offsetWidth: 336, offsetHeight: 300, clientWidth: 1440, clientHeight: 900, removed: false,
      style: { transform: '', setProperty: (_k: string, _v: string) => {} },
      classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name) }, contains: (name: string) => classes.has(name) },
      setAttribute: (k: string, v: string) => { attrs.set(k, v) }, getAttribute: (k: string) => attrs.get(k),
      querySelector: (sel: string) => { if (!children.has(sel)) children.set(sel, make()); return children.get(sel) },
      append: () => {}, replaceChildren: () => {}, remove: () => { el.removed = true },
    }
    return el
  }
  return { host: make(), createElement: () => make() }
}

describe('the card in the lobby', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const places = PLANETS.map((p, i) => ({ id: p.id, x: 200 + i * 120, y: 400, radius: 30, visible: true }))
  const build = (state: { enabled: boolean; descending: boolean }) => {
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const card = new PlanetTooltip(dom.host, { enabled: () => state.enabled, recipeOf: id => id === 'custom' ? undefined : id, descending: () => state.descending, coarse: () => false })
    return card
  }

  it('shows for the planet pointed at and goes when the pointer leaves', () => {
    const card = build({ enabled: true, descending: false })
    card.layout(places)
    expect(card.visible).toBe(false)
    card.point('alpine'); card.layout(places)
    expect(card.visible).toBe(true)
    expect(card.element.getAttribute('aria-hidden')).toBe('false')
    card.point(undefined); card.layout(places)
    expect(card.visible).toBe(false)
    expect(card.element.getAttribute('aria-hidden')).toBe('true')
  })

  it('never shows with the setting off', () => {
    const card = build({ enabled: false, descending: false })
    for (const planet of PLANETS) { card.point(planet.id); card.layout(places); expect(card.visible, planet.id).toBe(false) }
  })

  it('is cut at once when a descent begins or a world is chosen', () => {
    const state = { enabled: true, descending: false }
    const card = build(state)
    card.point('moon'); card.layout(places)
    expect(card.visible).toBe(true)
    state.descending = true; card.layout(places)
    expect(card.visible).toBe(false)
    // No fade: the class that removes the transition is on.
    expect(card.element.classList.contains('is-cut')).toBe(true)
    state.descending = false; card.layout(places)
    expect(card.visible).toBe(true)
    card.layout(places, 'moon')
    expect(card.visible).toBe(false)
    expect(card.element.classList.contains('is-cut')).toBe(true)
  })

  it('has nothing to say about a world still forming, or one out of view', () => {
    const card = build({ enabled: true, descending: false })
    card.point('custom'); card.layout([{ id: 'custom', x: 300, y: 300, radius: 30, visible: true }])
    expect(card.visible).toBe(false)
    card.point('alpine'); card.layout(places.map(p => ({ ...p, visible: false })))
    expect(card.visible).toBe(false)
  })
})
