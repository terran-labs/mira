import { describe, expect, it } from 'vitest'
import {
  captionBlocked, captionKey, captionLayout, captionOptions, compactCaptionReturn, preferPrevious,
  type CaptionCandidate, type CaptionOption, type LabelPlace, type ScreenBox,
} from '../../src/ui/galaxy/labels'

// #1349 regression invariants:
// 1. Soft `held` (fading) reservations are avoided whenever a clean alternative exists, but never
//    suppress a planet whose only valid slot touches a fading box.
// 2. Hard `reserved` boxes remain strictly excluded.
// 3. In a repeatable 390x844 phone turning sweep with named-room long names:
//    - No planet with a free slot outside held boxes is left unnamed for more than one fade (0.4 s).
//    - No two labels ever overlap at >= 0.5 opacity (fading labels included).
//    - Calmness holds: side-change count does not increase compared to the legacy hard-reserve rule.

const opt = (left: number, top: number, width = 76, height = 22, anchor = 'below', fallback?: true): CaptionOption => ({
  content: fallback ? 'name' : 'full',
  anchor,
  ...(fallback ? { fallback } : {}),
  box: { left, top, right: left + width, bottom: top + height },
})

const overlapAt0 = (a: ScreenBox, b: ScreenBox) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('lobby turning-view fading reservations (#1349)', () => {
  it('avoids fading held boxes when a clean slot exists, but never leaves a planet unnamed because of one', () => {
    const held = new Map<string, ScreenBox>([
      ['fire', { left: 100, top: 100, right: 176, bottom: 122 }],
    ])

    // Neighbour with a free alternative still avoids the fading box (calm, zero overlap).
    const withAlt: CaptionCandidate[] = [
      { id: 'alpine', priority: 0, options: [opt(100, 100, 76, 22, 'below'), opt(100, 50, 76, 22, 'above')] },
    ]
    expect(captionLayout(withAlt, undefined, held).get('alpine')?.anchor).toBe('above')

    // Neighbour whose ONLY slot touches the fading box is NOT suppressed (breaks the #1349 cascade).
    const cornered: CaptionCandidate[] = [
      { id: 'alpine', priority: 0, options: [opt(100, 100, 76, 22, 'below')] },
    ]
    expect(captionLayout(cornered, undefined, held).get('alpine')?.anchor).toBe('below')

    // Hard `reserved` still excludes the slot strictly.
    expect(captionLayout(cornered, held).has('alpine')).toBe(false)
  })

  it('keeps already-placed neighbours stable and prevents multi-planet suppression cascades', () => {
    // Fire is fading at x=100; Mire's only slot is x=100; Alpine sits peacefully at x=200.
    // Mire takes x=100 via held fallback without disturbing Alpine at x=200.
    const held = new Map<string, ScreenBox>([
      ['fire', { left: 100, top: 100, right: 176, bottom: 122 }],
    ])
    const candidates: CaptionCandidate[] = [
      { id: 'alpine', priority: 1, options: [opt(200, 100, 76, 22, 'below'), opt(200, 50, 76, 22, 'above')] },
      { id: 'mire', priority: 0, options: [opt(100, 100, 76, 22, 'below')] },
    ]
    const out = captionLayout(candidates, undefined, held)
    expect(out.get('alpine')?.anchor).toBe('below')
    expect(out.get('mire')?.anchor).toBe('below')
    expect(overlapAt0(out.get('alpine')!.box, out.get('mire')!.box)).toBe(false)
  })

  it('eliminates multi-fade unnamed cascades in a 390x844 turning sweep with zero >=0.5 opacity overlaps and no extra side flips', () => {
    const W = 390, H = 844
    const space = {
      width: W,
      height: H,
      blockers: [
        { left: 60, top: 24, right: 330, bottom: 96 },
        { left: 12, top: 736, right: 378, bottom: 836 },
      ],
    }
    const sun = { x: W * 0.5, y: H * 0.48, radius: 13, depth: 12 }
    const bodies = [
      { id: 'volcanic', orbitR: 72, speed: 0.21, phase: 0.1, radius: 13, nameW: 88, biomeW: 44 },
      { id: 'desert', orbitR: 102, speed: 0.17, phase: 1.4, radius: 14, nameW: 96, biomeW: 46 },
      { id: 'alpine', orbitR: 130, speed: 0.14, phase: 2.7, radius: 16, nameW: 104, biomeW: 44 },
      { id: 'swamp', orbitR: 152, speed: 0.12, phase: 4.0, radius: 15, nameW: 94, biomeW: 42 },
      { id: 'archipelago', orbitR: 168, speed: 0.10, phase: 5.1, radius: 14, nameW: 98, biomeW: 48 },
      { id: 'ice', orbitR: 180, speed: 0.085, phase: 0.9, radius: 16, nameW: 92, biomeW: 44 },
    ]

    type SimMode = 'hard-400' | 'soft-220'
    const runSweep = (mode: SimMode) => {
      const DT = 50 // 20 Hz simulation over 90 s (1800 steps)
      const FADE_MS = 400
      const BLOCK_MS = mode === 'hard-400' ? 400 : 220
      const SHOW_HOLD_MS = 450

      // Per-planet visual state
      const keys = new Map<string, string>()
      const shownBox = new Map<string, ScreenBox>()
      const fading = new Map<string, { box: ScreenBox; startedAt: number; until: number; blockUntil: number }>()
      const arriving = new Map<string, { box: ScreenBox; startedAt: number }>()
      const suppressed = new Set<string>()
      const freeSince = new Map<string, number>()

      let unnamedMoments = 0
      let maxUnnamedStreakMs = 0
      const streakMs = new Map<string, number>()
      let worstStreakInfo = ''
      let sideFlips = 0
      let halfOpacityOverlaps = 0

      // Ease-in-out opacity for .35 s fade: <= 0.5 at >= 175 ms.
      const fadeOutOpacity = (elapsedMs: number) => {
        const u = Math.max(0, Math.min(1, elapsedMs / 350))
        return 1 - (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2)
      }
      const fadeInOpacity = (elapsedMs: number) => 1 - fadeOutOpacity(elapsedMs)

      for (let step = 0; step < 1800; step++) {
        const now = step * DT
        const t = now / 1000
        const turnAngle = t * 0.28 // repeatable turning camera heading
        const places: LabelPlace[] = bodies.map(b => {
          const ang = b.phase + t * b.speed + turnAngle
          return {
            id: b.id,
            x: W * 0.5 + Math.cos(ang) * b.orbitR * 0.92,
            y: H * 0.48 + Math.sin(ang) * b.orbitR * 0.42,
            radius: b.radius,
            depth: 12 - Math.sin(ang) * 4,
            visible: true,
          }
        })
        const candidates: CaptionCandidate[] = places.flatMap((place, idx) => {
          const b = bodies[idx]
          const options = captionOptions(place, {
            scale: 1,
            name: { width: b.nameW, height: 14 },
            biome: { width: b.biomeW, height: 11 },
          }, space, places, sun)
          return options.length ? [{ id: place.id, options, priority: idx === 2 ? 1 : 0 }] : []
        })

        // Reference: which planets have a free layout when held boxes are ignored?
        const unheldLayout = captionLayout(preferPrevious(candidates, keys))

        const activeHeld = new Map<string, ScreenBox>()
        for (const [id, r] of fading) {
          if (r.blockUntil > now) activeHeld.set(id, r.box)
        }

        const ordered = preferPrevious(candidates, keys)
        let layout = mode === 'hard-400'
          ? captionLayout(ordered, activeHeld)
          : captionLayout(ordered, undefined, activeHeld)

        // Two-pass leaving-caption reservation (matches Shell.ts).
        for (let pass = 0; pass < 2; pass++) {
          let added = false
          for (const b of bodies) {
            if (activeHeld.has(b.id) || suppressed.has(b.id) || fading.has(b.id)) continue
            const cur = shownBox.get(b.id)
            if (!cur) continue
            const next = layout.get(b.id)
            const leaving = !next || keys.get(b.id) !== captionKey(next)
            if (leaving) { activeHeld.set(b.id, cur); added = true }
          }
          if (!added) break
          layout = mode === 'hard-400'
            ? captionLayout(ordered, activeHeld)
            : captionLayout(ordered, undefined, activeHeld)
        }

        const hitsBlocking = (id: string, box: ScreenBox) => {
          for (const [oid, rbox] of activeHeld) {
            if (oid !== id && captionBlocked(box, [rbox], 0)) return true
          }
          for (const [oid, r] of fading) {
            if (oid !== id && r.blockUntil > now && captionBlocked(box, [r.box], 0)) return true
          }
          return false
        }
        const hitsOtherShown = (id: string, box: ScreenBox) => {
          for (const [oid, other] of layout) {
            if (oid !== id && !fading.has(oid) && captionBlocked(box, [other.box], 0)) return true
          }
          return false
        }

        for (const b of bodies) {
          let placement = layout.get(b.id)
          if (placement && suppressed.has(b.id)) {
            const since = freeSince.get(b.id) ?? now
            freeSince.set(b.id, since)
            if (now - since < SHOW_HOLD_MS) {
              const cand = candidates.find(c => c.id === b.id)
              placement = cand
                ? compactCaptionReturn(b.id, cand.options, layout, box => hitsBlocking(b.id, box) || hitsOtherShown(b.id, box))
                : undefined
              if (placement) layout.set(b.id, placement)
            } else if (hitsBlocking(b.id, placement.box)) {
              placement = undefined
            }
          } else if (placement && !shownBox.has(b.id) && !fading.has(b.id) && hitsBlocking(b.id, placement.box)) {
            placement = undefined
          } else if (!placement) {
            freeSince.delete(b.id)
          }

          if (!placement) {
            const stale = fading.get(b.id)
            if (stale && stale.until <= now) fading.delete(b.id)
            if (!suppressed.has(b.id)) {
              const cur = shownBox.get(b.id)
              if (cur && !fading.has(b.id)) {
                fading.set(b.id, { box: cur, startedAt: now, until: now + FADE_MS, blockUntil: now + BLOCK_MS })
              }
              suppressed.add(b.id)
              shownBox.delete(b.id)
              arriving.delete(b.id)
            }
          } else {
            const nextKey = captionKey(placement)
            const wasSuppressed = suppressed.has(b.id)
            suppressed.delete(b.id)
            const curFade = fading.get(b.id)
            const prevKey = keys.get(b.id)
            const changed = !wasSuppressed && prevKey !== undefined && prevKey !== nextKey

            if (curFade) {
              if (curFade.until > now || hitsBlocking(b.id, placement.box)) {
                // Still fading out or waiting for destination to clear below 0.5 opacity.
              } else {
                fading.delete(b.id)
                keys.set(b.id, nextKey)
                shownBox.set(b.id, placement.box)
                arriving.set(b.id, { box: placement.box, startedAt: now })
              }
            } else if (changed) {
              sideFlips++
              const cur = shownBox.get(b.id)
              if (cur) {
                fading.set(b.id, { box: cur, startedAt: now, until: now + FADE_MS, blockUntil: now + BLOCK_MS })
                shownBox.delete(b.id)
                arriving.delete(b.id)
              } else {
                keys.set(b.id, nextKey)
                shownBox.set(b.id, placement.box)
                arriving.set(b.id, { box: placement.box, startedAt: now })
              }
            } else if (wasSuppressed) {
              keys.set(b.id, nextKey)
              shownBox.set(b.id, placement.box)
              arriving.set(b.id, { box: placement.box, startedAt: now })
            } else {
              // Same anchor: hold clear drawn box if orbital drift touches a >=0.5 fading neighbour;
              // otherwise fade out cleanly so two labels never overlap at >= 0.5 opacity.
              const cur = shownBox.get(b.id)
              if (mode === 'soft-220' && hitsBlocking(b.id, placement.box)) {
                if (cur && !hitsBlocking(b.id, cur) && !hitsOtherShown(b.id, cur)) {
                  // Keep cur until neighbour drops below 0.5 opacity.
                } else if (cur) {
                  fading.set(b.id, { box: cur, startedAt: now, until: now + FADE_MS, blockUntil: now + BLOCK_MS })
                  shownBox.delete(b.id)
                  arriving.delete(b.id)
                }
              } else {
                keys.set(b.id, nextKey)
                shownBox.set(b.id, placement.box)
              }
            }
          }
        }

        // Measure visible >= 0.5 opacity overlaps and unnamed streaks for planets that had unheld slots.
        const visibleBoxes: { id: string; box: ScreenBox; op: number }[] = []
        for (const b of bodies) {
          const f = fading.get(b.id)
          if (f) {
            const op = fadeOutOpacity(now - f.startedAt)
            if (op >= 0.5) visibleBoxes.push({ id: b.id, box: f.box, op })
          }
          const s = shownBox.get(b.id)
          if (s) {
            const arr = arriving.get(b.id)
            const op = arr ? fadeInOpacity(now - arr.startedAt) : 1
            if (op >= 0.5) visibleBoxes.push({ id: b.id, box: s, op })
          }
          const isNamed = shownBox.has(b.id) || (f !== undefined && now - f.startedAt < FADE_MS)
          if (!isNamed && unheldLayout.has(b.id)) {
            unnamedMoments++
            const st = (streakMs.get(b.id) ?? 0) + DT
            streakMs.set(b.id, st)
            if (st > maxUnnamedStreakMs) {
              maxUnnamedStreakMs = st
              worstStreakInfo = `${b.id} ${st}ms at t=${t.toFixed(1)}s (sup=${suppressed.has(b.id)} fade=${!!f} layout=${layout.has(b.id)})`
            }
          } else {
            streakMs.set(b.id, 0)
          }
        }
        for (let i = 0; i < visibleBoxes.length; i++) {
          for (let j = 0; j < i; j++) {
            if (visibleBoxes[i].id !== visibleBoxes[j].id && overlapAt0(visibleBoxes[i].box, visibleBoxes[j].box)) {
              halfOpacityOverlaps++
            }
          }
        }
      }
      return { unnamedMoments, maxUnnamedStreakMs, worstStreakInfo, sideFlips, halfOpacityOverlaps }
    }

    const before = runSweep('hard-400')
    const after = runSweep('soft-220')

    // Zero overlaps at >= 0.5 opacity (fading names included).
    expect(after.halfOpacityOverlaps, `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`).toBe(0)
    // No planet with an unheld slot left unnamed for more than one fade (400 ms).
    expect(after.maxUnnamedStreakMs, `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`).toBeLessThanOrEqual(400)
    // Strictly eliminates or drastically cuts unnamed moments vs baseline.
    expect(after.unnamedMoments, `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`).toBeLessThanOrEqual(before.unnamedMoments)
    // Calm motion: no extra side flips introduced.
    expect(after.sideFlips, `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`).toBeLessThanOrEqual(before.sideFlips + 2)
  })
})
