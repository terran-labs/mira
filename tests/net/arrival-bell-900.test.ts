/**
 * "Tell me when someone arrives" (#900).
 *
 * Bugs this guards against: a friend lands and the phone that asked stays silent; the phone
 * buzzes while its owner is in the world looking at the arrival; a friend who reloads three
 * times buzzes it three times; a bell turned off, or a phone that deleted the app, keeps being
 * sent to; a public planet or a server with no push key offers a bell that cannot work; and a
 * request to Apple that Apple would refuse.
 */
import { describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { BELL_CAP, BELL_MS, BELL_QUIET_MS, BellList, cleanBellDevice, type Arrival, type Bell, type Rung } from '../../server/arrivalBell'
import { ALERT_LIFE_S, apnsConfig, apnsJwt, arrivalRequest, createBellRinger, JWT_REUSE_MS, rungOf } from '../../server/apns'
import { encodeState, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { emptyInputLike } from './helpers'
import { ArrivalBell, type BellDevice } from '../../src/net/arrivalBell'

type Heard = Peer & { got: ServerMessage[] }
const peer = (): Heard => {
  const got: ServerMessage[] = []
  return { got, send(data) { if (typeof data === 'string') got.push(JSON.parse(data)) }, close() {} }
}
const hello = (name: string, extra: object = {}) => JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, ...extra })
const state = (paused = false) =>
  encodeState({ id: 0, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused })
const DEVICE = 'ab'.repeat(32), OTHER = 'cd'.repeat(32)
const bell = (on: boolean, device = DEVICE, extra: object = {}) => JSON.stringify({ type: 'bell', on, device, ...extra })
const welcome = (p: Heard) => p.got.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>

function world(name = 'friends', opts: { ring?: Rung | null; saved?: unknown } = {}) {
  const clock = { now: 1_000_000 }
  const rung: { bell: Bell; arrival: Arrival }[] = []
  const saved: Bell[][] = []
  const tasks: Promise<unknown>[] = []
  const r = new Room(name, {
    now: () => clock.now, bells: opts.saved, onBells: list => saved.push(list), track: p => { tasks.push(p) },
    ringBell: opts.ring === null ? null : async (b, arrival) => { rung.push({ bell: b, arrival }); return opts.ring ?? 'ok' },
  })
  const join = (who: string, extra?: object) => { const p = peer(); r.connect(p); r.receive(p, hello(who, extra)); r.receive(p, state()); return p }
  return { r, clock, rung, saved, join, settle: () => Promise.all(tasks) }
}

describe('a bell in a private world', () => {
  it('alerts the device that asked when someone lands after its owner left, naming the world to open', () => {
    const { r, rung, join } = world()
    const owner = join('Aubrey')
    expect(welcome(owner)).toMatchObject({ bell: true })
    r.receive(owner, bell(true, DEVICE, { app: 'cc.mira.beta', sandbox: true }))
    expect(owner.got.at(-1)).toEqual({ type: 'bell', on: true })
    r.disconnect(owner)
    join('Zora')
    expect(rung).toHaveLength(1)
    expect(rung[0].arrival).toEqual({ room: 'friends', name: 'Zora' })
    expect(rung[0].bell).toMatchObject({ device: DEVICE, app: 'cc.mira.beta', sandbox: true })
  })

  it('stays quiet while its owner is in the world, and speaks when they are paused away from it', () => {
    const { r, rung, join } = world()
    const owner = join('Aubrey')
    r.receive(owner, bell(true))
    join('Zora')
    expect(rung).toHaveLength(0)
    r.receive(owner, state(true))
    join('Kit')
    expect(rung).toHaveLength(1)
  })

  it('does not count a friend reloading as three arrivals', () => {
    const { r, clock, rung, join } = world()
    const owner = join('Aubrey')
    r.receive(owner, bell(true))
    r.disconnect(owner)
    for (let i = 0; i < 3; i++) { const z = join('Zora'); r.disconnect(z) }
    expect(rung).toHaveLength(1)
    clock.now += BELL_QUIET_MS
    join('Zora')
    expect(rung).toHaveLength(2)
  })

  it('stops when the bell is turned off, and saves each change beside the world', () => {
    const { r, rung, saved, join } = world()
    const owner = join('Aubrey')
    r.receive(owner, bell(true))
    expect(saved.at(-1)).toMatchObject([{ device: DEVICE }])
    r.receive(owner, bell(false))
    expect(owner.got.at(-1)).toEqual({ type: 'bell', on: false })
    expect(saved.at(-1)).toEqual([])
    r.disconnect(owner)
    join('Zora')
    expect(rung).toHaveLength(0)
  })

  it('forgets a device Apple no longer knows', async () => {
    const { r, rung, saved, join, settle, clock } = world('friends', { ring: 'gone' })
    const owner = join('Aubrey')
    r.receive(owner, bell(true))
    r.disconnect(owner)
    join('Zora')
    await settle()
    expect(saved.at(-1)).toEqual([])
    clock.now += BELL_QUIET_MS
    join('Kit')
    expect(rung).toHaveLength(1)
  })

  it('survives the world emptying: a room rebuilt from what was saved still alerts', () => {
    const first = world()
    const owner = first.join('Aubrey')
    first.r.receive(owner, bell(true))
    const again = world('friends', { saved: first.saved.at(-1) })
    again.join('Zora')
    expect(again.rung).toHaveLength(1)
  })

  it('alerts nobody for an automated page', () => {
    const { r, rung, join } = world()
    const owner = join('Aubrey')
    r.receive(owner, bell(true))
    r.disconnect(owner)
    join('Probe', { auto: 1 })
    expect(rung).toHaveLength(0)
  })

  it('takes no request that is not a device address', () => {
    const { r, saved, join } = world()
    const owner = join('Aubrey')
    for (const device of ['', 'zz'.repeat(32), 'ab'.repeat(8), 7, null]) r.receive(owner, bell(true, device as string))
    expect(saved).toEqual([])
    expect(cleanBellDevice(` ${DEVICE.toUpperCase()} `)).toBe(DEVICE)
  })
})

