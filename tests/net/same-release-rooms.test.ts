/**
 * Players share a room only on the same Mira release (#836, the owner, 10 December 2026:
 * "Just have multiplayer players join other players with the same version").
 *
 * Every release may change terrain or vehicle tuning, so two releases disagree about where the
 * same vehicle is. The bug each case below would catch:
 * - a tab left open across a release, or a store app carrying an older build, driving in the
 *   same room as players on the current release;
 * - two players on the same older release unable to find each other;
 * - a current player, or a build from before this rule, moved out of the room that holds the
 *   world's saved state;
 * - a caller choosing its own release seat by forging the Worker's header;
 * - a client that is behind never told why its friends are not there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { forgetOwnVersion, publicHost, RoomDO, seatRefusal } from '../../server/worker'
import { RELEASE_HEADER, releaseRoomId, RoomRegistry, UNNAMED_RELEASE } from '../../server/registry'
import { playerSearchHints } from '../../server/publicSearch'
import { PROTOCOL_VERSION, releaseOf } from '../../shared/protocol'
import { serverUrl } from '../../src/net/Connection'

const CURRENT = '26.12.2302'
const OLDER = '26.12.2301'

/** A deployment of `version` whose room namespace records where each socket was sent. */
function deployment(version: string | null = CURRENT) {
  const seated: { id: string; release: string | null }[] = []
  const env = {
    ASSETS: {
      async fetch(req: Request): Promise<Response> {
        if (new URL(req.url).pathname === '/build.json' && version) return Response.json({ version: `v${version}` })
        return new Response('not found', { status: 404 })
      },
    },
    ROOMS: {
      idFromName: (name: string) => ({ name }),
      get: (id: { name: string }) => ({
        async fetch(req: Request): Promise<Response> {
          seated.push({ id: id.name, release: req.headers.get(RELEASE_HEADER) })
          return new Response(null, { status: 200 })
        },
      }),
    },
  }
  const join = (query: string, headers: Record<string, string> = {}) =>
    worker.fetch(new Request(`https://mira.cc/ws?${query}`, { headers: { Upgrade: 'websocket', ...headers } }), env as never)
  return { seated, join }
}

