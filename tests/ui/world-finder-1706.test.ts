import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { biomePaletteFor } from '../../src/ui/biomePalette'
import { placeFinds, searchFinds, type FindGroup, type WorldFind } from '../../src/world/guide/worldIndex'
import { WorldFinder, type FinderSource } from '../../src/ui/finder/WorldFinder'
import { CATEGORY_ART } from '../../src/ui/finder/worldFinderArt'
import { LobbySpotlight } from '../../src/ui/galaxy/LobbySpotlight'
import { command } from '../../src/ui/searchVocabulary'

class FakeClassList {
  private readonly set = new Set<string>()
  constructor(private readonly owner: FakeEl) {}
  setFromString(raw: string): void {
    this.set.clear()
    for (const token of raw.split(/\s+/)) if (token) this.set.add(token)
  }
  add(...tokens: string[]): void { for (const t of tokens) if (t) this.set.add(t) }
  remove(...tokens: string[]): void { for (const t of tokens) this.set.delete(t) }
  toggle(token: string, force?: boolean): boolean {
    const on = force === undefined ? !this.set.has(token) : force
    if (on) this.set.add(token); else this.set.delete(token)
    return on
  }
  contains(token: string): boolean { return this.set.has(token) }
  toString(): string { return [...this.set].join(' ') }
  get ownerEl(): FakeEl { return this.owner }
}