describe('where no bell is offered', () => {
  it('a public planet offers none and keeps none', () => {
    const { r, saved, join } = world('public-alpine')
    const p = join('Aubrey', { alpineRelief4: true, sparseWorld: true })
    expect(welcome(p)).toBeDefined()
    expect(welcome(p).bell).toBeUndefined()
    r.receive(p, bell(true))
    expect(saved).toEqual([])
  })

  it('a server with no push key offers none and keeps none', () => {
    const { r, saved, join } = world('friends', { ring: null })
    const p = join('Aubrey')
    expect(welcome(p).bell).toBeUndefined()
    r.receive(p, bell(true))
    expect(saved).toEqual([])
    expect(apnsConfig({ APNS_KEY: 'k', APNS_KEY_ID: 'id' })).toBeNull()
    expect(apnsConfig({ APNS_KEY: 'k', APNS_KEY_ID: 'id', APNS_TEAM_ID: 'team' })).toEqual({ key: 'k', keyId: 'id', teamId: 'team' })
  })
})

describe('the list of requests', () => {
  it('ends a request after a week away and renews it on return', () => {
    let now = 0
    const list = new BellList(undefined, () => now)
    list.ask(DEVICE, 'cc.mira.app', false)
    now = BELL_MS - 1
    expect(list.has(DEVICE)).toBe(true)
    list.ask(DEVICE, 'cc.mira.app', false)
    now = BELL_MS + 5
    expect(list.has(DEVICE)).toBe(true)
    now += BELL_MS
    expect(list.has(DEVICE)).toBe(false)
  })

  it('holds a bounded number of devices, letting go of the one away longest', () => {
    let now = 0
    const list = new BellList(undefined, () => now)
    const device = (i: number) => i.toString(16).padStart(64, '0')
    for (let i = 0; i <= BELL_CAP; i++) { now = i; list.ask(device(i), 'cc.mira.app', false) }
    expect(list.size).toBe(BELL_CAP)
    expect(list.has(device(0))).toBe(false)
    expect(list.has(device(BELL_CAP))).toBe(true)
  })

  it('drops anything saved that is not a request', () => {
    const list = new BellList([{ device: OTHER, app: 'cc.mira.app', until: 10 }, { device: 'nope', app: 'cc.mira.app', until: 10 }, { device: DEVICE, app: 'evil.app', until: 10 }, null], () => 0)
    expect(list.save()).toEqual([{ device: OTHER, app: 'cc.mira.app', until: 10 }])
  })
})