beforeEach(() => forgetOwnVersion())
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('where the room server seats a release', () => {
  it('keeps the current release in the room that holds the world', async () => {
    const { seated, join } = deployment()
    await join(`room=friends&rel=${CURRENT}`)
    await join(`room=friends&rel=v${CURRENT}`)
    expect(seated.map(s => s.id)).toEqual(['friends', 'friends'])
  })

  // Bug this guards against: a tab left open since before this rule, or an old pinned page,
  // sends no release at all. Seated with the current release it would stand on older ground
  // and drive older physics beside players on the new ones.
  it('seats a build that names no release with its own kind, never with the current release', async () => {
    const { seated, join } = deployment()
    await join('room=friends')
    await join('room=friends&rel=dev')
    await join('room=friends&rel=../../x')
    await join(`room=friends&rel=${CURRENT}`)
    const apart = releaseRoomId('friends', UNNAMED_RELEASE)
    expect(seated.map(s => s.id)).toEqual([apart, apart, apart, 'friends'])
    expect(seated[0].release).toBe(`${UNNAMED_RELEASE} ${CURRENT}`)
  })

  it('seats another release apart from the current one, and together with itself', async () => {
    const { seated, join } = deployment()
    await join(`room=friends&rel=${OLDER}`)
    await join(`room=friends&rel=${OLDER}`)
    await join(`room=friends&rel=${CURRENT}`)
    expect(seated.map(s => s.id)).toEqual([releaseRoomId('friends', OLDER), releaseRoomId('friends', OLDER), 'friends'])
    expect(seated[0].id).not.toBe(seated[2].id)
    // The room object learns both releases, so it can tell the client which one everyone else is on.
    expect(seated[0].release).toBe(`${OLDER} ${CURRENT}`)
  })

  it('does the same in the public room, for a release ahead as well as behind', async () => {
    const { seated, join } = deployment()
    await join(`room=lobby&assign=1&rel=${OLDER}`)
    await join('room=lobby&assign=1&rel=27.1.101')
    expect(seated.map(s => s.id)).toEqual([releaseRoomId('lobby', OLDER), releaseRoomId('lobby', '27.1.101')])
  })

  it('cannot collide with a room a player can name', async () => {
    const { seated, join } = deployment()
    await join(`room=${encodeURIComponent(releaseRoomId('friends', OLDER))}&rel=${CURRENT}`)
    expect(seated[0].id).not.toBe(releaseRoomId('friends', OLDER))
  })

  it('ignores a release seat forged by the caller', async () => {
    const { seated, join } = deployment()
    await join(`room=friends&rel=${CURRENT}`, { [RELEASE_HEADER]: `${OLDER} ${CURRENT}` })
    expect(seated).toEqual([{ id: 'friends', release: `${CURRENT} ${CURRENT}` }])
  })

  // Bug this guards against: a deploy whose build.json cannot be read for a moment seated every
  // build in one room on the public game. Refused instead; the client tries again.
  it('seats nobody on a public address while the deployment cannot tell its own release', async () => {
    const { seated, join } = deployment(null)
    // Node has no WebSocketPair or status 101; stand both in and read the close code.
    const closes: number[] = []
    vi.stubGlobal('WebSocketPair', class { 0 = {}; 1 = { accept() {}, send() {}, close(code: number) { closes.push(code) } } })
    const OriginalResponse = globalThis.Response
    vi.stubGlobal('Response', class extends OriginalResponse { constructor(body?: BodyInit | null, init?: ResponseInit) { super(body, init?.status === 101 ? { ...init, status: 200 } : init) } })
    await join(`room=friends&rel=${OLDER}`)
    await join('room=friends')
    expect(seated).toEqual([])
    expect(closes).toEqual([4005, 4005])
    // Every address is public unless it is a development one: an older domain gets no pass.
    expect(publicHost('mira.cc') && publicHost('beta.mira.cc') && publicHost('syn3h.example.workers.dev') && publicHost('www.syn3h.com')).toBe(true)
    expect(publicHost('127.0.0.1') || publicHost('localhost') || publicHost('[::1]') || publicHost('mira.test')).toBe(false)
  })

  it('tells the room both releases on every seat, so the room can judge', async () => {
    const { seated, join } = deployment()
    await join(`room=friends&rel=${CURRENT}`)
    expect(seated).toEqual([{ id: 'friends', release: `${CURRENT} ${CURRENT}` }])
  })
})

