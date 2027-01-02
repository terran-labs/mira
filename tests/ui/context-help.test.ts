import { describe, expect, it } from 'vitest'
import { ContextHelp, HELP_FADE_MS, helpEntries, type HelpState } from '../../src/ui/ContextHelp'

const base: HelpState = { kind: 'jet', touch: false, locked: false, zorbed: false, flight: false, canFlip: false, sunk: null, liftOff: false, jetIntro: false }
const ids = (s: Partial<HelpState>) => helpEntries({ ...base, ...s }).map(e => e.id)

// Bugs it catches: key lists left on screen while the cursor is captured (the owner's v26.11.3005
// screenshot), a way out of lava hidden while the cursor is captured, prompts stacking in a
// different order each time, and keyboard keys shown to a touch player.
describe('contextual help', () => {
  it('lists the jet keys when free and keeps the flight controls when locked', () => {
    expect(ids({})).toEqual(['jet.0', 'jet.1', 'jet.2', 'jet.3'])
    expect(ids({ locked: true })).toEqual(['jet.throttle', 'jet.mode', 'unlock'])
    expect(helpEntries({ ...base, flight: true })[0].text).toBe('Thrust / idle, tap twice to hold')
    expect(ids({ kind: 'buggy' })).toEqual([])
    expect(ids({ zorbed: true })).toEqual([])
  })
  it.each(['buggy', 'hovercraft', 'tank', 'zorb', 'jet'])('keeps Escape last for a locked %s even with tips off', kind => {
    for (const touch of [false, true]) {
      const state = { kind, touch, nearPad: true, tipsDisabled: true }
      expect(ids({ ...state, locked: true })).toEqual(['vehicles', 'unlock'])
      expect(ids(state)).toEqual(['vehicles'])
    }
  })
  it.each([false,true])('offers both fox gestures on foot (touch %s)', touch => {
    const state = {...base,kind:'rey',foxInvite:true,friends:'the Arctic foxes',touch}
    expect(helpEntries(state)[0].text).toBe('Wave to the Arctic foxes')
    expect(helpEntries(state).map(row => [row.action,...row.caps])).toEqual([
      ['wave',touch ? 'WAVE' : 'T'], ['sit',touch ? 'SIT' : 'C'],
    ])
    expect(ids({...state,flight:true})).not.toContain('fox.sit')
    expect(ids({...state,grappleAttached:true})).not.toContain('fox.wave')
  })

  it('keeps Switch vehicle available while grappling (#1727)', () => {
    for (const touch of [false, true]) {
      expect(ids({ kind: 'buggy', touch, nearPad: true, grappleAttached: false })).toEqual(['vehicles'])
      expect(ids({ kind: 'buggy', touch, nearPad: true, grappleAttached: true })).toEqual(['vehicles'])
      expect(ids({ kind: 'buggy', touch, nearPad: true, grappleAttached: true, locked: true })).toEqual(['vehicles', 'unlock'])
    }
  })
  it.each([[false, false], [true, false], [true, true]])('names the next mode and flight controls for touch=%s intro=%s', (touch, jetIntro) => {
    const state = { ...base, touch, jetIntro, locked: !touch }
    const hover = helpEntries(state)
    expect(hover.map(row => row.text)).toContain('Switch to fly')
    expect(hover.map(row => row.text)).not.toContain('Pull up in flight')
    const flight = helpEntries({ ...state, flight: true })
    expect(flight.map(row => row.text)).toEqual(expect.arrayContaining(['Tap twice: full / zero throttle', 'Pull up in flight', 'Switch to hover']))
    expect(flight.find(row => row.text === 'Pull up in flight')?.caps).toEqual(touch ? ['Stick ↓'] : ['↓', 'S'])
  })
  it('keeps prompts whatever the cursor does, below the keys, in one order', () => {
    const all = { kind: 'jet', sunk: 'zorb', canFlip: true, liftOff: true } as const
    expect(ids({ ...all, locked: true })).toEqual(['jet.throttle', 'jet.mode', 'liftoff', 'zorb', 'flip', 'unlock'])
    // Free, the column's own Flip row offers it; the keys come first.
    expect(ids(all)).toEqual(['jet.0', 'jet.1', 'jet.2', 'jet.3', 'liftoff', 'zorb'])
    expect(helpEntries({ ...base, kind: 'buggy', sunk: 'zorb', locked: true })[0]).toMatchObject({ caps: ['Z'], kind: 'prompt', action: 'zorb' })
    expect(helpEntries({ ...base, kind: 'buggy', sunk: 'wings', locked: true })[0].caps).toEqual(['Space'])
  })
  it('offers the Zorb to a wedged driver beside Flip, and lava keeps its own words', () => {
    expect(helpEntries({ ...base, kind: 'omega', wedged: true, locked: true })[0]).toMatchObject({ id: 'zorb', caps: ['Z'], text: 'Zorb rolls you clear', kind: 'prompt', action: 'zorb' })
    expect(helpEntries({ ...base, kind: 'omega', wedged: true, touch: true, canFlip: true }).map(e => e.caps[0])).toEqual(['ZORB', 'FLIP'])
    expect(helpEntries({ ...base, kind: 'buggy', wedged: true, sunk: 'zorb', touch: true }).map(e => e.text)).toEqual(['Floats you out'])
  })
  it('names thumb buttons on touch, from the first takeoff onward', () => {
    expect(ids({ touch: true })).toEqual(['jet.throttle', 'jet.mode'])
    expect(helpEntries({ ...base, touch: true, jetIntro: true }).flatMap(e => e.caps)).toEqual(['THR +', 'THR −', 'MODE'])
    expect(helpEntries({ ...base, touch: true, kind: 'buggy', sunk: 'zorb', canFlip: true }).map(e => e.caps[0])).toEqual(['ZORB', 'FLIP'])
    expect(helpEntries({ ...base, touch: true, kind: 'buggy', canLift: true })).toMatchObject([{ caps: ['LIFT'], action: 'flip' }])
    expect(helpEntries({ ...base, locked: true, kind: 'buggy', canLift: true })[0]).toMatchObject({ caps: ['U'], text: 'Lift me out' })
    // Walled in and pushing: one answer, the one that always works (#542, #1115).
    expect(helpEntries({ ...base, locked: true, kind: 'buggy', canLift: true, wedged: true }).filter(e => e.kind === 'prompt').map(e => e.id)).toEqual(['lift'])
    expect(helpEntries({ ...base, locked: true, kind: 'buggy', wedged: true }).filter(e => e.kind === 'prompt').map(e => e.id)).toEqual(['zorb'])
  })
})

