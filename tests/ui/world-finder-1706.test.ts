// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FindGroup, WorldFind } from '../../src/world/guide/worldIndex'
import { WorldFinder, type FinderSource } from '../../src/ui/finder/WorldFinder'
import { CATEGORY_ART } from '../../src/ui/finder/worldFinderArt'
import { LobbySpotlight } from '../../src/ui/galaxy/LobbySpotlight'
import { command } from '../../src/ui/searchVocabulary'

const SAMPLE_FINDS: readonly WorldFind[] = [
  { id: 'creature:yeti:0', name: 'Yeti', kind: 'Creature', group: 'creature', words: 'creature yeti', x: 10, y: 0, z: -85, radius: 11 },
  { id: 'creature:fox:0', name: 'Arctic Fox', kind: 'Creature', group: 'creature', words: 'creature fox', x: -30, y: 0, z: -120, radius: 11 },
  { id: 'cave:north:0', name: 'Crystal Cavern', kind: 'Cave', group: 'cave', words: 'cave cavern', x: 45, y: -4, z: -60, radius: 14 },
  { id: 'peak:summit:0', name: 'Mount Solis', kind: 'Mountain', group: 'peak', words: 'peak mountain summit', x: 180, y: 95, z: -140, radius: 28 },
  { id: 'base:outpost:0', name: 'Polar Outpost', kind: 'Space base', group: 'base', words: 'base outpost', x: -90, y: 4, z: -110, radius: 45 },
  { id: 'water:lake:0', name: 'Mirror Lake', kind: 'Lake', group: 'water', words: 'water lake', x: 60, y: -2, z: -40, radius: 24 },
]

