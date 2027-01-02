import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { legacyTier, qualityLevel } from '../../src/core/quality'
import { Shell } from '../../src/ui/Shell'
import {
  appearModal,
  cancelModalDissolve,
  dissolveElement,
  dissolveModalOut,
  hudDissolveAllowed,
  MODAL_DISSOLVE_CLOSE_MS,
  MODAL_DISSOLVE_OPEN_MS,
  radialDissolveGrain,
  VERTICAL_DISSOLVE_CLOSE_MS,
  VERTICAL_DISSOLVE_OPEN_MS,
  verticalDissolveGrain,
} from '../../src/ui/hudScan'

function stubAnim() {
  let finish!: () => void
  let fail!: (reason: DOMException) => void
  const finished = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
  const anim = {
    currentTime: 0,
    finished,
    cancel: vi.fn(() => fail(new DOMException('Cancelled', 'AbortError'))),
    finish: () => { anim.currentTime = 280; finish() },
  }
  finished.catch(() => {})
  return anim
}

function makeFakeEl(tag = 'DIV', rect = { left: 200, top: 180, width: 420, height: 240 }) {
  const classes = new Set<string>()
  const attrs = new Map<string, string>()
  const children: any[] = []
  const anims: ReturnType<typeof stubAnim>[] = []
  const el: any = {
    tagName: tag,
    dataset: {} as Record<string, string>,
    style: {
      removeProperty(k: string) { delete this[k] },
    } as Record<string, any>,
    inert: false,
    hidden: false,
    scrollTop: 0,
    scrollLeft: 0,
    clientHeight: rect.height,
    parentElement: null as any,
    children,
    classList: {
      add: (...names: string[]) => { for (const n of names) classes.add(n) },
      remove: (...names: string[]) => { for (const n of names) classes.delete(n) },
      contains: (name: string) => classes.has(name),
    },
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => attrs.delete(k),
    hasAttribute: (k: string) => attrs.has(k),
    append: (...nodes: any[]) => {
      for (const n of nodes) {
        n.parentElement = el
        children.push(n)
      }
    },
    remove: vi.fn(() => {
      if (el.parentElement) {
        const i = el.parentElement.children.indexOf(el)
        if (i >= 0) el.parentElement.children.splice(i, 1)
        el.parentElement = null
      }
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: (sel: string) => sel === '.mira-shell' ? el.parentElement : null,
    getBoundingClientRect: () => rect,
    animate: vi.fn(() => {
      const a = stubAnim()
      anims.push(a)
      return a
    }),
    cloneNode: vi.fn(() => {
      const copy = makeFakeEl(tag, rect)
      for (const c of classes) copy.classList.add(c)
      for (const [k, v] of attrs) copy.setAttribute(k, v)
      return copy
    }),
    _anims: anims,
    _attrs: attrs,
  }
  return el
}

afterEach(() => {
  vi.unstubAllGlobals()
  qualityLevel.value = 3
})

describe('#1693 + #1697 shared holographic dissolve gates and grain math', () => {
  it('allows desktop and phone Medium through Ultra while gating Minimal, Low, Flat, shed, frost-off, and reduced motion', () => {
    const holo = { glassMaterial: 'holodeck', gfx: '2' }
    for (const q of [0, 1, 2, 3, 4, 5] as const) {
      const root = { ...holo, gfx: String(legacyTier(q)) }
      expect(hudDissolveAllowed(root, { uiFrost: 'on' }, false, q)).toBe(q >= 2)
    }
    expect(hudDissolveAllowed({ ...holo, gfx: '0' }, { uiFrost: 'on' }, false, 4)).toBe(false)
    expect(hudDissolveAllowed({ ...holo, glassMaterial: 'flat' }, { uiFrost: 'on' }, false, 3)).toBe(false)
    expect(hudDissolveAllowed({ ...holo, glassMaterial: 'liquid' }, { uiFrost: 'on' }, false, 3)).toBe(true)
    expect(hudDissolveAllowed({ ...holo, driveGlass: 'shed' }, { uiFrost: 'on' }, false, 3)).toBe(false)
    expect(hudDissolveAllowed(holo, { uiFrost: 'off' }, false, 3)).toBe(false)
    expect(hudDissolveAllowed(holo, { uiFrost: 'on' }, true, 3)).toBe(false)
  })

  it('verticalDissolveGrain sweeps top-to-bottom monotonically with organic cyan sparks and zero horizontal seam bar', () => {
    const rows = Array.from({ length: 33 }, (_, y) => Array.from({ length: 32 }, (_, x) => verticalDissolveGrain(x / 32, y / 32)))
    let prev = rows.map(r => r.map(() => 1))
    for (let step = 0; step <= 24; step++) {
      const frame = rows.map(r => r.map(s => s(step / 24)))
      const cov = frame.map(r => r.map(p => p.coverage))
      expect(cov.every((r, y) => r.every((a, x) => a >= 0 && a <= prev[y][x]))).toBe(true)
      if (step === 0 || step === 24) {
        expect(frame.flat().every(p => p.coverage === (step === 0 ? 1 : 0) && p.light < 1e-10)).toBe(true)
      } else {
        // No solid bright horizontal seam bar spanning an entire row.
        expect(frame.some(r => r.every(p => p.light > 0.25))).toBe(false)
      }
      if (step === 8 || step === 12 || step === 16) {
        const sum = (r: number[]) => r.reduce((a, b) => a + b, 0)
        // Top (y = 0) stays more covered than bottom (y = 1), so appear (1 -> 0) wipes top-to-bottom.
        expect(sum(cov[0])).toBeGreaterThan(sum(cov.at(-1)!))
        expect(frame.flat().some(p => p.light > 0)).toBe(true)
      }
      prev = cov
    }
  })

  it('radialDissolveGrain radiates monotonically from center outward with crisp edge sparks and exact endpoints', () => {
    const grid = Array.from({ length: 25 }, (_, y) => Array.from({ length: 25 }, (_, x) => radialDissolveGrain(x / 24, y / 24)))
    let prev = grid.map(r => r.map(() => 1))
    for (let step = 0; step <= 24; step++) {
      const frame = grid.map(r => r.map(s => s(step / 24)))
      const cov = frame.map(r => r.map(p => p.coverage))
      expect(cov.every((r, y) => r.every((a, x) => a >= 0 && a <= prev[y][x]))).toBe(true)
      if (step === 0 || step === 24) {
        expect(frame.flat().every(p => p.coverage === (step === 0 ? 1 : 0) && p.light < 1e-10)).toBe(true)
      }
      if (step === 12) {
        const center = cov[12][12]
        const corners = (cov[0][0] + cov[0][24] + cov[24][0] + cov[24][24]) / 4
        expect(center).toBeGreaterThan(corners)
        expect(frame.flat().some(p => p.light > 0)).toBe(true)
      }
      prev = cov
    }
  })
})

describe('#1697 vertical-wipe dissolve wiring and BiomeBanner hygiene', () => {
  it('animates vertical wipe with repeat-x mask, sparks child layer, zero slide, and cleans up on cancel/finish', async () => {
    const createdSparks: any[] = []
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        const span = makeFakeEl(tag.toUpperCase())
        createdSparks.push(span)
        return span
      },
    })
    const pane = makeFakeEl('ASIDE')
    const strip = { mask: 'url("blob:v-mask")', sparks: 'url("blob:v-sparks")' }

    const openHandle = dissolveElement(pane, { mode: 'vertical', show: true, strip })
    expect(pane.dataset.hudDissolve).toBe('vertical-in')
    const [keys, opts] = pane.animate.mock.calls[0]
    expect(keys.maskRepeat).toEqual(['repeat-x', 'repeat-x'])
    expect(keys.maskComposite).toEqual(['add', 'add'])
    expect('transform' in keys).toBe(false)
    expect('translate' in keys).toBe(false)
    expect(opts).toMatchObject({ duration: VERTICAL_DISSOLVE_OPEN_MS, direction: 'reverse' })
    expect(createdSparks).toHaveLength(1)
    expect(pane.children).toContain(createdSparks[0])

    openHandle.cancel()
    expect(pane.dataset.hudDissolve).toBeUndefined()
    expect(pane.children).not.toContain(createdSparks[0])

    const closeHandle = dissolveElement(pane, { mode: 'vertical', show: false, strip })
    expect(pane.dataset.hudDissolve).toBe('vertical-out')
    expect(pane.animate.mock.calls[1][1]).toMatchObject({ duration: VERTICAL_DISSOLVE_CLOSE_MS, direction: 'normal' })
    pane._anims[1].finish()
    await pane._anims[1].finished
    expect(pane.dataset.hudDissolve).toBeUndefined()
    closeHandle.cancel()
  })

  it('replaces BiomeBanner hologramReveal worker wiring with hudScan vertical wipe and keeps CTA styles untouched', () => {
    const bannerTs = readFileSync(new URL('../../src/ui/galaxy/BiomeBanner.ts', import.meta.url), 'utf8')
    const bannerCss = readFileSync(new URL('../../src/ui/galaxy/biome-banner.css', import.meta.url), 'utf8')
    expect(bannerTs).not.toContain('hologramReveal')
    expect(bannerTs).not.toContain('hologramBand')
    expect(bannerTs).toContain("from '../hudScan'")
    expect(bannerCss).not.toContain('--biome-hologram-')
    expect(bannerCss).not.toContain('is-hologram-revealing')
    expect(bannerCss).toContain('.biome-pane.planet-card.is-retiring:not([hidden])')
  })
})

