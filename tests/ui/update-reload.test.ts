import { afterEach, expect, it, vi } from 'vitest'
import { consumeLocalReloadView, consumeUpdateReload, openUpdatesWhenReady, reloadForUpdate, rememberLocalReloadView } from '../../src/ui/updates/updateReload'
import { UpdateNotice } from '../../src/ui/updates/UpdateNotice'
import { NEWER_WORLD_EVENT, forgetNewerWorld, noteNewerWorld } from '../../src/core/newerLink'
import { LobbySettings } from '../../src/ui/LobbySettings'

class NoticeElement extends EventTarget {
  innerHTML = ''
  textContent = ''
  hidden = false
  setAttribute() {}
  private children = new Map<string, NoticeElement>()
  querySelector(selector: string): NoticeElement {
    if (!this.children.has(selector)) this.children.set(selector, new NoticeElement())
    return this.children.get(selector)!
  }
}

afterEach(() => { forgetNewerWorld(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('offers one lobby action and the in-play reload chip while release notes are unavailable', async () => {
  vi.stubEnv('DEV', false)
  vi.stubGlobal('document', { createElement: () => new NoticeElement() })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')))
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn() })
  const reload = vi.fn()
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload)
  const loading = notice.show('26.12.0501')
  expect(notice.chip.hidden).toBe(false)
  expect(notice.chip.innerHTML).toMatch(/<svg[^>]+aria-hidden="true"/)
  expect(notice.chip.innerHTML).toContain('Reload to update')
  expect(notice.chip.querySelector('.rail-update-version')?.textContent).toBe('v26.12.0501')
  const actions = [...notice.banner.innerHTML.matchAll(/<button([^>]*)>(.*?)<\/button>/g)]
  expect(actions).toHaveLength(2)
  expect(actions[0][2].replace(/<[^>]*>/g, '')).toBe('Reload')
  expect(actions[1][1]).toContain('aria-label="Dismiss for now"')
  for (const [, , body] of actions) expect(body).toContain('<svg')
  await loading
  notice.chip.dispatchEvent(new Event('click'))
  notice.banner.querySelector('.update-reload')!.dispatchEvent(new Event('click'))
  expect(sessionStorage.setItem).toHaveBeenCalledTimes(2)
  expect(reload).toHaveBeenCalledTimes(2)
  await notice.show('')
  expect(notice.chip.querySelector('.rail-update-version')?.textContent).toBe('')
})

it('reloads a Vite rebuild from either control without queuing the published changelog', () => {
  vi.stubEnv('DEV', true)
  vi.stubGlobal('document', { createElement: () => new NoticeElement() })
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  const setItem = vi.fn()
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem })
  const reload = vi.fn()
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload)
  window.dispatchEvent(new Event('mira:new-build'))
  expect(notice.banner.hidden).toBe(false)
  notice.banner.querySelector('.update-reload')!.dispatchEvent(new Event('click'))
  notice.chip.dispatchEvent(new Event('click'))
  expect(reload).toHaveBeenCalledTimes(2)
  expect(setItem).not.toHaveBeenCalled()
})

it('restores the exact lobby selection and framing only once on a reload of the same address', () => {
  const values = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    setItem: values.set.bind(values), getItem: values.get.bind(values), removeItem: values.delete.bind(values),
  })
  const href = 'https://local.test/'
  const view = { destination: 'ice', pose: { yaw: 0.7, pitch: -0.25, distance: 13 } }
  rememberLocalReloadView(href, view)
  expect(consumeLocalReloadView(href, true)).toEqual(view)
  expect(consumeLocalReloadView(href, true)).toBeUndefined()
  rememberLocalReloadView(href, view)
  expect(consumeLocalReloadView(href, false)).toBeUndefined()
  rememberLocalReloadView(href, view)
  expect(consumeLocalReloadView(`${href}?other=1`, true)).toBeUndefined()
  reloadForUpdate(vi.fn())
  expect(consumeLocalReloadView(href, true)).toBeUndefined()
  expect(consumeUpdateReload()).toBe(false)
})

it.each([false, true])('opens once after reload with a pending world entry of %s', entering => {
  const values = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    setItem: values.set.bind(values), getItem: values.get.bind(values), removeItem: values.delete.bind(values),
  })
  const frame = vi.fn()
  vi.stubGlobal('requestAnimationFrame', frame)
  const shell = { transitioning: entering, showUpdates: vi.fn() }
  const boot = vi.fn(() => { if (consumeUpdateReload()) openUpdatesWhenReady(shell) })
  reloadForUpdate(boot)
  expect(boot).toHaveBeenCalledOnce()
  if (entering) {
    expect(shell.showUpdates).not.toHaveBeenCalled()
    shell.transitioning = false
    frame.mock.calls[0][0]()
  }
  boot()
  expect(shell.showUpdates).toHaveBeenCalledOnce()
})

// #1036. The bugs: a refused world's notice offering a Reload that loads this same build and the
// same refusal (a link from the beta opened on production); and a later, unrelated update notice
// still carrying the refused world's sentence.
function refusedWorldNotice(live: string | null) {
  vi.stubEnv('DEV', false)
  vi.stubGlobal('document', { createElement: () => new NoticeElement() })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', live
    ? vi.fn().mockResolvedValue({ ok: true, json: async () => ({ versions: [live] }) })
    : vi.fn().mockRejectedValue(new Error('Offline')))
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  const notice = new UpdateNotice(new AbortController().signal, undefined, vi.fn())
  window.dispatchEvent(new Event(NEWER_WORLD_EVENT))
  const reload = notice.banner.querySelector('.update-reload') as unknown as NoticeElement
  const summary = notice.banner.querySelector('.update-banner-summary') as unknown as NoticeElement
  return { notice, reload, summary }
}

