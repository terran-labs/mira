/**
 * The lobby's planet card (src/ui/galaxy/PlanetTooltip.ts, issue #411). Bugs these catch: the
 * card showing in production, where the setting is off; lingering over a descent; covering the
 * planet it describes or hanging off the screen; and a card for a world that has none.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lobbyPlanetCards } from '../../shared/previewParams'
import {
  CARD_DISSOLVE_IN_MS, CARD_DISSOLVE_OUT_MS, CARD_GAP, CARD_MARGIN, CROSSFADE_JUMP_PX, FACT_ICONS, PINNED_BODY_FADE, PINNED_MIN_HEIGHT, PlanetTooltip, SUN_CLEAR, TAIL_INSET, cardDissolve, cardScanGlow, pinnedBodyMask, placePinnedCard, placePlanetCard, planetCardShown, planetCardTail, tailBorderColor,
} from '../../src/ui/galaxy/PlanetTooltip'
import { biomeGlyph } from '../../src/ui/galaxy/biomeGlyphs'
import { planetCardById } from '../../src/world/planetFacts'
import { PLANETS } from '../../src/world/planets'

const place = { x: 400, y: 300, radius: 40, visible: true }

describe('when the card shows', () => {
  it('defaults on in production and beta, as the player\'s own setting', () => {
    expect(lobbyPlanetCards.def.default).toBe(true)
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

  it('held open on an upright phone, leaves the planet and the finger that pinned it uncovered (#747)', () => {
    // The 390 x 844 held card, 336 x 446, over Fire at 205,432: placePlanetCard lays it over the
    // planet, and a second tap where the first landed reached Enter World.
    const host = { width: 390, height: 844 }, box = { width: 336, height: 446 }
    const fire = { x: 205, y: 432, radius: 10, visible: true, caption: 30 }
    const old = placePlanetCard(fire, host, box)
    expect(old.y < fire.y && old.y + box.height > fire.y).toBe(true)
    for (const size of [host, { width: 320, height: 568 }]) for (let y = 160; y < size.height - 160; y += 13) for (const radius of [3, 10, 18]) {
      const p = { x: size.width / 2 + 17, y, radius, visible: true, caption: 30 }
      const at = placePinnedCard(p, size, box)
      const label = `${size.width}x${size.height} planet y ${y} r${radius}`
      expect(at.height, label).toBeGreaterThanOrEqual(PINNED_MIN_HEIGHT)
      expect(at.height, label).toBeLessThanOrEqual(box.height)
      expect(at.y, label).toBeGreaterThanOrEqual(CARD_MARGIN)
      expect(at.y + at.height, label).toBeLessThanOrEqual(size.height - CARD_MARGIN)
      // Clear of the disc and its gap above, and of its name below.
      if (at.side === 'above') expect(at.y + at.height, label).toBeLessThanOrEqual(y - radius - CARD_GAP)
      else expect(at.y, label).toBeGreaterThanOrEqual(y + radius + CARD_GAP + 28)
    }
  })

  it('held open where it fits whole beside the planet, stands where it always has, at full height', () => {
    const host = { width: 1280, height: 800 }, box = { width: 336, height: 446 }
    const p = { x: 676, y: 386, radius: 19, visible: true, caption: 40 }
    expect(placePinnedCard(p, host, box)).toEqual({ ...placePlanetCard(p, host, box), height: box.height })
  })

  it('held open and fitted, stops short of the lobby\'s buttons below it', () => {
    // Too tall to fit whole above or below; more room below, down to the buttons, than above.
    const host = { width: 390, height: 700 }, box = { width: 336, height: 446 }
    const dock = { x: 20, y: 600, width: 350, height: 90 }
    const at = placePinnedCard({ x: 200, y: 270, radius: 10, visible: true, caption: 30 }, host, box, dock)
    expect(at.side).toBe('below')
    expect(at.y + at.height).toBeLessThanOrEqual(dock.y - CARD_MARGIN)
  })

  it('fades a fitted card\'s body only at an edge with more to scroll beyond it', () => {
    // At rest nothing is above: no fade there. At the end the last fact is clear of any fade.
    expect(pinnedBodyMask(0, 0)).toBeUndefined()
    expect(pinnedBodyMask(0.3, 0.2)).toBeUndefined()
    const top = pinnedBodyMask(0, PINNED_BODY_FADE)!
    expect(top.startsWith('linear-gradient(to bottom, #000 0, #000 0px')).toBe(true)
    expect(top.endsWith(`calc(100% - ${PINNED_BODY_FADE}px), transparent 100%)`)).toBe(true)
    const end = pinnedBodyMask(PINNED_BODY_FADE, 0)!
    expect(end.startsWith('linear-gradient(to bottom, transparent 0')).toBe(true)
    expect(end.endsWith('calc(100% - 0px), #000 100%)')).toBe(true)
  })

  it('draws an icon for every fact, as a path and never a file', () => {
    for (const [key, path] of Object.entries(FACT_ICONS)) {
      expect(path, key).toMatch(/^M[\d\s.,a-zA-Z-]+$/)
      expect(path, key).not.toMatch(/url|http|\.png|\.svg/)
    }
  })
})

describe('the card\'s tail and its dissolve (issue 420)', () => {
  const box = { width: 336, height: 300 }, host = { width: 1440, height: 900 }
  it('leaves the edge that faces the planet, at the point nearest it, clear of the corners', () => {
    for (const planet of [{ x: 200, y: 450 }, { x: 1240, y: 450 }, { x: 720, y: 130 }, { x: 720, y: 780 }, { x: 60, y: 40 }, { x: 1400, y: 880 }, { x: 500, y: 300 }]) {
      const where = { ...planet, radius: 30, visible: true }
      const at = placePlanetCard(where, host, box)
      const tail = planetCardTail(where, at, box)
      expect(tail.edge, `${planet.x},${planet.y}`).toBe({ right: 'left', left: 'right', below: 'top', above: 'bottom' }[at.side])
      const along = tail.edge === 'left' || tail.edge === 'right', length = along ? box.height : box.width
      expect(tail.offset).toBeGreaterThanOrEqual(TAIL_INSET)
      expect(tail.offset).toBeLessThanOrEqual(length - TAIL_INSET)
      // The tip is on the card's own edge, and as near the planet's centre as the corners allow.
      const want = along ? planet.y - at.y : planet.x - at.x
      if (want >= TAIL_INSET && want <= length - TAIL_INSET) expect(tail.offset).toBeCloseTo(want, 9)
      // It points toward the planet: the planet lies on the tail's side of the card.
      if (tail.edge === 'left') expect(planet.x).toBeLessThan(at.x)
      if (tail.edge === 'right') expect(planet.x).toBeGreaterThan(at.x + box.width)
      if (tail.edge === 'top') expect(planet.y).toBeLessThan(at.y)
      if (tail.edge === 'bottom') expect(planet.y).toBeGreaterThan(at.y + box.height)
    }
    // A phone, where the card goes above or below.
    const phone = { width: 390, height: 844 }, small = { width: 366, height: 260 }
    for (const planet of [{ x: 120, y: 200 }, { x: 300, y: 640 }]) {
      const where = { ...planet, radius: 24, visible: true }
      const at = placePlanetCard(where, phone, small)
      const tail = planetCardTail(where, at, small)
      expect(['top', 'bottom']).toContain(tail.edge)
      expect(tail.offset).toBeGreaterThanOrEqual(TAIL_INSET)
      expect(tail.offset).toBeLessThanOrEqual(small.width - TAIL_INSET)
    }
    // A card too small for two insets still gets a tail on it, and nothing not finite comes out.
    expect(planetCardTail({ x: 0, y: 0 }, { x: 10, y: 10, side: 'right' }, { width: 30, height: 20 }).offset).toBe(10)
    expect(Number.isFinite(planetCardTail({ x: NaN, y: NaN }, { x: 10, y: 10, side: 'below' }, box).offset)).toBe(true)
  })

  it('sweeps at a steady rate to its end and never past it', () => {
    expect(cardDissolve(0, true, 0, false)).toBe(0)
    expect(cardDissolve(0, true, CARD_DISSOLVE_IN_MS / 2, false)).toBeCloseTo(0.5, 9)
    expect(cardDissolve(0.9, true, 1e6, false)).toBe(1)
    expect(cardDissolve(1, false, CARD_DISSOLVE_OUT_MS / 4, false)).toBeCloseTo(0.75, 9)
    expect(cardDissolve(0.1, false, 1e6, false)).toBe(0)
    // Reduced motion and a cut: at the end at once, from anywhere.
    for (const from of [0, 0.3, 1]) {
      expect(cardDissolve(from, true, 1, true)).toBe(1)
      expect(cardDissolve(from, false, 1, true)).toBe(0)
      expect(cardDissolve(from, false, 1, false, true)).toBe(0)
    }
    // Broken input never moves it out of range.
    for (const wipe of [NaN, -3, 7, Infinity]) for (const ms of [NaN, -50, Infinity]) for (const show of [true, false]) {
      const next = cardDissolve(wipe, show, ms, false)
      expect(next).toBeGreaterThanOrEqual(0)
      expect(next).toBeLessThanOrEqual(1)
    }
    // The scan edge glows only while the sweep is under way.
    expect(cardScanGlow(0)).toBe(0)
    expect(cardScanGlow(1)).toBe(0)
    expect(cardScanGlow(0.5)).toBe(1)
    expect(cardScanGlow(NaN)).toBe(0)
  })
})

/** The least of a DOM the card touches. */
function fakeDom() {
  const make = (): any => {
    const classes = new Set<string>(), children = new Map<string, any>(), attrs = new Map<string, string>()
    const el: any = {
      className: '', dataset: {}, textContent: '', innerHTML: '', offsetWidth: 336, offsetHeight: 300, clientWidth: 1440, clientHeight: 900, removed: false,
      style: { transform: '', vars: {} as Record<string, string>, setProperty(k: string, v: string) { this.vars[k] = v } },
      classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name) }, contains: (name: string) => classes.has(name) },
      setAttribute: (k: string, v: string) => { attrs.set(k, v) }, getAttribute: (k: string) => attrs.get(k),
      querySelector: (sel: string) => { if (!children.has(sel)) children.set(sel, make()); return children.get(sel) },
      append: () => {}, replaceChildren: () => {}, remove: () => { el.removed = true },
      // The card's Enter button (issue 444) listens for a click.
      addEventListener: () => {}, tabIndex: -1,
    }
    return el
  }
  return { host: make(), createElement: () => make() }
}

