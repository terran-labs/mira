import { describe, expect, it } from 'vitest'
import { captionLayout, type CaptionCandidate, type CaptionOption } from '../../src/ui/galaxy/labels'

// #1166, the rule: when the places the lobby offers its planets' names allow a layout that names
// every planet, the layout names every planet. It never says where a name goes.
// Bug it catches: on a 390 x 844 phone a named room's long names (Corecyne Deep, Moririon Prime)
// left Mire or Alpine unnamed at 18 of 360 headings, for up to 7 s of a turning view, because the
// search for room stopped after moving three other names or 96 tries.

const SEPARATION = 2
const apart = (a: CaptionOption, b: CaptionOption) => a.box.left - b.box.right >= SEPARATION || b.box.left - a.box.right >= SEPARATION ||
  a.box.top - b.box.bottom >= SEPARATION || b.box.top - a.box.bottom >= SEPARATION
const box = (left: number, top: number, width: number, height = 12): CaptionOption =>
  ({ box: { left, top, right: left + width, bottom: top + height }, content: 'name', anchor: 'below' })

/** Whether some choice of one offered place each names every caption, by trying them all. */
function allFit(captions: readonly CaptionCandidate[], compact = false): boolean {
  const chosen: CaptionOption[] = []
  const at = (i: number): boolean => i === captions.length ||
    captions[i].options.some(option => {
      if ((option.fallback && !compact) || !chosen.every(other => apart(option, other))) return false
      chosen.push(option)
      if (at(i + 1)) return true
      chosen.pop()
      return false
    })
  return at(0)
}

function expectSound(layout: Map<string, CaptionOption>, captions: readonly CaptionCandidate[]) {
  const placed = [...layout]
  for (const [id, option] of placed) expect(captions.find(c => c.id === id)?.options, id).toContain(option)
  for (let i = 0; i < placed.length; i++) for (let j = 0; j < i; j++) {
    expect(apart(placed[i][1], placed[j][1]), `${placed[i][0]} and ${placed[j][0]} overlap`).toBe(true)
  }
}

describe('every planet keeps its name when the offered places allow it (#1166)', () => {
  it('names a planet whose only place needs five other names to move along', () => {
    // A row of names, each able to take its own slot or the next. The last planet's one place is
    // the first slot, so the whole row must shift by one: more moves than the bounded search makes.
    const slot = (i: number) => box(i * 60, 100, 56)
    const row: CaptionCandidate[] = [0, 1, 2, 3, 4].map(i => ({ id: `p${i}`, priority: 1, options: [slot(i), slot(i + 1)] }))
    const last: CaptionCandidate = { id: 'last', priority: 0, options: [slot(0)] }
    const captions = [...row, last]
    expect(allFit(captions)).toBe(true)
    const layout = captionLayout(captions)
    expectSound(layout, captions)
    expect([...layout.keys()].sort()).toEqual(['last', 'p0', 'p1', 'p2', 'p3', 'p4'])
  })

  it('still suppresses the lower priority name when no layout can hold both', () => {
    const shared = box(0, 0, 80)
    const layout = captionLayout([{ id: 'low', priority: 0, options: [shared] }, { id: 'high', priority: 1, options: [shared] }])
    expect([...layout.keys()]).toEqual(['high'])
  })

  it('holds the rule over many crowded scenes, and never overlaps two names', () => {
    // Seeded, so a failure names its scene. Names of phone size crowd a phone-sized patch of sky.
    let seed = 1166
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
    let solvable = 0
    for (let scene = 0; scene < 400; scene++) {
      const count = 5 + Math.floor(random() * 4)
      const captions: CaptionCandidate[] = []
      for (let c = 0; c < count; c++) {
        const x = random() * 100, y = random() * 60, width = 50 + random() * 60
        const options: CaptionOption[] = []
        const places = 2 + Math.floor(random() * 5)
        for (let k = 0; k < places; k++) options.push(box(x + (random() - 0.5) * 90, y + (random() - 0.5) * 50, width))
        captions.push({ id: `c${c}`, priority: Math.floor(random() * 2), options })
      }
      const layout = captionLayout(captions)
      expectSound(layout, captions)
      if (!allFit(captions)) continue
      solvable++
      expect([...layout.keys()].sort(), `scene ${scene}`).toEqual(captions.map(c => c.id).sort())
    }
    // Enough of the scenes have a full layout for the rule to be exercised.
    expect(solvable).toBeGreaterThan(100)
  })

  it('names a planet whose only place is a compact one, by moving the names in its way', () => {
    // Recorded on the phone: where no ordinary place was left for Mire, a compact name beside its
    // globe was, once the row of names beside it moved along. The gap filler moves one name at most.
    const slot = (i: number) => box(i * 60, 100, 56)
    const row: CaptionCandidate[] = [0, 1, 2, 3].map(i => ({ id: `p${i}`, priority: 1, options: [slot(i), slot(i + 1)] }))
    const mire: CaptionCandidate = { id: 'mire', priority: 0, options: [{ ...slot(0), fallback: true }] }
    const captions = [...row, mire]
    expect(allFit(captions)).toBe(false)
    expect(allFit(captions, true)).toBe(true)
    const layout = captionLayout(captions)
    expectSound(layout, captions)
    expect(layout.size).toBe(captions.length)
  })

  it('holds the rule over many crowded scenes, compact places included', () => {
    let seed = 747
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
    let solvable = 0
    for (let scene = 0; scene < 400; scene++) {
      const count = 5 + Math.floor(random() * 4)
      const captions: CaptionCandidate[] = []
      for (let c = 0; c < count; c++) {
        const x = random() * 100, y = random() * 60, width = 50 + random() * 60
        const options: CaptionOption[] = []
        const places = 2 + Math.floor(random() * 5)
        for (let k = 0; k < places; k++) {
          const option = box(x + (random() - 0.5) * 90, y + (random() - 0.5) * 50, width * (k ? 1 : 0.6))
          // The lobby offers compact places after the ordinary ones.
          options.push(k === places - 1 ? { ...option, fallback: true } : option)
        }
        captions.push({ id: `c${c}`, priority: Math.floor(random() * 2), options })
      }
      const layout = captionLayout(captions)
      expectSound(layout, captions)
      if (!allFit(captions, true)) continue
      solvable++
      expect([...layout.keys()].sort(), `scene ${scene}`).toEqual(captions.map(c => c.id).sort())
    }
    expect(solvable).toBeGreaterThan(100)
  })

  it('keeps every earlier name when it makes room for a later one', () => {
    // The highest priority name has a free first choice; room for the rest is found among the others.
    const slot = (i: number) => box(i * 60, 100, 56)
    const captions: CaptionCandidate[] = [
      { id: 'chosen', priority: 4, options: [box(0, 0, 56)] },
      ...[0, 1, 2, 3, 4].map(i => ({ id: `p${i}`, priority: 1, options: [slot(i), slot(i + 1)] })),
      { id: 'last', priority: 0, options: [slot(0)] },
    ]
    const layout = captionLayout(captions)
    expect(layout.get('chosen')).toBe(captions[0].options[0])
    expect(layout.size).toBe(captions.length)
  })
})
