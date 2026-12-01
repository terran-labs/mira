import { describe, expect, it } from 'vitest'
import { helpEntries, type HelpState } from '../../src/ui/ContextHelp'

const base: HelpState = { kind: 'jet', touch: false, locked: false, zorbed: false, flight: false, canFlip: false, sunk: null, liftOff: false, jetIntro: false }
const ids = (s: Partial<HelpState>) => helpEntries({ ...base, ...s }).map(e => e.id)

// Bugs it catches: key lists left on screen while the cursor is captured (the owner's v26.11.3005
// screenshot), a way out of lava hidden while the cursor is captured, prompts stacking in a
// different order each time, and keyboard keys shown to a touch player.
describe('contextual help', () => {
  it('lists the jet keys only while the cursor is free, in both modes', () => {
    expect(ids({})).toEqual(['jet.0', 'jet.1', 'jet.2', 'jet.3'])
    expect(ids({ locked: true })).toEqual([])
    expect(helpEntries({ ...base, flight: true })[0].text).toBe('Thrust / idle, tap twice to hold')
    expect(ids({ kind: 'buggy' })).toEqual([])
    expect(ids({ zorbed: true })).toEqual([])
  })
  it('keeps prompts whatever the cursor does, below the keys, in one order', () => {
    const all = { kind: 'jet', sunk: 'zorb', canFlip: true, liftOff: true } as const
    expect(ids({ ...all, locked: true })).toEqual(['liftoff', 'zorb', 'flip'])
    // Free, the column's own Flip row offers it; the keys come first.
    expect(ids(all)).toEqual(['jet.0', 'jet.1', 'jet.2', 'jet.3', 'liftoff', 'zorb'])
    expect(helpEntries({ ...base, kind: 'buggy', sunk: 'zorb', locked: true })[0]).toMatchObject({ caps: ['X'], kind: 'prompt', action: 'zorb' })
    expect(helpEntries({ ...base, kind: 'buggy', sunk: 'wings', locked: true })[0].caps).toEqual(['Space'])
  })
  it('names thumb buttons on touch, and the jet list only on first use', () => {
    expect(ids({ touch: true })).toEqual([])
    expect(helpEntries({ ...base, touch: true, jetIntro: true }).flatMap(e => e.caps)).toEqual(['THR +', 'THR −', 'MODE'])
    expect(helpEntries({ ...base, touch: true, kind: 'buggy', sunk: 'zorb', canFlip: true }).map(e => e.caps[0])).toEqual(['ZORB', 'FLIP'])
  })
})

describe('Space to fly', () => {
  // Owner, 30 November 2026: a slow jet hovering near the ground is told how to fly.
  const base = { kind: 'jet', touch: false, locked: true, zorbed: false, flight: false, canFlip: false, sunk: null, liftOff: false, jetIntro: false } as const
  it('shows for a slow hovering jet near the ground, as a prompt', () => {
    const row = helpEntries({ ...base, toFly: true }).find(e => e.id === 'fly')
    expect(row?.kind).toBe('prompt'); expect(row?.caps).toEqual(['Space'])
  })
  it('does not show in flight, sunk, or for other vehicles', () => {
    expect(helpEntries({ ...base, toFly: true, flight: true }).some(e => e.id === 'fly')).toBe(false)
    expect(helpEntries({ ...base, toFly: true, sunk: 'zorb' }).some(e => e.id === 'fly')).toBe(false)
    expect(helpEntries({ ...base, toFly: true, kind: 'buggy' }).some(e => e.id === 'fly')).toBe(false)
  })
})
