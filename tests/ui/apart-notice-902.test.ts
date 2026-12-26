/**
 * Telling a player the room server seated them apart from the current release (#902).
 *
 * Bugs this guards against: a friend follows an invitation on yesterday's tab, lands in an empty
 * room and is never told while in the world; Reload sends them to the Updates page instead of
 * back to the room they were invited to; and a page pinned with ?v= says nothing at all, or
 * offers a reload that cannot change its version.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const pin = vi.hoisted(() => ({ version: null as string | null }))
vi.mock('../../src/ui/updates/feed', () => ({
  pinnedVersion: () => pin.version,
  watchForUpdates: () => {},
  loadFeedInfo: () => Promise.reject(new Error('offline')),
  liveVersion: () => Promise.resolve(null),
  runningVersion: () => null,
}))
import { UpdateNotice, rejoinPlan, unpinnedHref } from '../../src/ui/updates/UpdateNotice'
import { forgetNewerWorld, noteNewerWorld } from '../../src/core/newerLink'

class NoticeElement extends EventTarget {
  innerHTML = ''
  textContent = ''
  hidden = false
  attributes = new Map<string, string>()
  setAttribute(name: string, value: string) { this.attributes.set(name, value) }
  private children = new Map<string, NoticeElement>()
  querySelector(selector: string): NoticeElement {
    if (!this.children.has(selector)) this.children.set(selector, new NoticeElement())
    return this.children.get(selector)!
  }
}
const part = (notice: UpdateNotice, selector: string) => (notice.banner as unknown as NoticeElement).querySelector(selector)
const seatedApart = (current: unknown) => window.dispatchEvent(Object.assign(new Event('mira:off-release'), { detail: { current } }))

let stored: Map<string, string>
let assigned: string[]
beforeEach(() => {
  pin.version = null
  forgetNewerWorld()
  stored = new Map(); assigned = []
  vi.stubGlobal('document', { createElement: () => new NoticeElement() })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v) }, removeItem: (k: string) => { stored.delete(k) } })
  vi.stubGlobal('location', { href: 'https://mira.cc/?room=friends&v=26.12.2310&gfx=2', assign: (href: string) => { assigned.push(href) } })
})
afterEach(() => { forgetNewerWorld(); vi.unstubAllGlobals() })

it('tells the shell, so a player in a world hears it, and says why in the lobby', () => {
  const heard: [string, string | null][] = []
  const notice = new UpdateNotice(new AbortController().signal, undefined, () => {}, (current, pinned) => { heard.push([current, pinned]) })
  seatedApart('26.12.2312')
  expect(heard).toEqual([['26.12.2312', null]])
  expect(notice.banner.hidden).toBe(false)
  expect(part(notice, '.update-banner-summary').textContent).toBe(UpdateNotice.APART)
  expect(part(notice, '.update-reload').textContent).toBe('Reload')
})

it('says nothing for a message that names no release', () => {
  const heard: unknown[] = []
  const notice = new UpdateNotice(new AbortController().signal, undefined, () => {}, (...args) => { heard.push(args) })
  for (const bad of [undefined, '', 7, null]) seatedApart(bad)
  expect(heard).toEqual([])
  expect(notice.banner.hidden).toBe(true)
})

it('reloads straight back to the room, not by way of the Updates page', () => {
  const reload = vi.fn()
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload)
  seatedApart('26.12.2312')
  part(notice, '.update-reload').dispatchEvent(new Event('click'))
  expect(reload).toHaveBeenCalledTimes(1)
  expect([...stored.keys()]).toEqual([])
})

it('comes back after being dismissed, because a friend may be waiting', () => {
  const notice = new UpdateNotice(new AbortController().signal)
  seatedApart('26.12.2312')
  part(notice, '.update-dismiss').dispatchEvent(new Event('click'))
  expect(notice.banner.hidden).toBe(true)
  seatedApart('26.12.2312')
  expect(notice.banner.hidden).toBe(false)
})

it('on a pinned page says it is pinned and offers the current release in the same room', () => {
  pin.version = '26.12.2310'
  const reload = vi.fn(), heard: [string, string | null][] = []
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload, (current, pinned) => { heard.push([current, pinned]) })
  seatedApart('26.12.2312')
  expect(heard).toEqual([['26.12.2312', '26.12.2310']])
  expect(part(notice, '.update-banner-label').textContent).toBe('This page is pinned to ')
  expect(part(notice, '.update-banner-version').textContent).toBe('v26.12.2310')
  expect(part(notice, '.update-banner-summary').textContent).toBe('Players on v26.12.2312 are in other rooms.')
  expect(part(notice, '.update-reload').textContent).toBe('Open v26.12.2312')
  part(notice, '.update-reload').dispatchEvent(new Event('click'))
  expect(reload).not.toHaveBeenCalled()
  expect(assigned).toEqual(['https://mira.cc/?room=friends&gfx=2'])
})

it('drops only the pin from an address', () => {
  expect(unpinnedHref('https://beta.mira.cc/?v=26.12.2310')).toBe('https://beta.mira.cc/')
  expect(unpinnedHref('https://mira.cc/?room=a&v=26.12.2310#x')).toBe('https://mira.cc/?room=a#x')
  expect(unpinnedHref('https://mira.cc/?room=a')).toBe('https://mira.cc/?room=a')
})

it('hands the button to the shell once seated apart, which knows the room', () => {
  const reload = vi.fn(), rejoin = vi.fn()
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload, undefined, rejoin)
  seatedApart('26.12.2312')
  part(notice, '.update-reload').dispatchEvent(new Event('click'))
  expect(rejoin).toHaveBeenCalledTimes(1)
  expect(reload).not.toHaveBeenCalled()
  expect(assigned).toEqual([])
})

it('still returns to a refused newer-world link (#1036) when seated apart with a shell rejoin handler', () => {
  const link = 'https://mira.cc/?world=alpine.373048~v%3D99&room=friends&v=26.12.2310'
  pin.version = '26.12.2310'
  vi.stubGlobal('location', { href: link, assign: (href: string) => { assigned.push(href) } })
  noteNewerWorld()
  vi.stubGlobal('location', { href: 'https://mira.cc/', assign: (href: string) => { assigned.push(href) } })
  const reload = vi.fn(), rejoin = vi.fn()
  const notice = new UpdateNotice(new AbortController().signal, undefined, reload, undefined, rejoin)
  seatedApart('26.12.2312')
  part(notice, '.update-reload').dispatchEvent(new Event('click'))
  expect(assigned).toEqual([unpinnedHref(link)])
  const target = new URL(assigned[0])
  expect(target.searchParams.get('world')).toBe('alpine.373048~v=99')
  expect(target.searchParams.get('room')).toBe('friends')
  expect(target.searchParams.has('v')).toBe(false)
  expect(rejoin).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
})

it('in a world reloads in place, so the saved place resumes, with the pin taken off', () => {
  expect(rejoinPlan(true, 'https://mira.cc/?room=friends', 'https://mira.cc/?room=friends')).toEqual({ href: 'https://mira.cc/?room=friends', reload: true })
  expect(rejoinPlan(true, 'https://mira.cc/?v=26.12.2310', 'https://mira.cc/?v=26.12.2310&planet=alpine')).toEqual({ href: 'https://mira.cc/', reload: true })
})

it('in the lobby, whose address bar shows no room, goes back to the invited room', () => {
  expect(rejoinPlan(false, 'https://mira.cc/', 'https://mira.cc/?room=friends')).toEqual({ href: 'https://mira.cc/?room=friends', reload: false })
  expect(rejoinPlan(false, 'https://mira.cc/', 'https://mira.cc/?room=friends&v=26.12.2310')).toEqual({ href: 'https://mira.cc/?room=friends', reload: false })
  expect(rejoinPlan(false, 'https://mira.cc/', 'https://mira.cc/')).toEqual({ href: 'https://mira.cc/', reload: true })
})
