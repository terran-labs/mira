// Invariants of Report a bug (src/ui/report) and screenshot delivery (src/ui/screenshot). Each names the bug a player would hit.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DISCORD_BUDGET, DISCORD_LIMIT, GITHUB_URL_LIMIT, discordMessage, displayVehicles, githubIssueUrl, sanitizeReport } from '../../src/ui/report/reportText'
import { reportSheetHtml } from '../../src/ui/report/sheetHtml'
import { ReportSheet } from '../../src/ui/report/ReportSheet'
import { copyShotToClipboard, deliverShot } from '../../src/ui/screenshot'

const ROOM = 'Secret-Garage', NAME = 'Quillfeather', CHAT = 'meet me behind the volcano at nine'
/** A worst case: a real report's shape, 400 long lines, with the room, name and chat planted in it. */
const report = [
  'Mira diagnostics v2', 'Version: v26.11.2405', 'Browser: Chrome 142', 'OS: macOS (as reported by the browser)', 'Device class: Desktop',
  'Screen: 1960 × 1300 CSS px; DPR 2', 'Renderer: WebGPU; reason: default', 'World: Zansaeth, biome Badlands', 'Play: buggy-syn3h, 12 bots (buggy 2, buggy-syn3h 4, jet 6)',
  `Room connection: connected to wss://mira.cc/room?room=${ROOM}&name=${NAME}#x, drops 0`,
  `Address https://mira.cc/?room=${ROOM}&world=abc123 last chat "${CHAT}" from ${NAME}`,
  '```', ...Array.from({ length: 400 }, (_, i) => `Long frame ${i}: ` + 'x'.repeat(180)),
].join('\n')
const clean = displayVehicles(sanitizeReport(report, { room: ROOM, names: [NAME, 'Ada'], chat: [CHAT] }), { 'buggy-syn3h': 'Buggy', jet: 'Jet' })
const longest = 'z'.repeat(1000)

class FakeClassList {
  private readonly set = new Set<string>()
  add(...tokens: string[]): void { for (const t of tokens) if (t) this.set.add(t) }
  remove(...tokens: string[]): void { for (const t of tokens) this.set.delete(t) }
  contains(token: string): boolean { return this.set.has(token) }
}

class FakeElement {
  className = ''
  classList = new FakeClassList()
  parentElement: FakeElement | null = null
  open = false
  value = ''
  textContent = ''
  scrollTop = 0
  src = ''
  style: Record<string, string> = {}
  attrs = new Map<string, string>()
  isConnected = true
  private _html = ''
  private children = new Map<string, FakeElement>()
  private listeners = new Map<string, Array<(event: unknown) => void>>()
  constructor(readonly tagName = 'DIV') {}
  set innerHTML(html: string) {
    this._html = html
    if (this.tagName === 'DIALOG') {
      for (const selector of [
        '.report-close', '.report-save', '.report-discord', '.report-github',
        '.report-what', '.report-text', '.report-status', '.report-how',
        '.report-body', 'h2', '.report-thumb',
      ]) {
        const child = new FakeElement(selector.startsWith('.report-what') ? 'INPUT' : 'DIV')
        child.parentElement = this
        this.children.set(selector, child)
      }
    }
  }
  get innerHTML(): string { return this._html }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value) }
  removeAttribute(name: string): void { this.attrs.delete(name); if (name === 'src') this.src = '' }
  closest(): FakeElement | null { return null }
  focus(): void {}
  append(...nodes: FakeElement[]): void { for (const n of nodes) n.parentElement = this }
  remove(): void { this.parentElement = null }
  click(): void { this.dispatch('click') }
  showModal(): void { this.open = true }
  close(): void { this.open = false }
  querySelector(selector: string): FakeElement | null { return this.children.get(selector) ?? null }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn({ preventDefault() {}, ...event })
  }
}

class FakeClipboardItem {
  constructor(readonly items: Record<string, Blob>) {}
}