// Bug this guards against: for a few seconds around a deploy, a Worker still on the previous
// build calls its own release current. It would seat an old client beside players on the new
// release, or a new client apart from them. The room object runs the new build and refuses both.
describe('the room is the judge of a seat', () => {
  const claim = (theirs: string, current: string) => ({ theirs, current })
  it('accepts what a Worker on its own release sends', () => {
    expect(seatRefusal(claim(CURRENT, CURRENT), CURRENT, null, true)).toBe(false)
    expect(seatRefusal(claim(OLDER, CURRENT), CURRENT, OLDER, true)).toBe(false)
    expect(seatRefusal(claim(OLDER, CURRENT), CURRENT, null, true)).toBe(false) // the first arrival of that release
  })
  it('refuses an old client a stale Worker called current', () => {
    expect(seatRefusal(claim(OLDER, OLDER), CURRENT, null, true)).toBe(true)
  })
  it('refuses a current client a stale Worker seated apart', () => {
    expect(seatRefusal(claim(CURRENT, OLDER), CURRENT, null, true)).toBe(true)
    expect(seatRefusal(claim(CURRENT, OLDER), CURRENT, CURRENT, true)).toBe(true)
  })
  it('never mixes two releases in one room, whatever the Worker says', () => {
    expect(seatRefusal(claim(CURRENT, CURRENT), null, OLDER, false)).toBe(true)
    expect(seatRefusal(claim('26.12.2299', CURRENT), CURRENT, OLDER, true)).toBe(true)
  })
  it('holds after a rollback too: the room follows what is deployed, not the highest number', () => {
    expect(seatRefusal(claim(OLDER, OLDER), OLDER, null, true)).toBe(false)
    expect(seatRefusal(claim(CURRENT, CURRENT), OLDER, null, true)).toBe(true)
  })
  it('refuses a seat with no word from the Worker on a public address, and allows it in development', () => {
    expect(seatRefusal(null, CURRENT, null, true)).toBe(true)
    expect(seatRefusal(null, CURRENT, null, false)).toBe(false)
    expect(seatRefusal(null, null, null, true)).toBe(false)
  })

  it('turns the socket away in the room object itself, and closes one seated before it knew', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const closed: number[] = []
    const early = { attachment: { room: 'judge', at: 1, rel: OLDER } as unknown, send() {}, close(code: number) { closed.push(code) }, serializeAttachment(v: unknown) { this.attachment = v }, deserializeAttachment() { return this.attachment } }
    const sockets: unknown[] = [early]
    const state = {
      storage: { get: async () => undefined, put: async () => {}, delete: async () => true, deleteAll: async () => {}, setAlarm: async () => {} },
      waitUntil: () => {}, acceptWebSocket: (ws: unknown) => { sockets.push(ws) }, getWebSockets: () => sockets,
      blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
    }
    const env = {
      ASSETS: { fetch: async () => Response.json({ version: `v${CURRENT}` }) },
      ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
    }
    forgetOwnVersion()
    const room = new RoomDO(state as never, env as never)
    await new Promise((r) => setTimeout(r, 0))
    const ask = (header: string) => room.fetch(new Request('https://mira.cc/ws?room=judge', { headers: { Upgrade: 'websocket', [RELEASE_HEADER]: header } }))
    // Node has no WebSocketPair: a refusal and a seat both need one, so stand one in and watch the close.
    const pairs: { closed: number | null }[] = []
    vi.stubGlobal('WebSocketPair', class { 0 = {}; 1: Record<string, unknown>; constructor() { const p = { closed: null as number | null }; pairs.push(p); this[1] = { accept() {}, send() {}, close(code: number) { p.closed = code }, serializeAttachment() {}, deserializeAttachment() { return null } } } })
    const OriginalResponse = globalThis.Response
    vi.stubGlobal('Response', class extends OriginalResponse { constructor(body?: BodyInit | null, init?: ResponseInit) { super(body, init?.status === 101 ? { ...init, status: 200 } : init) } })
    await ask(`${OLDER} ${OLDER}`)
    expect(pairs.at(-1)?.closed).toBe(4008)
    expect(sockets).toHaveLength(1)
    await ask(`${CURRENT} ${CURRENT}`)
    expect(pairs.at(-1)?.closed).toBeNull()
    expect(sockets).toHaveLength(2)
    // The one seated while the object could not tell its release is closed now that it can.
    expect(closed).toEqual([4008])
  })
})

// Bug this guards against: searching the galaxy for a friend's name and being handed the room
// of a release you are not on. The Worker would seat you in your own release's room of that
// name, which is empty: a search result that leads nowhere.
describe('public search', () => {
  it('never offers a room of another release, as a world or by a player in it', () => {
    const registry = new RoomRegistry()
    for (const room of ['public-alpine', 'public-alpine#2'].map(name => releaseRoomId(name, OLDER))) {
      registry.report(room, 1, 100, 'alpine', 1, 0, 19, 27)
      registry.reportPublicSearch(room, playerSearchHints('zora'), 100, 12)
    }
    expect(registry.publicPlayerCandidates('zora', 100, 12)).toEqual([])
    expect(registry.searchPublicWorlds('alpine', 100, 12).filter(hit => hit.room.room.includes('@'))).toEqual([])
  })
})

