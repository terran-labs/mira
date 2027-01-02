/**
 * Shared Node HTTP + WebSocket room service used by both `server/dev.ts` and
 * `tools/serve-stable.mjs` so lobby/public-world routes and socket upgrades
 * cannot drift between development and frozen snapshot servers (#1330).
 *
 * All protocol, room, registry, search, and public-world modules are injected
 * via `deps` so `tools/serve-stable.mjs` keeps every runtime class strictly
 * pinned to its served snapshot and degrades cleanly on older snapshots that
 * predate newer modules.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocket, WebSocketServer } from 'ws'
import type { Channel } from '../shared/channel'
import type { CreatedPublicWorld } from '../shared/publicRooms'
import type { PublicSearchHit } from '../shared/publicSearch'
import type { LogFields } from './log'
import type { Peer } from './room'

export interface NodeRoom {
  readonly name: string
  readonly tag?: string
  readonly needsClock?: boolean
  readonly playerCount?: number
  readonly heldCount?: number
  readonly connectionCount?: number
  readonly holdDeadline?: number
  readonly publicEmptyUntil?: number
  readonly worldNameSeed?: number
  connect(peer: Peer, channel?: Channel): void
  disconnect(peer: Peer): void
  receive(peer: Peer, data: string | ArrayBuffer | Uint8Array, requireOccupied?: boolean): void
  tick?(): void
  info?(peer: Peer): { id?: string | number } | undefined
  presence?(includePopulation?: boolean): {
    players: number
    active?: number
    held?: number
    recipeId: string | null
    seed?: number | boolean | null
    populationKeys?: readonly string[]
    searchPrefixes?: readonly string[]
  }
  matchPublicSearch?(query: string): readonly string[]
  archClock?(recipe: string): unknown
}

export interface NodeRoomRegistry {
  entry(room: string): unknown
  publicInUse(room: string, now: number): boolean
  publicWorldsInBiome(recipe: string, now: number): unknown[]
  report(
    room: string,
    players: number,
    now: number,
    recipeId: string | null,
    active?: number,
    held?: number,
    seed?: number | boolean | null,
    nameSeed?: number | boolean,
    clock?: unknown,
  ): unknown
  reportPublicSearch?(room: string, prefixes: readonly string[] | undefined, now: number, capacity: number): void
  presence(now: number): Record<string, unknown>
  publicDirectory?(query: URLSearchParams, now: number, capacity: number): unknown
  assign?(request: {
    base: string
    cap: number
    softCap?: number
    prefer?: string | null
    full?: string | null
  }, now: number): string | null
  publicPlayerCandidates?(query: string, now: number, capacity: number): readonly string[]
  publicPlayerHits?(
    room: string,
    query: string,
    matchedNames: readonly string[] | undefined,
    now: number,
    capacity: number,
  ): readonly PublicSearchHit[]
  searchPublicWorlds?(query: string, now: number, capacity: number): readonly PublicSearchHit[]
}

export interface NodePresenceReporter {
  report(report: Record<string, unknown>, seed: unknown): Promise<void>
}

export interface NodeLobbyPopulation {
  report(room: string, activePlayerKeys: Iterable<string>, now: number): void
  snapshot(now: number): unknown
}

export interface NodePublicWorldClaims {
  reserve(proposal: unknown, now: number): Promise<CreatedPublicWorld | string>
  forSocket(room: string, now: number): { world: CreatedPublicWorld; pending: boolean } | null
  forGuest(room: string): CreatedPublicWorld | null
  consume(room: string, attempt: unknown, now: number): Promise<boolean>
  canReport(room: string, players: number, held: number): boolean
  seen(room: string, now: number, nameSeed?: unknown): Promise<void>
}

export interface NodeRoomServiceDeps {
  Room: new (name: string, options?: Record<string, unknown>) => NodeRoom
  CLOCK_MS?: number
  WebSocketServer: typeof WebSocketServer
  WebSocket: Pick<typeof WebSocket, 'OPEN'>
  roomName: (raw: string | null | undefined) => string
  parseRequestUrl?: (raw: string | null | undefined, base?: string) => URL | null
  maxClientFrameBytes?: () => number
  CLOSE_BUSY?: number
  CLOSE_ROOM_UNAVAILABLE?: number
  MAX_ROOM_PLAYERS?: number
  PROTOCOL_VERSION?: number
  parseJson?: <T = unknown>(raw: string, handshake?: 'hello' | 'welcome') => T | null
  RoomRegistry?: new () => NodeRoomRegistry
  isPublicBase?: (name: string) => boolean
  PRESENCE_TTL_MS?: number
  PresenceReporter?: new (send: (report: Record<string, unknown>) => Promise<void>) => NodePresenceReporter
  LobbyPopulation?: new (roomTtlMs: number) => NodeLobbyPopulation
  PublicWorldClaims?: new (
    occupancy: (room: string) => unknown,
    isLive: (room: string, now: number) => boolean,
    worldsInBiome: (recipe: string, now: number) => unknown[],
  ) => NodePublicWorldClaims
  cleanPublicWorldProposal?: (value: unknown) => unknown
  publicWorldReservation?: (world: CreatedPublicWorld, now?: number) => unknown
  createdPublicRoom?: (room: string | null | undefined) => { recipeId: string; slot: number } | null
  exactPublicBase?: (address: string) => string | null
  exactPublicRoom?: (address: string) => string | null
  MEET_ROOM_SOFT_CAP?: number
  PUBLIC_SEARCH_BODY_MAX?: number
  allowPublicSearch?: (key: unknown) => boolean
  publicSearchResponse?: (worlds: readonly PublicSearchHit[], players: readonly PublicSearchHit[]) => Response
  readSearchQuery?: (body: string | null) => string | null
}

export interface NodeRoomServiceOptions {
  /** Resolve the room channel for an incoming WebSocket upgrade request. */
  resolveChannel: (req: IncomingMessage) => Channel
  /** Extra Room constructor options (creator key, reserved names, voice provider). */
  roomOptions?: Record<string, unknown>
  /** Disable public room overflow assignment when false (default: `process.env.PUBLIC_OVERFLOW !== 'off'`). */
  publicOverflow?: boolean
  /** Optional origin allowlist check; defaults to `allowedNodeOrigin`. */
  allowedOrigin?: (req: IncomingMessage) => boolean
  logEvent?: (event: string, data: LogFields) => void
  logError?: (event: string, error: unknown, data: LogFields) => void
}