describe('the request to Apple', () => {
  const keys = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pem = async (key: CryptoKey) => {
    const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', key))
    return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`
  }
  const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
  const aBell: Bell = { device: DEVICE, app: 'cc.mira.beta', sandbox: true, until: 1 }

  it('carries a token Apple can verify with the key\'s public half', async () => {
    const pair = await keys()
    const cfg = { key: await pem(pair.privateKey), keyId: 'KEY123', teamId: 'TEAM456' }
    const [head, claims, signature] = (await apnsJwt(cfg, 1_700_000_000_000)).split('.')
    expect(JSON.parse(new TextDecoder().decode(fromB64url(head)))).toEqual({ alg: 'ES256', kid: 'KEY123' })
    expect(JSON.parse(new TextDecoder().decode(fromB64url(claims)))).toEqual({ iss: 'TEAM456', iat: 1_700_000_000 })
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, fromB64url(signature), new TextEncoder().encode(`${head}.${claims}`))).toBe(true)
  })

  it('goes to the right host for the build, for the right app, as an alert that expires', async () => {
    const req = arrivalRequest(aBell, { room: 'friends', name: 'Zora' }, 'jwt', 1_700_000_000_000)
    expect(req.url).toBe(`https://api.sandbox.push.apple.com/3/device/${DEVICE}`)
    expect(req.method).toBe('POST')
    expect(req.headers.get('authorization')).toBe('bearer jwt')
    expect(req.headers.get('apns-topic')).toBe('cc.mira.beta')
    expect(req.headers.get('apns-push-type')).toBe('alert')
    expect(req.headers.get('apns-expiration')).toBe(String(1_700_000_000 + ALERT_LIFE_S))
    expect(await req.json()).toMatchObject({ aps: { alert: { body: 'Zora just landed on your world.' } }, mira: { room: 'friends' } })
    expect(arrivalRequest({ ...aBell, sandbox: undefined }, { room: 'friends', name: '' }, 'jwt', 0).url).toBe(`https://api.push.apple.com/3/device/${DEVICE}`)
  })

  it('reads Apple\'s answer: delivered, device gone, or a failure that keeps the request', async () => {
    expect(await rungOf(new Response(null, { status: 200 }))).toBe('ok')
    expect(await rungOf(new Response('{"reason":"Unregistered"}', { status: 410 }))).toBe('gone')
    expect(await rungOf(new Response('{"reason":"BadDeviceToken"}', { status: 400 }))).toBe('gone')
    expect(await rungOf(new Response('{"reason":"BadTopic"}', { status: 400 }))).toBe('failed')
    expect(await rungOf(new Response(null, { status: 503 }))).toBe('failed')
  })

  it('signs once for many alerts, signs again when the token is old, and never throws', async () => {
    const pair = await keys()
    const cfg = { key: await pem(pair.privateKey), keyId: 'K', teamId: 'T' }
    let now = 1_700_000_000_000
    const sent: string[] = []
    const ring = createBellRinger(cfg, async req => { sent.push((req as Request).headers.get('authorization')!); return new Response(null, { status: 200 }) }, () => now)
    const arrival = { room: 'friends', name: 'Zora' }
    expect(await ring(aBell, arrival)).toBe('ok')
    expect(await ring(aBell, arrival)).toBe('ok')
    expect(sent[1]).toBe(sent[0])
    now += JWT_REUSE_MS
    await ring(aBell, arrival)
    expect(sent[2]).not.toBe(sent[0])
    expect(await createBellRinger(cfg, async () => { throw new Error('offline') })(aBell, arrival)).toBe('failed')
    expect(await createBellRinger({ ...cfg, key: 'not a key' })(aBell, arrival)).toBe('failed')
  })
})

describe('the bell in the game', () => {
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } } }
  const setup = (native: (() => Promise<unknown>) | undefined) => {
    const kept = store(), sent: [boolean, BellDevice][] = []
    let asked = 0
    const make = () => new ArrivalBell(() => (native ? { bell: () => { asked++; return native() } } : {}), () => kept, () => {})
    const send = (on: boolean, d: BellDevice) => { sent.push([on, d]) }
    return { make, sent, send, asked: () => asked }
  }
  const phone = async () => ({ device: DEVICE.toUpperCase(), app: 'cc.mira.app', sandbox: false })

  it('is offered only in the app, in a room that can alert, and asks iOS only on the tap', async () => {
    const web = setup(undefined), webBell = web.make()
    webBell.enter('friends', web.send)
    expect(webBell.offered()).toBe(false)
    expect(await webBell.toggle()).toBe(false)

    const app = setup(phone), bellInApp = app.make()
    expect(bellInApp.offered()).toBe(false)
    bellInApp.enter('friends', app.send)
    expect(bellInApp.offered()).toBe(true)
    expect(app.asked()).toBe(0)
    expect(await bellInApp.toggle()).toBe(true)
    expect(app.sent).toEqual([[true, { device: DEVICE, app: 'cc.mira.app' }]])
    expect(bellInApp.on()).toBe(true)
  })

  it('renews quietly on return to a world asked about, and leaves other worlds alone', async () => {
    const app = setup(phone)
    const first = app.make()
    first.enter('friends', app.send)
    await first.toggle()
    const later = app.make()
    later.enter('elsewhere', app.send)
    expect(later.on()).toBe(false)
    expect(app.asked()).toBe(1)
    later.enter('friends', app.send)
    expect(later.on()).toBe(true)
    await new Promise(r => setTimeout(r, 0))
    expect(app.sent.at(-1)).toEqual([true, { device: DEVICE, app: 'cc.mira.app' }])
    expect(app.sent).toHaveLength(2)
  })

  it('turns off with the address it gave, without asking iOS again', async () => {
    const app = setup(phone), b = app.make()
    b.enter('friends', app.send)
    await b.toggle()
    expect(await b.toggle()).toBe(false)
    expect(app.sent.at(-1)).toEqual([false, { device: DEVICE, app: 'cc.mira.app' }])
    expect(b.on()).toBe(false)
    expect(app.asked()).toBe(1)
  })

  it('stays off when the player or iOS says no, and when the room says it holds nothing', async () => {
    const denied = setup(async () => null), b = denied.make()
    b.enter('friends', denied.send)
    expect(await b.toggle()).toBe(false)
    expect(denied.sent).toEqual([])
    expect(b.on()).toBe(false)

    const app = setup(phone), c = app.make()
    c.enter('friends', app.send)
    await c.toggle()
    c.answered(false)
    expect(c.on()).toBe(false)
  })
})