describe('how a room of another release is counted', () => {
  // Bug this guards against (#893): the lobby showed four players on Alpine, two of them on an
  // older release in a room of their own. A player entered and found two. The release tool's
  // count must still see all four, since a deploy disconnects every one of them.
  it('stays out of the lobby count per world and in the count read before a release', () => {
    const registry = new RoomRegistry()
    registry.report('public-alpine', 2, 100, 'alpine', 2)
    registry.report(releaseRoomId('public-alpine', OLDER), 2, 100, 'alpine', 2)
    expect(registry.presence(100).byRecipe).toMatchObject([{ recipeId: 'alpine', rooms: 1, players: 2, active: 2 }])
    expect(registry.totals(100)).toEqual({ rooms: 2, players: 4 })
  })

  // Bug this guards against: a room object that slept and woke as its last player left had
  // nothing in memory saying which release it seated. Its closing report went out under the
  // plain room name with nobody in it, and wiped the current release's room from the lobby count.
  it('still reports under its own key after it wakes, down to the report that empties it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    class FakeSocket {
      constructor(public attachment: unknown) {}
      send() {}
      close() {}
      serializeAttachment(v: unknown) { this.attachment = v }
      deserializeAttachment() { return this.attachment }
    }
    const reports: { room: string; players: number }[] = []
    const store = new Map<string, unknown>()
    let sockets: FakeSocket[] = []
    const make = () => {
      const state = {
        storage: {
          get: async (k: string) => store.get(k), put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)) },
          delete: async (k: string) => store.delete(k), deleteAll: async () => { store.clear() }, setAlarm: async () => {},
        },
        waitUntil: () => {}, acceptWebSocket: (ws: FakeSocket) => { sockets.push(ws) }, getWebSockets: () => sockets,
        blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
      }
      const env = { ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async (req: Request) => { reports.push(await req.json()); return new Response(null, { status: 204 }) } }) } }
      return new RoomDO(state as never, env as never)
    }
    const settle = () => new Promise((r) => setTimeout(r, 0))
    // The Worker marked this object as seating an older release; the mark is kept in storage.
    store.set('release', '26.12.2301')
    const ws = new FakeSocket({ room: 'apart', at: 1, release: '26.12.2301' })
    sockets = [ws]
    const woken = make()
    await settle()
    woken.webSocketMessage(ws as never, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'A' }))
    await settle()
    expect(reports.at(-1)).toMatchObject({ room: releaseRoomId('apart', '26.12.2301'), players: 1 })
    // Asleep again, then the player leaves: a new object, no socket left to ask.
    sockets = []
    const last = make()
    await settle()
    reports.length = 0
    last.webSocketClose(ws as never, 1000, '', true)
    await settle()
    expect(reports.length).toBeGreaterThan(0)
    for (const r of reports) expect(r.room).toBe(releaseRoomId('apart', '26.12.2301'))
  })
})

describe('what a client tells the room server', () => {
  it('names its release on every room address, and nothing on a development build', () => {
    vi.stubEnv('PROD', true); vi.stubEnv('VITE_SERVER_URL', undefined)
    vi.stubGlobal('location', { protocol: 'https:', host: 'mira.cc' })
    vi.stubGlobal('__MIRA_BUILD__', `v${CURRENT}`)
    expect(serverUrl('lobby', { assign: '1' })).toBe(`wss://mira.cc/ws?room=lobby&assign=1&rel=${CURRENT}`)
    vi.stubGlobal('__MIRA_BUILD__', 'dev')
    expect(serverUrl('lobby')).toBe('wss://mira.cc/ws?room=lobby')
  })

  it('reads a release with or without its v, and nothing else', () => {
    expect(releaseOf('v26.12.2302')).toBe('26.12.2302')
    expect(releaseOf(' 26.12.2302 ')).toBe('26.12.2302')
    for (const not of [null, undefined, '', 'dev', '26.12', '26.12.2302-beta', '26.12.2302 26.12.2301', 'a.b.c']) expect(releaseOf(not), String(not)).toBeNull()
  })
})
