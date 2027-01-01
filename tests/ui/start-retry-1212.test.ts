/**
 * A file of the start that does not arrive (#1212). Bug caught: a player who opened Mira while a
 * release was going out asked for a file only the other version had, and was left on a black page
 * with no word and no second try. The page's own script answers it, because the game's code may be
 * what is missing. Also caught: a page that loads itself again and again, one that gives up its
 * place for the browser's offline page, and one that reloads under somebody who is playing. And
 * one led astray by a script that is not the game's: Cloudflare adds its own to the live pages, and
 * ad blockers refuse it.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('mira.startRetry')) ?? ''

const LATER = 'https://mira.test/assets/grove-LATER.js'
const ANALYTICS = 'https://static.cloudflareinsights.com/beacon.min.js/v1'
type Answer = number | 'none' | 'silence' | 'html'
interface Page { reloads: number; line(): string | null; button(): { textContent: string; click(): void } | undefined; startFileFails(): Promise<void>; analyticsFails(): Promise<void>; laterFileFails(): Promise<void> }

/** One load of index.html as the live site sends it. `answer` is the server: a status for an address, no answer, or a request that never ends. `blocker`: the player's browser refuses the analytics script. */
function open(o: { store: Map<string, string> | null; answer: (url: string) => Answer; version?: string; playing?: boolean; blocker?: boolean }): Page {
  const entry = { tagName: 'SCRIPT', src: `https://mira.test/assets/index-${o.version ?? 'A'}.js`, rel: '' }
  const chunk = { tagName: 'LINK', rel: 'modulepreload', href: `https://mira.test/assets/three-${o.version ?? 'A'}.js` }
  const analytics = { tagName: 'SCRIPT', src: ANALYTICS, rel: '' }
  const listeners = new Map<string, ((event: unknown) => void)[]>()
  const on = (type: string, listener: (event: unknown) => void) => { listeners.set(type, [...listeners.get(type) ?? [], listener]) }
  const status = { textContent: 'Counting wheels.', setAttribute() {}, removeAttribute() {} }
  const buttons: { textContent: string; click(): void }[] = []
  const element = () => {
    const pressed: (() => void)[] = []
    return {
      textContent: '', type: '', className: '', focus() {},
      set innerHTML(markup: string) { this.textContent = markup.replace(/<[^>]*>/g, '') },
      addEventListener: (_: string, f: () => void) => { pressed.push(f) }, click: () => pressed.forEach(f => f()),
    }
  }
  const shell = { classList: { contains: (name: string) => name === 'is-playing' && Boolean(o.playing) } }
  let running = false
  const document = {
    documentElement: { dataset: { boot: o.playing ? 'done' : 'loading' } as Record<string, string> }, readyState: 'complete', addEventListener() {}, createElement: element,
    querySelectorAll: () => [entry, chunk, analytics],
    querySelector: (what: string) => what === '.boot-status' ? status : what === '.mira-shell' ? shell
      : what === '.boot-veil' ? { appendChild: (b: ReturnType<typeof element>) => { buttons.push(b) } } : what === '.mira-loading' && running ? {} : null,
  }
  const refused = () => { throw new Error('storage refused') }
  const sessionStorage = o.store ? { getItem: (k: string) => o.store!.get(k) ?? null, setItem: (k: string, v: string) => { o.store!.set(k, v) } } : { getItem: refused, setItem: refused }
  const page: Page = {
    reloads: 0,
    line: () => status.textContent === 'Counting wheels.' ? null : status.textContent,
    button: () => buttons.at(-1),
    async startFileFails() { for (const target of [chunk, entry]) for (const f of listeners.get('error') ?? []) f({ target }); await vi.advanceTimersByTimeAsync(50_000) },
    async analyticsFails() { for (const f of listeners.get('error') ?? []) f({ target: analytics }); await vi.advanceTimersByTimeAsync(50_000) },
    async laterFileFails() {
      running = true
      for (const f of listeners.get('vite:preloadError') ?? []) f({ payload: new Error(`Failed to fetch dynamically imported module: ${LATER}`) })
      await vi.advanceTimersByTimeAsync(60_000)
    },
  }
  const fetch = async (url: string) => {
    const answer = url === ANALYTICS ? o.blocker ? 'none' : 200 : o.answer(url)
    if (answer === 'silence') return new Promise(() => {})
    if (answer === 'none') throw new TypeError('Failed to fetch')
    const status = answer === 'html' ? 200 : answer
    return { ok: status === 200, status, headers: new Headers({ 'Content-Type': answer === 'html' ? 'text/html; charset=utf-8' : 'text/javascript' }) }
  }
  new Function('document', 'window', 'sessionStorage', 'location', 'fetch', script)(document, { addEventListener: on }, sessionStorage, { origin: 'https://mira.test', reload: () => { page.reloads++ } }, fetch)
  return page
}
const gone = (part: string) => (url: string): Answer => url.includes(part) ? 404 : 200

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a start file that does not arrive', () => {
  it('loads the page again once, then says so and offers Reload, and never loads it a third time by itself', async () => {
    const store = new Map<string, string>()
    const first = open({ store, answer: gone('three-A') })
    await first.startFileFails()
    expect(first.reloads).toBe(1); expect(first.button()).toBeUndefined()

    const second = open({ store, answer: gone('three-A') })
    await second.startFileFails()
    expect(second.reloads).toBe(0)
    expect(second.line()).toMatch(/reload/i); expect(second.button()?.textContent).toBe('Reload')
    second.button()!.click()
    expect(second.reloads).toBe(1)
  })
  it('stays and offers Reload when nothing answers, rather than leave for the browser’s offline page', async () => {
    const page = open({ store: new Map(), answer: () => 'none' })
    await page.startFileFails()
    expect(page.reloads).toBe(0); expect(page.button()?.textContent).toBe('Reload')
  })
  it('says so before the veil lifts by itself, after a minute, when the server never ends its answer', async () => {
    const page = open({ store: new Map(), answer: () => 'silence' })
    await page.startFileFails()
    expect(page.reloads).toBe(0); expect(page.button()?.textContent).toBe('Reload')
  })
  it('stays and offers Reload when the server is in trouble, rather than leave for its error page', async () => {
    const page = open({ store: new Map(), answer: () => 503 })
    await page.startFileFails()
    expect(page.reloads).toBe(0); expect(page.button()?.textContent).toBe('Reload')
  })
  it('counts a file the server says is gone, even when it never answers about another', async () => {
    const page = open({ store: new Map(), answer: url => url.includes('three-A') ? 404 : 'silence' })
    await page.startFileFails()
    expect(page.reloads).toBe(1)
  })
  it('still helps where an ad blocker refuses the analytics script', async () => {
    const page = open({ store: new Map(), answer: gone('three-A'), blocker: true })
    await page.startFileFails()
    expect(page.reloads).toBe(1)
  })
  it('leaves the game alone when the analytics script is all that is missing', async () => {
    const page = open({ store: new Map(), answer: () => 200, blocker: true })
    await page.analyticsFails()
    expect(page.reloads).toBe(0); expect(page.line()).toBeNull(); expect(page.button()).toBeUndefined()
  })
  it('never reloads by itself where the tab cannot remember that it did', async () => {
    const page = open({ store: null, answer: gone('three-A') })
    await page.startFileFails()
    expect(page.reloads).toBe(0); expect(page.button()?.textContent).toBe('Reload')
  })
  it('does not loop between two versions while a release goes out, and helps the same tab again at a later release', async () => {
    const store = new Map<string, string>()
    await open({ store, answer: gone('three-A') }).startFileFails()
    const other = open({ store, answer: gone('three-B'), version: 'B' })
    await other.startFileFails()
    expect(other.reloads).toBe(0)
    vi.advanceTimersByTime(24 * 3_600_000)
    const same = open({ store, answer: gone('three-A') }), later = open({ store, answer: gone('three-C'), version: 'C' })
    await same.startFileFails(); await later.startFileFails()
    expect(same.reloads).toBe(0); expect(later.reloads).toBe(1)
  })
})