describe('the card in the lobby', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const places = PLANETS.map((p, i) => ({ id: p.id, x: 200 + i * 120, y: 400, radius: 30, visible: true }))
  const build = (state: { enabled: boolean; descending: boolean; reduced?: boolean; now?: number; coarse?: boolean }) => {
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const card = new PlanetTooltip(dom.host, {
      enabled: () => state.enabled, recipeOf: id => id === 'custom' ? undefined : id, descending: () => state.descending, coarse: () => !!state.coarse,
      reducedMotion: () => !!state.reduced, now: () => state.now ?? 0,
    })
    return card
  }

  // Issue 420. The owner: "Add tails to the planetary lobby details tooltips... Have them appear
  // and remove using the same holographic dissolve as you use for the lobby logo itself."
  it('sweeps in and out over frames, with nothing between under reduced motion', () => {
    const state = { enabled: true, descending: false, now: 1000 }
    const card = build(state)
    const classes = (name: string) => card.element.classList.contains(name)
    card.point('alpine'); card.layout(places)
    // Meant to show, and still wholly covered on the frame it starts: nothing pops.
    expect(card.visible).toBe(true)
    expect(card.uncovered).toBe(0)
    let last = 0, frames = 0
    while (card.uncovered < 1 && frames < 200) {
      state.now += 16; card.layout(places); frames++
      expect(card.uncovered).toBeGreaterThanOrEqual(last)
      // No frame uncovers more than a frame's share of the sweep.
      expect(card.uncovered - last).toBeLessThanOrEqual(16 / CARD_DISSOLVE_IN_MS + 1e-9)
      if (card.uncovered < 1) expect(classes('is-dissolving')).toBe(true)
      last = card.uncovered
    }
    expect(frames).toBeGreaterThan(8)
    expect(frames).toBeLessThanOrEqual(Math.ceil(CARD_DISSOLVE_IN_MS / 16) + 1)
    // At rest: drawn, with no mask left on it.
    expect(classes('is-drawn')).toBe(true)
    expect(classes('is-dissolving')).toBe(false)
    expect((card.element.style as unknown as { vars: Record<string, string> }).vars['--pc-wipe']).toBe('1.0000')
    // The pointer leaves: it is swept away over frames, where it stood, and then is not drawn.
    const stood = card.element.style.transform
    card.point(undefined)
    frames = 0
    while (card.uncovered > 0 && frames < 200) {
      state.now += 16; card.layout(places); frames++
      expect(card.uncovered).toBeLessThanOrEqual(last)
      expect(card.element.style.transform).toBe(stood)
      last = card.uncovered
    }
    expect(frames).toBeGreaterThan(6)
    expect(frames).toBeLessThanOrEqual(Math.ceil(CARD_DISSOLVE_OUT_MS / 16) + 1)
    expect(classes('is-drawn')).toBe(false)
    expect(classes('is-dissolving')).toBe(false)
    expect(card.element.dataset.dissolve).toBe('falling')

    // Reduced motion: there or not, never part way.
    const still = { enabled: true, descending: false, now: 0, reduced: true }
    const calm = build(still)
    calm.point('alpine'); calm.layout(places)
    expect(calm.uncovered).toBe(1)
    expect(calm.element.classList.contains('is-dissolving')).toBe(false)
    calm.point(undefined); calm.layout(places)
    expect(calm.uncovered).toBe(0)
    expect(calm.element.classList.contains('is-dissolving')).toBe(false)
  })

  it('is cut whole when a descent begins, part way through a sweep too', () => {
    const state = { enabled: true, descending: false, now: 0 }
    const card = build(state)
    card.point('moon'); card.layout(places)
    state.now += 100; card.layout(places)
    expect(card.uncovered).toBeGreaterThan(0)
    expect(card.uncovered).toBeLessThan(1)
    state.descending = true; state.now += 16; card.layout(places)
    expect(card.uncovered).toBe(0)
    expect(card.element.classList.contains('is-drawn')).toBe(false)
  })

  it('points its tail at the planet from the edge that faces it, matches the rim colour, and has none under a finger', () => {
    const state = { enabled: true, descending: false, now: 0, coarse: false }
    const card = build(state)
    card.point('alpine'); card.layout(places)
    const side = card.element.dataset.side as string
    expect(card.element.dataset.tail).toBe({ right: 'left', left: 'right', below: 'top', above: 'bottom' }[side])
    const vars = (card.element.style as unknown as { vars: Record<string, string> }).vars
    expect(vars['--pc-tail']).toMatch(/^\d+px$/)
    expect(vars['--pc-tail-border']).toMatch(/^rgb\(\d+ \d+ \d+ \/ [01]\.\d{3}\)$/)
    state.coarse = true; state.now += 16; card.layout(places)
    expect(card.element.dataset.tail).toBe('none')
  })

  it('samples the exact 135 deg card border gradient at the tail anchor and avoids vertical wipe masks (issue #468)', () => {
    const box = { width: 336, height: 300 }
    const volcanic = planetCardById('volcanic')!
    const desert = planetCardById('desert')!
    const alphaOf = (css: string) => Number(css.match(/\/\s*([0-9.]+)\)$/)?.[1] ?? NaN)
    const leftVolcanic = tailBorderColor('left', 150, box, volcanic.swatch[0], volcanic.accent)
    const rightVolcanic = tailBorderColor('right', 150, box, volcanic.swatch[0], volcanic.accent)
    const leftDesert = tailBorderColor('left', 150, box, desert.swatch[0], desert.accent)
    expect(alphaOf(leftVolcanic)).toBeGreaterThan(0.20)
    expect(alphaOf(leftVolcanic)).toBeLessThan(0.42)
    expect(alphaOf(rightVolcanic)).toBeGreaterThan(0.14)
    expect(alphaOf(rightVolcanic)).toBeLessThan(0.28)
    expect(leftVolcanic).not.toBe(leftDesert)
    expect(alphaOf(tailBorderColor('top', 0, box, volcanic.swatch[0], volcanic.accent))).toBeCloseTo(1, 3)
    expect(alphaOf(tailBorderColor('bottom', box.width, box, volcanic.swatch[0], volcanic.accent))).toBeCloseTo(1, 3)
    expect(tailBorderColor('left', NaN, { width: NaN, height: NaN }, volcanic.swatch[0], volcanic.accent)).toMatch(/^rgb\(\d+ \d+ \d+ \/ [01]\.\d{3}\)$/)

    // Both tooltip stylesheets use calm opacity fades with zero snow-crash noise or scan-line overlays.
    expect(CARD_DISSOLVE_IN_MS).toBeLessThanOrEqual(220)
    expect(CARD_DISSOLVE_OUT_MS).toBeLessThanOrEqual(200)
    const lobbyCss = readFileSync(new URL('../../src/ui/galaxy/planet-tooltip.css', import.meta.url), 'utf8')
    const skyCss = readFileSync(new URL('../../src/ui/sky-planet-tooltip.css', import.meta.url), 'utf8')
    for (const css of [lobbyCss, skyCss]) {
      expect(css).not.toContain('feTurbulence')
      expect(css).not.toContain('--pc-front-px')
      expect(css).not.toContain('--sky-scan-y')
      expect(css).not.toContain('pch-seam')
      expect(css).not.toContain('pch-sparks')
    }
    for (const edge of ['left', 'right', 'top', 'bottom']) {
      expect(lobbyCss).toContain(`.planet-card[data-tail='${edge}']::before`)
    }
  })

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
    // No sweep: the class that hides it at once is on.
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

  // The owner, 24 December 2026 (#1031): "It's wrong that you're showing the planet names here. You
  // should instead show the biome type with the custom icon for it."
  it('gives every biome an accent with a real hue, so no heading reads as uncoloured (#1031)', () => {
    for (const planet of PLANETS) {
      const card = planetCardById(planet.id)
      if (!card) continue
      const r = (card.accent >> 16) & 255, g = (card.accent >> 8) & 255, b = card.accent & 255
      // A grey has equal channels: Glacial's sea colour (0x6a6a6e) spread 4 and read as no colour at all.
      expect(Math.max(r, g, b) - Math.min(r, g, b), planet.id).toBeGreaterThanOrEqual(24)
    }
  })

  it('heads the card with the biome type and its icon, never a planet name, and reports the shown world (#469, #1031)', () => {
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const shownLog: (string | undefined)[] = []
    const rectLog: ({ x: number; y: number; width: number; height: number } | undefined)[] = []
    let pinnedName: string | undefined
    const state = { enabled: true, descending: false, now: 0 }
    const card = new PlanetTooltip(dom.host, {
      enabled: () => state.enabled,
      recipeOf: id => id.split('~')[0],
      pinnedNameOf: () => pinnedName,
      onShown: id => shownLog.push(id),
      onCardRect: rect => rectLog.push(rect),
      descending: () => state.descending,
      coarse: () => false,
      reducedMotion: () => true,
      now: () => state.now,
    })
    const nameEl = card.element.querySelector('.pc-name')!
    const glyphEl = card.element.querySelector('.biome-heading-glyph')!
    const typeEl = card.element.querySelector('.pc-type')!
    const dualPlaces = [
      { id: 'desert', x: 260, y: 400, radius: 30, visible: true },
      { id: 'desert~2', x: 560, y: 400, radius: 30, visible: true },
      { id: 'archipelago', x: 960, y: 400, radius: 30, visible: true },
      { id: 'moon', x: 1120, y: 400, radius: 30, visible: true },
    ]
    card.point('desert'); card.layout(dualPlaces)
    expect(nameEl.textContent).toBe('Desert')
    expect(glyphEl.innerHTML).toBe(biomeGlyph('desert'))
    expect(card.element.innerHTML).not.toContain('Planetary record')
    expect(shownLog.at(-1)).toBe('desert')

    // Another world of the same biome keeps the heading and reports the new shown world.
    card.point('desert~2'); card.layout(dualPlaces)
    expect(nameEl.textContent).toBe('Desert')
    expect(shownLog.at(-1)).toBe('desert~2')

    // Another biome changes the word and the icon together.
    card.point('archipelago'); card.layout(dualPlaces)
    expect(nameEl.textContent).toBe('Tropic')
    expect(glyphEl.innerHTML).toBe(biomeGlyph('archipelago'))
    expect(shownLog.at(-1)).toBe('archipelago')

    card.point('moon'); card.layout(dualPlaces)
    expect(nameEl.textContent).toBe('Moon')
    expect(glyphEl.innerHTML).toBe(biomeGlyph('moon'))

    // A card pinned for one named world carries that name as the small line; a hover never does.
    expect(typeEl.textContent).toBe('')
    pinnedName = 'Moririon Prime'
    card.point(undefined); card.layout(dualPlaces)
    card.point('desert'); card.layout(dualPlaces)
    expect(nameEl.textContent).toBe('Desert')
    expect(typeEl.textContent).toBe('Moririon Prime')
    pinnedName = undefined
    card.point(undefined); card.layout(dualPlaces)
    card.point('desert'); card.layout(dualPlaces)
    expect(typeEl.textContent).toBe('')

    // Leaving or disabling clears onShown cleanly so the floating lobby label returns.
    card.point(undefined); card.layout(dualPlaces)
    expect(shownLog.at(-1)).toBeUndefined()
    card.point('desert'); card.layout(dualPlaces)
    expect(shownLog.at(-1)).toBe('desert')
    state.enabled = false; card.layout(dualPlaces)
    expect(shownLog.at(-1)).toBeUndefined()
    state.enabled = true; card.layout(dualPlaces)
    expect(shownLog.at(-1)).toBe('desert')
    card.dispose()
    expect(shownLog.at(-1)).toBeUndefined()

    // Shell styles and wiring keep duplicate lobby labels and overlapping footer links stepped aside while the card is open.
    expect(rectLog.some(r => !!r && r.width === 336 && r.height === 300)).toBe(true)
    expect(rectLog.at(-1)).toBeUndefined()
    const shellCss = readFileSync(new URL('../../src/ui/shell.css', import.meta.url), 'utf8')
    const tooltipCss = readFileSync(new URL('../../src/ui/galaxy/planet-tooltip.css', import.meta.url), 'utf8')
    const shellTs = readFileSync(new URL('../../src/ui/Shell.ts', import.meta.url), 'utf8')
    expect(shellCss).toContain('.is-card-open')
    expect(tooltipCss).toContain('.mira-shell.card-over-version .lobby-version-dock { visibility: hidden; }')
    expect(shellTs).not.toContain('Planetary record')
    expect(shellTs).toContain("chip.classList.toggle('is-card-open'")
    expect(shellTs).toContain("this.element.classList.toggle('card-over-version'")
    expect(shellTs).not.toContain('captionHalf:')
  })

  it('simultaneously crossfades on planet switch, side flip, or large jump, while tracking minor motion smoothly', () => {
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const state = { now: 1000, descending: false, reduced: false }
    const card = new PlanetTooltip(dom.host, {
      enabled: () => true,
      recipeOf: id => id,
      descending: () => state.descending,
      coarse: () => false,
      reducedMotion: () => state.reduced,
      now: () => state.now,
    })
    const two = [
      { id: 'desert', x: 420, y: 420, radius: 24, visible: true },
      { id: 'archipelago', x: 1020, y: 420, radius: 24, visible: true },
    ]
    // Fade Desert fully in.
    card.point('desert'); card.layout(two)
    state.now += CARD_DISSOLVE_IN_MS; card.layout(two)
    expect(card.uncovered).toBe(1)
    expect(card.fadingOut).toBe(0)
    const desertTransform = card.element.style.transform
    expect(card.element.dataset.side).toBe('left')

    // Minor orbital tracking (<= CROSSFADE_JUMP_PX, same planet, same side) stays smooth without crossfading.
    const drifted = [
      { id: 'desert', x: 428, y: 424, radius: 24, visible: true },
      two[1],
    ]
    state.now += 16; card.layout(drifted)
    expect(card.uncovered).toBe(1)
    expect(card.fadingOut).toBe(0)
    const desertDriftedTransform = card.element.style.transform
    expect(desertDriftedTransform).not.toBe(desertTransform)

    // Switch directly to Archipelago: Desert stays anchored in retiringElement fading OUT while Tropic fades IN.
    card.point('archipelago')
    state.now += 60; card.layout(drifted)
    expect(card.uncovered).toBeGreaterThan(0)
    expect(card.uncovered).toBeLessThan(1)
    expect(card.fadingOut).toBeGreaterThan(0)
    expect(card.fadingOut).toBeLessThan(1)
    expect(card.retiringElement.style.transform).toBe(desertDriftedTransform)
    expect(card.retiringElement.dataset.planet).toBe('desert')
    expect(card.retiringElement.classList.contains('is-drawn')).toBe(true)
    expect(card.element.dataset.planet).toBe('archipelago')
    expect(card.element.style.transform).not.toBe(desertDriftedTransform)

    // Stepping forward finishes both fades cleanly.
    state.now += CARD_DISSOLVE_IN_MS; card.layout(drifted)
    expect(card.uncovered).toBe(1)
    expect(card.fadingOut).toBe(0)
    expect(card.retiringElement.classList.contains('is-drawn')).toBe(false)

    // Side flip on the same planet (right -> left) also crossfades instead of teleporting.
    const archBefore = card.element.style.transform
    expect(card.element.dataset.side).toBe('right')
    const flipped = [two[0], { id: 'archipelago', x: 1390, y: 420, radius: 24, visible: true }]
    state.now += 50; card.layout(flipped)
    expect(card.element.dataset.side).toBe('left')
    expect(card.retiringElement.style.transform).toBe(archBefore)
    expect(card.retiringElement.dataset.side).toBe('right')
    expect(card.fadingOut).toBeGreaterThan(0)
    expect(card.uncovered).toBeGreaterThan(0)
    expect(card.uncovered).toBeLessThan(1)

    // Finish fade, then test large same-side jump (> CROSSFADE_JUMP_PX).
    state.now += CARD_DISSOLVE_IN_MS; card.layout(flipped)
    expect(card.uncovered).toBe(1)
    const beforeJump = card.element.style.transform
    const jumped = [two[0], { id: 'archipelago', x: 1390, y: 420 + CROSSFADE_JUMP_PX + 24, radius: 24, visible: true }]
    state.now += 50; card.layout(jumped)
    expect(card.retiringElement.style.transform).toBe(beforeJump)
    expect(card.fadingOut).toBeGreaterThan(0)
    expect(card.uncovered).toBeGreaterThan(0)
    expect(card.uncovered).toBeLessThan(1)

    // Descent immediately cuts both active and retiring slots.
    state.descending = true
    state.now += 16; card.layout(jumped)
    expect(card.uncovered).toBe(0)
    expect(card.fadingOut).toBe(0)
    expect(card.retiringElement.classList.contains('is-drawn')).toBe(false)
  })
})
