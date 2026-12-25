/**
 * Local room server over Node `ws`. `npm run server`, then point the client at
 * ws://localhost:8787 (the default in development).
 *
 *   PORT=8787 npm run server
 *   MIRA_CHANNEL=beta npm run server  // use beta world defaults in local rooms
 */
import { CLOSE_BUSY, CLOSE_ROOM_UNAVAILABLE, MAX_ROOM_PLAYERS, PROTOCOL_VERSION, maxClientFrameBytes, parseJson } from '../shared/protocol'
import { createdPublicRoom, exactPublicBase, exactPublicRoom, MEET_ROOM_SOFT_CAP, type CreatedPublicWorld } from '../shared/publicRooms'
import type { Channel } from '../shared/channel'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { CLOCK_MS, type Peer, Room } from './room'
import { parseRequestUrl, roomName } from './util'
import { logError, logEvent } from './log'
import { CloudflareRealtime, voiceConfig } from './voiceProvider'
import { isPublicBase, PRESENCE_TTL_MS, RoomRegistry } from './registry'
import { PUBLIC_SEARCH_BODY_MAX } from '../shared/publicSearch'
import { allowPublicSearch, publicSearchResponse, readSearchQuery } from './publicSearch'
import { PresenceReporter } from './presenceReporter'
import { LobbyPopulation } from './lobbyPopulation'
import { cleanPublicWorldProposal, PublicWorldClaims, publicWorldReservation } from './publicWorldCreation'

const port = Number(process.env.PORT ?? 8787)
const channel: Channel = process.env.MIRA_CHANNEL === 'beta' ? 'beta' : 'production'
const rooms = new Map<string, Room>()
// Room voice, when the four VOICE_* values are in this process's environment (server/voiceProvider.ts).
const devVoiceConfig = voiceConfig(process.env)
const devVoice = devVoiceConfig ? new CloudflareRealtime(devVoiceConfig) : null
const registry = new RoomRegistry()
const population = new LobbyPopulation(PRESENCE_TTL_MS)
const publicWorlds = new PublicWorldClaims(room => registry.entry(room), (room, now) => registry.publicInUse(room, now),
  (recipe, now) => registry.publicWorldsInBiome(recipe, now))
const reporters = new Map<string, PresenceReporter>()
function report(room: Room): void {
  let reporter = reporters.get(room.name)
  if (!reporter) {
    reporter = new PresenceReporter(async r => {
      const now = Date.now()
      const created = createdPublicRoom(r.room)
      if (created && !publicWorlds.canReport(r.room, r.players, r.held ?? 0, now)) return
      registry.report(r.room, r.players, now, r.recipeId, r.active, r.held, r.seed, r.nameSeed)
      registry.reportPublicSearch(r.room, r.searchPrefixes, now, MAX_ROOM_PLAYERS)
      if (created && !registry.entry(r.room)) await publicWorlds.retire(r.room)
      population.report(r.room, r.populationKeys ?? [], now)
    })
    reporters.set(room.name, reporter)
  }
  const presence = room.presence(true)
  const value = { room: room.name, ...presence, nameSeed: room.worldNameSeed }
  void reporter.report(value, [presence.seed, value.nameSeed])
}

/**
 * The room's own clock, as the Worker runs it with an alarm (RoomDO.keepClock): a tick every
 * CLOCK_MS while the room needs one, and nothing otherwise.
 */
const clocks = new Map<Room, ReturnType<typeof setTimeout>>()
const holds = new Map<Room, ReturnType<typeof setTimeout>>()
/** Rooms whose clock is running, for the clock_start and clock_stop lines. */
const clockOn = new Set<Room>()
function keepClock(room: Room): void {
  if (clocks.has(room) || !room.needsClock) return
  clocks.set(room, setTimeout(() => {
    clocks.delete(room)
    if (rooms.get(room.name) !== room) return
    room.tick()
    report(room)
    keepClock(room)
    if (!clocks.has(room)) stopClock(room, 'not_needed')
  }, CLOCK_MS))
  if (!clockOn.has(room)) {
    clockOn.add(room)
    logEvent('clock_start', { room: room.tag })
  }
}
function stopClock(room: Room, reason: string): void {
  clearTimeout(clocks.get(room))
  clocks.delete(room)
  if (clockOn.delete(room)) logEvent('clock_stop', { room: room.tag, reason })
}

