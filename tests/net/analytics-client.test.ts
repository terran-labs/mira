/**
 * Launch analytics in the browser (src/net/analytics.ts). Each test names the bug it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanClientPost, dataPoint, NO_GEO } from '../../server/analytics'
import {
  anonymousId, cleanRef, CRASHES_PER_PAGE, defaultReportTransport, deviceClass, entryRef, ENTRY_MAX_SECONDS, EVENTS_PER_PAGE,
  PAGE_KEY, recordInvitedPlay, recordRoomEntry, reportCrash, reportEntry, reportEvent, reportInvite,
  setReportContext, setReportTransport, stackHash, topFrames,
} from '../../src/net/analytics'
import { LobbyAddress } from '../../src/ui/LobbyAddress'

afterEach(() => vi.unstubAllGlobals())
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, m } }

describe('anonymous id and campaign tag', () => {
  // Bug: no id (or a new id every page) breaking unique and returning counts.
  it('makes one random id and keeps it', () => {
    const s = memory()
    const first = anonymousId(s)
    expect(first).toMatch(/^[0-9a-f]{32}$/)
    expect(anonymousId(s)).toBe(first)
  })

  // Bug: blocked storage throwing into the join, instead of a session with no id.
  it('has no id, and does not throw, when storage is blocked', () => {
    const blocked = { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('SecurityError') } }
    expect(anonymousId(blocked)).toBe('')
    const forgetful = { getItem: () => null, setItem: () => {} }
    expect(anonymousId(forgetful)).toBe('')
  })

  // Bug: a URL, a name or anything else typed into ?ref= reaching the dataset.
  it('keeps only a short lower-case campaign tag, read once per tab', () => {
    expect(cleanRef('Email')).toBe('email')
    for (const bad of ['https://evil.example/', 'a b', 'x'.repeat(25), '<script>', 'ünicode']) expect(cleanRef(bad)).toBe('')
    const tab = memory()
    expect(entryRef('?ref=discord&room=x', tab as unknown as Storage)).toBe('discord')
    expect(entryRef('?ref=email', tab as unknown as Storage)).toBe('discord') // the first load's tag stays for the tab
    expect(entryRef('', memory() as unknown as Storage)).toBe('')
  })

  // Bug (#583): campaign arrivals uncounted, double-counted on reload, or fired on untagged/malformed visits.
  it('sends one arrive event per tagged tab, none on reload, and none when untagged or malformed', () => {
    const sent: { body: Record<string, unknown>; key: string }[] = []
    setReportTransport((body, key) => { sent.push({ body: JSON.parse(body), key }) })

    // Fresh tab on /?ref=test-tag sends exactly one arrive event carrying the cleaned tag.
    const tab = memory()
    expect(entryRef('?ref=Test-Tag', tab as unknown as Storage)).toBe('test-tag')
    expect(sent).toHaveLength(1)
    expect(sent[0].body.type).toBe('event')
    expect(sent[0].body.kind).toBe('arrive')
    expect(sent[0].body.ref).toBe('test-tag')

    // Reload of the same tab (cleaned bar or re-passed ?ref=) sends no second arrive event.
    expect(entryRef('', tab as unknown as Storage)).toBe('test-tag')
    expect(entryRef('?ref=test-tag', tab as unknown as Storage)).toBe('test-tag')
    expect(entryRef('?ref=other', tab as unknown as Storage)).toBe('test-tag')
    expect(sent).toHaveLength(1)

    // Untagged visit and malformed tags send nothing.
    expect(entryRef('', memory() as unknown as Storage)).toBe('')
    for (const bad of ['?ref=https://evil.example/', '?ref=<script>', '?ref=' + 'x'.repeat(25), '?ref=a%20b']) {
      expect(entryRef(bad, memory() as unknown as Storage)).toBe('')
    }
    expect(sent).toHaveLength(1)
  })

  // Bug: ?ref= left in the bar, carried by an invite, or changing the room.
  it('removes ?ref= from the address bar and from what a reload or invite uses', () => {
    let href = 'https://mira.cc/?ref=email&room=friends&v=26.11.2500'
    const history = { state: null, replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { href = String(url) } }
    const address = new LobbyAddress({ href } as Location, history as unknown as History)
    expect(new URL(href).searchParams.has('ref')).toBe(false)
    expect(address.playURL().searchParams.has('ref')).toBe(false)
    expect(address.playURL().searchParams.get('room')).toBe('friends')
  })

  it('tells phones, tablets and desktops apart', () => {
    expect(deviceClass('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', true, 5)).toBe('phone')
    expect(deviceClass('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari', true, 5)).toBe('phone')
    expect(deviceClass('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', true, 5)).toBe('tablet')
    expect(deviceClass('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', true, 5)).toBe('tablet') // iPadOS desktop UA
    expect(deviceClass('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome', false, 0)).toBe('desktop')
  })
})

describe('crash and health reports', () => {
  // Bug: a crash loop sending a request per frame.
  it('sends at most CRASHES_PER_PAGE crashes, one per distinct stack, and EVENTS_PER_PAGE events', () => {
    const sent: string[] = []
    setReportTransport((b) => { sent.push(b) })
    for (let i = 0; i < 1000; i++) reportCrash('error', new Error('same'))
    expect(sent).toHaveLength(1)
    for (let i = 0; i < 1000; i++) { const e = new Error('boom ' + i); e.stack = `Error\n at f${i} (x.js:${i}:1)`; reportCrash('error', e) }
    expect(sent).toHaveLength(CRASHES_PER_PAGE)
    for (let i = 0; i < 1000; i++) reportEvent('ws_fail', i)
    expect(sent).toHaveLength(CRASHES_PER_PAGE + EVENTS_PER_PAGE)
  })

  // Bug: a query string, a room name or another origin's script inside a crash report.
  it('sends a structured crash: error name, reduced message, our own frames, the key in the address', () => {
    vi.stubGlobal('location', { origin: 'http://localhost:3000', search: '' })
    const sent: { body: string; key: string }[] = []
    setReportTransport((body, key) => { sent.push({ body, key }) })
    const e = new TypeError('failed loading https://mira.cc/assets/index-a1.js?room=secret-room#x for "Quentin"')
    e.stack = 'TypeError: failed\n    at go (http://localhost:3000/assets/index-a1.js?v=1:10:20)\n    at x (https://evil.example/y.js:1:1)\n    at run (http://localhost:3000/assets/b.js:3:4)'
    reportCrash('physics_wasm', e)
    const body = JSON.parse(sent[0].body)
    expect(body.name).toBe('TypeError')
    expect(body.message).not.toContain('secret-room')
    expect(body.message).not.toContain('Quentin')
    expect(body.frames).toBe('/assets/index-a1.js:10:20 < /assets/b.js:3:4')
    expect(body.stack).toBe(stackHash('physics_wasm\n' + e.stack))
    expect(sent[0].key).toMatch(/^[0-9a-f]{16,32}$/)
    expect(body.key).toBeUndefined()
  })

  it('reporting never throws, even with a failing transport', () => {
    setReportTransport(() => { throw new Error('offline') })
    expect(() => reportCrash('error', new Error('x'))).not.toThrow()
    expect(() => reportEvent('physics_retry', 1)).not.toThrow()
    expect(topFrames('no frames here', 'http://localhost:3000')).toBe('')
  })

  // Bug (#148): POST /e via sendBeacon or default fetch leaks a private ?room=p-... invite in the Referer header.
  it('sends /e with fetch keepalive and referrerPolicy no-referrer, and never sendBeacons a ?room= URL', () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
    const beaconMock = vi.fn(() => true)
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('navigator', { sendBeacon: beaconMock })
    vi.stubGlobal('location', { origin: 'https://mira.cc', search: '?twins=1&room=p-secretroom0123456789ab&ref=yt1' })

    setReportTransport(defaultReportTransport)
    reportEvent('arrive', 0, 'yt1')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/^\/e\?k=[0-9a-f]{16,32}$/)
    expect(init.method).toBe('POST')
    expect(init.keepalive).toBe(true)
    expect(init.referrerPolicy).toBe('no-referrer')
    expect(init.headers).toEqual({ 'content-type': 'application/json' })
    expect(beaconMock).not.toHaveBeenCalled()

    // Fallback when fetch is unavailable: skip sendBeacon if ?room= is present so Referer cannot leak it.
    vi.stubGlobal('fetch', undefined)
    defaultReportTransport('{"type":"event","kind":"arrive"}', '0123456789abcdef')
    expect(beaconMock).not.toHaveBeenCalled()

    // Fallback when fetch is unavailable and the URL has no ?room=: sendBeacon is allowed.
    vi.stubGlobal('location', { origin: 'https://mira.cc', search: '?ref=yt1' })
    defaultReportTransport('{"type":"event","kind":"arrive"}', '0123456789abcdef')
    expect(beaconMock).toHaveBeenCalledTimes(1)
  })

  // Bug (#252): invite actions or room-link arrivals carrying player id, room name, URL or cookies,
  // or firing multiple play events for one arrival.
  it('counts room-link visits once through play without putting a player, room, or link in the event (#252)', () => {
    const received: string[] = []
    setReportTransport((body, key, privatePost) => {
      expect(privatePost).toBe(true)
      expect(key).toBe(PAGE_KEY)
      const payload = JSON.parse(body)
      expect(Object.keys(payload).sort()).toEqual(['kind', 'type'])
      const post = cleanClientPost({ ...payload, aid: 'a'.repeat(32), room: 'Private', name: 'Pilot', ref: 'yt1' },
        key, { ...NO_GEO, country: 'US', continent: 'NA' }, 'beta')!
      const { event, common, extra } = post.row
      expect(dataPoint(event, common, extra).blobs.filter(Boolean)).toEqual(['invite', 'beta', payload.kind])
      received.push(payload.kind)
    })
    recordRoomEntry('')
    recordInvitedPlay()
    recordRoomEntry('?room=Private')
    recordInvitedPlay()
    recordInvitedPlay()
    recordRoomEntry('?planet=alpine')
    reportInvite('shown')
    reportInvite('qr')
    reportInvite('copied')
    expect(received).toEqual(['arrival', 'play', 'arrival', 'shown', 'qr', 'copied'])

    // Private invite transport always uses fetch with credentials: 'omit' and referrerPolicy: 'no-referrer',
    // and never falls back to sendBeacon.
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
    const beaconMock = vi.fn(() => true)
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('navigator', { sendBeacon: beaconMock })
    vi.stubGlobal('location', { origin: 'https://mira.cc', search: '' })
    setReportTransport(defaultReportTransport)
    reportInvite('shown')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`/e?k=${PAGE_KEY}`)
    expect(init.credentials).toBe('omit')
    expect(init.referrerPolicy).toBe('no-referrer')
    expect(init.keepalive).toBe(true)
    expect(beaconMock).not.toHaveBeenCalled()

    vi.stubGlobal('fetch', undefined)
    reportInvite('copied')
    expect(beaconMock).not.toHaveBeenCalled()
  })

  it.each([[15_000, 15], [15_001, 16]])('sends only bounded first-entry facts at %i ms without identity, room or cookies (#1134)', (ms, seconds) => {
    const post = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('navigator', { webdriver: false, userAgent: 'Chrome', maxTouchPoints: 0 })
    vi.stubGlobal('fetch', post)
    setReportContext(() => ({ name: 'Private', room: 'Private', recipe: 'x'.repeat(5000), backend: 'webgl' }))
    setReportTransport(defaultReportTransport)
    try {
      expect(post).not.toHaveBeenCalled()
      reportEntry('done', ms, 'webgpu')
      reportEntry('giveup', 32_000, 'webgl')
      expect(post).toHaveBeenCalledOnce()
      const [url, init] = post.mock.calls[0]
      expect(url).toBe(`/e?k=${PAGE_KEY}`)
      expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer' })
      const raw = String(init?.body)
      expect(new TextEncoder().encode(raw).length).toBeLessThan(160)
      expect(JSON.parse(raw)).toEqual({
        type: 'event', kind: 'entry_done', attempt: seconds, backend: 'webgpu', device: 'desktop', build: expect.any(String),
      })
    } finally { setReportContext(() => ({})) }
  })

  it('excludes automated and invalid samples and never retries a failed post (#1134)', () => {
    const send = vi.fn(() => { throw new Error('offline') })
    vi.stubGlobal('navigator', { webdriver: true })
    setReportTransport(send)
    reportEntry('done', 4_200, 'webgpu')
    vi.stubGlobal('navigator', { webdriver: false, userAgent: 'Chrome', maxTouchPoints: 0 })
    for (const ms of [Number.NaN, -1, Infinity]) {
      setReportTransport(send)
      reportEntry('done', ms, 'webgpu')
    }
    expect(send).not.toHaveBeenCalled()
    setReportTransport(send)
    expect(() => reportEntry('done', 3_000, 'webgpu')).not.toThrow()
    reportEntry('done', 4_000, 'webgpu')
    expect(send).toHaveBeenCalledOnce()
  })

  it('keeps the entry result separate from the health event budget and caps whole seconds (#1134)', () => {
    vi.stubGlobal('navigator', { webdriver: false, userAgent: 'Chrome', maxTouchPoints: 0 })
    const sent: Record<string, unknown>[] = []
    setReportTransport(body => { sent.push(JSON.parse(body)) })
    for (let i = 0; i < EVENTS_PER_PAGE + 5; i++) reportEvent('ws_fail', i)
    expect(sent).toHaveLength(EVENTS_PER_PAGE)
    reportEntry('giveup', (ENTRY_MAX_SECONDS + 500) * 1000, 'webgl')
    reportEntry('done', 2_000, 'webgpu')
    expect(sent).toHaveLength(EVENTS_PER_PAGE + 1)
    expect(sent.at(-1)).toMatchObject({ kind: 'entry_giveup', attempt: ENTRY_MAX_SECONDS, backend: 'webgl2' })
  })
})