class FakeEl extends EventTarget {
  readonly tagName: string
  id = ''
  type = ''
  value = ''
  open = false
  hidden = false
  placeholder = ''
  textContent = ''
  parentElement: FakeEl | null = null
  children: FakeEl[] = []
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  style: Record<string, string> & { setProperty(k: string, v: string): void; removeProperty(k: string): void } = Object.assign(
    {} as Record<string, string>,
    {
      setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v },
      removeProperty(this: Record<string, string>, k: string) { delete this[k] },
    },
  )
  readonly classList: FakeClassList
  private _innerHTML = ''
  onclick?: () => void
  scrollTop = 0
  focus = vi.fn()
  blur = vi.fn()
  replaceWith = vi.fn()

  constructor(tag: string) {
    super()
    this.tagName = tag.toUpperCase()
    this.classList = new FakeClassList(this)
  }

  get className(): string { return this.classList.toString() }
  set className(v: string) { this.classList.setFromString(v) }

  get innerHTML(): string { return this._innerHTML }
  set innerHTML(html: string) {
    this._innerHTML = html
    // Parse key semantic child elements used by WorldFinder and LobbySpotlight.
    this.children = []
    if (html.includes('finder-cat-title')) {
      const title = new FakeEl('span'); title.className = 'finder-cat-title'
      const sub = new FakeEl('small'); sub.className = 'finder-cat-sub'
      const count = new FakeEl('span'); count.className = 'finder-cat-count'
      this.append(title, sub, count)
    } else if (html.includes('finder-back-title')) {
      const dot = new FakeEl('span'); dot.className = 'finder-back-dot'
      const title = new FakeEl('span'); title.className = 'finder-back-title'
      this.append(dot, title)
    } else if (html.includes('finder-name')) {
      const name = new FakeEl('span'); name.className = 'finder-name'
      const where = new FakeEl('span'); where.className = 'finder-where'
      const dart = new FakeEl('svg'); dart.className = 'finder-dart'
      this.append(name, where, dart)
    } else if (html.includes('lobby-spotlight-results')) {
      const h2 = new FakeEl('h2'); h2.id = 'lobby-spotlight-title'; h2.textContent = 'Find'
      const back = new FakeEl('button'); back.className = 'spotlight-back'
      const close = new FakeEl('button'); close.className = 'card-close'
      const input = new FakeEl('input'); input.className = 'wi-search'
      const clear = new FakeEl('button'); clear.className = 'rail-search-clear'
      const scroll = new FakeEl('div'); scroll.className = 'lobby-spotlight-scroll'
      const guide = new FakeEl('div'); guide.className = 'spotlight-guide'
      const grid = new FakeEl('div'); grid.id = 'lobby-spotlight-results'; grid.setAttribute('role', 'grid')
      const worldSec = new FakeEl('section'); worldSec.className = 'spotlight-world-finder'; worldSec.hidden = true
      const status = new FakeEl('p'); status.className = 'lobby-spotlight-status'; status.setAttribute('role', 'status')
      const refresh = new FakeEl('button'); refresh.className = 'lobby-spotlight-refresh'; refresh.hidden = true
      scroll.append(guide, grid, worldSec, status, refresh)
      const crumb = new FakeEl('button'); crumb.className = 'finder-back'
      const current = new FakeEl('span'); current.className = 'spotlight-category'
      this.append(input, clear, crumb, current, h2, back, close, scroll)
    }
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
    if (name === 'id') this.id = value
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }
  removeAttribute(name: string): void { this.attrs.delete(name) }
  hasAttribute(name: string): boolean { return this.attrs.has(name) }

  append(...nodes: (FakeEl | string)[]): void {
    for (const node of nodes) {
      if (typeof node === 'string') continue
      node.parentElement = this
      this.children.push(node)
    }
  }
  prepend(...nodes: FakeEl[]): void {
    for (let i = nodes.length - 1; i >= 0; i--) {
      nodes[i].parentElement = this
      this.children.unshift(nodes[i])
    }
  }
  replaceChildren(...nodes: FakeEl[]): void {
    this.children = []
    this.append(...nodes)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter(c => c !== this)
    this.parentElement = null
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    for (const child of this.children) if (child.contains(node)) return true
    return false
  }
  matches(sel: string): boolean {
    if (sel.includes(',')) return sel.split(',').some(s => this.matches(s.trim()))
    if (sel.startsWith('#')) return this.id === sel.slice(1)
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1))
    if (sel === '[role=grid]') return this.attrs.get('role') === 'grid'
    if (sel === '[role=status]') return this.attrs.get('role') === 'status'
    if (sel === '[data-directory]') return 'directory' in this.dataset
    if (sel.startsWith('button.finder-cat[data-chip="')) {
      const id = sel.slice('button.finder-cat[data-chip="'.length, -2)
      return this.tagName === 'BUTTON' && this.classList.contains('finder-cat') && this.dataset.chip === id
    }
    return this.tagName === sel.toUpperCase()
  }
  closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this
    while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement }
    return null
  }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = []
    const walk = (el: FakeEl) => {
      for (const child of el.children) {
        if (child.matches(sel)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  allText(): string {
    return [this.textContent, ...this.children.map(c => c.allText())].filter(Boolean).join(' ')
  }
  showModal(): void { this.open = true }
  close(): void { this.open = false }
  click(): void {
    this.onclick?.()
    this.dispatchEvent(new Event('click', { bubbles: true }))
  }
}

function installStubDom() {
  const win = new EventTarget()
  const root = new FakeEl('body')
  const doc = {
    body: root,
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => new FakeEl(tag),
    createComment: () => new FakeEl('comment'),
  }
  vi.stubGlobal('Node', FakeEl)
  vi.stubGlobal('HTMLElement', FakeEl)
  vi.stubGlobal('Element', FakeEl)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  return { win, doc, root }
}

const SAMPLE_FINDS: readonly WorldFind[] = [
  // Intentionally unsorted to verify ascending distance ordering in drill-down and search.
  { id: 'creature:fox:0', name: 'Arctic Fox', kind: 'Creature', group: 'creature', words: 'creature fox', x: -30, y: 0, z: -120, radius: 11 },
  { id: 'creature:yeti:0', name: 'Yeti', kind: 'Creature', group: 'creature', words: 'creature yeti', x: 10, y: 0, z: -85, radius: 11 },
  { id: 'cave:far:0', name: 'Far Abyss Cavern', kind: 'Cave', group: 'cave', words: 'cave cavern', x: 320, y: -12, z: -280, radius: 14 },
  { id: 'cave:near:0', name: 'Near Grotto', kind: 'Coastal grotto', group: 'cave', words: 'cave cavern grotto', x: 25, y: -2, z: -30, radius: 14 },
  { id: 'cave:mid:0', name: 'Mid Tunnel', kind: 'Tunnel', group: 'cave', words: 'cave cavern tunnel', x: 90, y: -5, z: -80, radius: 14 },
  { id: 'peak:summit:0', name: 'Mount Solis', kind: 'Mountain', group: 'peak', words: 'peak mountain summit', x: 180, y: 95, z: -140, radius: 28 },
  { id: 'base:outpost:0', name: 'Polar Outpost', kind: 'Space base', group: 'base', words: 'base outpost', x: -90, y: 4, z: -110, radius: 45 },
  { id: 'landmark:far:0', name: 'Ancient Monument', kind: 'Monument', group: 'landmark', words: 'monument monolith landmark', x: 240, y: 12, z: -210, radius: 25 },
  { id: 'landmark:near:0', name: 'Natural Arch', kind: 'Natural arch', group: 'landmark', words: 'stone bridge arch landmark', x: 40, y: 3, z: -55, radius: 20 },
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('In this world stylized card, SVG silhouettes, touch scroll, and Search Mira (#1706)', () => {
  it('shows the live Arctic Foxes once under Friends and keeps them in Creatures', () => {
    const { root } = installStubDom()
    const finds = [{ ...SAMPLE_FINDS[0], name: 'Arctic Foxes', friend: true }, SAMPLE_FINDS[1]]
    const input = new FakeEl('input'), abort = new AbortController()
    const finder = new WorldFinder(input as unknown as HTMLInputElement, makeSource({finds}), abort.signal)
    const el = finder.element as unknown as FakeEl
    root.append(input,el)
    input.dispatchEvent(new Event('focus'))
    const friends = el.querySelector('button.finder-cat[data-chip="friends"]')!
    expect(friends.querySelector('.finder-cat-count')?.textContent).toBe('1')
    expect(el.querySelector('button.finder-cat[data-chip="creatures"]')!.querySelector('.finder-cat-count')?.textContent).toBe('2')
    friends.click()
    expect(el.querySelector('.finder-drill')!.querySelectorAll('.finder-name').map(n => n.textContent)).toEqual(['Arctic Foxes'])
    abort.abort()
  })

  it('renders dedicated stylized rows with procedural inline SVG silhouettes and scroll-header-rule hooks', () => {
    const { root } = installStubDom()
    const abort = new AbortController()
    const input = new FakeEl('input')
    const finder = new WorldFinder(input as unknown as HTMLInputElement, makeSource(), abort.signal)
    const el = finder.element as unknown as FakeEl
    const scroller = finder.scroller as unknown as FakeEl
    root.append(input, el)

    input.dispatchEvent(new Event('focus'))
    expect(el.hidden).toBe(false)
    expect(el.classList.contains('is-browsing')).toBe(true)

    // Scroll-revealed header rule and single inner scroller match src/ui/AGENTS.md.
    const head = el.querySelector('.finder-head')!
    expect(head.dataset.scrollHeaderRule).toBe('')
    expect(scroller.dataset.scrollHeaderBody).toBe('')
    expect(scroller.dataset.cardScroll).toBe('')

    // Every main category (including dedicated Landmarks) has its own full-width row, inline SVG silhouette, count, and nearest highlight.
    const expected = ['Creatures', 'Caves', 'Peaks', 'Bases', 'Landmarks', 'Water']
    const items = el.querySelectorAll('.finder-cat-item').filter(item => !item.hidden)
    const buttons = items.map(item => item.querySelector('.finder-cat')!)
    expect(buttons.map(btn => btn.getAttribute('aria-label'))).toEqual(expected)

    const accents = new Set<string>()
    for (const btn of buttons) {
      expect(btn.innerHTML).toContain('<svg class="finder-silhouette" viewBox="0 0 64 44"')
      expect(btn.innerHTML).not.toContain('<img')
      expect(btn.querySelector('.finder-cat-sub')?.textContent).toBeTruthy()
      expect(Number(btn.querySelector('.finder-cat-count')?.textContent)).toBeGreaterThan(0)
      accents.add(CATEGORY_ART[btn.dataset.chip!]?.accent ?? '')
    }
    // Every category carries its own distinct signature accent color (including Landmarks).
    expect(accents.size).toBe(expected.length)

    // Clicking a category row switches to a full-card drill-down view sorted nearest-first with a pinned back header.
    const categoriesWrap = el.querySelector('.finder-categories')!
    const drillWrap = el.querySelector('.finder-drill')!
    const backBtn = head.querySelector('.finder-back')!
    const headTitle = head.querySelector('h3')!
    expect(categoriesWrap.hidden).toBe(false)
    expect(drillWrap.hidden).toBe(true)
    expect(backBtn.hidden).toBe(true)

    const landmarksBtn = buttons.find(btn => btn.getAttribute('aria-label') === 'Landmarks')!
    scroller.scrollTop = 48
    landmarksBtn.click()
    expect(categoriesWrap.hidden).toBe(true)
    expect(drillWrap.hidden).toBe(false)
    expect(backBtn.hidden).toBe(false)
    expect(headTitle.hidden).toBe(true)
    expect(backBtn.querySelector('.finder-back-title')?.textContent).toBe('Landmarks')
    expect(scroller.scrollTop).toBe(0)
    const landmarkRows = drillWrap.querySelectorAll('.finder-row')
    expect(landmarkRows.map(r => r.querySelector('.finder-name')?.textContent)).toEqual(['Natural Arch', 'Ancient Monument'])

    // Clicking Back returns cleanly to the category overview.
    backBtn.click()
    expect(categoriesWrap.hidden).toBe(false)
    expect(drillWrap.hidden).toBe(true)
    expect(backBtn.hidden).toBe(true)
    expect(headTitle.hidden).toBe(false)

    // Caves drill-down also orders strictly nearest-first despite unsorted source items.
    const cavesBtn = buttons.find(btn => btn.getAttribute('aria-label') === 'Caves')!
    cavesBtn.click()
    const caveRows = drillWrap.querySelectorAll('.finder-row')
    expect(caveRows.map(r => r.querySelector('.finder-name')?.textContent)).toEqual(['Near Grotto', 'Mid Tunnel', 'Far Abyss Cavern'])

    // Zero duplicate gradient IDs or bitmap URLs across all silhouette art specs.
    for (const [id, spec] of Object.entries(CATEGORY_ART)) {
      expect(spec.svg, id).not.toContain('<img')
      expect(spec.svg, id).not.toContain('url(#')
    }
    abort.abort()
  })

  it('sorts "cave" search results nearest-first from the player position across cave variants', () => {
    const from = { x: 0, y: 0, z: 0 }
    const hits = searchFinds(SAMPLE_FINDS, 'cave', from, 2048)
    expect(hits.map(f => f.name)).toEqual(['Near Grotto', 'Mid Tunnel', 'Far Abyss Cavern'])

    // Moving near the far cave flips it to the top of the list.
    const nearFar = searchFinds(SAMPLE_FINDS, 'cave', { x: 310, y: -10, z: -275 }, 2048)
    expect(nearFar[0].name).toBe('Far Abyss Cavern')
  })

  it('keeps In this world open during touch vertical scroll (pointercancel + blur) and closes on outside tap', () => {
    vi.useFakeTimers()
    const { win, root } = installStubDom()
    const abort = new AbortController()
    const input = new FakeEl('input')
    const outside = new FakeEl('div')
    const finder = new WorldFinder(input as unknown as HTMLInputElement, makeSource(), abort.signal)
    const el = finder.element as unknown as FakeEl
    root.append(input, el, outside)

    input.dispatchEvent(new Event('focus'))
    expect(el.hidden).toBe(false)

    const cat = el.querySelector('button.finder-cat[data-chip="creatures"]')!
    // Simulate a mobile touch scroll starting on a category row:
    // window pointerdown (touch inside card) -> touchstart -> touchmove -> touch pointercancel -> mobile browser blurs input.
    const makeTouchEvent = (type: string, target: FakeEl, cancelable = false) => {
      const ev = Object.assign(new Event(type, { cancelable }), { pointerType: 'touch' })
      Object.defineProperty(ev, 'target', { value: target, configurable: true })
      return ev
    }
    const pd = makeTouchEvent('pointerdown', cat, true)
    el.dispatchEvent(pd)
    expect(pd.defaultPrevented).toBe(false)
    win.dispatchEvent(makeTouchEvent('pointerdown', cat))
    el.dispatchEvent(new Event('touchstart'))
    el.dispatchEvent(new Event('touchmove'))
    win.dispatchEvent(Object.assign(new Event('pointercancel'), { pointerType: 'touch' }))
    input.dispatchEvent(Object.assign(new Event('blur'), { relatedTarget: null }))

    // Regression check: card MUST stay visible while touch scrolling!
    expect(el.hidden).toBe(false)
    expect(el.classList.contains('is-browsing')).toBe(true)

    win.dispatchEvent(new Event('touchend'))
    vi.advanceTimersByTime(150)
    expect(el.hidden).toBe(false)

    // Tapping outside closes the panel immediately.
    win.dispatchEvent(makeTouchEvent('pointerdown', outside))
    expect(el.hidden).toBe(true)
    abort.abort()
  })

  it('keeps touch-action: pan-y and overscroll-behavior: contain on In this world scroller and rows', () => {
    const css = readFileSync(new URL('../../src/ui/finder/world-finder.css', import.meta.url), 'utf8')
    const shellCss = readFileSync(new URL('../../src/ui/shell.css', import.meta.url), 'utf8')
    const glassCss = readFileSync(new URL('../../src/ui/glass.css', import.meta.url), 'utf8')
    const haloCss = readFileSync(new URL('../../src/ui/theme-halo.css', import.meta.url), 'utf8')
    const inspectorTs = readFileSync(new URL('../../src/ui/inspector/Inspector.ts', import.meta.url), 'utf8')
    const lobbySettingsTs = readFileSync(new URL('../../src/ui/LobbySettings.ts', import.meta.url), 'utf8')
    expect(css).toContain('touch-action: pan-y')
    expect(css).toContain('overscroll-behavior: contain')
    expect(css).toContain('-webkit-overflow-scrolling: touch')
    expect(shellCss).toContain('.world-finder, .finder-scroll')
    // Outer card chrome inherits Holodeck luminous styling from glass.css and never darkens under [data-ui-frost="off"].
    expect(css).not.toContain('rgb(14 14 15 / .94)')
    expect(css).toContain('flex: 0 0 auto;')
    expect(glassCss).toMatch(/\.world-finder\.world-finder:not\(\[data-glass-surface="shader"\]\)\s*\{[^}]*background-color:\s*var\(--holo-surface\)[^}]*background-image:\s*var\(--holo-sheen\)[^}]*box-shadow:\s*var\(--holo-panel-glow\)/s)
    expect(haloCss).toContain('.wi-cards > .wi-card, .wi-ghosts > .wi-ghost, .world-finder')
    // HUD pill and lobby launcher use concise "Find" wording (#1706).
    expect(inspectorTs).toContain('placeholder="Find"')
    expect(lobbySettingsTs).toContain("this.search.setAttribute('aria-label', 'Find')")
  })

  it('shares the Find field gutter with Quick settings and hides other content during drill-down', () => {
    const css = readFileSync(new URL('../../src/ui/galaxy/lobby-spotlight.css', import.meta.url), 'utf8')
    for (const selector of ['#lobby-spotlight > header', '.lobby-spotlight-scroll']) {
      const rule = css.split(selector + ' {')[1].split('}')[0]
      expect(rule).toContain('var(--spotlight-gutter)')
    }
    expect(css).toMatch(/\.rail-command > input\.wi-search\[type=search\]\s*\{\s*width: 100%/)
    expect(css).toContain('[data-category] > header > .spotlight-inspector')
    expect(css).toContain('[data-category] .lobby-spotlight-scroll > :not(.spotlight-world-finder) { display: none; }')
  })

  it('uses green Mire rim, sheen and glow colours for the shared in-world glass', () => {
    const mire = biomePaletteFor('swamp')
    for (const token of [mire.land, mire.sea, mire.air!]) {
      const [r, g, b] = token.slice(1).match(/../g)!.map(hex => parseInt(hex, 16))
      expect(g).toBeGreaterThan(Math.max(r, b))
    }
    expect(biomePaletteFor('ares').land).not.toEqual(mire.land)
    const halo = readFileSync(new URL('../../src/ui/theme-halo.css', import.meta.url), 'utf8')
    expect(halo).toMatch(/\[data-world-biome="swamp"\][^{]*\{[^}]*--s3-accent: var\(--world-air\)/)
  })

  it('leads with Gecko Rave, finds it among nearer animals and routes from Gatherings', () => {
    const { root } = installStubDom()
    const abort = new AbortController()
    const mire = placeFinds({ size: 2048, heightAt: () => 0, geckoRaves: [{ kind: 'cave', x: 210, y: 0, z: 0 }] })
    const crowd = Array.from({ length: 8 }, (_, x) => ({ ...SAMPLE_FINDS[0], x, name: 'Mire geckos' }))
    for (const query of ['gecko', 'rave']) {
      expect(searchFinds([...crowd, ...mire], query, { x: 0, z: 0 }, 2048, 6)[0]).toBe(mire[0])
    }
    const pick = vi.fn()
    const source = makeSource({ finds: [...crowd, ...mire], onPick: pick })
    const spotlight = new LobbySpotlight(root as unknown as HTMLElement, abort.signal, {
      settings: () => [], savedWorlds: () => [], publicResults: async () => [], worldFinder: () => source,
    })
    const dialog = spotlight.element as unknown as FakeEl
    const show = () => spotlight.show(root as unknown as HTMLElement)
    show()
    const first = dialog.querySelectorAll('.finder-cat-item').find(item => !item.hidden)!
    expect(first.dataset.category).toBe('gatherings')
    expect(first.querySelector('.finder-cat-sub')!.textContent).toMatch(/^Gecko Rave .* E$/)
    const enter = () => first.querySelector('.finder-cat')!.click()
    enter()
    expect(dialog.dataset.category).toBe('gatherings')
    expect(dialog.querySelector('.spotlight-category')!.textContent).toBe('Gatherings')
    const back = dialog.querySelector('.finder-back')!
    expect(back.focus).toHaveBeenCalled()
    back.click()
    expect(dialog.dataset.category).toBeUndefined()
    expect(dialog.querySelector('.finder-categories')!.hidden).toBe(false)
    enter()
    dialog.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }))
    expect(spotlight.open).toBe(false)
    show()
    expect(dialog.dataset.category).toBeUndefined()
    enter()
    dialog.querySelector('.finder-row')!.click()
    expect(pick).toHaveBeenCalledWith(mire[0])
    expect(spotlight.open).toBe(false)
    abort.abort()
  })

  it('routes to the actual hearth, town, port and choir centres nearest first across the seam', () => {
    const places = placeFinds({ size: 2048, heightAt: () => 999, gatheringSites: () => [
      { kind: 'port', x: 800, y: 8, z: 0 }, { kind: 'town', x: -1000, y: 2, z: 0 },
      { kind: 'hearth', x: 600, y: -25, z: 0 }, { kind: 'choir', x: 700, y: 4, z: 0 },
    ] })
    expect(searchFinds(places, 'gathering', { x: 1010, z: 0 }, 2048).map(f => f.name))
      .toEqual(['Town Plaza', 'Spaceport', 'Chime Choir', 'Yeti Campfire'])
    expect(places.find(f => f.name === 'Yeti Campfire')).toMatchObject({ group: 'gathering', y: -25 })
  })

  it('renders In this world below Help & Controls inside Search Mira in play and omits Frame rate cap from Quick settings', () => {
    const { root } = installStubDom()
    const abort = new AbortController()
    const host = new FakeEl('div')
    const opener = new FakeEl('button')
    root.append(host, opener)

    const picked: WorldFind[] = []
    const source = makeSource({ onPick: f => picked.push(f) })
    const masterRow = new FakeEl('div')
    const musicRow = new FakeEl('div')
    const capSelect = new FakeEl('select')

    const spotlight = new LobbySpotlight(host as unknown as HTMLElement, abort.signal, {
      actions: () => [command('help', 'Help & Controls', () => spotlight.showHelp())],
      settings: () => [
        { kind: 'setting', id: 'audio.master', label: 'Master volume', detail: 'Sound', control: masterRow as unknown as HTMLElement, activate: () => {} },
        { kind: 'setting', id: 'audio.music', label: 'Music volume', detail: 'Sound', control: musicRow as unknown as HTMLElement, activate: () => {} },
        { kind: 'setting', id: 'frame-cap', label: 'Frame rate cap', detail: 'Graphics', control: capSelect as unknown as HTMLElement, activate: () => {} },
      ],
      savedWorlds: () => [],
      worldFinder: () => source,
      publicResults: async () => [],
    })

    spotlight.show(opener as unknown as HTMLElement)
    const dialog = spotlight.element as unknown as FakeEl
    const scroll = dialog.querySelector('.lobby-spotlight-scroll')!
    const results = dialog.querySelector('#lobby-spotlight-results')!
    const worldSection = dialog.querySelector('.spotlight-world-finder')!

    // Quick settings contain Master & Music only, never Frame rate cap.
    expect(results.allText()).not.toContain('Frame rate cap')
    expect(results.allText()).toContain('Help & Controls')
    expect(results.children[0].children.length).toBe(3) // heading + Master + Music

    // In this world sits directly after results (below Help & Controls) with stylized SVG silhouette rows.
    expect(worldSection.hidden).toBe(false)
    expect(scroll.children.indexOf(worldSection)).toBeGreaterThan(scroll.children.indexOf(results))
    const creaturesBtn = worldSection.querySelector('button.finder-cat[data-chip="creatures"]')!
    expect(creaturesBtn).not.toBeNull()
    expect(creaturesBtn.innerHTML).toContain('svg class="finder-silhouette"')

    // Drilling into Creatures shows the full-card drill-down view (nearest Yeti first) and picking Yeti closes Find.
    creaturesBtn.click()
    expect(dialog.dataset.category).toBe('creatures')
    expect(dialog.querySelector('.spotlight-category')!.textContent).toBe('Creatures')
    const drill = worldSection.querySelector('.finder-drill')!
    expect(drill.hidden).toBe(false)
    expect(worldSection.querySelector('.finder-categories')!.hidden).toBe(true)
    const drillRows = drill.querySelectorAll('.finder-row')
    expect(drillRows.map(r => r.querySelector('.finder-name')?.textContent)).toEqual(['Yeti', 'Arctic Fox'])
    drillRows[0].click()
    expect(picked.map(f => f.name)).toEqual(['Yeti'])
    expect(spotlight.open).toBe(false)

    // Reopening and typing "frame rate cap" still finds Frame rate cap via search while hiding browse categories.
    spotlight.show(opener as unknown as HTMLElement)
    const input = dialog.querySelector('input')!
    input.value = 'frame rate cap'
    input.dispatchEvent(new Event('input'))
    expect(worldSection.hidden).toBe(true)
    expect(results.allText()).toContain('Frame rate cap')
    abort.abort()
  })
})