const http = createServer((req, res) => {
  const path = (req.url ?? '').split('?')[0]
  if (path === '/public-worlds') {
    void publicWorldsRequest(req, res).catch(() => { if (!res.headersSent) res.writeHead(503); res.end() })
    return
  }
  if (path === '/public-rooms' && req.method === 'POST') {
    void publicSearchRequest(req, res).catch(() => { if (!res.headersSent) res.writeHead(503); res.end() })
    return
  }
  if (path === '/presence' || path === '/status' || path === '/public-rooms') {
    if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }); res.end('GET only'); return }
  }
  if (path === '/public-rooms') {
    const url = parseRequestUrl(req.url)
    const directory = url ? registry.publicDirectory(url.searchParams, Date.now(), MAX_ROOM_PLAYERS) : null
    if (directory === 'expired') { res.writeHead(409, { 'cache-control': 'no-store' }); res.end('public room ranking expired'); return }
    if (!directory) { res.writeHead(400); res.end('invalid public room query'); return }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(directory))
    return
  }
  if (path === '/presence') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    const now = Date.now()
    res.end(JSON.stringify({ ...registry.presence(now), population: population.snapshot(now) }))
    return
  }
  if (path === '/ws') {
    if (!allowedDevOrigin(req.headers.origin)) { req.resume(); res.writeHead(403); res.end('forbidden origin'); return }
    req.resume()
    res.writeHead(426, { 'content-type': 'text/plain' })
    res.end('expected a websocket')
    return
  }
  // The Worker's analytics reports (/e). A dev server records none: take them and say nothing,
  // so a page's report on leaving is not a 404 in the browser's console.
  if (path === '/e') {
    req.resume()
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); res.end('POST only'); return }
    res.writeHead(204); res.end(); return
  }
  // The same answer the Worker gives at /status: counts only (held places are not connected).
  if ((req.url ?? '').split('?')[0] === '/status') {
    const live = [...rooms.values()].map((r) => r.playerCount - r.heldCount).filter((n) => n > 0)
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ rooms: live.length, players: live.reduce((a, b) => a + b, 0) }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/plain' })
  const counts = [...rooms.values()].map((r) => `${r.name}: ${r.playerCount}`)
  res.end(`Mira room server\n${counts.join('\n')}\n`)
})

const wss = new WebSocketServer({ noServer: true, maxPayload: maxClientFrameBytes() })

function allowedDevOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  if (process.env.PASEO_PREVIEW_ORIGIN && origin === process.env.PASEO_PREVIEW_ORIGIN) return true
  try {
    const u = new URL(origin)
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === '::1'
  } catch {
    return false
  }
}

async function publicSearchRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!allowedDevOrigin(req.headers.origin)) { req.resume(); res.writeHead(403); res.end(); return }
  if (!allowPublicSearch(req.headers['x-mira-search-key'])) { req.resume(); res.writeHead(429); res.end(); return }
  if (Number(req.headers['content-length'] ?? 0) > PUBLIC_SEARCH_BODY_MAX) { req.resume(); res.writeHead(400, { connection: 'close' }); res.end(); return }
  const chunks: Buffer[] = []
  let size = 0
  for await (const data of req) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data)
    size += chunk.byteLength
    if (size > PUBLIC_SEARCH_BODY_MAX) { req.resume(); res.writeHead(400, { connection: 'close' }); res.end(); return }
    chunks.push(chunk)
  }
  const query = readSearchQuery(Buffer.concat(chunks).toString('utf8'))
  if (query === null) { res.writeHead(400); res.end(); return }
  if (res.destroyed) return
  const now = Date.now()
  const players = registry.publicPlayerCandidates(query, now, MAX_ROOM_PLAYERS).flatMap(room =>
    registry.publicPlayerHits(room, query, rooms.get(room)?.matchPublicSearch(query), now, MAX_ROOM_PLAYERS))
  const result = publicSearchResponse(registry.searchPublicWorlds(query, now, MAX_ROOM_PLAYERS), players)
  res.writeHead(result.status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(await result.text())
}

async function publicWorldsRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'GET') {
    const room = parseRequestUrl(req.url)?.searchParams.get('room') ?? ''
    const world = publicWorlds.forGuest(room, Date.now())
    send(world ? 200 : 404, world)
    return
  }
  if (req.method !== 'POST') { req.resume(); res.writeHead(405, { allow: 'GET, POST' }); res.end(); return }
  if (!allowedDevOrigin(req.headers.origin)) { req.resume(); res.writeHead(403); res.end(); return }
  if (Number(req.headers['content-length'] ?? 0) > 512) { req.resume(); res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }); res.end(JSON.stringify({ code: 'invalid-proposal' })); return }
  const chunks: Buffer[] = []
  let size = 0
  for await (const data of req) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data)
    size += chunk.byteLength
    if (size > 512) { req.resume(); res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }); res.end(JSON.stringify({ code: 'invalid-proposal' })); return }
    chunks.push(chunk)
  }
  let body: unknown
  try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { /* Invalid JSON is a bad proposal. */ }
  const proposal = cleanPublicWorldProposal(body)
  const result = proposal ? await publicWorlds.reserve(proposal, Date.now()) : 'invalid-proposal'
  if (typeof result !== 'string') send(200, publicWorldReservation(result))
  else send(result === 'capacity' ? 503 : result === 'invalid-proposal' ? 400 : 409, { code: result })
}