export interface NodeRoomService {
  readonly rooms: Map<string, NodeRoom>
  readonly sockets: WebSocketServer
  handleHttp(req: IncomingMessage, res: ServerResponse): boolean
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void
  close(): Promise<void>
}

const DEFAULT_CLOCK_MS = 1000
const DEFAULT_PRESENCE_TTL_MS = 90_000
const DEFAULT_MAX_ROOM_PLAYERS = 12
const DEFAULT_CLOSE_BUSY = 4005
const DEFAULT_CLOSE_ROOM_UNAVAILABLE = 4007
const DEFAULT_PUBLIC_SEARCH_BODY_MAX = 256
const PUBLIC_WORLD_BODY_MAX = 512

function defaultParseRequestUrl(raw: string | null | undefined, base = 'http://localhost'): URL | null {
  try {
    return new URL(raw ?? '/', base)
  } catch {
    return null
  }
}

/**
 * Origin check shared by local dev and preview/stable Node servers:
 * permits non-browser clients (no Origin), the broker-supplied `PASEO_PREVIEW_ORIGIN`,
 * loopback origins (`localhost`, `127.0.0.1`, `::1`), and exact same-host requests
 * (matching `server/worker.ts`'s `origin === url.origin` rule for proxied previews).
 */
export function allowedNodeOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  if (process.env.PASEO_PREVIEW_ORIGIN) {
    if (origin === process.env.PASEO_PREVIEW_ORIGIN) return true
    try {
      if (new URL(origin).origin === new URL(process.env.PASEO_PREVIEW_ORIGIN).origin) return true
    } catch { /* ignore malformed env */ }
  }
  try {
    const u = new URL(origin)
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === '::1') return true
    const host = req.headers.host
    if (host && (u.protocol === 'http:' || u.protocol === 'https:') && u.host.toLowerCase() === host.toLowerCase()) return true
    return false
  } catch {
    return false
  }
}

