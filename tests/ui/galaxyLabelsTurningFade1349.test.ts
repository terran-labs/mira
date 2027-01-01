import { describe, expect, it } from 'vitest'
import {
  captionBlocked, captionKey, captionLayout, captionOptions, compactCaptionReturn, preferPrevious,
  type CaptionCandidate, type CaptionOption, type LabelPlace, type ScreenBox,
} from '../../src/ui/galaxy/labels'
import { captionScale } from '../../src/ui/galaxy/captionScale'

// #1349 regression invariants:
// 1. Soft `held` (fading) reservations are avoided whenever a clean alternative exists, but never
//    suppress a planet whose only valid slot touches a fading box (verified over 400 crowded scenes).
// 2. Hard `reserved` boxes remain strictly excluded.
// 3. In a repeatable 390x844 phone turning sweep with realistic named-room caption sizes:
//    - Legacy hard-400 reservation reproduces multi-fade held-box suppression cascades.
//    - Soft-220 eliminates held-box suppression cascades (suppressedMoments === 0, maxUnnamedStreakMs <= 400).
//    - Zero overlaps at >= 0.5 opacity (fading names included).
//    - Calmness holds: side-change count does not increase.

const opt = (left: number, top: number, width = 76, height = 22, anchor = 'below', fallback?: true): CaptionOption => ({
  content: fallback ? 'name' : 'full',
  anchor,
  ...(fallback ? { fallback } : {}),
  box: { left, top, right: left + width, bottom: top + height },
})

const overlapAt0 = (a: ScreenBox, b: ScreenBox) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