it('offers no Reload for a refused world when no newer version is live, and says the version is not out', async () => {
  const { notice, reload, summary } = refusedWorldNotice(null)
  await vi.waitFor(() => expect(notice.banner.hidden).toBe(false))
  expect(summary.textContent).toBe(UpdateNotice.NEWER_NOT_OUT)
  expect(reload.hidden).toBe(true)
  expect(notice.chip.hidden).toBe(true)
  // Another notice takes over: its Reload is back and the refused world's sentence is gone.
  await notice.show('99.12.3100')
  expect(reload.hidden).toBe(false)
  expect(notice.chip.hidden).toBe(false)
  expect(summary.textContent).toBe('')
})

it('offers Reload for a refused world when a newer version is live', async () => {
  const { notice, reload, summary } = refusedWorldNotice('99.12.3100')
  await vi.waitFor(() => expect(notice.banner.hidden).toBe(false))
  expect(notice.version).toBe('99.12.3100')
  expect(summary.textContent).toBe(UpdateNotice.NEWER_WORLD)
  expect(reload.hidden).toBe(false)
})

it('reloads a refused world without queuing the Updates panel over it', async () => {
  vi.stubEnv('DEV', false)
  vi.stubGlobal('document', { createElement: () => new NoticeElement() })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ versions: ['99.12.3100'] }) }))
  const setItem = vi.fn()
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem, removeItem: vi.fn() })
  const reload = vi.fn()
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload)
  window.dispatchEvent(new Event(NEWER_WORLD_EVENT))
  await vi.waitFor(() => expect(notice.version).toBe('99.12.3100'))
  notice.banner.querySelector('.update-reload')!.dispatchEvent(new Event('click'))
  expect(reload).toHaveBeenCalledTimes(1)
  expect(setItem).not.toHaveBeenCalled()
})

// #1036. The bug: the version that can open a refused link is often found only after the refusal, and
// the notice for it had forgotten the link, so Reload left the player in the lobby.
const LINK = 'https://mira.test/?world=alpine.373048~v%3D99&room=friends'
function refusedLink(lives: (string | null)[]) {
  vi.stubEnv('DEV', false)
  const location = { href: LINK, assign: vi.fn() }
  vi.stubGlobal('location', location)
  vi.stubGlobal('document', { createElement: () => new NoticeElement() })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const live = url.endsWith('versions.json') ? lives.shift() : null
    if (!live) throw new Error('Offline')
    return { ok: true, json: async () => ({ versions: [live] }) }
  }))
  const setItem = vi.fn()
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem, removeItem: vi.fn() })
  noteNewerWorld()
  // The lobby clears the address bar once the link has been set aside (startWorld.ts, LobbyAddress.ts).
  location.href = 'https://mira.test/'
  const reload = vi.fn(), notice = new UpdateNotice(new AbortController().signal, undefined, reload)
  const press = (control = notice.banner.querySelector('.update-reload')!) => control.dispatchEvent(new Event('click'))
  return { notice, press, reload, setItem, assign: location.assign }
}

it.each([
  ['a later check', (notice: UpdateNotice) => notice.show('99.12.3100')],
  ['the room server', () => { window.dispatchEvent(new CustomEvent('mira:off-release', { detail: { current: '99.12.3100' } })) }],
])('returns to a refused link when %s finds the newer version after the notice is up', async (_by, find) => {
  const { notice, press, reload, setItem, assign } = refusedLink([null])
  await vi.waitFor(() => expect(notice.version).toBe(''))
  await find(notice)
  expect(notice.version).toBe('99.12.3100')
  press(); press(notice.chip)
  expect(assign.mock.calls).toEqual([[LINK], [LINK]])
  expect(reload).not.toHaveBeenCalled()
  expect(setItem, 'Updates must not open over the world').not.toHaveBeenCalled()
})

it('keeps Reload when the refusal cannot reach the site but the newer version is known already', async () => {
  const { notice, press, assign } = refusedLink([null])
  void notice.show('99.12.3100')
  await vi.waitFor(() => expect(notice.banner.querySelector('.update-banner-summary')!.textContent).toBe(UpdateNotice.NEWER_WORLD))
  expect(notice.version).toBe('99.12.3100')
  expect((notice.banner.querySelector('.update-reload') as unknown as NoticeElement).hidden).toBe(false)
  press()
  expect(assign).toHaveBeenCalledWith(LINK)
})

it('reloads where the player is once they have chosen another world', async () => {
  const { notice, press, reload, assign } = refusedLink(['99.12.3100'])
  await vi.waitFor(() => expect(notice.version).toBe('99.12.3100'))
  forgetNewerWorld()
  press(notice.chip)
  expect(assign).not.toHaveBeenCalled()
  expect(reload).toHaveBeenCalledOnce()
})

it('marks the version in Settings only while a newer version is out', () => {
  const attributes = new Map<string, string>(), classes = new Map<string, boolean>()
  const version = { textContent: 'v26.12.2401', title: '', classList: { toggle: (name: string, on: boolean) => classes.set(name, on) }, setAttribute: (name: string, value: string) => attributes.set(name, value) }
  const settings = Object.assign(Object.create(LobbySettings.prototype) as LobbySettings, { version })
  for (const [found, on] of [[null, false], ['', false], ['99.12.3100', true]] as const) {
    settings.markUpdate(found)
    expect(classes.get('has-update'), `version ${JSON.stringify(found)}`).toBe(on)
    expect(/newer version is out/.test(attributes.get('aria-label')! + version.title)).toBe(on)
  }
})
