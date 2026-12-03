import { describe, expect, it, vi } from 'vitest'
import { keepPreviewVariant, mountKeep } from '../../src/ui/keep/keep'
import { mountMobileNudge } from '../../src/ui/keep/mobileNudge'
import { NEWSLETTER_URL } from '../../src/ui/newsletter'
import { NUDGE_DISMISS_KEY, PwaInstallController } from '../../src/ui/pwa/install'

class FakeClassList {
  private readonly set = new Set<string>()
  constructor(private readonly syncAttr: () => void) {}
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
    this.syncAttr()
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
    this.syncAttr()
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.syncAttr()
    return next
  }
  contains(token: string): boolean { return this.set.has(token) }
  setFromString(raw: string): void {
    this.set.clear()
    for (const part of raw.trim().split(/\s+/)) if (part) this.set.add(part)
  }
  toString(): string { return [...this.set].join(' ') }
}

class FakeElement {
  tagName: string
  children: FakeElement[] = []
  childNodes: Array<FakeElement | string> = []
  parentElement: FakeElement | null = null
  attrs = new Map<string, string>()
  dataset: Record<string, string> = {}
  hidden = false
  disabled = false
  type = ''
  value = ''
  style = { cssText: '' }
  private _open = false
  private _text = ''
  private readonly listeners = new Map<string, Array<(e: unknown) => void>>()
  readonly classList: FakeClassList

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    this.classList = new FakeClassList(() => {
      const value = this.classList.toString()
      if (value) this.attrs.set('class', value)
      else this.attrs.delete('class')
    })
  }

  get id(): string { return this.attrs.get('id') ?? '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.classList.toString() }
  set className(v: string) { this.classList.setFromString(v); if (v) this.attrs.set('class', v); else this.attrs.delete('class') }
  get open(): boolean { return this._open }
  set open(v: boolean) {
    this._open = Boolean(v)
    if (this._open) this.attrs.set('open', '')
    else this.attrs.delete('open')
  }
  get childElementCount(): number { return this.children.length }

  get textContent(): string {
    if (this.childNodes.length === 0) return this._text
    return this.childNodes.map(n => (typeof n === 'string' ? n : n.textContent)).join('')
  }
  set textContent(v: string) {
    this.children = []
    this.childNodes = v ? [v] : []
    this._text = v
  }

  set innerHTML(html: string) {
    this.children = []
    this.childNodes = []
    this._text = ''
    const stack: FakeElement[] = [this]
    const tokens = html.matchAll(/<\/?([a-zA-Z0-9:-]+)([^>]*)>|([^<]+)/g)
    for (const m of tokens) {
      const top = stack[stack.length - 1]
      if (m[3] !== undefined) {
        const text = m[3]
        if (text) top.childNodes.push(text)
        continue
      }
      const full = m[0]
      const tag = m[1]
      const rawAttrs = m[2] ?? ''
      if (full.startsWith('</')) {
        if (stack.length > 1) stack.pop()
        continue
      }
      const el = new FakeElement(tag)
      for (const a of rawAttrs.matchAll(/([a-zA-Z0-9:-]+)(?:="([^"]*)")?/g)) {
        el.setAttribute(a[1], a[2] ?? '')
      }
      el.parentElement = top
      top.children.push(el)
      top.childNodes.push(el)
      const selfClosing = full.endsWith('/>') || ['input', 'br', 'hr'].includes(tag.toLowerCase())
      if (!selfClosing) stack.push(el)
    }
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
    if (name === 'class') this.classList.setFromString(value)
    if (name === 'open') this._open = true
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = value
  }
  getAttribute(name: string): string | null {
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      if (camel in this.dataset) return this.dataset[camel]
    }
    return this.attrs.get(name) ?? null
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this.childNodes.push(node)
      } else {
        node.parentElement = this
        this.children.push(node)
        this.childNodes.push(node)
      }
    }
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this.children = []
    this.childNodes = []
    this._text = ''
    this.append(...nodes)
  }

  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter(c => c !== this)
    this.parentElement.childNodes = this.parentElement.childNodes.filter(c => c !== this)
    this.parentElement = null
  }

  addEventListener(type: string, fn: (e: unknown) => void, opts?: { signal?: AbortSignal }): void {
    if (opts?.signal?.aborted) return
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
    opts?.signal?.addEventListener('abort', () => {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter(f => f !== fn))
    }, { once: true })
  }

  dispatchEvent(ev: { type: string }): void {
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev)
  }

  async click(): Promise<void> {
    this.dispatchEvent({ type: 'click' })
    await Promise.resolve()
  }

  select(): void {}

  private matchesSimple(sel: string): boolean {
    if (sel.includes(',')) return sel.split(',').some(part => this.matchesSimple(part.trim()))
    const tagMatch = /^[a-zA-Z0-9]+/.exec(sel)?.[0]
    if (tagMatch && this.tagName !== tagMatch.toUpperCase()) return false
    for (const cls of sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!this.classList.contains(cls[1])) return false
    }
    for (const id of sel.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
      if (this.id !== id[1]) return false
    }
    for (const attr of sel.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
      const actual = this.getAttribute(attr[1])
      if (actual === null) return false
      if (attr[2] !== undefined && actual !== attr[2]) return false
    }
    return true
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector.includes(',')) {
      const seen = new Set<FakeElement>()
      for (const part of selector.split(',')) {
        for (const el of this.querySelectorAll(part.trim())) seen.add(el)
      }
      return [...seen]
    }
    const parts = selector.trim().split(/\s+/).filter(Boolean)
    let roots: FakeElement[] = [this]
    for (const part of parts) {
      const next: FakeElement[] = []
      const seen = new Set<FakeElement>()
      const walk = (node: FakeElement) => {
        for (const child of node.children) {
          if (child.matchesSimple(part) && !seen.has(child)) {
            seen.add(child)
            next.push(child)
          }
          walk(child)
        }
      }
      for (const r of roots) walk(r)
      roots = next
    }
    return roots
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