describe('a file asked for later, on entering a world', () => {
  it('recognises a successful HTML fallback for a missing module only before play', async () => {
    const store = new Map<string, string>()
    const answer = (url: string) => url === LATER ? 'html' as const : 200
    for (const [playing, reloads] of [[true, 0], [false, 1], [false, 0]] as const) {
      const page = open({ store, playing, answer })
      await page.laterFileFails()
      expect(page.reloads).toBe(reloads)
    }
  })
  it('loads the page again once when the server no longer has it, and then leaves it to the game', async () => {
    const store = new Map<string, string>()
    const first = open({ store, answer: gone('LATER') })
    await first.laterFileFails()
    expect(first.reloads).toBe(1)
    const second = open({ store, answer: gone('LATER') })
    await second.laterFileFails()
    expect(second.reloads).toBe(0); expect(second.line()).toBeNull(); expect(second.button()).toBeUndefined()
  })
  it('never reloads under somebody who is playing, or for a file that is still there', async () => {
    const playing = open({ store: new Map(), answer: gone('LATER'), playing: true })
    await playing.laterFileFails()
    const dropped = open({ store: new Map(), answer: () => 200 })
    await dropped.laterFileFails()
    expect(playing.reloads).toBe(0); expect(dropped.reloads).toBe(0)
  })
})