function mountReportTestEnv(options: {
  writeClipboard?: (items: unknown[]) => Promise<void>
  native?: { saveImage?: (base64: string, name: string) => boolean; openExternal?: (url: string) => boolean }
  share?: ((data: { files?: File[] }) => Promise<void>) | null
} = {}) {
  const openCalls: Array<{ url: string; target?: string; features?: string }> = []
  const parent = new FakeElement('DIV')
  const links: Array<{ href: string; download: string }> = []
  const windowObj = {
    open(url: string, target?: string, features?: string) {
      openCalls.push({ url, target, features })
      return null
    },
    MiraNative: options.native,
  }
  const navigatorObj: Record<string, unknown> = {
    clipboard: options.writeClipboard ? { write: options.writeClipboard } : undefined,
  }
  if (options.share) {
    navigatorObj.share = options.share
    navigatorObj.canShare = ({ files }: { files?: File[] }) => Boolean(files?.length)
  }
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('ClipboardItem', FakeClipboardItem)
  vi.stubGlobal('window', windowObj)
  vi.stubGlobal('navigator', navigatorObj)
  vi.stubGlobal('location', { hostname: 'beta.mira.cc' })
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:shot', revokeObjectURL: () => {} })
  vi.stubGlobal('document', {
    activeElement: null,
    body: {
      append(node: FakeElement & { href?: string; download?: string }) {
        links.push({ href: node.href ?? '', download: node.download ?? '' })
      },
    },
    createElement(tag: string) {
      if (tag === 'dialog') return new FakeElement('DIALOG')
      return new FakeElement(tag.toUpperCase())
    },
  })
  return { parent, openCalls, links }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('report a bug', () => {
  it('names vehicles as players see them, never by internal id or the old product name', () => {
    for (const out of [discordMessage({ sentence: '', report: clean }), new URL(githubIssueUrl({ sentence: '', report: clean })).searchParams.get('body')!]) {
      expect(out).not.toMatch(/syn3h/i) // rename-keep: checks the old name never appears
      expect(out).toContain('Play: Buggy, 12 bots (Buggy 6, Jet 6)')
    }
  })
  it('marks a beta build as beta without duplicating (beta) when Version already includes it', () => {
    expect(discordMessage({ sentence: '', report: clean, host: 'beta.mira.cc' })).toContain('Mira v26.11.2405 (beta)')
    expect(discordMessage({ sentence: '', report: clean, host: 'mira.cc' })).not.toContain('(beta)')
    const withBetaVersion = clean.replace('Version: v26.11.2405', 'Version: v26.12.600 (beta)')
    const msg = discordMessage({ sentence: '', report: withBetaVersion, host: 'beta.mira.cc' })
    expect(msg).toContain('Mira v26.12.600 (beta)')
    expect(msg).not.toContain('(beta) (beta)')
  })
  it('keeps the Discord message under the limit, or Discord refuses the paste', () => {
    for (const sentence of ['', 'my buggy fell through the ground', longest]) {
      const message = discordMessage({ sentence, report: clean })
      expect(message.length).toBeLessThan(DISCORD_LIMIT)
      // A short post reads at a glance in the channel; the long timings stay for GitHub.
      expect(message.length).toBeLessThanOrEqual(DISCORD_BUDGET)
      expect(message).not.toContain('Long frame')
      expect(message).toContain('Version: v26.11.2405')
      // An unbalanced fence would swallow the rest of the channel's formatting.
      expect(message.split('```').length % 2).toBe(1)
    }
  })
  it('never leaks a query string, the room, the player name or chat into either output', () => {
    for (const out of [discordMessage({ sentence: 'it broke', report: clean }), decodeURIComponent(githubIssueUrl({ sentence: 'it broke', report: clean }))]) {
      expect(out).not.toMatch(/\?room=|&world=|&name=/)
      expect(out.toLowerCase()).not.toContain(ROOM.toLowerCase())
      expect(out).not.toContain(NAME)
      expect(out).not.toContain(CHAT)
    }
  })
  it('keeps the GitHub address within the limit, or GitHub answers 414 instead of an issue', () => {
    for (const sentence of ['', 'the jet spins', longest]) {
      const url = githubIssueUrl({ sentence, report: clean })
      expect(url.length).toBeLessThanOrEqual(GITHUB_URL_LIMIT)
      const params = new URL(url).searchParams
      expect(url.startsWith('https://github.com/terran-labs/mira/issues/new?')).toBe(true)
      expect(params.get('title')).toMatch(/^Bug/)
      expect(params.get('body')).toContain('Version: v26.11.2405')
    }
  })
  it('puts every sheet action in the tab order, or a keyboard player cannot report', () => {
    const host = reportSheetHtml()
    const controls = [...host.matchAll(/<(button|input|a)\b[^>]*>/g)].map(m => m[0])
    for (const action of ['report-save', 'report-discord', 'report-github', 'report-close', 'report-what'])
      expect(controls.some(c => c.includes(action))).toBe(true)
    for (const control of controls) {
      expect(control).not.toMatch(/tabindex="-1"|\sdisabled|\shidden|aria-hidden="true"/)
      if (control.startsWith('<a')) expect(control).toMatch(/href=/)
    }
  })

  it('copies a PNG screenshot to the clipboard and returns false gracefully when unsupported or rejected', async () => {
    const written: unknown[] = []
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    vi.stubGlobal('navigator', {
      clipboard: {
        write: async (items: unknown[]) => { written.push(...items) },
      },
    })
    const blob = new Blob(['pngbytes'], { type: 'image/png' })
    expect(await copyShotToClipboard(blob)).toBe(true)
    expect(written).toHaveLength(1)
    expect((written[0] as FakeClipboardItem).items['image/png']).toBe(blob)

    vi.stubGlobal('navigator', {
      clipboard: {
        write: async () => { throw new Error('NotAllowedError') },
      },
    })
    expect(await copyShotToClipboard(blob)).toBe(false)

    vi.stubGlobal('navigator', {})
    expect(await copyShotToClipboard(blob)).toBe(false)
  })

  it('uses MiraNative.saveImage when Web Share is absent (Android WebView)', async () => {
    const saved: Array<{ base64: string; name: string }> = []
    mountReportTestEnv({
      native: {
        saveImage: (base64, name) => { saved.push({ base64, name }); return true },
      },
    })
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
    const result = await deliverShot(blob, 'mira-test.png', true)
    expect(result).toEqual({ outcome: 'saved', file: null })
    expect(saved).toEqual([{ base64: 'iVBORw==', name: 'mira-test.png' }])
  })

  it('copies the PNG, saves natively, and waits before launching MiraNative.openExternal in the Android shell', async () => {
    const events: string[] = []
    let releaseClipboard!: () => void
    const clipboardReady = new Promise<void>(resolve => { releaseClipboard = resolve })
    const { parent, openCalls } = mountReportTestEnv({
      writeClipboard: async () => {
        events.push('clipboard:start')
        await clipboardReady
        events.push('clipboard:done')
      },
      native: {
        saveImage: (_b64, name) => {
          events.push(`native:save:${name}`)
          return true
        },
        openExternal: url => {
          events.push(`native:open:${url.split('?')[0]}`)
          return true
        },
      },
    })
    const shot = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
    const ac = new AbortController()
    const sheet = new ReportSheet(parent as unknown as HTMLElement, {
      capture: async () => shot,
      report: () => report,
      secrets: () => ({}),
      fileName: () => 'mira-shot.png',
      touch: () => true,
      closed: () => {},
    }, ac.signal)
    await sheet.open()
    sheet.element.querySelector<HTMLElement>('.report-github')!.click()
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(events.some(e => e.startsWith('clipboard:start'))).toBe(true)
    expect(events.some(e => e.startsWith('native:save:mira-shot.png'))).toBe(true)
    expect(events.some(e => e.startsWith('native:open:'))).toBe(false)

    releaseClipboard()
    await new Promise(resolve => setTimeout(resolve, 15))
    const openIdx = events.findIndex(e => e.startsWith('native:open:'))
    expect(openIdx).toBeGreaterThan(events.indexOf('clipboard:done'))
    expect(openIdx).toBeGreaterThan(events.indexOf('native:save:mira-shot.png'))
    expect(openCalls).toHaveLength(0)
    expect(sheet.element.querySelector('.report-status')!.textContent).toBe('Picture copied. Paste it into the issue, then Submit.')
    ac.abort()
  })

  it('calls window.open synchronously in a standard browser and reports fallback status when clipboard fails', async () => {
    const { parent, openCalls, links } = mountReportTestEnv({
      writeClipboard: async () => { throw new Error('blocked') },
    })
    const shot = new Blob(['png'], { type: 'image/png' })
    const ac = new AbortController()
    const sheet = new ReportSheet(parent as unknown as HTMLElement, {
      capture: async () => shot,
      report: () => report,
      secrets: () => ({}),
      fileName: () => 'mira-desktop.png',
      touch: () => false,
      closed: () => {},
    }, ac.signal)
    await sheet.open()
    sheet.element.querySelector<HTMLElement>('.report-github')!.click()
    // Standard browser must invoke window.open synchronously on tap so popup blockers allow it.
    expect(openCalls).toHaveLength(1)
    expect(openCalls[0].url.startsWith('https://github.com/terran-labs/mira/issues/new?')).toBe(true)
    expect(links).toHaveLength(1)
    expect(links[0].download).toBe('mira-desktop.png')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(sheet.element.querySelector('.report-status')!.textContent).toBe('Attach or drag the saved picture into the issue, then Submit.')
    ac.abort()
  })
})