http.on('upgrade', (req, socket, head) => {
  const url = parseRequestUrl(req.url)
  if (!url || url.pathname !== '/ws' || !allowedDevOrigin(req.headers.origin)) {
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const asked = url.searchParams.get('room') ?? ''
    const base = exactPublicBase(asked)
    if (base) {
      const exact = exactPublicRoom(asked)
      if (exact && createdPublicRoom(exact)) {
        const target = publicWorlds.forSocket(exact, Date.now())
        if (target === 'joining') ws.close(CLOSE_BUSY, 'busy')
        else if (!target) ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
        else attach(ws, exact, true, target)
        return
      }
      if (!exact || (exact !== base && !registry.publicInUse(exact, Date.now()))) {
        ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
        return
      }
      attach(ws, exact, exact !== base)
      return
    }
    const name = roomName(asked)
    const softCap = url.searchParams.get('meet') === '1' ? MEET_ROOM_SOFT_CAP : undefined
    const chosen = process.env.PUBLIC_OVERFLOW !== 'off' && isPublicBase(name) && url.searchParams.get('assign') === '1'
      ? registry.assign({ base: name, cap: MAX_ROOM_PLAYERS, ...(softCap !== undefined ? { softCap } : {}), prefer: url.searchParams.get('prefer'), full: url.searchParams.get('full') }, Date.now())
      : name
    if (chosen === null) ws.close(CLOSE_BUSY, 'busy')
    else attach(ws, chosen)
  })
})

function attach(ws: WebSocket, name: string, requireOccupied = false, created?: { world: CreatedPublicWorld; pending: boolean }): void {
  let room = rooms.get(name)
  if (!room) {
    room = new Room(name, {
      channel, creatorKeySha256: process.env.CREATOR_KEY_SHA256,
      reservedNames: process.env.CREATOR_RESERVED_NAMES, voice: devVoice, createdWorld: created?.world,
    })
    rooms.set(name, room)
  }
  const r = room
  const peer: Peer = {
    send(data) {
      if (ws.readyState === ws.OPEN) ws.send(data)
    },
    close(code, reason) {
      ws.close(code, reason)
    },
  }
  r.connect(peer)
  const openedAt = Date.now()
  logEvent('socket_open', { room: r.tag, sockets: wss.clients.size })
  let pendingWorld = created?.pending === true
  let openingWorld = false
  ws.on('message', async (data, isBinary) => {
    try {
      if (pendingWorld) {
        if (openingWorld) return
        const hello = isBinary ? null : parseJson<{ type?: unknown; v?: unknown; claim?: unknown }>(data.toString(), 'hello')
        if (hello?.type !== 'hello' || hello.v !== PROTOCOL_VERSION) { ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable'); return }
        openingWorld = true
        let allowed = false
        try {
          allowed = await publicWorlds.consume(name, hello.claim, Date.now())
        } finally {
          openingWorld = false
        }
        if (ws.readyState !== ws.OPEN) return
        if (!allowed || !created || Date.now() >= created.world.expiresAt) { ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable'); return }
        pendingWorld = false
        r.receive(peer, data.toString())
      } else if (isBinary) {
        const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
        r.receive(peer, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
      } else {
        r.receive(peer, data.toString(), requireOccupied)
      }
      report(r)
      if (r.info(peer)) {
        clearTimeout(holds.get(r))
        holds.delete(r)
      }
      keepClock(r)
    } catch (error) {
      logError('error', error, { where: 'message', room: r.tag })
      if (ws.readyState === ws.OPEN) ws.close(1011, 'server error')
    }
  })
  ws.on('close', (code) => {
    // ws reports an abnormal closure (no close frame) as 1006: the Worker's wasClean false.
    logEvent('socket_close', { room: r.tag, player: r.info(peer)?.id ?? null, code, clean: code !== 1006, openMs: Date.now() - openedAt })
    r.disconnect(peer)
    report(r)
    if (r.connectionCount === 0 && rooms.get(name) === r) {
      rooms.delete(name)
      reporters.delete(name)
      clearTimeout(holds.get(r))
      holds.delete(r)
      stopClock(r, 'empty')
      logEvent('room_cleanup', { room: r.tag, reason: 'empty' })
    } else if (r.heldCount === r.connectionCount) {
      stopClock(r, 'only_held')
      if (created && !holds.has(r)) {
        holds.set(r, setTimeout(() => {
          holds.delete(r)
          r.tick()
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
    logError('socket_error', error, { room: r.tag, player: r.info(peer)?.id ?? null })
    ws.close()
  })
}

http.listen({ port, host: process.env.HOST ?? '127.0.0.1' }, () =>
  console.log(`Mira room server on ws://localhost:${port}/ws?room=<name>`))