function makeSource(opts: { playing?: boolean; finds?: readonly WorldFind[]; onPick?: (f: WorldFind) => void } = {}): FinderSource {
  let pinned: WorldFind | null = null
  const finds = opts.finds ?? SAMPLE_FINDS
  return {
    find(query: string, groups?: readonly FindGroup[]) {
      if (groups) return finds.filter(f => groups.includes(f.group))
      const q = query.trim().toLowerCase()
      if (!q) return []
      return finds.filter(f => f.name.toLowerCase().includes(q) || f.words.includes(q))
    },
    from: () => (opts.playing === false ? null : { x: 0, y: 0, z: 0 }),
    size: () => 2048,
    heading: () => 0,
    pinned: () => pinned,
    isPinned: f => pinned?.id === f.id,
    pick(f) {
      pinned = pinned?.id === f.id ? null : f
      opts.onPick?.(f)
    },
    follow() {},
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('In this world stylized card, SVG silhouettes, touch scroll, and Search Mira (#1706)', () => {
  it('renders dedicated stylized rows with procedural inline SVG silhouettes and zero bitmaps', () => {
    const abort = new AbortController()
    const input = document.createElement('input')
    const finder = new WorldFinder(input, makeSource(), abort.signal)
    document.body.append(input, finder.element)

    input.dispatchEvent(new FocusEvent('focus'))
    expect(finder.element.hidden).toBe(false)
    expect(finder.element.classList.contains('is-browsing')).toBe(true)

    // Scroll-revealed header rule and single inner scroller match src/ui/AGENTS.md.
    const head = finder.element.querySelector('.finder-head')
    expect(head?.hasAttribute('data-scroll-header-rule')).toBe(true)
    expect(finder.scroller.hasAttribute('data-scroll-header-body')).toBe(true)
    expect(finder.scroller.hasAttribute('data-card-scroll')).toBe(true)

    // Every main category has its own full-width row, accessible label, inline SVG silhouette, count, and nearest highlight.
    const expected = ['Creatures', 'Caves', 'Peaks', 'Bases', 'Water']
    const buttons = [...finder.element.querySelectorAll<HTMLButtonElement>('button.finder-cat')]
      .filter(btn => !btn.closest<HTMLElement>('.finder-cat-item')?.hidden)
    expect(buttons.map(btn => btn.getAttribute('aria-label'))).toEqual(expected)

    for (const btn of buttons) {
      const svg = btn.querySelector('svg.finder-silhouette')
      expect(svg).not.toBeNull()
      expect(svg?.getAttribute('viewBox')).toBe('0 0 64 44')
      expect(btn.querySelector('img')).toBeNull()
      expect(btn.querySelector('.finder-cat-sub')?.textContent).toBeTruthy()
      expect(Number(btn.querySelector('.finder-cat-count')?.textContent)).toBeGreaterThan(0)
    }

    // Clicking a category row expands its inline results tray and keeps aria-pressed="true".
    const peaks = buttons.find(btn => btn.getAttribute('aria-label') === 'Peaks')!
    peaks.click()
    expect(peaks.getAttribute('aria-pressed')).toBe('true')
    expect(peaks.getAttribute('aria-expanded')).toBe('true')
    const rows = [...finder.element.querySelectorAll<HTMLButtonElement>('.finder-cat-results:not([hidden]) .finder-row')]
    expect(rows.length).toBe(1)
    expect(rows[0].textContent).toContain('Mount Solis')

    // Zero duplicate gradient IDs or bitmap URLs across all silhouette art specs.
    for (const [id, spec] of Object.entries(CATEGORY_ART)) {
      expect(spec.svg, id).not.toContain('<img')
      expect(spec.svg, id).not.toContain('url(#')
    }
    abort.abort()
  })

  it('keeps In this world open during touch vertical scroll (pointercancel + blur) and closes on outside tap', () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    const input = document.createElement('input')
    const outside = document.createElement('div')
    const finder = new WorldFinder(input, makeSource(), abort.signal)
    document.body.append(input, finder.element, outside)

    input.dispatchEvent(new FocusEvent('focus'))
    expect(finder.element.hidden).toBe(false)

    const cat = finder.element.querySelector<HTMLButtonElement>('button.finder-cat[data-chip="creatures"]')!
    // Simulate a mobile touch scroll starting on a category row:
    // pointerdown (touch) -> touchstart -> touchmove -> browser claims scroll via pointercancel -> mobile browser blurs input.
    const pd = Object.assign(new Event('pointerdown', { bubbles: true, cancelable: true }), { pointerType: 'touch' })
    cat.dispatchEvent(pd)
    expect(pd.defaultPrevented).toBe(false)
    cat.dispatchEvent(new Event('touchstart', { bubbles: true }))
    cat.dispatchEvent(new Event('touchmove', { bubbles: true }))
    const pc = Object.assign(new Event('pointercancel', { bubbles: true }), { pointerType: 'touch' })
    window.dispatchEvent(pc)
    input.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }))

    // Regression check: card MUST stay visible while touch scrolling!
    expect(finder.element.hidden).toBe(false)
    expect(finder.element.classList.contains('is-browsing')).toBe(true)

    window.dispatchEvent(new Event('touchend', { bubbles: true }))
    vi.advanceTimersByTime(150)
    // Still open after lifting the scroll finger until the player taps outside or blurs.
    expect(finder.element.hidden).toBe(false)

    // Tapping outside closes the panel immediately.
    const outPd = Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'touch' })
    outside.dispatchEvent(outPd)
    expect(finder.element.hidden).toBe(true)
    abort.abort()
  })

  it('keeps touch-action: pan-y and overscroll-behavior: contain on In this world scroller and rows', () => {
    const css = readFileSync(new URL('../../src/ui/finder/world-finder.css', import.meta.url), 'utf8')
    const shellCss = readFileSync(new URL('../../src/ui/shell.css', import.meta.url), 'utf8')
    expect(css).toContain('touch-action: pan-y')
    expect(css).toContain('overscroll-behavior: contain')
    expect(css).toContain('-webkit-overflow-scrolling: touch')
    expect(shellCss).toContain('.world-finder, .finder-scroll')
  })

  it('renders In this world below Help & Controls inside Search Mira in play and omits Frame rate cap from Quick settings', () => {
    const abort = new AbortController()
    const host = document.createElement('div')
    const opener = document.createElement('button')
    document.body.append(host, opener)

    // JSDOM <dialog> shim for showModal / close.
    const proto = HTMLDialogElement.prototype as unknown as { showModal?: () => void; close?: () => void }
    if (!proto.showModal) {
      proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', '') }
      proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open') }
    }

    const picked: WorldFind[] = []
    const source = makeSource({ onPick: f => picked.push(f) })
    const masterRow = document.createElement('div')
    const musicRow = document.createElement('div')
    const capSelect = document.createElement('select')
    document.body.append(masterRow, musicRow, capSelect)

    const spotlight = new LobbySpotlight(host, abort.signal, {
      actions: () => [command('help', 'Help & Controls', () => spotlight.showHelp())],
      settings: () => [
        { kind: 'setting', id: 'audio.master', label: 'Master volume', detail: 'Sound', control: masterRow, activate: () => {} },
        { kind: 'setting', id: 'audio.music', label: 'Music volume', detail: 'Sound', control: musicRow, activate: () => {} },
        { kind: 'setting', id: 'frame-cap', label: 'Frame rate cap', detail: 'Graphics', control: capSelect, activate: () => {} },
      ],
      savedWorlds: () => [],
      worldFinder: () => source,
      publicResults: async () => [],
    })

    spotlight.show(opener)
    const dialog = spotlight.element
    const results = dialog.querySelector<HTMLElement>('#lobby-spotlight-results')!
    const worldSection = dialog.querySelector<HTMLElement>('.spotlight-world-finder')!

    // Quick settings contain Master & Music only, never Frame rate cap.
    expect(results.textContent).not.toContain('Frame rate cap')
    expect(results.textContent).toContain('Help & Controls')

    // In this world mounts directly after results (below Help & Controls) with stylized SVG silhouette rows.
    expect(worldSection.hidden).toBe(false)
    expect(Boolean(results.compareDocumentPosition(worldSection) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    const creaturesBtn = worldSection.querySelector<HTMLButtonElement>('button.finder-cat[data-chip="creatures"]')!
    expect(creaturesBtn).not.toBeNull()
    expect(creaturesBtn.querySelector('svg.finder-silhouette')).not.toBeNull()

    // Expanding Creatures and picking Yeti pins it and closes Search Mira.
    creaturesBtn.click()
    const yetiRow = worldSection.querySelector<HTMLButtonElement>('.finder-cat-results:not([hidden]) .finder-row')!
    expect(yetiRow.textContent).toContain('Yeti')
    yetiRow.click()
    expect(picked.map(f => f.name)).toEqual(['Yeti'])
    expect(spotlight.open).toBe(false)

    // Reopening and typing "frame rate cap" still finds Frame rate cap via search while hiding browse categories.
    spotlight.show(opener)
    const input = dialog.querySelector<HTMLInputElement>('input')!
    input.value = 'frame rate cap'
    input.dispatchEvent(new Event('input'))
    expect(worldSection.hidden).toBe(true)
    expect(results.textContent).toContain('Frame rate cap')
    abort.abort()
  })
})
