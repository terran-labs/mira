/**
 * The lobby holds still to be read, and its holograms dissolve in place (issue 446). Bugs these
 * catch: a planet and its card drifting away while the player reads them; the worlds jumping to
 * a new place when they start again; the room's day stopping with the orbits; the wordmark's
 * dissolve playing going down but not coming back up; and a card's scan that jumps, never rests
 * or still runs under reduced motion.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MARK_WIPE_EASE, MOTION_EASE_GO, MOTION_EASE_STOP, MOTION_SNAP, chaseWipe, motionGoal, stepMotionScale } from '../../src/ui/galaxy/Galaxy'
import { CARD_DISSOLVE_IN_MS, CARD_DISSOLVE_OUT_MS, PlanetTooltip, cardDissolve, cardScan } from '../../src/ui/galaxy/PlanetTooltip'

const WILD = [NaN, Infinity, -Infinity, 1e9, -1e9]

describe('reading a planet holds the system still', () => {
  it('rests while a planet is hovered or its card is held, and at no other time', () => {
    expect(motionGoal(undefined, undefined, false, -1)).toBe(1)
    expect(motionGoal('alpine', undefined, false, -1)).toBe(0)
    expect(motionGoal(undefined, 'alpine', false, -1)).toBe(0)
    expect(motionGoal('alpine', 'alpine', false, -1)).toBe(0)
    // The Sun is not a planet to read: the system keeps turning under a pointer on it.
    expect(motionGoal('sun', undefined, false, -1)).toBe(1)
    // A drag is the player moving the view, and a chosen world is a flight: neither is held.
    expect(motionGoal('alpine', undefined, true, -1)).toBe(1)
    expect(motionGoal(undefined, 'alpine', true, -1)).toBe(1)
    expect(motionGoal('alpine', 'alpine', false, 2)).toBe(1)
  })

  it('rests for as long as a biome card is open, so the layout centred above the card holds still (#1030)', () => {
    // Whatever the pointer is over, and through a drag of the view: nothing restarts the orbits under the card.
    expect(motionGoal(undefined, undefined, false, -1, true)).toBe(0)
    expect(motionGoal('alpine', undefined, false, -1, true)).toBe(0)
    expect(motionGoal('sun', undefined, false, -1, true)).toBe(0)
    expect(motionGoal(undefined, undefined, true, -1, true)).toBe(0)
    // A world chosen from the card is a flight, and the system runs again.
    expect(motionGoal(undefined, undefined, false, 2, true)).toBe(1)
  })

  it('glides gracefully to a stop and back up over 0.5 s at any frame rate, with zero jerk at either end', () => {
    expect(MOTION_EASE_STOP).toBeCloseTo(0.5, 6)
    expect(MOTION_EASE_GO).toBeCloseTo(0.5, 6)
    for (const fps of [30, 60, 120]) {
      const dt = 1 / fps
      let scale = 1, t = 0, last = 1
      for (; scale !== 0 && t < 2; t += dt) { scale = stepMotionScale(scale, 0, dt); expect(scale).toBeLessThanOrEqual(last); expect(scale).toBeGreaterThanOrEqual(0); last = scale }
      expect(scale).toBe(0)
      expect(t).toBeGreaterThanOrEqual(0.45)
      expect(t).toBeLessThanOrEqual(0.56)
      // Gentle start: first frame decelerates softly (no abrupt brake slam).
      expect(stepMotionScale(1, 0, dt)).toBeGreaterThan(0.95)
      let back = 0; t = 0; last = 0
      for (; back !== 1 && t < 2; t += dt) { back = stepMotionScale(back, 1, dt); expect(back).toBeGreaterThanOrEqual(last); expect(back).toBeLessThanOrEqual(1); last = back }
      expect(back).toBe(1)
      expect(t).toBeGreaterThanOrEqual(0.45)
      expect(t).toBeLessThanOrEqual(0.56)
      expect(stepMotionScale(0, 1, dt)).toBeLessThan(0.05)
    }
    // Smoothstep symmetry: halfway through 0.5 s (0.25 s) speed is 0.5, and reversing mid-glide is continuous.
    expect(stepMotionScale(1, 0, 0.25)).toBeCloseTo(0.5, 6)
    expect(stepMotionScale(0, 1, 0.25)).toBeCloseTo(0.5, 6)
    const mid = stepMotionScale(1, 0, 0.2)
    expect(stepMotionScale(mid, 1, 0.2)).toBeCloseTo(1, 6)
    // The same place after the same time whatever the frame rate.
    const run = (dt: number) => { let s = 1; for (let t = 0; t < 0.2 - 1e-9; t += dt) s = stepMotionScale(s, 0, dt); return s }
    expect(run(1 / 120)).toBeCloseTo(run(1 / 30), 6)
    expect(MOTION_SNAP).toBeLessThan(0.01)
    for (const v of WILD) for (const out of [stepMotionScale(v, 0, 0.016), stepMotionScale(0.5, 0, v), stepMotionScale(0.5, 1, v)]) { expect(Number.isFinite(out)).toBe(true); expect(out).toBeGreaterThanOrEqual(0); expect(out).toBeLessThanOrEqual(1) }
  })

  it('carries the worlds on from where they stood: no jump when they start again, and the day never stops', () => {
    // As Galaxy's frame does: the day runs on, the orbit clock runs at the eased share of it.
    const dt = 1 / 60
    // (A day clock near 1.7 billion seconds keeps about a quarter of a microsecond: the sums below allow for it.)
    const fine = 1e-6
    let day = 1_700_000_000, orbit = day, scale = 1
    const frame = (goal: 0 | 1) => { day += dt; scale = stepMotionScale(scale, goal, dt); const before = orbit; orbit += dt * scale; return orbit - before }
    for (let i = 0; i < 60; i++) expect(Math.abs(frame(1) - dt)).toBeLessThan(fine)
    // A planet is hovered for three seconds.
    let biggest = 0
    for (let i = 0; i < 180; i++) biggest = Math.max(biggest, frame(0))
    // It slowed from the day's pace and stopped; it never went faster or backward.
    expect(biggest).toBeLessThanOrEqual(dt + fine)
    expect(scale).toBe(0)
    const stood = orbit
    for (let i = 0; i < 120; i++) expect(frame(0)).toBe(0)
    expect(orbit).toBe(stood)
    // The pointer leaves: the first frame moves the worlds a hair, not the three seconds they missed.
    const first = frame(1)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(dt * 0.5)
    for (let i = 0; i < 180; i++) { const step = frame(1); expect(step).toBeGreaterThan(0); expect(step).toBeLessThanOrEqual(dt + fine) }
    // Back at the day's own pace, behind it by about the time spent reading, and the day itself ran the whole time.
    expect(Math.abs(frame(1) - dt)).toBeLessThan(fine)
    expect(day - orbit).toBeGreaterThan(4.5)
    expect(day - orbit).toBeLessThan(5.6)
    expect(day).toBeCloseTo(1_700_000_000 + (60 + 180 + 120 + 1 + 180 + 1) * dt, 3)
  })
})

describe('the wordmark dissolves in place both ways', () => {
  it('plays the same dissolve going down as coming back up, however fast the camera crosses', () => {
    const dt = 1 / 60
    // The camera drops through the plane in one frame: the goal steps from solid to gone.
    const down: number[] = []; let shown = 1
    for (let t = 0; t < MARK_WIPE_EASE * 8; t += dt) { shown = chaseWipe(shown, 0, dt); down.push(shown) }
    // And comes back up through it in one frame.
    const up: number[] = []; shown = 0
    for (let t = 0; t < MARK_WIPE_EASE * 8; t += dt) { shown = chaseWipe(shown, 1, dt); up.push(shown) }
    // Each passes through every stage of the dissolve, never stepping past it.
    for (const run of [down, up]) {
      const mid = run.filter(v => v > 0.05 && v < 0.95).length
      expect(mid).toBeGreaterThan(12)
      for (let i = 1; i < run.length; i++) expect(Math.abs(run[i] - run[i - 1])).toBeLessThan(0.14)
    }
    // Mirror images: the way up is the way down, reversed in value.
    for (let i = 0; i < down.length; i++) expect(up[i]).toBeCloseTo(1 - down[i], 9)
    // Both land exactly and stay.
    expect(down[down.length - 1]).toBe(0)
    expect(up[up.length - 1]).toBe(1)
  })

  it('is there at once under reduced motion, and holds nothing non-finite', () => {
    expect(chaseWipe(1, 0, 1 / 60, true)).toBe(0)
    expect(chaseWipe(0, 1, 1 / 60, true)).toBe(1)
    // The first frame, with nothing shown yet, starts at the goal: no dissolve on arrival in the lobby.
    expect(chaseWipe(NaN, 1, 1 / 60)).toBe(1)
    for (const v of WILD) for (const out of [chaseWipe(v, 0.5, 0.016), chaseWipe(0.5, v, 0.016), chaseWipe(0.5, 0.2, v)]) { expect(Number.isFinite(out)).toBe(true); expect(out).toBeGreaterThanOrEqual(0); expect(out).toBeLessThanOrEqual(1) }
  })
})

/** Enough of a document for the card and its scan overlay. */
function fakeDom() {
  const made: any[] = []
  const make = (): any => {
    const classes = new Set<string>(), children = new Map<string, any>(), attrs = new Map<string, string>()
    const el: any = {
      className: '', dataset: {}, textContent: '', innerHTML: '', offsetWidth: 336, offsetHeight: 300, clientWidth: 1440, clientHeight: 900, removed: false, tabIndex: -1,
      style: { transform: '', width: '', height: '', vars: {} as Record<string, string>, setProperty(k: string, v: string) { this.vars[k] = v } },
      classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name) }, contains: (name: string) => classes.has(name) },
      setAttribute: (k: string, v: string) => { attrs.set(k, v) }, getAttribute: (k: string) => attrs.get(k),
      querySelector: (sel: string) => { if (!children.has(sel)) children.set(sel, make()); return children.get(sel) },
      append: () => {}, replaceChildren: () => {}, remove: () => { el.removed = true }, addEventListener: () => {},
    }
    made.push(el)
    return el
  }
  return { host: make(), createElement: () => make(), made }
}