function withDom(
  opts: { userAgent: string; standalone?: boolean; share?: ReturnType<typeof vi.fn>; writeText?: ReturnType<typeof vi.fn> },
  run: (ctx: { root: FakeElement; winTarget: EventTarget; ctrl: PwaInstallController }) => Promise<void> | void,
) {
  const winTarget = new EventTarget()
  const fakeWin = Object.assign(winTarget, {
    setTimeout,
    clearTimeout,
    matchMedia: (query: string) => ({
      matches: Boolean(opts.standalone && query.includes('standalone')),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  }) as unknown as Window

  const fakeNav = {
    userAgent: opts.userAgent,
    platform: opts.userAgent.includes('iPhone') ? 'iPhone' : 'Linux',
    maxTouchPoints: opts.userAgent.includes('Windows') ? 0 : 5,
    standalone: opts.standalone,
    clipboard: opts.writeText ? { writeText: opts.writeText } : undefined,
    share: opts.share,
  } as unknown as Navigator

  const root = new FakeElement('div')
  vi.stubGlobal('document', {
    body: new FakeElement('body'),
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    execCommand: () => true,
  } as unknown as Document)
  vi.stubGlobal('window', fakeWin)
  vi.stubGlobal('navigator', fakeNav)
  vi.stubGlobal('location', { href: 'https://mira.cc/?planet=alpine' } as Location)

  const ctrl = new PwaInstallController()
  ctrl.init(fakeWin, fakeNav)

  return Promise.resolve(run({ root, winTarget, ctrl })).finally(() => {
    ctrl.dispose()
    vi.unstubAllGlobals()
  })
}

const BANNED_WORD = /\b(fire|fires|fired|firing|shot|shots|hit|hits|dead|died|dies|die|death|deaths|deadly|gun|guns|knocked out)\b|laser|weapon|shoot|kill|eliminat|destroy|destruct|explod|explos/i
const BAD_DASH = /[—–]|--/

describe('Keep Mira sheet', () => {
  it('renders procedural preview stage, iOS Safari cue, newsletter CTA, and zero bitmaps or banned copy', async () => {
    await withDom(
      { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' },
      async ({ root, ctrl }) => {
        const view = mountKeep(root as unknown as HTMLElement, ctrl)
        expect(root.querySelectorAll('img')).toEqual([])
        // The sheet opens straight on the pin card: no intro paragraph above it (#206).
        expect(root.querySelector('.keep-lede')).toBeNull()
        expect(root.querySelector('.keep-preview-stage')).not.toBeNull()
        expect(root.querySelector('.keep-preview-stage svg.keep-app-icon')).not.toBeNull()
        expect(root.querySelectorAll('.keep-benefits li').map(el => el.textContent)).toEqual(['Full screen', '1-tap launch', 'Instant updates'])
        expect(root.querySelector('.keep-safari-cue')?.textContent).toContain('Tap Share in Safari')

        // Switching to Android hides the iOS Safari bottom-bar cue
        await root.querySelector('.keep-tab[data-tab="android"]')!.click()
        expect(root.querySelector('.keep-safari-cue')).toBeNull()

        // Newsletter card carries Community heading, Join our newsletter copy, compact Join newsletter CTA, Discord, and Share Mira
        const newsLink = root.querySelector('.keep-pill-newsletter')!
        expect(newsLink.getAttribute('href')).toBe(NEWSLETTER_URL)
        expect(root.querySelector('#keep-news-heading')?.textContent).toBe('Community')
        expect(root.querySelector('.keep-newsletter-card p')?.textContent).toContain('Join our newsletter')
        expect(newsLink.textContent).toBe('Join newsletter')
        expect(root.querySelector('.keep-pill-share')?.textContent).toBe('Share Mira')

        // QR accordion opens with inline SVG and scan prompt
        const qrFold = root.querySelector('.keep-qr-fold')!
        qrFold.open = true
        qrFold.dispatchEvent({ type: 'toggle' })
        expect(qrFold.querySelector('.keep-qr-hint')?.textContent).toContain('Pin on your phone in 10 seconds')
        expect(qrFold.querySelector('.keep-qr-wrap svg')).not.toBeNull()

        expect(BANNED_WORD.test(root.textContent)).toBe(false)
        expect(BAD_DASH.test(root.textContent)).toBe(false)
        view.dispose()
      },
    )
  })

  it('shows Add Mira to Home Screen CTA and folds manual steps when beforeinstallprompt is available', async () => {
    const promptFn = vi.fn(async () => {})
    await withDom(
      { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' },
      async ({ root, winTarget, ctrl }) => {
        winTarget.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
          prompt: promptFn,
          userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
        }))
        const view = mountKeep(root as unknown as HTMLElement, ctrl)
        const installBtn = root.querySelector('.keep-install-btn')!
        expect(installBtn.textContent).toContain('Add Mira to Home Screen')
        expect(root.querySelector('details.keep-manual-fold')).not.toBeNull()
        expect(root.querySelectorAll('img')).toEqual([])

        await installBtn.click()
        await Promise.resolve()
        expect(promptFn).toHaveBeenCalledTimes(1)
        // Accepted install flips card into installed state
        expect(root.querySelector('.keep-installed-badge')?.textContent).toContain('Mira is on your home screen')
        view.dispose()
      },
    )
  })

  it('shows in-app iOS callout with Copy link for Safari and uses clipboard', async () => {
    const writeText = vi.fn(async () => {})
    await withDom(
      {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 357.0.0.0',
        writeText,
      },
      async ({ root, ctrl }) => {
        const view = mountKeep(root as unknown as HTMLElement, ctrl)
        const callout = root.querySelector('.keep-callout-inapp')!
        expect(callout.textContent).toContain('Open in Safari to pin')
        const copyBtn = callout.querySelector('.keep-inapp-copy-btn')!
        await copyBtn.click()
        expect(writeText).toHaveBeenCalledWith('https://mira.cc/')
        expect(copyBtn.textContent).toContain('Copied for Safari')
        expect(BANNED_WORD.test(root.textContent)).toBe(false)
        expect(BAD_DASH.test(root.textContent)).toBe(false)
        view.dispose()
      },
    )
  })

  it('shows installed confirmation and Share Mira button when standalone', async () => {
    const share = vi.fn(async () => {})
    await withDom(
      {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
        standalone: true,
        share,
      },
      async ({ root, ctrl }) => {
        const view = mountKeep(root as unknown as HTMLElement, ctrl)
        expect(root.querySelector('.keep-installed-badge')?.textContent).toContain('Mira is on your home screen')
        const shareBtn = root.querySelector('.keep-share-btn')!
        await shareBtn.click()
        expect(share).toHaveBeenCalledWith(expect.objectContaining({ title: 'Mira', url: 'https://mira.cc/' }))
        expect(root.querySelector('details.keep-other-devices')).not.toBeNull()
        view.dispose()
      },
    )
  })
})

describe('Keep Mira preview switch', () => {
  it('picks a design from ?keepPreview=1..5 and falls back to 1 for anything else', () => {
    expect(keepPreviewVariant('?keepPreview=4')).toBe(4)
    expect(keepPreviewVariant('?planet=alpine')).toBe(1)
    for (const bad of ['0', '6', '2.5', 'x', '']) expect(keepPreviewVariant(`?keepPreview=${bad}`)).toBe(1)
  })
})

describe('Mobile PWA nudge pill', () => {
  it('stays hidden until triggered, respects suppression and cooldown, and handles Pin/Install/Dismiss', async () => {
    const storeMap = new Map<string, string>()
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, v) },
    } as unknown as Storage

    const onOpenKeep = vi.fn()
    let suppressed = false
    const promptFn = vi.fn(async () => {})

    await withDom(
      { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' },
      async ({ root, winTarget, ctrl }) => {
        const nudge = mountMobileNudge(root as unknown as HTMLElement, {
          onOpenKeep,
          controller: ctrl,
          isSuppressed: () => suppressed,
          storage,
        })
        expect(nudge.element.hidden).toBe(true)
        expect(root.querySelectorAll('img')).toEqual([])

        nudge.notifyWorldReturn()
        expect(nudge.element.hidden).toBe(false)
        expect(nudge.element.querySelector('svg.keep-nudge-icon')).not.toBeNull()
        expect(nudge.element.querySelector('.keep-nudge-title')?.textContent).toBe('Play Mira full screen')
        expect(nudge.element.querySelector('.keep-nudge-cta')?.textContent).toBe('Pin')

        await (nudge.element.querySelector('.keep-nudge-cta') as unknown as FakeElement).click()
        expect(onOpenKeep).toHaveBeenCalledTimes(1)

        // Suppression hides and restores cleanly
        suppressed = true
        nudge.sync()
        expect(nudge.element.hidden).toBe(true)
        suppressed = false
        nudge.sync()
        expect(nudge.element.hidden).toBe(false)

        // Android beforeinstallprompt switches CTA to Install and invokes prompt()
        winTarget.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
          prompt: promptFn,
          userChoice: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
        }))
        expect(nudge.element.querySelector('.keep-nudge-cta')?.textContent).toBe('Install')
        await (nudge.element.querySelector('.keep-nudge-cta') as unknown as FakeElement).click()
        await Promise.resolve()
        expect(promptFn).toHaveBeenCalledTimes(1)
        expect(nudge.element.querySelector('.keep-nudge-cta')?.textContent).toBe('Pin')

        // Dismiss persists cooldown and hides immediately
        await (nudge.element.querySelector('.keep-nudge-dismiss') as unknown as FakeElement).click()
        expect(nudge.element.hidden).toBe(true)
        expect(storeMap.has(NUDGE_DISMISS_KEY)).toBe(true)

        nudge.dispose()
      },
    )
  })

  it('shows Open in Safari to pin inside iOS in-app wrappers and stays hidden on desktop', async () => {
    await withDom(
      { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Discord/250' },
      ({ root, ctrl }) => {
        const nudge = mountMobileNudge(root as unknown as HTMLElement, { onOpenKeep: () => {}, controller: ctrl })
        nudge.notifyWorldReturn()
        expect(nudge.element.hidden).toBe(false)
        expect(nudge.element.querySelector('.keep-nudge-title')?.textContent).toBe('Open in Safari to pin')
        expect(BANNED_WORD.test(nudge.element.textContent ?? '')).toBe(false)
        expect(BAD_DASH.test(nudge.element.textContent ?? '')).toBe(false)
        nudge.dispose()
      },
    )

    await withDom(
      { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
      ({ root, ctrl }) => {
        const nudge = mountMobileNudge(root as unknown as HTMLElement, { onOpenKeep: () => {}, controller: ctrl })
        nudge.notifyWorldReturn()
        expect(nudge.element.hidden).toBe(true)
        nudge.dispose()
      },
    )
  })
})