export function createNodeRoomService(deps: NodeRoomServiceDeps, options: NodeRoomServiceOptions): NodeRoomService {
  const {
    Room,
    CLOCK_MS = DEFAULT_CLOCK_MS,
    WebSocketServer: WsServer,
    WebSocket: WsClass,
    roomName,
    parseRequestUrl = defaultParseRequestUrl,
    maxClientFrameBytes,
    CLOSE_BUSY = DEFAULT_CLOSE_BUSY,
    CLOSE_ROOM_UNAVAILABLE = DEFAULT_CLOSE_ROOM_UNAVAILABLE,
    MAX_ROOM_PLAYERS = DEFAULT_MAX_ROOM_PLAYERS,
    PROTOCOL_VERSION,
    parseJson,
    RoomRegistry,
    isPublicBase,
    PRESENCE_TTL_MS = DEFAULT_PRESENCE_TTL_MS,
    PresenceReporter,
    LobbyPopulation,
    PublicWorldClaims,
    cleanPublicWorldProposal,
    publicWorldReservation,
    createdPublicRoom,
    exactPublicBase,
    exactPublicRoom,
    MEET_ROOM_SOFT_CAP,
    PUBLIC_SEARCH_BODY_MAX = DEFAULT_PUBLIC_SEARCH_BODY_MAX,
    allowPublicSearch,
    publicSearchResponse,
    readSearchQuery,
  } = deps

  const allowedOrigin = options.allowedOrigin ?? allowedNodeOrigin
  const publicOverflow = options.publicOverflow ?? (process.env.PUBLIC_OVERFLOW !== 'off')
  const logEvent = options.logEvent ?? (() => {})
  const logError = options.logError ?? (() => {})

  const rooms = new Map<string, NodeRoom>()
  const registry = RoomRegistry ? new RoomRegistry() : null
  const population = LobbyPopulation ? new LobbyPopulation(PRESENCE_TTL_MS) : null
  const publicWorlds = registry && PublicWorldClaims
    ? new PublicWorldClaims(
      room => registry.entry(room),
      (room, now) => registry.publicInUse(room, now),
      (recipe, now) => registry.publicWorldsInBiome(recipe, now),
    )
    : null
  const reporters = new Map<string, NodePresenceReporter>()
  const clocks = new Map<NodeRoom, ReturnType<typeof setTimeout>>()
  const holds = new Map<NodeRoom, ReturnType<typeof setTimeout>>()
  const clockOn = new Set<NodeRoom>()

  const wss = new WsServer({ noServer: true, maxPayload: maxClientFrameBytes?.() ?? 16 * 1024 })

  function report(room: NodeRoom): void {
    if (!registry || !PresenceReporter || typeof room.presence !== 'function') return
    let reporter = reporters.get(room.name)
    if (!reporter) {
      reporter = new PresenceReporter(async r => {
        const now = Date.now()
        const roomId = String(r.room)
        const players = Number(r.players ?? 0)
        const held = typeof r.held === 'number' ? r.held : undefined
        const created = createdPublicRoom?.(roomId)
        if (created && publicWorlds && !publicWorlds.canReport(roomId, players, held ?? 0)) return
        if (created) await publicWorlds?.seen(roomId, now, r.nameSeed)
        registry.report(
          roomId,
          players,
          now,
          (r.recipeId as string | null) ?? null,
          typeof r.active === 'number' ? r.active : undefined,
          held,
          r.seed as number | boolean | null | undefined,
          r.nameSeed as number | boolean | undefined,
          r.clock,
        )
        registry.reportPublicSearch?.(roomId, r.searchPrefixes as readonly string[] | undefined, now, MAX_ROOM_PLAYERS)
        population?.report(roomId, (r.populationKeys as Iterable<string> | undefined) ?? [], now)
      })
      reporters.set(room.name, reporter)
    }
    const presence = room.presence(true)
    const value: Record<string, unknown> = {
      room: room.name,
      ...presence,
      ...(room.worldNameSeed !== undefined ? { nameSeed: room.worldNameSeed } : {}),
    }
    void reporter.report(value, room.worldNameSeed !== undefined ? [presence.seed, room.worldNameSeed] : presence.seed)
  }

  function keepClock(room: NodeRoom): void {
    if (clocks.has(room) || !room.needsClock) return
    clocks.set(room, setTimeout(() => {
      clocks.delete(room)
      if (rooms.get(room.name) !== room) return
      room.tick?.()
      report(room)
      keepClock(room)
      if (!clocks.has(room)) stopClock(room, 'not_needed')
    }, CLOCK_MS))
    if (!clockOn.has(room)) {
      clockOn.add(room)
      logEvent('clock_start', { room: room.tag ?? room.name })
    }
  }

  function stopClock(room: NodeRoom, reason: string): void {
    clearTimeout(clocks.get(room))
    clocks.delete(room)
    if (clockOn.delete(room)) logEvent('clock_stop', { room: room.tag ?? room.name, reason })
  }

  async function publicSearchRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!registry || !allowPublicSearch || !publicSearchResponse || !readSearchQuery
      || typeof registry.searchPublicWorlds !== 'function'
      || typeof registry.publicPlayerCandidates !== 'function'
      || typeof registry.publicPlayerHits !== 'function') {
      req.resume()
      res.writeHead(404)
      res.end()
      return
    }
    if (!allowedOrigin(req)) { req.resume(); res.writeHead(403); res.end(); return }
    if (!allowPublicSearch(req.headers['x-mira-search-key'])) { req.resume(); res.writeHead(429); res.end(); return }
    if (Number(req.headers['content-length'] ?? 0) > PUBLIC_SEARCH_BODY_MAX) {
      req.resume()
      res.writeHead(400, { connection: 'close' })
      res.end()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const data of req) {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data)
      size += chunk.byteLength
      if (size > PUBLIC_SEARCH_BODY_MAX) {
        req.resume()
        res.writeHead(400, { connection: 'close' })
        res.end()
        return
      }
      chunks.push(chunk)
    }
    const query = readSearchQuery(Buffer.concat(chunks).toString('utf8'))
    if (query === null) { res.writeHead(400); res.end(); return }
    if (res.destroyed) return
    const now = Date.now()
    const players = registry.publicPlayerCandidates(query, now, MAX_ROOM_PLAYERS).flatMap(room =>
      registry.publicPlayerHits!(room, query, rooms.get(room)?.matchPublicSearch?.(query), now, MAX_ROOM_PLAYERS))
    const result = publicSearchResponse(registry.searchPublicWorlds(query, now, MAX_ROOM_PLAYERS), players)
    res.writeHead(result.status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(await result.text())
  }

  async function publicWorldsRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!publicWorlds || !cleanPublicWorldProposal || !publicWorldReservation) {
      req.resume()
      res.writeHead(404)
      res.end()
      return
    }
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET') {
      const room = parseRequestUrl(req.url)?.searchParams.get('room') ?? ''
      const world = publicWorlds.forGuest(room)
      send(world ? 200 : 404, world)
      return
    }
    if (req.method !== 'POST') { req.resume(); res.writeHead(405, { allow: 'GET, POST' }); res.end(); return }
    if (!allowedOrigin(req)) { req.resume(); res.writeHead(403); res.end(); return }
    if (Number(req.headers['content-length'] ?? 0) > PUBLIC_WORLD_BODY_MAX) {
      req.resume()
      res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' })
      res.end(JSON.stringify({ code: 'invalid-proposal' }))
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const data of req) {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data)
      size += chunk.byteLength
      if (size > PUBLIC_WORLD_BODY_MAX) {
        req.resume()
        res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' })
        res.end(JSON.stringify({ code: 'invalid-proposal' }))
        return
      }
      chunks.push(chunk)
    }
    let body: unknown
    try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { /* Invalid JSON is a bad proposal. */ }
    const proposal = cleanPublicWorldProposal(body)
    const result = proposal ? await publicWorlds.reserve(proposal, Date.now()) : 'invalid-proposal'
    if (typeof result !== 'string') send(200, publicWorldReservation(result))
    else send(result === 'capacity' ? 503 : result === 'invalid-proposal' ? 400 : 409, { code: result })
  }

  function handleHttp(req: IncomingMessage, res: ServerResponse): boolean {
    const path = (req.url ?? '').split('?')[0]
    if (path === '/public-worlds') {
      if (!publicWorlds || !cleanPublicWorldProposal || !publicWorldReservation) return false
      void publicWorldsRequest(req, res).catch(() => { if (!res.headersSent) res.writeHead(503); res.end() })
      return true
    }
    if (path === '/public-rooms') {
      if (req.method === 'POST') {
        if (!registry || !allowPublicSearch || !publicSearchResponse || !readSearchQuery) return false
        void publicSearchRequest(req, res).catch(() => { if (!res.headersSent) res.writeHead(503); res.end() })
        return true
      }
      if (!registry || typeof registry.publicDirectory !== 'function') return false
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET, POST' })
        res.end('GET or POST only')
        return true
      }
      const url = parseRequestUrl(req.url)
      const directory = url ? registry.publicDirectory(url.searchParams, Date.now(), MAX_ROOM_PLAYERS) : null
      if (directory === 'expired') {
        res.writeHead(409, { 'cache-control': 'no-store' })
        res.end('public room ranking expired')
        return true
      }
      if (!directory) {
        res.writeHead(400)
        res.end('invalid public room query')
        return true
      }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(directory))
      return true
    }
    if (path === '/presence') {
      if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }); res.end('GET only'); return true }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      const now = Date.now()
      const payload = registry
        ? { ...registry.presence(now), ...(population ? { population: population.snapshot(now) } : {}) }
        : { version: 1, generatedAt: now, ttlMs: PRESENCE_TTL_MS, byRecipe: [] }
      res.end(JSON.stringify(payload))
      return true
    }
    if (path === '/status') {
      if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }); res.end('GET only'); return true }
      const live = [...rooms.values()]
        .map((r) => (typeof r.playerCount === 'number' ? r.playerCount - (r.heldCount ?? 0) : (r.connectionCount ?? 0)))
        .filter((n) => n > 0)
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ rooms: live.length, players: live.reduce((a, b) => a + b, 0) }))
      return true
    }
    if (path === '/ws') {
      if (!allowedOrigin(req)) { req.resume(); res.writeHead(403); res.end('forbidden origin'); return true }
      req.resume()
      res.writeHead(426, { 'content-type': 'text/plain' })
      res.end('expected a websocket')
      return true
    }
    // The Worker's analytics reports (/e). Local/snapshot servers record none: take them and say
    // nothing, so a page's report on leaving is not a 404 in the browser's console.
    if (path === '/e') {
      req.resume()
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); res.end('POST only'); return true }
      res.writeHead(204)
      res.end()
      return true
    }
    return false
  }

  function attach(
    ws: WebSocket,
    name: string,
    roomChannel: Channel,
    requireOccupied = false,
    created?: { world: CreatedPublicWorld; pending: boolean },
  ): void {
    let room = rooms.get(name)
    if (!room) {
      const ctorOptions: Record<string, unknown> = {
        askClock: async (far: string, recipe: string) => rooms.get(far)?.archClock?.(recipe) ?? null,
        ...options.roomOptions,
        channel: roomChannel,
        ...(created ? { createdWorld: created.world } : {}),
      }
      room = new Room(name, ctorOptions)
      rooms.set(name, room)
    }
    const r = room
    const peer: Peer = {
      send(data) {
        if (ws.readyState === WsClass.OPEN) ws.send(data)
      },
      close(code, reason) {
        ws.close(code, reason)
      },
    }
    r.connect(peer, roomChannel)
    const openedAt = Date.now()
    logEvent('socket_open', { room: r.tag ?? r.name, sockets: wss.clients.size })
    let pendingWorld = created?.pending === true
    let openingWorld = false
    ws.on('message', async (data, isBinary) => {
      try {
        if (pendingWorld) {
          if (openingWorld) return
          const hello = isBinary || !parseJson
            ? null
            : parseJson<{ type?: unknown; v?: unknown; claim?: unknown }>(data.toString(), 'hello')
          if (hello?.type !== 'hello' || hello.v !== PROTOCOL_VERSION || !publicWorlds) {
            ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
            return
          }
          openingWorld = true
          let allowed = false
          try {
            allowed = await publicWorlds.consume(name, hello.claim, Date.now())
          } finally {
            openingWorld = false
          }
          if (ws.readyState !== WsClass.OPEN) return
          if (!allowed) {
            ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
            return
          }
          pendingWorld = false
          r.receive(peer, data.toString())
        } else if (isBinary) {
          const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
          r.receive(peer, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
        } else if (requireOccupied) {
          r.receive(peer, data.toString(), true)
        } else {
          r.receive(peer, data.toString())
        }
        report(r)
        if (typeof r.info === 'function' && r.info(peer)) {
          clearTimeout(holds.get(r))
          holds.delete(r)
        }
        keepClock(r)
      } catch (error) {
        logError('error', error, { where: 'message', room: r.tag ?? r.name })
        if (ws.readyState === WsClass.OPEN) ws.close(1011, 'server error')
      }
    })
    ws.on('close', (code) => {
      // ws reports an abnormal closure (no close frame) as 1006: the Worker's wasClean false.
      const playerId = typeof r.info === 'function' ? r.info(peer)?.id ?? null : null
      logEvent('socket_close', { room: r.tag ?? r.name, player: playerId, code, clean: code !== 1006, openMs: Date.now() - openedAt })
      r.disconnect(peer)
      report(r)
      const until = r.publicEmptyUntil ?? 0
      if (until > Date.now() && rooms.get(name) === r) {
        stopClock(r, 'empty')
        clearTimeout(holds.get(r))
        holds.set(r, setTimeout(() => {
          holds.delete(r)
          r.tick?.()
          report(r)
          if (r.connectionCount === 0 && rooms.get(name) === r) {
            rooms.delete(name)
            reporters.delete(name)
          }
        }, until - Date.now() + 1))
      } else if (r.connectionCount === 0 && rooms.get(name) === r) {
        rooms.delete(name)
        reporters.delete(name)
        clearTimeout(holds.get(r))
        holds.delete(r)
        stopClock(r, 'empty')
        logEvent('room_cleanup', { room: r.tag ?? r.name, reason: 'empty' })
      } else if (typeof r.connectionCount === 'number' && typeof r.heldCount === 'number' && r.heldCount === r.connectionCount) {
        stopClock(r, 'only_held')
        if (created && !holds.has(r) && typeof r.holdDeadline === 'number') {
          holds.set(r, setTimeout(() => {
            holds.delete(r)
            r.tick?.()
            report(r)
            if (r.connectionCount === 0 && rooms.get(name) === r) {
              rooms.delete(name)
              reporters.delete(name)
            }
          }, Math.max(1, r.holdDeadline - Date.now() + 1)))
        }
      }
    })
    ws.on('error', (error) => {
      const playerId = typeof r.info === 'function' ? r.info(peer)?.id ?? null : null
      logError('socket_error', error, { room: r.tag ?? r.name, player: playerId })
      ws.close()
    })
  }

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = parseRequestUrl(req.url)
    if (!url || url.pathname !== '/ws' || !allowedOrigin(req)) {
      socket.destroy()
      return
    }
    const roomChannel = options.resolveChannel(req)
    wss.handleUpgrade(req, socket, head, (ws) => {
      const asked = url.searchParams.get('room') ?? ''
      const base = exactPublicBase?.(asked) ?? null
      if (base) {
        const exact = exactPublicRoom?.(asked) ?? null
        if (exact && createdPublicRoom?.(exact)) {
          const target = publicWorlds?.forSocket(exact, Date.now()) ?? null
          if (!target) ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
          else attach(ws, exact, roomChannel, false, target)
          return
        }
        if (!exact || (exact !== base && !registry?.publicInUse(exact, Date.now()))) {
          ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
          return
        }
        attach(ws, exact, roomChannel, exact !== base)
        return
      }
      const name = roomName(asked)
      const softCap = url.searchParams.get('meet') === '1' ? MEET_ROOM_SOFT_CAP : undefined
      const chosen = publicOverflow && registry && typeof registry.assign === 'function'
        && isPublicBase?.(name) && url.searchParams.get('assign') === '1'
        ? registry.assign({
          base: name,
          cap: MAX_ROOM_PLAYERS,
          ...(softCap !== undefined ? { softCap } : {}),
          prefer: url.searchParams.get('prefer'),
          full: url.searchParams.get('full'),
        }, Date.now())
        : name
      if (chosen === null) ws.close(CLOSE_BUSY, 'busy')
      else attach(ws, chosen, roomChannel)
    })
  }

  async function close(): Promise<void> {
    for (const t of clocks.values()) clearTimeout(t)
    clocks.clear()
    clockOn.clear()
    for (const t of holds.values()) clearTimeout(t)
    holds.clear()
    for (const ws of wss.clients) ws.terminate()
    wss.close()
    rooms.clear()
    reporters.clear()
  }

  return { rooms, sockets: wss, handleHttp, handleUpgrade, close }
}