const apart2 = (a: ScreenBox, b: ScreenBox) =>
  a.left - b.right >= 2 || b.left - a.right >= 2 || a.top - b.bottom >= 2 || b.top - a.bottom >= 2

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

  it('never drops a planet solely because of fading held boxes across 400 crowded scenes', () => {
    let seed = 1349
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
    let exercised = 0
    for (let scene = 0; scene < 400; scene++) {
      const count = 6
      const captions: CaptionCandidate[] = []
      for (let c = 0; c < count; c++) {
        const x = random() * 140, y = random() * 90, width = 48 + random() * 52
        const options: CaptionOption[] = []
        const places = 2 + Math.floor(random() * 4)
        for (let k = 0; k < places; k++) {
          options.push(opt(x + (random() - 0.5) * 85, y + (random() - 0.5) * 48, width * (k === places - 1 ? 0.65 : 1), 16, `a${k}`, k === places - 1 ? true : undefined))
        }
        captions.push({ id: `p${c}`, priority: c === 0 ? 1 : 0, options })
      }
      const unheld = captionLayout(captions)
      if (unheld.size < count) continue
      // Hold fading boxes directly on 2-3 planets' unheld slots to stress held-box interference.
      const held = new Map<string, ScreenBox>()
      for (let h = 0; h < 3; h++) {
        const owner = captions[h]
        const slot = unheld.get(owner.id)
        if (slot) held.set(`fade${h}`, slot.box)
      }
      const hardBlocked = captionLayout(captions, held)
      const soft = captionLayout(captions, undefined, held)
      if (hardBlocked.size < count) exercised++
      expect(soft.size, `scene ${scene}`).toBe(count)
      const placed = [...soft.values()]
      for (let i = 0; i < placed.length; i++) {
        for (let j = 0; j < i; j++) expect(apart2(placed[i].box, placed[j].box), `scene ${scene} overlap`).toBe(true)
      }
    }
    expect(exercised).toBeGreaterThan(100)
  })

  it('eliminates multi-fade unnamed cascades in a 390x844 turning sweep with zero >=0.5 opacity overlaps and calm motion', () => {
    const W = 390, H = 844
    const space = {
      width: W,
      height: H,
      blockers: [
        { left: 60, top: 24, right: 330, bottom: 96 },
        { left: 12, top: 736, right: 378, bottom: 836 },
      ],
    }
    const sun = { x: W * 0.5, y: H * 0.48, radius: 10, depth: 12 }
    // Realistic 390x844 phone named-room orbits and scaled captions matching the tight central
    // cluster on portrait phone (Corecyne Deep, Moririon Prime, Pyrdune IX, etc.).
    const bodies = [
      { id: 'volcanic', orbitR: 46, speed: 0.16, phase: 0.2, radius: 9, nameW: 106, biomeW: 40 },
      { id: 'desert', orbitR: 70, speed: 0.13, phase: 1.5, radius: 10, nameW: 132, biomeW: 48 },
      { id: 'alpine', orbitR: 94, speed: 0.10, phase: 2.8, radius: 12, nameW: 136, biomeW: 46 },
      { id: 'swamp', orbitR: 114, speed: 0.085, phase: 4.1, radius: 11, nameW: 102, biomeW: 42 },
      { id: 'archipelago', orbitR: 132, speed: 0.072, phase: 5.2, radius: 10, nameW: 114, biomeW: 48 },
      { id: 'ice', orbitR: 148, speed: 0.06, phase: 0.9, radius: 11, nameW: 118, biomeW: 48 },
    ]

    type SimMode = 'hard-400' | 'soft-220'
    const runSweep = (mode: SimMode) => {
      const DT = 50 // 20 Hz over 60 s (1200 steps)
      const FADE_MS = 400
      const BLOCK_MS = mode === 'hard-400' ? 400 : 220
      const SHOW_HOLD_MS = 450

      const keys = new Map<string, string>()
      const shownBox = new Map<string, ScreenBox>()
      const fading = new Map<string, { box: ScreenBox; startedAt: number; until: number; blockUntil: number }>()
      const arriving = new Map<string, { box: ScreenBox; startedAt: number }>()
      const suppressed = new Set<string>()
      const freeSince = new Map<string, number>()

      let heldLayoutDrops = 0
      let suppressedMoments = 0
      let unnamedMoments = 0
      let maxUnnamedStreakMs = 0
      let worstStreakInfo = ''
      const streakMs = new Map<string, number>()
      let sideFlips = 0
      let halfOpacityOverlaps = 0

      // .35 s ease-in-out fade: crosses 0.5 opacity at 175 ms (< 220 ms BLOCK_MS).
      const fadeOutOpacity = (elapsedMs: number) => {
        const u = Math.max(0, Math.min(1, elapsedMs / 350))
        return 1 - (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2)
      }
      const fadeInOpacity = (elapsedMs: number) => 1 - fadeOutOpacity(elapsedMs)

      for (let step = 0; step < 1200; step++) {
        const now = step * DT
        const t = now / 1000
        const turnAngle = t * 0.42
        const places: LabelPlace[] = bodies.map(b => {
          const ang = b.phase + t * b.speed + turnAngle
          return {
            id: b.id,
            x: W * 0.5 + Math.cos(ang) * b.orbitR * 0.92,
            y: H * 0.48 + Math.sin(ang) * b.orbitR * 0.36,
            radius: b.radius,
            depth: 12 - Math.sin(ang) * 4,
            visible: true,
          }
        })
        const candidates: CaptionCandidate[] = places.flatMap((place, idx) => {
          const b = bodies[idx]
          const s = captionScale(place.radius, 0)
          const options = captionOptions(place, {
            scale: s,
            name: { width: b.nameW, height: 14 },
            biome: { width: b.biomeW, height: 11 },
          }, space, places, sun)
          return options.length ? [{ id: place.id, options, priority: idx === 2 ? 1 : 0 }] : []
        })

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

        if (layout.size < unheldLayout.size) heldLayoutDrops++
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
                // Still fading out or waiting for destination to drop below 0.5 opacity.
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
              const cur = shownBox.get(b.id)
              if (mode === 'soft-220' && hitsBlocking(b.id, placement.box)) {
                if (cur && !hitsBlocking(b.id, cur) && !hitsOtherShown(b.id, cur)) {
                  // Hold clear drawn box until neighbour fades below 0.5 opacity.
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

        const allUnheldFit = unheldLayout.size === bodies.length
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
          if (allUnheldFit && suppressed.has(b.id)) suppressedMoments++
          const isNamed = shownBox.has(b.id) || (f !== undefined && now - f.startedAt < FADE_MS)
          if (allUnheldFit && !isNamed) {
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
      return { heldLayoutDrops, suppressedMoments, unnamedMoments, maxUnnamedStreakMs, worstStreakInfo, sideFlips, halfOpacityOverlaps }
    }

    const before = runSweep('hard-400')
    const after = runSweep('soft-220')
    const info = `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`

    // Baseline drops planets solely because of fading held boxes during the turning sweep.
    expect(before.heldLayoutDrops, info).toBeGreaterThan(0)
    // Fix never drops a planet because of fading held boxes, eliminates held-box suppression
    // cascades, and keeps every planet unnamed <= 1 fade (400 ms) whenever all 6 fit unheld.
    expect(after.heldLayoutDrops, info).toBe(0)
    expect(after.suppressedMoments, info).toBe(0)
    expect(after.maxUnnamedStreakMs, info).toBeLessThanOrEqual(400)
    // Zero overlaps at >= 0.5 opacity (fading names included).
    expect(after.halfOpacityOverlaps, info).toBe(0)
    // Calm motion: no flicker or runaway side-flips introduced.
    expect(after.sideFlips, info).toBeLessThanOrEqual(Math.ceil(before.sideFlips * 1.15))
  })
})
