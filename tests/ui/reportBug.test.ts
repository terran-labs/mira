// Invariants of Report a bug (src/ui/report) and screenshot delivery (src/ui/screenshot). Each names the bug a player would hit.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DISCORD_BUDGET, DISCORD_LIMIT, GITHUB_URL_LIMIT, discordMessage, displayVehicles, githubIssueUrl, sanitizeReport } from '../../src/ui/report/reportText'
import { reportSheetHtml } from '../../src/ui/report/sheetHtml'
import { ReportSheet } from '../../src/ui/report/ReportSheet'
import { copyShotToClipboard, deliverShot, deliverShotFromGesture, openExternalUrl, saveShotNatively } from '../../src/ui/screenshot'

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
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') this.textContent += node
      else {
        node.parentElement = this
        this.children.set(node.tagName.toLowerCase(), node)
      }
    }
  }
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
  native?: { saveImage?: (base64: string, name: string) => boolean | Promise<boolean>; copyImage?: (base64: string) => boolean | Promise<boolean>; openExternal?: (url: string) => boolean | Promise<boolean> }
  userAgent?: string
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
    userAgent: options.userAgent,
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

async function openReport(parent: FakeElement, touch = true) {
  const controller = new AbortController()
  const sheet = new ReportSheet(parent as unknown as HTMLElement, {
    capture: async () => new Blob(['png'], { type: 'image/png' }),
    report: () => 'Version: v26.12.799 (beta)',
    secrets: () => ({}),
    fileName: () => 'mira-report.png',
    touch: () => touch,
    closed() {},
  }, controller.signal)
  await sheet.open()
  return { sheet, controller, github: sheet.element.querySelector<HTMLElement>('.report-github')! }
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

  it.each([false, true])('opens GitHub within the tap when clipboard fails in an ordinary browser (touch=%s)', async touch => {
    const { parent, openCalls, links } = mountReportTestEnv({
      writeClipboard: async () => { throw new Error('blocked') },
    })
    const { sheet, github, controller } = await openReport(parent, touch)
    github.click()
    // Standard browser must invoke window.open synchronously on tap so popup blockers allow it.
    expect(openCalls).toHaveLength(1)
    expect(openCalls[0].url.startsWith('https://github.com/terran-labs/mira/issues/new?')).toBe(true)
    expect(links.map(link => link.download)).toEqual(touch ? [] : ['mira-report.png'])
    await vi.waitFor(() => expect(sheet.element.querySelector('.report-status')!.textContent)
      .toBe(touch ? 'Save the picture, then attach it to the issue.' : 'Attach the picture from Downloads when it finishes, then Submit.'))
    controller.abort()
  })

  it('invokes Android methods on their bridge object so the native method can access its receiver', async () => {
    const native = {
      saveImage() { return this === native },
      openExternal() { return this === native },
    }
    const { openCalls } = mountReportTestEnv({ native })
    expect(await saveShotNatively(new Blob(['png'], { type: 'image/png' }), 'mira.png')).toBe(true)
    expect(await openExternalUrl('https://github.com/terran-labs/mira/issues/new')).toBe(true)
    expect(openCalls).toEqual([])
  })

  it.each(['declined', 'threw', 'stalled'])('offers the same issue link when the native opener %s', async failure => {
    vi.useFakeTimers()
    const openExternal = vi.fn((_url: string) => {
      if (failure === 'threw') throw new Error('No activity')
      return failure === 'stalled' ? new Promise<boolean>(() => {}) : Promise.resolve(false)
    })
    const { parent, openCalls } = mountReportTestEnv({ native: { openExternal } })
    const { sheet, github, controller } = await openReport(parent)
    github.click()
    await vi.runAllTimersAsync()
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(openCalls).toHaveLength(0)
    const link = sheet.element.querySelector('.report-status')!.querySelector('a')!
    expect(link.href).toBe(openExternal.mock.calls[0][0])
    expect(new URL(link.href).pathname).toBe('/terran-labs/mira/issues/new')
    controller.abort()
  })

  it('opens one issue after the Android clipboard times out, even after two taps', async () => {
    vi.useFakeTimers()
    const openExternal = vi.fn(() => true)
    let releaseClipboard!: () => void
    const pending = new Promise<void>(resolve => { releaseClipboard = resolve })
    const { parent } = mountReportTestEnv({ native: { openExternal, saveImage: () => true }, writeClipboard: () => pending })
    const { sheet, github, controller } = await openReport(parent)
    github.click()
    github.click()
    expect(openExternal).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(sheet.element.querySelector('.report-status')!.textContent).toMatch(/attach/i)
    releaseClipboard()
    await vi.runAllTimersAsync()
    expect(openExternal).toHaveBeenCalledTimes(1)
    controller.abort()
  })

  it('waits for the gallery write on a pointer-driven Android device', async () => {
    vi.useFakeTimers()
    const openExternal = vi.fn(() => true)
    let finishSave!: (ok: boolean) => void
    const save = new Promise<boolean>(resolve => { finishSave = resolve })
    const saveImage = vi.fn(() => save)
    const { parent, links } = mountReportTestEnv({ native: { openExternal, saveImage } })
    const { github, controller } = await openReport(parent, false)
    github.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(saveImage).toHaveBeenCalledOnce()
    expect(openExternal).not.toHaveBeenCalled()
    finishSave(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(openExternal).toHaveBeenCalledOnce()
    expect(links).toHaveLength(0)
    controller.abort()
  })

  it.each(['close', 'reopen', 'abort'])('cancels a pending Android handoff on %s', async action => {
    vi.useFakeTimers()
    const openExternal = vi.fn(() => true)
    const { parent, openCalls } = mountReportTestEnv({
      native: { openExternal }, writeClipboard: () => new Promise(() => {}),
    })
    const { sheet, github, controller } = await openReport(parent)
    github.click()
    if (action === 'abort') controller.abort()
    else {
      sheet.close()
      if (action === 'reopen') await sheet.open()
    }
    await vi.runAllTimersAsync()
    expect(openExternal).not.toHaveBeenCalled()
    expect(openCalls).toHaveLength(0)
    controller.abort()
  })

  it('reports an Android gallery failure rather than claiming a blob download saved the image', async () => {
    const { parent, links } = mountReportTestEnv({ native: { saveImage: async () => false, openExternal: () => true } })
    const { sheet, controller } = await openReport(parent)
    sheet.element.querySelector<HTMLElement>('.report-save')!.click()
    await vi.waitFor(() => expect(sheet.element.querySelector('.report-status')!.textContent).toMatch(/could not|couldn't|failed|unable/i))
    expect(links).toHaveLength(0)
    controller.abort()
  })

  it('requests the same PNG on clipboard and download even if Web Share is available in Android Chrome', async () => {
    const blob = new Blob(['image'], { type: 'image/png' })
    const share = vi.fn()
    const writeClipboard = vi.fn(async (items: unknown[]) => {
      expect.soft(await (items[0] as FakeClipboardItem).items['image/png']).toBe(blob)
    })
    const { links } = mountReportTestEnv({ userAgent: 'Mozilla/5.0 (Linux; Android 16)', writeClipboard, share })
    let finish!: (png: Blob) => void
    const capture = new Promise<Blob>(resolve => { finish = resolve })
    const result = deliverShotFromGesture(capture, 'mira.png', true)
    expect(writeClipboard).toHaveBeenCalledOnce()
    expect(links).toHaveLength(0)
    finish(blob)
    expect(await result).toEqual({ outcome: 'download-requested', file: null, copied: true })
    expect(links.map(link => link.download)).toEqual(['mira.png'])
    expect(share).not.toHaveBeenCalled()
  })

  it('tries native image clipboard even when browser copying and native saving fail', async () => {
    const saveImage = vi.fn(() => false)
    const copyImage = vi.fn(() => true)
    mountReportTestEnv({ native: { saveImage, copyImage }, writeClipboard: async () => { throw new Error('denied') } })
    const blob = new Blob(['image'], { type: 'image/png' })
    expect(await deliverShotFromGesture(Promise.resolve(blob), 'mira.png', true)).toEqual({ outcome: 'failed', file: null, copied: true })
    expect(saveImage).toHaveBeenCalledWith('aW1hZ2U=', 'mira.png')
    expect(copyImage).toHaveBeenCalledWith('aW1hZ2U=')
  })

  it('reports a confirmed native save when image clipboard is denied on Report Save', async () => {
    const saveImage = vi.fn(() => true)
    const copyImage = vi.fn(() => false)
    const share = vi.fn()
    const { parent, links } = mountReportTestEnv({ native: { saveImage, copyImage }, share })
    const { sheet, controller } = await openReport(parent)
    sheet.element.querySelector<HTMLElement>('.report-save')!.click()
    await vi.waitFor(() => expect(sheet.element.querySelector('.report-status')!.textContent)
      .toBe('Picture saved. Image could not be copied.'))
    expect(saveImage).toHaveBeenCalledOnce()
    expect(copyImage).toHaveBeenCalledOnce()
    expect(links).toHaveLength(0)
    expect(share).not.toHaveBeenCalled()
    controller.abort()
  })

  it('reports an unconfirmed native write without sending a second copy to sharing', async () => {
    vi.useFakeTimers()
    const saveImage = vi.fn(() => new Promise<boolean>(() => {}))
    const share = vi.fn()
    mountReportTestEnv({ native: { saveImage }, share })
    const delivery = deliverShot(new Blob(['png'], { type: 'image/png' }), 'mira.png', true)
    await vi.runAllTimersAsync()
    expect(await delivery).toEqual({ outcome: 'save-unconfirmed', file: null })
    expect(saveImage).toHaveBeenCalledOnce()
    expect(share).not.toHaveBeenCalled()
  })

  it('keeps the native bridge byte limit without attempting a partial save', async () => {
    const saveImage = vi.fn(() => true)
    mountReportTestEnv({ native: { saveImage } })
    const blob = new Blob(['png'], { type: 'image/png' })
    Object.defineProperty(blob, 'size', { value: 27_000_001 })
    expect(await saveShotNatively(blob, 'mira.png')).toBe(false)
    expect(saveImage).not.toHaveBeenCalled()
  })

  it('does not report a download when the Android WebView image bridge is missing', async () => {
    const { links } = mountReportTestEnv({ userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel; wv) AppleWebKit/537.36' })
    const result = await deliverShot(new Blob(['png'], { type: 'image/png' }), 'mira.png', true)
    expect(result).toEqual({ outcome: 'failed', file: null })
    expect(links).toHaveLength(0)
  })

  it('moves focus to Post in Discord when pressing Enter in What happened even under a later window capture gate', async () => {
    const captureListeners: Array<(e: Record<string, unknown>) => void> = []
    const { parent } = mountReportTestEnv()
    ;(window as unknown as { addEventListener: (type: string, fn: (e: Record<string, unknown>) => void, opts?: { capture?: boolean }) => void }).addEventListener =
      (type, fn, opts) => { if (type === 'keydown' && opts?.capture) captureListeners.push(fn) }
    const { sheet, controller } = await openReport(parent)
    // Simulate Shell's later capture-phase listener calling stopImmediatePropagation()
    captureListeners.push(e => { (e as { stopped?: boolean }).stopped = true })
    const what = sheet.element.querySelector<HTMLElement>('.report-what')!
    const discord = sheet.element.querySelector<HTMLElement>('.report-discord')!
    const focusSpy = vi.spyOn(discord, 'focus')
    let prevented = false
    const event = { key: 'Enter', target: what, defaultPrevented: false, preventDefault() { prevented = true; this.defaultPrevented = true } }
    for (const listener of captureListeners) {
      listener(event)
      if ((event as { stopped?: boolean }).stopped) break
    }
    expect(prevented).toBe(true)
    expect(focusSpy).toHaveBeenCalledOnce()
    controller.abort()
  })
})
