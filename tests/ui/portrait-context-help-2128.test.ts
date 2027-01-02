import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { bungeeAllowed } from '../../src/gear/bungee/params'
import { ContextHelp, HELP_FADE_MS, TOUCH_HELP_MAX_ROWS, helpEntries, type HelpState } from '../../src/ui/ContextHelp'

const base: HelpState = {
  kind: 'rey',
  touch: true,
  locked: false,
  zorbed: false,
  flight: false,
  canFlip: false,
  sunk: null,
  liftOff: false,
  jetIntro: false,
}

const rows = (s: Partial<HelpState> = {}) => helpEntries({ ...base, ...s })

function makeFakeDom() {
  const FakeButton = class {} as unknown as typeof HTMLButtonElement
  const makeEl = (tag = 'div') => {
    const classes = new Set<string>()
    const el: any = tag === 'button' ? new (FakeButton as unknown as new () => any)() : {}
    Object.assign(el, {
      tagName: tag.toUpperCase(),
      children: [] as any[],
      parentElement: null as any,
      hidden: false,
      inert: false,
      dataset: {} as Record<string, string>,
      className: '',
      textContent: '',
      type: '',
      classList: {
        add: (...c: string[]) => c.forEach(x => classes.add(x)),
        remove: (...c: string[]) => c.forEach(x => classes.delete(x)),
        toggle: (c: string, force?: boolean) => {
          const next = force ?? !classes.has(c)
          if (next) classes.add(c); else classes.delete(c)
          return next
        },
        contains: (c: string) => classes.has(c),
      },
      setAttribute() {},
      addEventListener() {},
      blur() {},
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
    })
    Object.defineProperties(el, {
      firstChild: { get: () => el.children[0] ?? null },
      nextSibling: {
        get: () => {
          if (!el.parentElement) return null
          const idx = el.parentElement.children.indexOf(el)
          return idx >= 0 ? el.parentElement.children[idx + 1] ?? null : null
        },
      },
    })
    return el
  }
  return { FakeButton, makeEl }
}