describe('Space to fly', () => {
  // Owner, 30 November 2026: a slow jet hovering near the ground is told how to fly.
  const base = { kind: 'jet', touch: false, locked: true, zorbed: false, flight: false, canFlip: false, sunk: null, liftOff: false, jetIntro: false } as const
  it('shows for a slow hovering jet near the ground, as an actionable prompt', () => {
    const row = helpEntries({ ...base, toFly: true }).find(e => e.id === 'fly')
    expect(row?.text).toBe('Switch to fly'); expect(row?.kind).toBe('prompt'); expect(row?.caps).toEqual(['Space']); expect(row?.action).toBe('flight')
  })
  it('does not show in flight, sunk, during touch jet intro, or for other vehicles', () => {
    expect(helpEntries({ ...base, toFly: true, flight: true }).some(e => e.id === 'fly')).toBe(false)
    expect(helpEntries({ ...base, toFly: true, sunk: 'zorb' }).some(e => e.id === 'fly')).toBe(false)
    expect(helpEntries({ ...base, toFly: true, touch: true, jetIntro: true }).some(e => e.id === 'fly')).toBe(false)
    expect(helpEntries({ ...base, toFly: true, kind: 'buggy' }).some(e => e.id === 'fly')).toBe(false)
  })
  it('clears pending move fade when anchor returns before fade finishes', () => {
    const makeEl = (tag = 'div') => {
      const classes = new Set<string>()
      const el: any = {
        tagName: tag.toUpperCase(),
        children: [] as any[],
        parentElement: null as any,
        hidden: false,
        dataset: {} as Record<string, string>,
        className: '',
        textContent: '',
        type: '',
        classList: {
          add: (...c: string[]) => c.forEach(x => classes.add(x)),
          remove: (...c: string[]) => c.forEach(x => classes.delete(x)),
          contains: (c: string) => classes.has(c),
        },
        setAttribute() {},
        addEventListener() {},
        blur() {},
        get firstChild() { return el.children[0] ?? null },
        get nextSibling() {
          if (!el.parentElement) return null
          const idx = el.parentElement.children.indexOf(el)
          return idx >= 0 ? el.parentElement.children[idx + 1] ?? null : null
        },
        append(...nodes: any[]) {
          for (const n of nodes) {
            if (typeof n === 'string') continue
            n.parentElement = el
            el.children.push(n)
          }
        },
        insertBefore(node: any, ref: any) {
          node.parentElement = el
          const idx = ref ? el.children.indexOf(ref) : -1
          if (idx >= 0) el.children.splice(idx, 0, node)
          else el.children.push(node)
        },
        replaceChildren(...nodes: any[]) {
          el.children = []
          el.append(...nodes)
        },
        remove() {
          if (!el.parentElement) return
          const i = el.parentElement.children.indexOf(el)
          if (i >= 0) el.parentElement.children.splice(i, 1)
          el.parentElement = null
        },
      }
      return el
    }
    const prevDoc = globalThis.document
    const prevBtn = globalThis.HTMLButtonElement
    globalThis.HTMLButtonElement = class FakeButton {} as unknown as typeof HTMLButtonElement
    globalThis.document = {
      createElement: (tag: string) => (tag === 'button' ? Object.assign(new (globalThis.HTMLButtonElement as unknown as new () => any)(), makeEl(tag)) : makeEl(tag)),
      createTextNode: (t: string) => t,
    } as unknown as Document
    try {
      const help = new ContextHelp(makeEl(), () => {})
      const rows = helpEntries({ ...base, locked: true, toFly: true })
      help.update(rows, 'column', 100)
      help.update(rows, 'drum', 150)
      expect(help.element.classList.contains('is-moving')).toBe(true)
      // Anchor reverts before HELP_FADE_MS finishes
      help.update(rows, 'column', 150 + HELP_FADE_MS / 2)
      expect(help.element.classList.contains('is-moving')).toBe(false)
    } finally {
      globalThis.document = prevDoc
      globalThis.HTMLButtonElement = prevBtn
    }
  })
})
