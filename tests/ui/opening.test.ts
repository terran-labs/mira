import { describe, expect, it } from 'vitest'
import { BANNER_FROM, CHROME_FROM, CHROME_TO, FIRST, FLIGHT, GAP, LABEL_FROM, LABEL_STAGGER, OPENING_SECONDS, openingState, POP_SECONDS, RETURN_FADE_SECONDS, RETURN_MARK_FROM, RETURN_VIEW_SECONDS, returningMark, SETTLED, SETTLED_SECONDS } from '../../src/ui/galaxy/opening'

describe('lobby opening timeline', () => {
  it('starts at a point, ends at the settled lobby, and brings the worlds in from the innermost out', () => {
    for (const mode of [1, 2] as const) {
      const first = openingState(-1, mode, 9)
      expect(first.sun).toBe(0); expect(first.front).toBe(0); expect(first.arrive.every(a => a === 0)).toBe(true); expect(first.mark).toBe(0)
      expect(first.banner).toBe(false)
      const end = openingState(OPENING_SECONDS, mode, 9)
      expect(end.done).toBe(true); expect(end.reach).toBeCloseTo(1, 6); expect(end.sun).toBeCloseTo(1, 6); expect(end.mark).toBe(1)
      expect(end.arrive.every(a => a === 1)).toBe(true); expect(end.labels.every(Boolean)).toBe(true); expect(end.chrome).toBe(1); expect(end.banner).toBe(true)
      for (let t = 0; t <= OPENING_SECONDS; t += 0.05) {
        const s = openingState(t, mode, 9)
        for (const v of [s.swell, s.sun, s.front, s.stars, s.markFront, s.mark, s.reach, ...s.orbits, ...s.arrive]) expect(Number.isFinite(v)).toBe(true)
        // Each world's orbit line is drawn ahead of it.
        for (let lane = 0; lane < 9; lane++) if (s.arrive[lane] > 0) expect(s.orbits[lane]).toBeGreaterThan(0)
        for (let lane = 1; lane < 9; lane++) expect(s.arrive[lane]).toBeLessThanOrEqual(s.arrive[lane - 1])
        // A label never shows before its world is visible, and the outermost comes last.
        for (let lane = 0; lane < 9; lane++) { if (s.labels[lane]) expect(s.arrive[lane]).toBeGreaterThanOrEqual(0.3); if (lane && s.labels[lane]) expect(s.labels[lane - 1]).toBe(true) }
      }
    }
    expect(SETTLED.done).toBe(true)
    expect(SETTLED.banner).toBe(true)
    // The bang has settled by SETTLED_SECONDS: every world exactly in its place, the stars where
    // they rest, the sun itself; only the name's fade runs on.
    const settled = openingState(SETTLED_SECONDS, 2, 9)
    expect(settled.fling.every(f => f === 1)).toBe(true); expect(settled.spread).toBe(1)
    expect(settled.sun).toBeCloseTo(1, 6); expect(settled.reach).toBeCloseTo(1, 6); expect(settled.chrome).toBe(1); expect(settled.banner).toBe(true)
    expect(settled.burst[1]).toBe(0)
  })
  // #1273 (the owner, 25 December 2026): keep planets decelerating and cooling at the same pace,
  // while bringing planetary labels in ~3 s sooner, lobby chrome 2 to 3 s sooner, and an automatic
  // biome banner immediately after the chrome.
  it('overlaps labels, lobby chrome, and banner smoothly while planets are still decelerating', () => {
    const lanes = 7
    const lastLanded = FIRST + GAP * (lanes - 1) + FLIGHT
    expect(LABEL_FROM).toBeCloseTo(4.3, 6)
    expect(CHROME_FROM).toBeCloseTo(4.8, 6)
    expect(CHROME_TO).toBeCloseTo(5.3, 6)
    expect(BANNER_FROM).toBeCloseTo(CHROME_TO, 6)
    // Before labels start: none shown, chrome held, banner held.
    const beforeLabels = openingState(LABEL_FROM - 0.05, 2, lanes)
    expect(beforeLabels.labels.every(v => !v)).toBe(true)
    expect(beforeLabels.chrome).toBe(0)
    expect(beforeLabels.banner).toBe(false)
    // Labels stagger in innermost-first while outer worlds are still gliding onto their orbits.
    const labelsStart = openingState(LABEL_FROM + 0.01, 2, lanes)
    expect(labelsStart.labels[0]).toBe(true)
    expect(labelsStart.labels[lanes - 1]).toBe(false)
    expect(labelsStart.arrive[lanes - 1]).toBeLessThan(1)
    expect(labelsStart.fling[lanes - 1]).toBeLessThan(1)
    const labelsDone = openingState(LABEL_FROM + LABEL_STAGGER, 2, lanes)
    expect(labelsDone.labels.every(Boolean)).toBe(true)
    expect(labelsDone.chrome).toBe(0)
    // Chrome fades in ~2.5 s sooner while planets are still cooling/slowing.
    const chromeMid = openingState((CHROME_FROM + CHROME_TO) / 2, 2, lanes)
    expect(chromeMid.chrome).toBeCloseTo(0.5, 6)
    expect(chromeMid.banner).toBe(false)
    expect(chromeMid.fling[lanes - 1]).toBeLessThan(1)
    // Biome banner opens immediately once chrome finishes, still overlapping the final planet settle.
    const bannerAt = openingState(BANNER_FROM, 2, lanes)
    expect(bannerAt.chrome).toBe(1)
    expect(bannerAt.banner).toBe(true)
    expect(BANNER_FROM).toBeLessThan(lastLanded)
    expect(bannerAt.fling[lanes - 1]).toBeLessThan(1)
  })
  // The score's drop is scheduled at POP_SECONDS (src/ui/TapToBegin.ts): the sun must not
  // appear before it, and must be showing just after it, or picture and sound part.
  it('pops exactly when the score drops', () => {
    expect(openingState(POP_SECONDS - 0.02, 2, 9).sun).toBe(0)
    expect(openingState(POP_SECONDS + 0.05, 2, 9).sun).toBeGreaterThan(0)
  })
  // The owner (19 November 2026): the name fades in while the worlds spin in, not after. Not
  // before the first is thrown (so not before the pop, nor before the tap that begins it), and
  // in full as the last one lands.
  it('brings the name in with the worlds', () => {
    const landed = FIRST + GAP * 8 + FLIGHT
    expect(openingState(-1, 2, 9).mark).toBe(0)
    expect(openingState(FIRST, 2, 9).mark).toBe(0)
    expect(openingState(FIRST + 0.5, 2, 9).mark).toBeGreaterThan(0)
    expect(openingState((FIRST + landed) / 2, 2, 9).mark).toBeCloseTo(0.5, 6)
    expect(openingState(landed, 2, 9).mark).toBe(1)
    expect(openingState(OPENING_SECONDS, 2, 9).mark).toBe(1)
  })
  it('brings the name back in as the lobby lands from a world, in under a second', () => {
    expect(returningMark(0).mark).toBe(0)
    expect(returningMark(RETURN_FADE_SECONDS).mark).toBe(1)
    expect(RETURN_FADE_SECONDS + (1 - RETURN_MARK_FROM) * RETURN_VIEW_SECONDS).toBeLessThan(1.2)
  })
})