describe('the card\'s holographic scan', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('runs a front down the card, eased at both ends, with its light only mid-scan', () => {
    // Closed, settled: no light and no lines.
    expect(cardScan(0)).toEqual({ front: 0, glow: 0, lines: 0 })
    expect(cardScan(1)).toEqual({ front: 1, glow: 0, lines: 0 })
    // Mid-scan: a front part way down, the seam at its brightest, lines over what is forming.
    const mid = cardScan(0.5)
    expect(mid.front).toBeCloseTo(0.5, 12)
    expect(mid.glow).toBeCloseTo(1, 12)
    expect(mid.lines).toBeGreaterThan(0.5)
    let last = 0
    for (let w = 0; w <= 1.0001; w += 0.02) {
      const s = cardScan(w)
      expect(s.front).toBeGreaterThanOrEqual(last - 1e-12); last = s.front
      for (const v of [s.front, s.glow, s.lines]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1) }
    }
    // Eased: it starts and lands slower than it runs in the middle.
    expect(cardScan(0.1).front).toBeLessThan(0.1)
    expect(cardScan(0.9).front).toBeGreaterThan(0.9)
    for (const v of WILD) for (const c of Object.values(cardScan(v))) expect(Number.isFinite(c)).toBe(true)
  })

  it('fades in and out gently where it stands without any snow-crash overlay', () => {
    const state = { now: 1000, reduced: false }
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const card = new PlanetTooltip(dom.host, { enabled: () => true, recipeOf: id => id, descending: () => false, coarse: () => false, reducedMotion: () => state.reduced, now: () => state.now })
    const el = card.element as any
    expect(dom.made.find(e => e.className === 'planet-card-holo')).toBeUndefined()
    const places = [{ id: 'alpine', x: 400, y: 300, radius: 30, visible: true }]
    card.point('alpine')
    card.layout(places)
    const at = el.style.transform
    const fronts: number[] = [], transforms = new Set<string>([at])
    // Opening: frames across the fade.
    for (let t = 0; t <= CARD_DISSOLVE_IN_MS + 40; t += 20) {
      state.now = 1000 + t
      card.layout(places)
      fronts.push(Number(el.style.vars['--pc-front'] ?? 0))
      transforms.add(el.style.transform)
      if (card.uncovered > 0 && card.uncovered < 1) expect(el.classList.contains('is-dissolving')).toBe(true)
    }
    for (let i = 1; i < fronts.length; i++) expect(fronts[i]).toBeGreaterThanOrEqual(fronts[i - 1])
    expect(fronts[fronts.length - 1]).toBe(1)
    expect(transforms.size).toBe(1)
    // Settled: full opacity, no dissolving class or legacy scan vars.
    expect(el.classList.contains('is-dissolving')).toBe(false)
    expect(el.style.vars['--pc-front']).toBe('1.0000')
    expect(el.style.vars['--pc-glow']).toBeUndefined()
    expect(el.style.vars['--pc-front-px']).toBeUndefined()
    // Closing: fades out in place, and the card still does not move.
    card.point(undefined)
    const back: number[] = []
    for (let t = 20; t <= CARD_DISSOLVE_OUT_MS + 40; t += 20) {
      state.now += 20
      card.layout(places)
      back.push(Number(el.style.vars['--pc-front'] ?? 0))
      expect(el.style.transform).toBe(at)
    }
    for (let i = 1; i < back.length; i++) expect(back[i]).toBeLessThanOrEqual(back[i - 1])
    expect(back[back.length - 1]).toBe(0)
    expect(back.some(v => v > 0.1 && v < 0.9)).toBe(true)
    expect(el.style.vars['--pc-front']).toBe('0.0000')
    expect(el.classList.contains('is-dissolving')).toBe(false)
  })

  it('has no fade under reduced motion: there or not', () => {
    expect(cardDissolve(0, true, 16, true)).toBe(1)
    const dom = fakeDom()
    vi.stubGlobal('document', { createElement: dom.createElement })
    const card = new PlanetTooltip(dom.host, { enabled: () => true, recipeOf: id => id, descending: () => false, coarse: () => false, reducedMotion: () => true, now: () => 0 })
    const places = [{ id: 'alpine', x: 400, y: 300, radius: 30, visible: true }]
    card.point('alpine')
    card.layout(places)
    expect(card.uncovered).toBe(1)
    expect(card.fadingOut).toBe(0)
    expect(card.element.classList.contains('is-dissolving')).toBe(false)
    card.point(undefined)
    card.layout(places)
    expect(card.uncovered).toBe(0)
    expect(card.fadingOut).toBe(0)
    expect(card.element.classList.contains('is-dissolving')).toBe(false)
  })
})