describe('portrait phone contextual help row budget (#2128)', () => {
  it.each([false, true])('caps Rey near a pad to 5 rows on touch (flight=%s) while keeping Switch vehicle reachable', flight => {
    const away = rows({ flight, nearPad: false })
    const near = rows({ flight, nearPad: true })

    expect(away.length).toBe(TOUCH_HELP_MAX_ROWS)
    expect(away.map(r => r.id)).toEqual(['rey.hook', 'rey.board', 'rey.jump', 'rey.glide', 'rey.greet'])

    expect(near.length).toBeLessThanOrEqual(TOUCH_HELP_MAX_ROWS)
    expect(near.map(r => r.id)).toEqual(['rey.hook', 'rey.board', 'rey.jump', 'rey.glide', 'vehicles'])
    expect(near.at(-1)).toMatchObject({ id: 'vehicles', text: 'Switch vehicle', action: 'vehicles', caps: [] })
  })

  it('keeps contextual prompts and Switch vehicle visible on Rey when stacked near a pad', () => {
    const stacked = rows({ nearPad: true, canFlip: true, whaleSharkInvite: true })
    expect(stacked.length).toBe(TOUCH_HELP_MAX_ROWS)
    expect(stacked.map(r => r.id)).toEqual(['rey.hook', 'rey.board', 'flip', 'whale-shark-tow', 'vehicles'])

    const withWings = rows({ nearPad: true, sunk: 'wings', canLift: true, whaleSharkInvite: true })
    expect(withWings.length).toBe(TOUCH_HELP_MAX_ROWS)
    expect(withWings.map(r => r.id)).toEqual(['rey.hook', 'wings', 'lift', 'whale-shark-tow', 'vehicles'])
  })

  it('keeps WAVE when another Rey key row is absent near a pad', () => {
    const prev = bungeeAllowed.value
    try {
      params.set(bungeeAllowed.def.id, false)
      const near = rows({ nearPad: true })
      expect(near.length).toBe(TOUCH_HELP_MAX_ROWS)
      expect(near.map(r => r.id)).toEqual(['rey.board', 'rey.jump', 'rey.glide', 'rey.greet', 'vehicles'])
    } finally {
      params.set(bungeeAllowed.def.id, prev)
    }
    const grappled = rows({ nearPad: true, grappleAttached: true })
    expect(grappled.length).toBe(TOUCH_HELP_MAX_ROWS)
    expect(grappled.map(r => r.id)).toEqual(['rey.hook', 'rey.board', 'rey.jump', 'rey.glide', 'vehicles'])
  })

  it('enforces the 5-row touch budget for other vehicles with contextual pad and prompt rows', () => {
    const jetStacked = rows({ kind: 'jet', flight: true, sunk: 'zorb', canFlip: true, whaleSharkInvite: true, nearPad: true })
    expect(jetStacked.length).toBe(TOUCH_HELP_MAX_ROWS)
    expect(jetStacked.map(r => r.id)).toEqual(['jet.throttle', 'zorb', 'flip', 'whale-shark-tow', 'vehicles'])

    const jetLearned = rows({
      kind: 'jet',
      flight: true,
      sunk: 'zorb',
      canFlip: true,
      nearPad: true,
      performed: new Set<'latch'>(['latch']),
    })
    expect(jetLearned.length).toBe(TOUCH_HELP_MAX_ROWS)
    expect(jetLearned.map(r => r.id)).toEqual(['jet.pitch', 'jet.mode', 'zorb', 'flip', 'vehicles'])

    const hoverStacked = rows({
      kind: 'hovercraft',
      subMode: 'sub',
      sunk: 'wings',
      canFlip: true,
      whaleSharkInvite: true,
      nearPad: true,
    })
    expect(hoverStacked.length).toBe(TOUCH_HELP_MAX_ROWS)
    expect(hoverStacked.map(r => r.id)).toEqual(['wings', 'flip', 'whale-shark-tow', 'vehicles', 'hovercraft.mode'])
  })

  it('does not truncate desktop Rey rows near a pad', () => {
    const desktopNear = rows({ touch: false, nearPad: true })
    expect(desktopNear.length).toBeGreaterThan(TOUCH_HELP_MAX_ROWS)
    expect(desktopNear.some(r => r.id === 'vehicles')).toBe(true)
    expect(desktopNear.some(r => r.id === 'rey.greet')).toBe(true)
  })

  it('replaces the 5th row in place in ContextHelp without a transient 6th DOM row or upper-row jump', () => {
    const { FakeButton, makeEl } = makeFakeDom()
    const prevDoc = globalThis.document
    const prevBtn = globalThis.HTMLButtonElement
    globalThis.HTMLButtonElement = FakeButton
    globalThis.document = {
      createElement: (tag: string) => makeEl(tag),
      createTextNode: (t: string) => t,
    } as unknown as Document
    try {
      const help = new ContextHelp(makeEl(), () => {})
      const away = rows({ nearPad: false })
      const near = rows({ nearPad: true })

      help.update(away, 'drum', 100)
      const initial = Array.from(help.element.children) as HTMLElement[]
      expect(initial.length).toBe(TOUCH_HELP_MAX_ROWS)
      const upperNodes = initial.slice(0, 4)

      // Entering pad range swaps slot 5 immediately instead of stacking a 6th leaving row on top of SPEED.
      help.update(near, 'drum', 150)
      const nearNodes = Array.from(help.element.children) as HTMLElement[]
      expect(nearNodes.length).toBe(TOUCH_HELP_MAX_ROWS)
      expect(nearNodes.map(el => el.dataset.id)).toEqual(['rey.hook', 'rey.board', 'rey.jump', 'rey.glide', 'vehicles'])
      expect(nearNodes.slice(0, 4)).toEqual(upperNodes)

      // Leaving pad range swaps slot 5 back cleanly, still capped at 5 DOM rows.
      help.update(away, 'drum', 200)
      const awayNodes = Array.from(help.element.children) as HTMLElement[]
      expect(awayNodes.length).toBe(TOUCH_HELP_MAX_ROWS)
      expect(awayNodes.map(el => el.dataset.id)).toEqual(['rey.hook', 'rey.board', 'rey.jump', 'rey.glide', 'rey.greet'])
      expect(awayNodes.slice(0, 4)).toEqual(upperNodes)

      // Leaving without replacement still fades out over HELP_FADE_MS.
      const standalone = new ContextHelp(makeEl(), () => {})
      standalone.update(rows({ kind: 'buggy', nearPad: true }), 'drum', 400)
      standalone.update(rows({ kind: 'buggy', nearPad: false }), 'drum', 450)
      expect(standalone.element.children.length).toBe(1)
      expect(standalone.element.children[0].classList.contains('is-leaving')).toBe(true)
      standalone.update(rows({ kind: 'buggy', nearPad: false }), 'drum', 450 + HELP_FADE_MS)
      expect(standalone.element.children.length).toBe(0)
    } finally {
      globalThis.document = prevDoc
      globalThis.HTMLButtonElement = prevBtn
    }
  })
})