describe('#1693 center-outward overlay modal dissolve lifecycle', () => {
  it('keeps the one original Leave world card in its themed wrapper through Stay, reopen and ascent (#1987)', async () => {
    const root = makeFakeEl(), dialog = makeFakeEl(), card = makeFakeEl()
    root.append(dialog)
    dialog.append(card)
    dialog.hidden = true
    root.classList.add('is-playing')
    root.classList.toggle = (name: string, on: boolean) => on ? root.classList.add(name) : root.classList.remove(name)
    const stay = { focus: vi.fn() }
    root.querySelector = (selector: string) => {
      if (selector === '.exit-confirm:not([hidden])') return dialog.hidden ? null : dialog
      return selector === '.exit-confirm' ? dialog : stay
    }
    dialog.querySelector = (selector: string) => selector === '.exit-confirm-card' ? card : stay
    vi.stubGlobal('document', {
      documentElement: { dataset: { glassMaterial: 'holodeck', gfx: '2' } },
      createElement: (tag: string) => makeFakeEl(tag.toUpperCase()),
    })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    vi.stubGlobal('getComputedStyle', () => ({ backgroundColor: 'rgba(2, 8, 14, 0.72)' }))
    const ascent = vi.fn(() => root.classList.remove('is-playing'))
    const shell = Object.assign(Object.create(Shell.prototype), {
      started: true, element: root, game: { input: {} }, roomInput: { value: '' },
      syncWorldBiome: vi.fn(), sessionNet: () => undefined, ascent,
    })
    for (const leave of [false, true]) {
      shell.askExit()
      expect(dialog.inert).toBe(false)
      shell.answerExit(leave)
      expect(root.children).toEqual([dialog])
      expect(dialog.children).toEqual([card])
      expect(card.cloneNode).not.toHaveBeenCalled()
      expect(dialog.hidden).toBe(false)
      expect(dialog.inert).toBe(true)
      expect(root.classList.contains('is-exit-asking')).toBe(true)
    }
    shell.answerExit(true)
    expect(ascent).toHaveBeenCalledOnce()
    expect(root.classList.contains('is-playing')).toBe(false)
    card._anims.at(-1).finish()
    await Promise.resolve()
    expect(dialog.hidden).toBe(true)
    expect(root.classList.contains('is-exit-asking')).toBe(false)
  })

  it('runs center-outward appear and inverted center-outward dissolve with zero slide, non-interactive ghosts, and clean rapid cancellation', async () => {
    const strip = { mask: 'url("blob:r-mask")', sparks: 'url("blob:r-sparks")' }
    const shell = makeFakeEl('DIV')
    shell.dataset.uiFrost = 'on'
    const card = makeFakeEl('DIALOG')
    card.setAttribute('open', '')
    card.setAttribute('id', 'leave-dialog')
    shell.append(card)

    vi.stubGlobal('document', {
      documentElement: { dataset: { glassMaterial: 'holodeck', gfx: '2' }, classList: { contains: () => false } },
      createElement: (tag: string) => makeFakeEl(tag.toUpperCase()),
      body: shell,
    })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    vi.stubGlobal('getComputedStyle', () => ({
      display: 'grid', opacity: '1', backgroundColor: 'rgba(2, 8, 14, 0.38)',
    }))

    // Verify radial dissolveElement directly for appear (add) and settled close (exclude = center-outward).
    const appear = dissolveElement(card, { mode: 'radial', show: true, strip })
    expect(card.dataset.hudDissolve).toBe('radial-in')
    expect(card.animate.mock.calls[0][0].maskComposite).toEqual(['add', 'add'])
    expect(card.animate.mock.calls[0][1]).toMatchObject({ duration: MODAL_DISSOLVE_OPEN_MS, direction: 'reverse' })
    expect('transform' in card.animate.mock.calls[0][0]).toBe(false)
    appear.cancel()

    const exit = dissolveElement(card, { mode: 'radial', show: false, strip, invertOnClose: true })
    expect(card.dataset.hudDissolve).toBe('radial-out')
    expect(card.animate.mock.calls[1][0].maskComposite).toEqual(['exclude', 'exclude'])
    expect(card.animate.mock.calls[1][0].maskImage[0]).toContain('linear-gradient(black,black)')
    expect(card.animate.mock.calls[1][1]).toMatchObject({ duration: MODAL_DISSOLVE_CLOSE_MS, direction: 'reverse' })
    exit.cancel()

    // Rapid open -> close -> reopen -> close must never leave a blocking ghost or dialog[open] behind.
    appearModal(card, { shell, key: 'exit-confirm' })
    dissolveModalOut(card, { shell, key: 'exit-confirm' })
    const ghosts1 = shell.children.filter((c: any) => c.classList.contains('hud-dissolve-ghost'))
    expect(ghosts1).toHaveLength(1)
    expect(ghosts1[0].inert).toBe(true)
    expect(ghosts1[0].getAttribute('aria-hidden')).toBe('true')
    expect(ghosts1[0].hasAttribute('open')).toBe(false)
    expect(ghosts1[0].hasAttribute('id')).toBe(false)
    expect(ghosts1[0].style.pointerEvents).toBe('none')

    // Reopening immediately cancels and removes the previous ghost.
    appearModal(card, { shell, key: 'exit-confirm' })
    expect(shell.children.filter((c: any) => c.classList.contains('hud-dissolve-ghost'))).toHaveLength(0)

    // Teardown cancel removes everything cleanly.
    dissolveModalOut(card, { shell, key: 'exit-confirm' })
    expect(shell.children.filter((c: any) => c.classList.contains('hud-dissolve-ghost'))).toHaveLength(1)
    cancelModalDissolve(card, 'exit-confirm')
    expect(shell.children.filter((c: any) => c.classList.contains('hud-dissolve-ghost'))).toHaveLength(0)
  })

  it('skips modal animations and ghosts completely under prefers-reduced-motion, Minimal/Low quality, and uiFrost=off', () => {
    const shell = makeFakeEl('DIV')
    const card = makeFakeEl('DIV')
    shell.append(card)
    vi.stubGlobal('document', {
      documentElement: { dataset: { glassMaterial: 'holodeck', gfx: '2' }, classList: { contains: () => false } },
      createElement: (tag: string) => makeFakeEl(tag.toUpperCase()),
      body: shell,
    })

    // Reduced motion
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    appearModal(card, { shell, key: 'test-gate' })
    dissolveModalOut(card, { shell, key: 'test-gate' })
    expect(card.animate).not.toHaveBeenCalled()
    expect(shell.children.filter((c: any) => c.classList.contains('hud-dissolve-ghost'))).toHaveLength(0)

    // Low quality (1)
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    qualityLevel.value = 1
    appearModal(card, { shell, key: 'test-gate' })
    dissolveModalOut(card, { shell, key: 'test-gate' })
    expect(card.animate).not.toHaveBeenCalled()

    // Frost off
    qualityLevel.value = 3
    shell.dataset.uiFrost = 'off'
    appearModal(card, { shell, key: 'test-gate' })
    dissolveModalOut(card, { shell, key: 'test-gate' })
    expect(card.animate).not.toHaveBeenCalled()
  })

  it('wires Leave this world? and peer centered overlay modals to appearModal and dissolveModalOut', () => {
    const shellTs = readFileSync(new URL('../../src/ui/Shell.ts', import.meta.url), 'utf8')
    const ejectTs = readFileSync(new URL('../../src/ui/players/EjectDialog.ts', import.meta.url), 'utf8')
    const paletteTs = readFileSync(new URL('../../src/ui/ColorPaletteModal.ts', import.meta.url), 'utf8')
    const portalTs = readFileSync(new URL('../../src/ui/creatorReveal.ts', import.meta.url), 'utf8')
    const reportTs = readFileSync(new URL('../../src/ui/report/ReportSheet.ts', import.meta.url), 'utf8')
    const spotlightTs = readFileSync(new URL('../../src/ui/galaxy/LobbySpotlight.ts', import.meta.url), 'utf8')
    const inviteTs = readFileSync(new URL('../../src/ui/InviteView.ts', import.meta.url), 'utf8')

    for (const [name, src] of [
      ['Shell.ts', shellTs],
      ['EjectDialog.ts', ejectTs],
      ['ColorPaletteModal.ts', paletteTs],
      ['creatorReveal.ts', portalTs],
      ['ReportSheet.ts', reportTs],
      ['LobbySpotlight.ts', spotlightTs],
      ['InviteView.ts', inviteTs],
    ]) {
      expect(src, `${name} should wire appearModal`).toContain('appearModal(')
      expect(src, `${name} should wire dissolveModalOut`).toContain('dissolveModalOut(')
    }
    // Leave this world? preserves Stay focus synchronously.
    expect(shellTs).toMatch(/\.exit-stay'\)!\.focus\(\{ preventScroll: true \}\)\s+appearModal\(card/)
  })
})
