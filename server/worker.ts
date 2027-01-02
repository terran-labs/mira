import { linkedWorld, invitePreview, type PreviewWorld } from './linkPreview'
import { resolveVanityAlias } from '../shared/vanityAliases'
import { worldName } from '../src/world/worldName'
import { recipeIdForLook } from '../shared/recipes'
import { createdPublicRoom, exactPublicBase, exactPublicRoom, isPublicWorldAttempt, MEET_ROOM_SOFT_CAP, type CreatedPublicWorld } from '../shared/publicRooms'
import { PUBLIC_SEARCH_BODY_MAX, publicSearchQuery } from '../shared/publicSearch'
import { allowPublicSearch, publicSearchResponse, readSearchQuery } from './publicSearch'
import { legalPage } from './legalPages'
/**
 * Cloudflare Worker: serves the built client from `dist/` and routes `/ws?room=<name>` to one
 * Durable Object per room. The object uses the WebSocket hibernation API, so an idle room
 * costs nothing; everything it needs to wake up again lives in the socket attachments
 * (who each player is) and in storage (parameters, tag state, scores).
 *
 * The Workers runtime types are declared minimally below rather than adding a dependency.
 */
import { CLOSE_BUSY, CLOSE_RELEASE, CLOSE_ROOM_UNAVAILABLE, MAX_ROOM_PLAYERS, PROTOCOL_VERSION, cleanKind, parseJson, releaseOf, type PlayerInfo } from '../shared/protocol'
import {
  ASSIGN_PATIENCE_MS, ASSIGN_SLOW_MS, type AssignRequest, FLAG_TRUST_MS,
  isAnyPublicRoom, isPublicBase, isPublicRoom, OFF_CACHE_MS, plainRoomName, PUBLIC_BASE, PUBLIC_ROOM_HEADER, RELEASE_HEADER, releaseRoomId, UNNAMED_RELEASE,
  PRESENCE_TTL_MS, RoomRegistry, type RegistryEntry, STALE_MS,
} from './registry'
import {
  type AnalyticsSink, cleanClientPost, dataPoint, endRows, GEO_HEADER, geoFromHeader, geoHeader, geoOf,
  POST_MAX_BYTES, postKey, PostLimiter, PRESENCE_SNAPSHOT_MS, readCapped, ROOM_ROWS_PER_MINUTE, RowBudget, type SessionRecord,
} from './analytics'
import { PresenceReporter } from './presenceReporter'
import { LOBBY_POPULATION_DAY_MS, LobbyPopulationStore, type LobbyPopulation, type PopulationSql } from './lobbyPopulation'
import {
  PLAYERS_TODAY_HEADER, PLAYERS_TODAY_ID, PLAYERS_TODAY_PRESENCE_WAIT_MS, PLAYERS_TODAY_TIMEOUT_MS, SharedPlayersToday,
  newPlayerId, playerCookie, playersTodayDigest, readPlayerId, readPlayersTodayDigest,
} from './playersToday'
export { PlayersTodayDO } from './playersToday'
import { ATTACHMENT_HEARD_MS, ATTACHMENT_PAUSE_MS, BUILD_STORE_KEYS, CLOCK_MS, type Peer, Room, snapshotArchClock, snapshotHoldDeadline, type RoomSnapshot } from './room'
import { REJOIN_GRACE } from '../src/modes/params'
import type { VoiceChannel } from '../shared/voice'
import { CloudflareRealtime, voiceConfig } from './voiceProvider'
import { createReportSender, type SendEmailBinding } from './report'
import { roomName } from './util'
import { channelOf, type Channel } from '../shared/channel'
import { logError, logEvent, roomTag, sha256Hex } from './log'
import { cleanPublicWorldProposal, PUBLIC_WORLD_HEADER, PUBLIC_WORLD_STORAGE_PREFIX, PublicWorldClaims, publicWorldReservation, readPublicWorldHeader, type PublicWorldClaim } from './publicWorldCreation'

interface DurableObjectId {}
interface DurableObjectStub {
  fetch(req: Request): Promise<Response>
}
interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId
  get(id: DurableObjectId): DurableObjectStub
}
interface Fetcher {
  fetch(req: Request): Promise<Response>
}
interface DurableObjectStorage {
  sql?: PopulationSql
  transactionSync?<T>(callback: () => T): T
  getAlarm?(): Promise<number | null>
  get<T>(key: string): Promise<T | undefined>
  list?<T>(options: { prefix: string; start?: string; limit: number }): Promise<Map<string, T>>
  put(key: string, value: unknown): Promise<void>
  delete?(key: string): Promise<boolean>
  deleteAll(): Promise<void>
  setAlarm(at: number): Promise<void>
}
/** Hibernation capable sockets carry a small serialisable attachment. */
interface HibernatingWebSocket extends WebSocket {
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}
interface DurableObjectState {
  id?: DurableObjectId
  storage: DurableObjectStorage
  waitUntil(promise: Promise<unknown>): void
  acceptWebSocket(ws: WebSocket): void
  getWebSockets(): HibernatingWebSocket[]
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>
}
declare const WebSocketPair: { new (): { 0: WebSocket; 1: HibernatingWebSocket } }

/**
 * The R2 bucket of frozen versions, as this Worker may use it: read only. The binding itself can
 * write (Cloudflare has no read-only R2 binding), so the type leaves put and delete out and the
 * typecheck refuses them; tools/frozen-versions.mjs is the only writer, with the release token.
 * Staging binds the same bucket and so cannot damage production's archive either.
 */
interface R2Range { offset?: number; length?: number; suffix?: number }
interface R2Object {
  size: number
  httpEtag: string
  range?: R2Range
  writeHttpMetadata(headers: Headers): void
}
interface R2ObjectBody extends R2Object { body: ReadableStream }
export interface FrozenBucket {
  get(key: string, options?: { onlyIf?: Headers; range?: Headers }): Promise<R2Object | R2ObjectBody | null>
  head(key: string): Promise<R2Object | null>
}

interface Env {
  ROOMS: DurableObjectNamespace
  /**
   * The shared Players today counter (server/playersToday.ts, #759). Bound only where that host's
   * count is shared; without it a registry counts its own host's day, as before.
   */
  PLAYERS_TODAY?: DurableObjectNamespace
  /** The domain whose hosts share one Players today id (mira.cc when unset). */
  PLAYERS_COOKIE_DOMAIN?: string
  ASSETS: Fetcher
  /** Frozen versions in R2 (v/<version>/<path>); absent in local dev and tests that omit it. */
  FROZEN?: FrozenBucket
  /** Launch analytics dataset (server/analytics.ts); absent in tests and local runs that omit it. */
  ANALYTICS?: AnalyticsSink
  /** SHA-256 (hex) of the creator key, a wrangler secret; unset turns the creator role off. */
  CREATOR_KEY_SHA256?: string
  /** Comma-separated names only the creator may take (server/creator.ts); empty is fine. */
  CREATOR_RESERVED_NAMES?: string
  /**
   * Public room overflow, deploy-time master switch (wrangler.toml [vars]). Anything but
   * "runtime" means the assignment code never runs: every public arrival goes to its base room
   * and the registry is not asked. With "runtime", overflow starts ON by default on cold boot
   * and deploy (#1274), and POST /overflow {"on": false|true} acts as an emergency runtime switch.
   */
  PUBLIC_OVERFLOW?: string
  /** Bearer secret for POST /overflow (wrangler secret put OVERFLOW_TOKEN). Unset: no switch. */
  OVERFLOW_TOKEN?: string
  /**
   * Room voice (server/voice.ts) through Cloudflare Realtime: the SFU app's id and secret and
   * the TURN key's id and token, all wrangler secrets. Voice is offered only when all four are
   * set. VOICE (wrangler.toml [vars]) is the operator's switch: "off" turns voice off everywhere.
   */
  VOICE_SFU_APP_ID?: string
  VOICE_SFU_APP_SECRET?: string
  VOICE_TURN_KEY_ID?: string
  VOICE_TURN_KEY_TOKEN?: string
  VOICE?: string
  /**
   * Optional Cloudflare Email Routing binding (`[[send_email]]`) for player reports (#249).
   * Absent until Email Routing for bug@mira.cc is verified; reporting stays hidden when unset.
   */
  PLAYER_REPORT_EMAIL?: SendEmailBinding
}

interface Attachment {
  room: string
  requireOccupied?: true
  createdWorld?: CreatedPublicWorld
  creationPending?: true
  /** This socket's hostname channel, so its hello can choose a vacant room's defaults. */
  channel?: Channel
  info?: PlayerInfo
  /** The player's rejoin secret (game.rejoin), so it survives hibernation with the socket. */
  token?: string | null
  /** Launch analytics: the player's session (Room.sessionOf) and its version, kept for a wake. */
  session?: SessionRecord
  sv?: number
  /** This socket was in voice. Voice does not survive hibernation; a wake tells it so. */
  voiceReady?: boolean
  voiceChannel?: VoiceChannel
  /** Epoch ms the socket was accepted, for the close line's openMs. */
  at?: number
  /** Epoch ms anything last arrived from this player, so a wake can close silent sockets (#997). */
  heardAt?: number
  /** The browser's Players today digest (#759), from the Worker, kept for a wake. */
  pt?: string
  /** The page reported browser automation (#759), kept for a wake. */
  auto?: true
  /** The player was paused as last seen (Room.pausedOf), so a wake counts them right (adopt). */
  paused?: boolean
  /** Last binary vehicle state (base64), kept for hibernation wakes so newcomers see parked players. */
  state?: string
  /** Distinguishes an immediate same-page reconnect from a second tab after wake. */
  page?: string | null
  /** Client terrain-generation capabilities kept across hibernation wakes. */
  alpineRelief4?: true
  terrainRevision?: number
  /** The client reads the room's build (#542): without it a woken room would stop sending them what others build. */
  buildSync?: true
  /** The release this room object seats when it is not the deployment's own (releaseRoomId). */
  release?: string
  /**
   * Room.profileVersionOf as of the `info` kept here, and the client's driving word
   * (Room.drivingOf). `info` is rewritten whenever the version moves, so a wake rebuilds the
   * player as they last were, not as they said hello (#946).
   */
  pv?: number
  driving?: boolean
  /** The release this socket's client said it runs, as the Worker passed it on (#836). */
  rel?: string
  /** The server release at upgrade, in case hello is refused after a wake. */
  judged?: string
}

function attachmentChannel(att: Attachment | null): Channel | undefined {
  const channel = att?.channel ?? att?.session?.geo.channel
  return channel === 'beta' || channel === 'production' ? channel : undefined
}

function rawPathOf(reqUrl: string): string {
  const scheme = reqUrl.indexOf('://')
  if (scheme < 0) return reqUrl.split(/[?#]/, 1)[0]
  const slash = reqUrl.indexOf('/', scheme + 3)
  if (slash < 0) return '/'
  return reqUrl.slice(slash).split(/[?#]/, 1)[0]
}

/** Reject path traversal, double/protocol-relative slashes, encoded slashes/backslashes/nulls, and malformed percent escapes. */
export function hasUnsafePath(pathname: string): boolean {
  if (!pathname.startsWith('/')) return true
  if (pathname.includes('//') || pathname.includes('\\') || /[\x00-\x1f\x7f]/.test(pathname)) return true
  if (/%2f|%5c|%00/i.test(pathname)) return true
  let decoded: string
  try { decoded = decodeURIComponent(pathname) } catch { return true }
  if (decoded.includes('//') || decoded.includes('\\') || /[\x00-\x1f\x7f]/.test(decoded)) return true
  if (/(?:^|\/)\.\.?(?:\/|$)/.test(decoded)) return true
  return false
}

function rejectOpenRedirect(res: Response, origin: string): Response {
  if (res.status < 300 || res.status >= 400) return res
  const loc = res.headers.get('location')
  if (!loc) return res
  if (/^\/\//.test(loc) || loc.includes('\\')) {
    return new Response('bad request', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
  }
  try {
    if (new URL(loc, origin).origin !== origin) {
      return new Response('bad request', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
    }
  } catch {
    return new Response('bad request', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
  }
  return res
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (hasUnsafePath(rawPathOf(req.url)) || hasUnsafePath(url.pathname)) {
      return withSecurityHeaders(new Response('bad request', {
        status: 400,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      }))
    }
    // Production hosts get exactly what route() answers. Beta hosts (shared/channel.ts) are never
    // indexed and share themselves, not production (forBeta).
    const beta = channelOf(url.hostname) === 'beta'
    if (url.pathname === '/robots.txt') {
      const rules = beta ? 'Disallow: /' : 'Allow: /\nSitemap: https://mira.cc/sitemap.xml'
      return withSecurityHeaders(new Response(`User-agent: *\n${rules}\n`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' } }))
    }
    if (url.pathname === '/sitemap.xml') {
      if (beta) return withSecurityHeaders(new Response(null, { status: 404, headers: { 'cache-control': 'no-cache' } }))
      return withSecurityHeaders(new Response('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://mira.cc/</loc></url></urlset>', { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'no-cache' } }))
    }
    const routed = rejectOpenRedirect(withPlayerCookie(req, url, env, await route(req, env, url)), url.origin)
    if (!beta) return withSecurityHeaders(routed)
    return withSecurityHeaders(await forBeta(routed, url.origin))
  },
}

/**
 * The Players today cookie (#759). Every page this Worker serves (the entry page, a frozen
 * version's page, any HTML) sets it, or refreshes the one the browser sent. A room connection only
 * refreshes a cookie it carries and never makes one: an id made there would not be the one that
 * connection is counted by, and a browser that cannot keep cookies would get a new id on every
 * connection. Such a browser keeps its own stable key in its rooms (Room.presence). Every other
 * response passes untouched.
 */
export function withPlayerCookie(req: Request, url: URL, env: Env, res: Response): Response {
  const sent = readPlayerId(req.headers.get('cookie'))
  const socket = url.pathname === '/ws' && (res.status === 101 || Boolean((res as { webSocket?: unknown }).webSocket))
  const page = req.method === 'GET' && res.status === 200 && /^text\/html\b/i.test(res.headers.get('content-type') ?? '')
  if (socket ? !sent : !page) return res
  const id = sent ?? newPlayerId()
  const headers = new Headers(res.headers)
  headers.append('set-cookie', playerCookie(id, url, env.PLAYERS_COOKIE_DOMAIN))
  if (socket) return new Response(null, { status: 101, webSocket: (res as { webSocket?: unknown }).webSocket, headers } as ResponseInit)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/** Baseline HTTP hardening headers; WebSocket upgrades pass through untouched. */
function withSecurityHeaders(res: Response): Response {
  if (res.status === 101 || (res as { webSocket?: unknown }).webSocket) return res
  const headers = new Headers(res.headers)
  if (!headers.has('x-content-type-options')) headers.set('x-content-type-options', 'nosniff')
  if (!headers.has('referrer-policy')) headers.set('referrer-policy', 'strict-origin-when-cross-origin')
  if (!headers.has('x-frame-options')) headers.set('x-frame-options', 'DENY')
  if (!headers.has('permissions-policy')) headers.set('permissions-policy', 'microphone=(self), camera=(), geolocation=()')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/**
 * A beta host's response (beta.mira.cc, a workers.dev address): HTML says noindex, and the page's
 * absolute production addresses (the share card's og:url and og:image in index.html, the
 * unknown-version page's list) name this host instead, so nothing a beta tester shares points at
 * mira.cc. A WebSocket upgrade passes through untouched.
 */
export async function forBeta(res: Response, origin: string): Promise<Response> {
  if (res.status === 101 || (res as { webSocket?: unknown }).webSocket) return res
  const type = res.headers.get('content-type') ?? ''
  const html = /^text\/html\b/i.test(type)
  if (!html && !/^text\/plain\b/i.test(type)) return res
  const headers = new Headers(res.headers)
  if (html) headers.set('x-robots-tag', 'noindex')
  if (!res.body) return new Response(null, { status: res.status, statusText: res.statusText, headers })
  const text = (await res.text()).replaceAll('https://mira.cc/', origin + '/')
  headers.delete('content-length')
  return new Response(text, { status: res.status, statusText: res.statusText, headers })
}

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const policy = legalPage(url.pathname)
    if (policy) {
      const headers = new Headers(policy.headers)
      if (!headers.has('cache-control')) headers.set('cache-control', 'no-cache')
      return new Response(req.method === 'HEAD' ? null : policy.body, { status: policy.status, headers })
    }
  }
  if (url.pathname === '/ws') {
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('expected a websocket', { status: 426 })
    }
    const origin = req.headers.get('Origin')
    if (origin && origin !== url.origin) return new Response('forbidden origin', { status: 403 })
    // Where the connection came from, for analytics: request.cf's country and continent codes
    // and the channel by hostname, never the address. Only this Worker sets GEO_HEADER and PUBLIC_ROOM_HEADER.
    const headers = new Headers(req.headers)
    headers.delete(PUBLIC_ROOM_HEADER)
    headers.delete(PUBLIC_WORLD_HEADER)
    // The room hears this browser only by its Players today digest (#759): never the raw cookie,
    // and never a digest the client wrote itself. A socket without the cookie has none.
    const playerId = readPlayerId(req.headers.get('cookie'))
    headers.delete('cookie')
    headers.delete(PLAYERS_TODAY_HEADER)
    if (playerId) headers.set(PLAYERS_TODAY_HEADER, playersTodayDigest(playerId))
    headers.set(GEO_HEADER, geoHeader(geoOf((req as Request & { cf?: unknown }).cf, channelOf(url.hostname))))
    const asked = url.searchParams.get('room') ?? ''
    // A client on another release than this deployment's is seated with its own release only
    // (#836), in the room of the same name. Every tab open during a deploy becomes one of these as
    // it reconnects, so an exact public address must lead to the same planet (#1443): seating it
    // under a shortened name told the player the planet they were driving on was gone.
    headers.delete(RELEASE_HEADER)
    // A client that names no release is a build from before this rule: a tab left open since,
    // or an old pinned page. It is on some other release by definition, so it is seated with
    // its own kind (UNNAMED_RELEASE) and never with the current release. A deployment that
    // does not know its own release (a development server) has nothing to compare and seats
    // everyone together.
    const current = await ownVersion(req, env)
    const theirs = releaseOf(url.searchParams.get('rel')) ?? UNNAMED_RELEASE
    const refuse = (reason: string, code = CLOSE_ROOM_UNAVAILABLE) => {
      logRefusal({ room: asked, rel: theirs, judged: current ?? undefined }, code, reason)
      return socketRefusal(code, code === CLOSE_BUSY ? 'busy' : 'room unavailable')
    }
    // On a public address, a deployment that cannot read its own release seats nobody: seating
    // everyone together there would put two builds on one world. The client tries again.
    if (!current && publicHost(url.hostname)) return refuse('unknown_server_release', CLOSE_BUSY)
    // The room object is told both releases on every seat, and judges for itself (seatRefusal).
    if (current) headers.set(RELEASE_HEADER, `${theirs} ${current}`)
    const apart = current && theirs !== current ? theirs : null
    const seatIn = (room: string) => env.ROOMS
      .get(env.ROOMS.idFromName(apart ? releaseRoomId(room, apart) : room)).fetch(new Request(req, { headers }))
    const exactBase = exactPublicBase(asked)
    if (exactBase) {
      const exact = exactPublicRoom(asked)
      if (!exact) return refuse('invalid_exact_address')
      if (createdPublicRoom(exact)) {
        const target = await publicWorldSocket(env, exact)
        if (target === 'busy') return refuse('world_directory_busy', CLOSE_BUSY)
        if (!target) return refuse('created_world_not_found')
        headers.set(PUBLIC_WORLD_HEADER, JSON.stringify(target))
      } else if (exact !== exactBase && !apart) {
        const active = await publicRoomInUse(env, exact)
        if (active === null) return refuse('occupancy_check_busy', CLOSE_BUSY)
        if (!active) return refuse('numbered_room_inactive')
      }
      headers.set(PUBLIC_ROOM_HEADER, exact)
      return seatIn(exact)
    }
    const name = roomName(asked)
    // Another release's players go back to the numbered planet each was on. Sent to the base
    // together, two full planets would not fit in it. The directory seats nobody else there.
    if (apart && isPublicBase(name) && url.searchParams.get('assign') === '1') {
      const prefer = url.searchParams.get('prefer')
      if (prefer !== name && prefer !== url.searchParams.get('full') && isPublicRoom(prefer, name)) {
        headers.set(PUBLIC_ROOM_HEADER, prefer)
        return seatIn(prefer)
      }
    }
    // Public room overflow: only clients that ask (assign=1) and only with the master switch at "runtime".
    if (!apart && isPublicBase(name) && url.searchParams.get('assign') === '1' && env.PUBLIC_OVERFLOW === 'runtime') {
      const softCap = url.searchParams.get('meet') === '1' ? MEET_ROOM_SOFT_CAP : undefined
      const seat = await assignPublic(env, name, url.searchParams.get('prefer'), url.searchParams.get('full'), softCap)
      if (seat === null) return refuse('assignment_busy', CLOSE_BUSY)
      if (seat !== name) {
        headers.set(PUBLIC_ROOM_HEADER, seat)
        return seatIn(seat)
      }
    }
    return seatIn(name)
  }
  // Client crash and health reports (src/net/analytics.ts): small, rate limited, never awaited.
  if (url.pathname === '/e') return clientPost(req, url, env)
  // The overflow runtime switch: GET reads it, POST {"on": boolean} sets it. Bearer only.
  if (url.pathname === '/overflow') return overflowSwitch(req, env)
  if (url.pathname === '/public-worlds') {
    const registry = env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_ID))
    if (req.method === 'GET') return registry.fetch(new Request(`https://registry/public-worlds${url.search}`))
    if (req.method !== 'POST') return new Response('GET or POST only', { status: 405, headers: { allow: 'GET, POST' } })
    const origin = req.headers.get('Origin')
    if (origin && origin !== url.origin) return new Response('forbidden origin', { status: 403 })
    const proposal = await readCapped(req.body, 512).catch(() => null)
    if (proposal === null) return new Response('invalid public world proposal', { status: 400 })
    return registry.fetch(new Request('https://registry/public-worlds', { method: 'POST', body: proposal }))
  }
  if (url.pathname === '/public-rooms') {
    const registry = env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_ID))
    if (req.method === 'GET') return registry.fetch(new Request(`https://registry/public-rooms${url.search}`))
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, POST' } })
    const origin = req.headers.get('Origin')
    if (origin && origin !== url.origin) return new Response(null, { status: 403 })
    if (!allowPublicSearch(req.headers.get('x-mira-search-key'))) return new Response(null, { status: 429 })
    const query = readSearchQuery(await readCapped(req.body, PUBLIC_SEARCH_BODY_MAX).catch(() => null))
    if (query === null) return new Response(null, { status: 400 })
    return registry.fetch(new Request('https://registry/public-rooms', {
      method: 'POST', body: JSON.stringify({ query }), signal: req.signal,
    }))
  }
  // How many people are playing, in total: counts only. Read before a release.
  if (url.pathname === '/status' || url.pathname === '/presence') {
    if (req.method !== 'GET') return new Response('GET only', { status: 405, headers: { allow: 'GET' } })
    return env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_ID)).fetch(new Request(`https://registry/${url.pathname === '/presence' ? 'presence' : 'totals'}`))
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const direct = url.pathname.startsWith('/v/') ? DIRECT.exec(url.pathname) : null
    const path = direct?.[2] ?? url.pathname
    const legacy = (path === '/' || path === '/index.html') && url.searchParams.has('forge')
    if (legacy || path === '/forge' || path === '/forge/' || path === FORGE_DOCUMENT) {
      const forge = await serveForgeDocument(req, url, env, legacy, direct?.[1])
      if (forge) return forge
    }
  }
  // The standalone present test and Creation Void documents keep their .html addresses:
  // Workers Assets' default html_handling answers /name.html with a 307 to /name, and the
  // release guard (tools/frozen-versions.mjs check) wants that release's file at the address
  // asked. These paths run the Worker first (wrangler.toml) and are served exactly as any
  // other root file, by version, except that its own static asset is read at the extensionless
  // address the assets answer with a 200. A frozen version's copy comes from R2 under its .html
  // key, as archived.
  const assetPath = DIRECT.exec(url.pathname)?.[2] ?? url.pathname
  if (isStandalonePage(assetPath)) {
    const asset = await serveVersioned(req, url, { ...env, ASSETS: htmlAsset(env.ASSETS) })
    if (asset.ok && CREATION_PAGE.test(assetPath)) {
      const page = new Response(asset.body, asset)
      page.headers.set('x-frame-options', 'SAMEORIGIN')
      return page
    }
    return asset
  }
  const vanity = (req.method === 'GET' || req.method === 'HEAD') ? resolveVanityAlias(url.pathname) : null
  // Only a single vehicle name on a Yeti invitation abbreviates ?vehicle=. Keep version pins intact.
  if ((vanity || url.pathname === '/' || url.pathname === '/index.html') &&
      (url.searchParams.get('meet') || vanity?.meet) === 'yeti' && url.searchParams.getAll('v').length === 1) {
    const vehicle = cleanKind(url.searchParams.get('v'))
    if (vehicle) {
      url.searchParams.delete('v')
      if (!url.searchParams.has('vehicle')) url.searchParams.set('vehicle', vehicle)
      return Response.redirect(url.href, 302)
    }
  }
  const result = vanity
    ? await (() => {
        const docUrl = new URL(url.href)
        const direct = DIRECT.exec(url.pathname)
        if (direct && !docUrl.searchParams.has('v')) docUrl.searchParams.set('v', direct[1])
        docUrl.pathname = '/'
        return serveVersioned(new Request(docUrl, { method: req.method, headers: req.headers }), docUrl, env)
      })()
    : await serveVersioned(req, url, env)
  if ((!vanity && url.pathname !== '/' && url.pathname !== '/index.html') || req.method !== 'GET' ||
      result.status !== 200 || !result.headers.get('content-type')?.startsWith('text/html')) return result
  const page = new Response(result.body, result)
  page.headers.append('vary', 'User-Agent')
  if (!/bot|crawler|spider|facebookexternalhit|whatsapp|telegram|skypeuripreview|embedly|iframely|discord|slack-imgproxy/i.test(req.headers.get('user-agent') ?? '')) return page
  let world = linkedWorld(url)
  const room = url.searchParams.get('room')
  if (room) {
    try {
      const base = exactPublicBase(room)
      const exact = exactPublicRoom(room)
      if (!base || exact && (exact === base || await publicRoomInUse(env, exact))) {
        const stub = env.ROOMS.get(env.ROOMS.idFromName(exact ?? roomName(room)))
        const live = await stub.fetch(new Request('https://room/preview', { signal: AbortSignal.timeout(2000) }))
        if (live.ok) world = (await live.json() as PreviewWorld | null) ?? world
      }
    } catch { /* The invite still describes the world encoded in the link. */ }
  }
  return invitePreview(page, url, world, vanity)
}

/** The runtime flag as this isolate last heard it from the registry, and when (ms). */
let flag: { on: boolean; at: number } | null = null
/** Tests run many deployments in one isolate. */
export function forgetOverflowCache(): void { flag = null }

async function publicWorldSocket(env: Env, room: string): Promise<{ world: CreatedPublicWorld; pending: boolean } | 'busy' | null> {
  const url = new URL('https://registry/public-world-socket')
  url.searchParams.set('room', room)
  // A deploy restarts the directory while everyone reconnects, and clients up to v26.12.2707 leave
  // the planet at the third busy answer, about a second in (#1443). So it is asked again here first.
  for (let tries = 0; tries < 3; tries++) {
    if (tries) await new Promise(resolve => setTimeout(resolve, 200 * tries))
    try {
      const response = await env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_ID))
        .fetch(new Request(url, { signal: AbortSignal.timeout(ASSIGN_PATIENCE_MS) }))
      if (response.ok) return await response.json() as { world: CreatedPublicWorld; pending: boolean }
      if (response.status === 404) return null
    } catch { /* A registry interruption is retryable at the same exact address. */ }
  }
  return 'busy'
}

async function publicRoomInUse(env: Env, room: string): Promise<boolean | null> {
  try {
    const url = new URL('https://registry/public-room-in-use')
    url.searchParams.set('room', room)
    const response = await env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_ID))
      .fetch(new Request(url, { signal: AbortSignal.timeout(ASSIGN_PATIENCE_MS) }))
    if (response.status === 204) return true
    if (response.status === 404) return false
  } catch { /* Transient registry failure: the socket can retry the same exact address. */ }
  return null
}

/**
 * The public room this arrival should join (server/registry.ts PublicSeats), or null for
 * "close as busy".
 */
async function assignPublic(env: Env, base: string, prefer: string | null, full: string | null, softCap?: number): Promise<string | null> {
  const returning = isPublicRoom(prefer, base) && prefer !== base && prefer !== full ? prefer : null
  if (flag && !flag.on && Date.now() - flag.at < OFF_CACHE_MS && !returning && !full) return base
  let timer: ReturnType<typeof setTimeout> | undefined
  const started = Date.now()
  let outcome = 'ok'
  try {
    const body: AssignRequest = { base, prefer, full, cap: MAX_ROOM_PLAYERS, ...(softCap !== undefined ? { softCap } : {}) }
    const asked = env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_ID))
      .fetch(new Request('https://registry/assign', { method: 'POST', body: JSON.stringify(body) }))
      .then(async (r) => {
        const said = r.headers.get('x-overflow')
        if (said === 'on' || said === 'off') flag = { on: said === 'on', at: Date.now() }
        if (said === 'on' && r.status === 503) outcome = 'full'
        return r.ok ? r.text() : null
      })
    const patience = new Promise<null>((resolve) => { timer = setTimeout(() => { outcome = 'timeout'; resolve(null) }, ASSIGN_PATIENCE_MS) })
    const answer = await Promise.race([asked, patience])
    if (isPublicRoom(answer, base)) {
      if (Date.now() - started > ASSIGN_PATIENCE_MS) outcome = 'late'
      return answer
    }
    if (outcome === 'ok') outcome = 'nonsense'
  } catch (error) {
    outcome = 'error'
    logError('error', error, { where: 'assign' })
  } finally {
    clearTimeout(timer)
    const ms = Date.now() - started
    if ((outcome !== 'ok' && outcome !== 'full') || ms > ASSIGN_SLOW_MS) logEvent('assign_slow', { ms, outcome })
  }
  if (returning || full === base) return null
  const on = flag !== null && flag.on && Date.now() - flag.at < FLAG_TRUST_MS
  return on ? null : base
}

/**
 * Every address but a development one. Named by what is local, not by Mira's domains: an older
 * domain that still serves the game must be held to the same rule as mira.cc.
 */
export function publicHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
  return !(host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost') || host.endsWith('.test'))
}

/**
 * Whether a room object must turn a socket away over its release (#836), given what the Worker
 * said (`claim`, null when it said nothing), the release this object itself runs (`mine`, null
 * when it cannot tell) and the release this object already seats apart (`seated`, null for the
 * room that holds the current release).
 *
 * The Worker routes, but the room is the judge. For a few seconds around a deploy a Worker still
 * on the previous build calls its own release current: it would seat an old client in the
 * current room, or a new client apart from its own release. A room object restarts on the new
 * build at once, so it knows better, and refuses both. The client's ordinary reconnect then
 * reaches a Worker that agrees.
 */
export function seatRefusal(claim: { theirs: string; current: string } | null, mine: string | null, seated: string | null, publicAddress: boolean): boolean {
  if (!claim) return mine !== null && publicAddress // every Worker that knows its release says so
  const apart = claim.theirs !== claim.current ? claim.theirs : null
  if (seated !== null && apart !== seated) return true // this object seats one other release, and only that
  if (mine === null) return false
  return apart === null ? claim.theirs !== mine : claim.theirs === mine
}

function releaseFromHeader(value: string | null): { theirs: string; current: string } | null {
  const [theirs, current] = (value ?? '').split(' ').map(releaseOf)
  return theirs && current ? { theirs, current } : null
}

/**
 * The room a socket request reaching a room object is for. An overflow room's name comes only
 * from the Worker's header (which it strips from every caller); otherwise ?room=, slugged.
 */
export function roomNameFor(req: Request): string {
  const assigned = req.headers.get(PUBLIC_ROOM_HEADER)
  return isAnyPublicRoom(assigned) ? assigned : roomName(new URL(req.url).searchParams.get('room'))
}

/** Log only the tag, release pair and server-defined decision. Never log a claim or socket text. */
function logRefusal({ room, rel, judged }: Attachment, code: number, reason: string): void {
  logEvent('room_refused', { room: roomTag(room), code, reason, clientRelease: rel ?? null, serverRelease: judged ?? null })
}

function socketRefusal(code: number, reason: string, say = true): Response {
  const pair = new WebSocketPair()
  const socket = pair[1] as HibernatingWebSocket & { accept(): void }
  socket.accept()
  // Unsaid for a refusal no client should show: older clients print an error they do not know.
  if (say) socket.send(JSON.stringify({ type: 'error', message: reason }))
  socket.close(code, reason)
  return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
}

/** Constant time string comparison, so the switch's secret cannot be guessed by timing. */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

/**
 * The overflow runtime switch, for turning overflow on or off without a deploy (a deploy
 * resets occupied rooms). Needs PUBLIC_OVERFLOW "runtime" to have any effect, and the
 * OVERFLOW_TOKEN secret as a bearer token; without a secret configured it does not exist.
 */
async function overflowSwitch(req: Request, env: Env): Promise<Response> {
  const secret = env.OVERFLOW_TOKEN
  const given = /^Bearer (.+)$/.exec(req.headers.get('Authorization') ?? '')?.[1] ?? ''
  if (!secret || !sameSecret(given, secret)) return new Response('not found', { status: 404 })
  if (req.method !== 'GET' && req.method !== 'POST') return new Response('GET or POST', { status: 405, headers: { allow: 'GET, POST' } })
  let on: boolean | undefined
  if (req.method === 'POST') {
    if (Number(req.headers.get('content-length') ?? 0) > 256) {
      void req.body?.cancel().catch(() => {})
      return new Response('body too large', { status: 413 })
    }
    const text = await readCapped(req.body, 256).catch(() => null)
    if (text === null) return new Response('body too large', { status: 413 })
    let body: { on?: unknown } | null = null
    try { body = JSON.parse(text) as { on?: unknown } | null } catch { /* malformed JSON */ }
    if (typeof body?.on !== 'boolean') return new Response('expected {"on": true|false}', { status: 400 })
    on = body.on
  }
  const got = await env.ROOMS.get(env.ROOMS.idFromName(REGISTRY_ID))
    .fetch(new Request('https://registry/overflow', { method: on === undefined ? 'GET' : 'POST', body: on === undefined ? undefined : JSON.stringify({ on }) }))
  const nextFlag = (await got.json()) as { on: boolean }
  if (on !== undefined) flag = { on: nextFlag.on, at: Date.now() }
  return new Response(JSON.stringify({ master: env.PUBLIC_OVERFLOW === 'runtime', on: nextFlag.on }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/** Per isolate, in memory only: see PostLimiter. */
const postLimiter = new PostLimiter(() => Date.now())

/**
 * POST /e?k=<key>: one client crash or health report. Always 204 (413 for a body declared too
 * large); nothing about it reaches play. In order, before any body is read: analytics bound,
 * a valid key, the declared length, the per-key and per-isolate limits. The body is then read
 * with a hard cap that cancels the stream at POST_MAX_BYTES, so no post is ever buffered whole.
 */
async function clientPost(req: Request, url: URL, env: Env): Promise<Response> {
  const done = (status = 204) => { void req.body?.cancel().catch(() => {}); return new Response(null, { status, headers: { 'cache-control': 'no-store' } }) }
  if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: { allow: 'POST' } })
  const origin = req.headers.get('Origin')
  if (origin && origin !== url.origin) return done()
  try {
    if (!env.ANALYTICS) return done()
    const key = postKey(url.searchParams.get('k'))
    if (!key) return done()
    if (Number(req.headers.get('content-length') ?? 0) > POST_MAX_BYTES) return done(413)
    if (!postLimiter.allow(key)) return done()
    const text = await readCapped(req.body, POST_MAX_BYTES)
    if (text === null) return done(413)
    const channel = channelOf(url.hostname)
    const post = cleanClientPost(JSON.parse(text), key, geoOf((req as Request & { cf?: unknown }).cf, channel), channel)
    if (post) env.ANALYTICS.writeDataPoint(dataPoint(post.row.event, post.row.common, post.row.extra))
  } catch { /* a malformed post or a failed write changes nothing */ }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
}

const CREATION_PAGE = /^\/assets\/creation-[a-f0-9]{40}\/(?:lab|vehicle-lab)\.html$/
const FORGE_DOCUMENT = '/forge.html'
const isStandalonePage = (path: string) => path === '/webgpu-present-test.html' || path === FORGE_DOCUMENT || CREATION_PAGE.test(path)
/** Read the extensionless static asset while preserving the document's public URL. */
function htmlAsset(assets: Fetcher): Fetcher {
  // Only fetch: it is all serveVersioned and the functions it calls use of ASSETS.
  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const req = new Request(input as RequestInfo, init)
      const url = new URL(req.url)
      if (!isStandalonePage(url.pathname)) return assets.fetch(req)
      url.pathname = url.pathname.slice(0, -'.html'.length)
      const got = await assets.fetch(new Request(url, { method: req.method, headers: req.headers, redirect: 'manual' }))
      const out = new Response(got.body, got)
      if (got.ok) out.headers.set('content-type', 'text/html; charset=utf-8')
      return out
    },
  } as unknown as Fetcher
}

async function serveForgeDocument(req: Request, url: URL, env: Env, legacy: boolean, pathVersion?: string): Promise<Response | undefined> {
  const selection = selectVersion(url.searchParams, pathVersion)
  if (selection.kind === 'invalid') {
    return unknownVersion(req, selection.asked, await frozenVersions(req, env))
  }
  const version = selection.kind === 'valid' ? selection.version : undefined

  const target = new URL(req.url)
  target.pathname = version ? `/v/${version}${FORGE_DOCUMENT}` : FORGE_DOCUMENT
  target.search = ''
  const assetEnv = { ...env, ASSETS: htmlAsset(env.ASSETS) }
  const asset = version
    ? await serveVersioned(req, target, assetEnv)
    : await assetEnv.ASSETS.fetch(new Request(target, { method: req.method, headers: req.headers }))
  if (asset.status === 404 && legacy && version) {
    // Releases predating the standalone page still open Forge through their own game shell.
    if (!pathVersion) return
    target.pathname = '/'
    target.search = url.search
    target.searchParams.set('v', version)
    return serveVersioned(req, target, env)
  }
  const page = new Response(asset.body, asset)
  page.headers.set('cache-control', 'no-store')
  page.headers.set('x-frame-options', 'SAMEORIGIN')
  return page
}

type ParsedByteRange =
  | { kind: 'none' }
  | { kind: 'unsatisfiable' }
  | { kind: 'valid'; start?: number; end?: number; suffix?: number }

/**
 * Parse a single RFC 9110 byte-range header (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`).
 * Syntactically invalid or multi-range headers return `'none'` so the full representation is
 * served with 200 OK instead of a bogus 206. A zero suffix (`bytes=-0`) is unsatisfiable (416).
 */
function parseByteRange(header: string | null): ParsedByteRange {
  if (!header) return { kind: 'none' }
  const match = /^\s*bytes=(\d*)-(\d*)\s*$/i.exec(header)
  if (!match) return { kind: 'none' }
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return { kind: 'none' }
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix === 0) return { kind: 'unsatisfiable' }
    return { kind: 'valid', suffix }
  }
  const start = Number(rawStart)
  if (!Number.isSafeInteger(start)) return { kind: 'unsatisfiable' }
  if (!rawEnd) return { kind: 'valid', start }
  const end = Number(rawEnd)
  if (!Number.isSafeInteger(end)) return { kind: 'valid', start }
  if (start > end) return { kind: 'none' }
  return { kind: 'valid', start, end }
}

function rangeUnsatisfiableForSize(range: ParsedByteRange, size: number): boolean {
  if (range.kind === 'unsatisfiable') return true
  if (range.kind !== 'valid') return false
  if (size <= 0) return true
  if (range.start !== undefined && range.start >= size) return true
  return false
}

/**
 * Frozen versions in R2, the durable copy: v/<version>/<path> in the syn3h-versions bucket
 * (tools/frozen-versions.mjs r2-upload). Answers a GET or HEAD for `path` of `version`, honouring
 * If-None-Match and If-Modified-Since (304) and Range (206 / 416), or null when the object is not
 * there.
 */
const HASHED = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/
const DOT_HASHED_ASSET = /^\/assets\/(?:vehicles|terrain)\/.*\.[A-Za-z0-9_-]{8,}\.(?:glb|ktx2)$/
const isHashedPath = (path: string) => HASHED.test(path) || DOT_HASHED_ASSET.test(path)
async function fromR2(req: Request, env: Env, version: string, path: string, kind: 'document' | 'routed' | 'direct'): Promise<Response | null> {
  if (!env.FROZEN) return null
  if (kind !== 'document' && (!path.startsWith('/') || hasUnsafePath(path))) return null
  const key = `v/${version}${kind === 'document' ? '/index.html' : path}`
  if (!key.startsWith(`v/${version}/`)) return null
  const head = req.method === 'HEAD'
  const buildHeaders = (object: R2Object): Headers => {
    const headers = new Headers()
    object.writeHttpMetadata(headers)
    headers.set('etag', object.httpEtag)
    headers.set('x-syn3h-version', version)
    // A page is never cached (its version comes from the address). A file whose address names it
    // uniquely (a content hash, or /v/<version>/...) never changes. A root path chosen by the
    // Referer (build.json, models) is the same address for every version: revalidate it.
    if (kind === 'document') headers.set('cache-control', 'no-store')
    else if (kind === 'direct' || isHashedPath(path)) headers.set('cache-control', 'public, max-age=31536000, immutable')
    else headers.set('cache-control', 'no-cache')
    if (kind === 'routed') headers.append('vary', 'Referer')
    return headers
  }
  const unsatisfiable = (object: R2Object): Response => {
    const headers = buildHeaders(object)
    headers.set('content-range', `bytes */${object.size}`)
    return new Response(null, { status: 416, headers })
  }
  if (head) {
    const object = await env.FROZEN.head(key)
    if (!object) return null
    const headers = buildHeaders(object)
    headers.set('content-length', String(object.size))
    return new Response(null, { headers })
  }
  const parsedRange = parseByteRange(req.headers.get('Range'))
  if (parsedRange.kind === 'unsatisfiable') {
    const meta = await env.FROZEN.head(key)
    return meta ? unsatisfiable(meta) : null
  }
  const wantRange = parsedRange.kind === 'valid'
  let object: R2Object | R2ObjectBody | null
  try {
    object = await env.FROZEN.get(key, wantRange ? { onlyIf: req.headers, range: req.headers } : { onlyIf: req.headers })
  } catch (error) {
    if (!wantRange) throw error
    // Cloudflare R2 throws error 10039 when a valid Range starts past EOF. Confirm against HEAD
    // so unsatisfiable ranges answer 416 instead of crashing the Worker with 500 (1101), while
    // genuine storage errors still propagate.
    const meta = await env.FROZEN.head(key)
    if (!meta) return null
    if (rangeUnsatisfiableForSize(parsedRange, meta.size)) return unsatisfiable(meta)
    throw error
  }
  if (!object) return null
  const headers = buildHeaders(object)
  const body = 'body' in object ? (object as R2ObjectBody).body : null
  if (!body) {
    // A precondition held back the body: unchanged for If-None-Match or If-Modified-Since.
    const unchanged = req.headers.has('If-None-Match') || req.headers.has('If-Modified-Since')
    return new Response(null, { status: unchanged ? 304 : 412, headers })
  }
  const range = object.range
  if (wantRange) {
    if (rangeUnsatisfiableForSize(parsedRange, object.size)) {
      void body.cancel().catch(() => {})
      return unsatisfiable(object)
    }
    if (range) {
      let offset: number
      let length: number
      if (range.suffix !== undefined) {
        length = Math.min(range.suffix, object.size)
        offset = object.size - length
      } else {
        offset = range.offset ?? 0
        const remaining = object.size - offset
        length = Math.min(range.length ?? remaining, remaining)
      }
      if (offset < 0 || offset >= object.size || length <= 0) {
        void body.cancel().catch(() => {})
        return unsatisfiable(object)
      }
      headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`)
      return new Response(body, { status: 206, headers })
    }
  }
  return new Response(body, { headers })
}

/**
 * Frozen versions (step two of the move to R2). `/?v=26.11.1503` serves that release's page at
 * the root; the files its page asks for by root path are chosen by the Referer's own `v` when the
 * Worker sees them (build.json, models: run_worker_first), and its own /v/<version>/ addresses
 * (src/core/frozenResources.ts) name the version outright. This deployment's own version is
 * served from its own static assets, so its link works before `archive` has stored it; every
 * other version is read from R2 only (fromR2). Deployments carry no old versions, only
 * /v/versions.json, the list used for the unknown-version page and the search order below.
 */
const VERSION = /^v?(\d+\.\d+\.\d+)$/
function versionOf(value: string | null): string | null {
  return value ? (VERSION.exec(value.trim())?.[1] ?? null) : null
}
function compareVersion(a: string, b: string): number {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}
type VersionSelection =
  | { kind: 'none' }
  | { kind: 'valid'; version: string }
  | { kind: 'invalid'; asked: string }
/** Validate all `?v=` query parameters (and optional `/v/<version>/` path) together so conflicting selectors never silently serve one build. */
function selectVersion(params: URLSearchParams, pathVersion?: string): VersionSelection {
  const raw = params.getAll('v')
  const versions = raw.map(versionOf)
  if (pathVersion) versions.push(pathVersion)
  if (!versions.length) return { kind: 'none' }
  const first = versions[0]
  if (!first || versions.some((value) => !value || value !== first)) {
    const bad = raw.find((value) => {
      const parsed = versionOf(value)
      return !parsed || (first !== null && parsed !== first)
    })
    return { kind: 'invalid', asked: bad ?? raw[0] ?? pathVersion ?? '' }
  }
  return { kind: 'valid', version: first }
}
async function frozenVersions(req: Request, env: Env): Promise<string[]> {
  try {
    const r = await env.ASSETS.fetch(new Request(new URL('/v/versions.json', req.url)))
    if (!r.ok) return []
    const list = ((await r.json()) as { versions?: unknown }).versions
    if (!Array.isArray(list)) return []
    const unique = new Set<string>()
    for (const item of list) {
      if (typeof item !== 'string') continue
      const parsed = versionOf(item)
      if (parsed) unique.add(parsed)
    }
    return [...unique].sort(compareVersion)
  } catch {
    return []
  }
}
/** This deployment's version, from its own build.json, read once per isolate (a failure is retried). */
let own: Promise<string | null> | undefined
function ownVersion(req: Request, env: Env): Promise<string | null> {
  // Every room socket asks now (#836), so a deployment with no assets at all must answer null, not throw.
  own ??= Promise.resolve().then(() => env.ASSETS.fetch(new Request(new URL('/build.json', req.url))))
    .then(async (r) => (r.ok ? versionOf(((await r.json()) as { version?: string }).version ?? null) : null))
    .catch(() => null)
    .then((v) => { if (v === null) own = undefined; return v })
  return own
}
/** Tests run many deployments in one isolate. */
export function forgetOwnVersion(): void { own = undefined }
/** A response from this deployment's own static assets, marked as `version`. */
async function fromOwnAssets(req: Request, env: Env, path: string, version: string, kind: 'document' | 'routed' | 'direct'): Promise<Response> {
  if (!path.startsWith('/') || hasUnsafePath(path)) return notFound()
  const target = new URL(req.url)
  target.pathname = path
  target.search = ''
  const got = await env.ASSETS.fetch(new Request(target, { method: req.method, headers: req.headers }))
  const out = new Response(got.body, got)
  if (!got.ok && got.status !== 304) return out
  out.headers.set('x-syn3h-version', version)
  if (kind === 'document') out.headers.set('cache-control', 'no-store')
  else if (kind === 'direct' || isHashedPath(path)) out.headers.set('cache-control', 'public, max-age=31536000, immutable')
  else out.headers.set('cache-control', 'no-cache')
  if (kind === 'routed') out.headers.append('vary', 'Referer')
  return out
}
const notFound = () => new Response('not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
const DIRECT = /^\/v\/(\d+\.\d+\.\d+)(\/(?![/\\])[^\\]*)$/
const HASHED_ASSET = /^\/assets\/.*-[A-Za-z0-9_-]{8}\.(?:js|css|wasm|glb|md|json)$/
const HASHED_INVITE = /^\/assets\/archipelago-invite-[0-9a-f]{8}\.webp$/
async function serveVersioned(req: Request, url: URL, env: Env): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return env.ASSETS.fetch(req)
  if (url.pathname === '/v/versions.json') {
    const res = await env.ASSETS.fetch(req)
    if (!res.ok) return res
    const out = new Response(res.body, res)
    if (!out.headers.has('cache-control')) out.headers.set('cache-control', 'no-cache')
    return out
  }
  // A frozen page's own address for a file: /v/<version>/<path>. Any other /v/ path is a 404
  // and never falls through to static assets.
  if (url.pathname === '/v' || url.pathname.startsWith('/v/')) {
    const direct = DIRECT.exec(url.pathname)
    if (!direct || direct[2] === '/') return notFound()
    if (direct[1] === await ownVersion(req, env)) return fromOwnAssets(req, env, direct[2], direct[1], 'direct')
    return (await fromR2(req, env, direct[1], direct[2], 'direct')) ?? notFound()
  }
  // Frozen pages, stylesheets and manifests request these files without a versioned
  // referring document. Production 26.12.923 archived the original bytes.
  const oldIcon = /^\/brand\/mira3-(?:apple-touch-icon|icon-192|icon-512|icon-maskable-512)\.png$/.test(url.pathname)
  const oldFont = /^\/fonts\/(?:barlow-(?:400|(?:condensed-)?[56]00)-latin\.woff2|OFL-Barlow\.txt)$/.test(url.pathname)
  if (oldIcon || oldFont || url.pathname === '/welcome/lagoon-splash-1280.webp') {
    return (await fromR2(req, env, '26.12.923', url.pathname, 'direct')) ?? notFound()
  }
  const isDocument = url.pathname === '/' || url.pathname === '/index.html'
  let referrerV: string | null = null
  try {
    const ref = req.headers.get('Referer')
    if (ref) {
      const refSel = selectVersion(new URL(ref).searchParams)
      if (refSel.kind === 'valid') referrerV = refSel.version
    }
  } catch {
    // An unparsable Referer selects nothing.
  }
  const docSel = isDocument ? selectVersion(url.searchParams) : null
  if (docSel?.kind === 'invalid') return unknownVersion(req, docSel.asked, await frozenVersions(req, env))
  const wanted = isDocument ? (docSel?.kind === 'valid' ? docSel.version : null) : referrerV
  if (wanted) {
    const kind = isDocument ? 'document' : 'routed'
    if (wanted === await ownVersion(req, env)) return fromOwnAssets(req, env, isDocument ? '/' : url.pathname, wanted, kind)
    const stored = await fromR2(req, env, wanted, url.pathname, kind)
    if (stored) return stored
    if (isDocument) return unknownVersion(req, wanted, await frozenVersions(req, env))
    // A root file this version never had: the latest build's, as a browser would get it.
  }
  const latest = await env.ASSETS.fetch(req)
  if (latest.status !== 404 || isDocument) {
    if (latest.ok || latest.status === 304) {
      if (isDocument || url.pathname === '/build.json') {
        const out = new Response(latest.body, latest)
        out.headers.set('cache-control', 'no-store')
        return out
      }
      if (!latest.headers.has('cache-control')) {
        if (isHashedPath(url.pathname) || HASHED_ASSET.test(url.pathname) || HASHED_INVITE.test(url.pathname)) {
          const out = new Response(latest.body, latest)
          out.headers.set('cache-control', 'public, max-age=31536000, immutable')
          return out
        }
        if (/^text\/html\b/i.test(latest.headers.get('content-type') ?? '')) {
          const out = new Response(latest.body, latest)
          out.headers.set('cache-control', 'no-cache')
          return out
        }
      }
    }
    return latest
  }
  if (!HASHED_ASSET.test(url.pathname) && !HASHED_INVITE.test(url.pathname) && !DOT_HASHED_ASSET.test(url.pathname)) return latest
  // A content-hashed file the latest build no longer has, asked without a usable Referer: the
  // release that owns it is in R2. Only hashed names are searched.
  const mine = await ownVersion(req, env)
  return (await searchHashed(req, env, url, (await frozenVersions(req, env)).filter((v) => v !== mine).reverse())) ?? latest
}

/**
 * Find `url`'s path among `versions` (newest first) in R2. One read per version in series grew
 * with every release (2.9 s for a made-up name at 54 versions), so the versions are looked up
 * SEARCH_BATCH at a time with HEAD reads, and the first batch holding the file decides. A name
 * found nowhere is remembered at the edge for SEARCH_MISS_SECONDS (the Cache API: the custom
 * domain only, never workers.dev), so a client or a scanner repeating it costs no reads. A
 * cached miss cannot hide a file: hashed names are content-addressed, the latest build's files
 * are served by the static assets before the Worker runs, and a version's files are all in R2
 * before any page can ask for them.
 */
const SEARCH_BATCH = 16
const SEARCH_MISS_SECONDS = 300
async function searchHashed(req: Request, env: Env, url: URL, versions: string[]): Promise<Response | null> {
  if (!env.FROZEN || !versions.length) return null
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default
  const key = new Request(`${url.origin}${url.pathname}`)
  if (cache) { const hit = await cache.match(key); if (hit) return hit }
  for (let i = 0; i < versions.length; i += SEARCH_BATCH) {
    const batch = versions.slice(i, i + SEARCH_BATCH)
    const found = await Promise.all(batch.map((v) => env.FROZEN!.head(`v/${v}${url.pathname}`)))
    const at = found.findIndex(Boolean)
    if (at >= 0) return fromR2(req, env, batch[at], url.pathname, 'direct')
  }
  // Best effort: a cache that will not take it changes nothing but the next miss's cost.
  if (cache) {
    await cache.put(key, new Response('not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=${SEARCH_MISS_SECONDS}` } })).catch(() => {})
  }
  return null
}
function unknownVersion(req: Request, asked: string, versions: string[]): Response {
  // List newest versions first so recent releases appear at the top on mobile viewports and
  // clipped previews instead of being buried beneath months of older frozen builds.
  const list = [...versions].reverse().map(v => `https://mira.cc/?v=${v}`).join('\n')
  const body = req.method === 'HEAD' ? null : `Mira has no frozen version "${asked.slice(0, 64)}".\n\nFrozen versions:\n${list}\n`
  return new Response(body, {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * The player count for /status is kept by one reserved instance of the room class, not by a
 * class of its own. A new Durable Object class needs a migration, and Cloudflare does not
 * allow a rollback to a version from before a class change, so adding one would have put
 * every earlier release out of reach of tools/rollback.sh. This way the classes and bindings
 * are exactly as before. The name cannot be a player's room: room names are slugs of
 * a-z, 0-9, _ and - (roomName), and this has neither only those nor comes from a URL.
 */
const REGISTRY_ID = '#status'
/** How long a far room may take to tell its clock, ms, before it counts as one that tells none (RoomDO.askClock). */
const ARCH_CLOCK_WAIT_MS = 2000
const OCCUPANCY_PREFIX = 'occupancy:'

export class RoomDO {
  private room: Room | null = null
  private snapshot: RoomSnapshot | undefined
  private readonly peers = new WeakMap<WebSocket, Peer>()
  private readonly openingWorld = new WeakSet<WebSocket>()
  /** When each socket's attachment last took a pause/session change (ms): see ATTACHMENT_PAUSE_MS. */
  private readonly pauseWrittenAt = new WeakMap<WebSocket, number>()
  /** When each socket's attachment last refreshed its compact vehicle state (ms). */
  private readonly stateWrittenAt = new WeakMap<WebSocket, number>()
  /**
   * Epoch ms of the clock alarm this object last set, or 0 when none is pending. In memory
   * only: after an eviction it reads 0, and the next message sets the alarm again, which
   * merely replaces the pending one (an object has a single alarm).
   */
  private clockAt = 0
  /** The room's clock is running, for the clock_start and clock_stop lines (not per tick). */
  private clockOn = false
  /** Epoch ms of the last failed presence report line; at most one a minute. */
  private reportErrorAt = -Infinity
  /** This world's banishes as stored (server/banish.ts), read before the room is made. */
  private banishes: unknown
  /** The room's build as stored (#542, Room BUILD_STORE_KEYS), read before the room is made. */
  private storedBuild: Record<string, unknown> = {}

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {
    state.blockConcurrencyWhile(async () => {
      this.snapshot = await state.storage.get<RoomSnapshot>('room')
      // Banishes are kept apart from the snapshot (server/banish.ts): a world's reset never clears them.
      this.banishes = await state.storage.get('banishes')
      // The build is kept apart from the snapshot too (#542): a key for each half, written only when
      // that half changes. It means something only beside a snapshot that says who started the world.
      if (this.snapshot) for (const key of BUILD_STORE_KEYS) this.storedBuild[key] = await state.storage.get(key)
      // Which release this object seats, when it is not the deployment's own (#836). Stored, not
      // read from the sockets: the last report of an emptied room has no socket left to ask, and
      // made under the plain name it would erase the current release's room from the counts.
      this.release = (await state.storage.get<string>('release')) ?? null
    })
  }

  private readonly reporter = new PresenceReporter(async report => {
    const response = await this.env.ROOMS.get(this.env.ROOMS.idFromName(REGISTRY_ID))
      .fetch(new Request('https://registry/report', { method: 'POST', body: JSON.stringify(report) }))
    if (!response.ok) throw new Error('Registry report failed')
  }, () => Date.now(), (error) => {
    if (Date.now() - this.reportErrorAt < 60_000) return
    this.reportErrorAt = Date.now()
    logError('error', error, { where: 'presence', room: this.tag() })
  })

  /** Counting never blocks gameplay; hold the event alive until ordered delivery finishes. */
  private report(room: Room): void {
    const presence = room.presence(true)
    // The channel its players connected through (launch analytics' presence rows), if known.
    // An off-release room counts under its own key, so it never passes for the current
    // release's room of the same name when public seats are handed out.
    const report = { room: this.release ? releaseRoomId(room.name, this.release) : room.name, ...presence, nameSeed: room.worldNameSeed, ...(this.channel ? { channel: this.channel } : {}) }
    this.state.waitUntil(this.reporter.report(report, [presence.seed, report.nameSeed]))
  }

  /** Set when this object seats another release than the deployment's (releaseRoomId). */
  private release: string | null = null
  /** The sockets already here have been checked against this object's own release, once it was known. */
  private seatsChecked = false

  /** Only on the registry instance: the counts, loaded from storage on first use. */
  private registryReady: Promise<RoomRegistry> | null = null
  private publicWorldsReady: Promise<PublicWorldClaims> | null = null
  private population: LobbyPopulation | null = null
  private populationStoreFailed = false
  /** On the registry, where the shared counter is bound: what it gathers for it (#759). */
  private readonly sharedToday = new SharedPlayersToday()
  private sharedTodayFlush: Promise<void> | null = null

  private loadPopulation(store: LobbyPopulationStore, now: number): LobbyPopulation {
    const population = store.load(now)
    // A quiet host may receive /presence before its first room report after a deploy.
    // Carry over unexpired visits on either path, keeping each original deadline.
    if (this.env.PLAYERS_TODAY) this.sharedToday.note(population.seenEntries(now), now)
    return population
  }

  /**
   * Send what the shared counter is owed (or read its total) in the background, coalescing
   * concurrent callers onto one in-flight request. Never awaited by `/report`, `/assign`, or room paths.
   */
  private flushSharedToday(now: number): Promise<void> | null {
    if (this.sharedTodayFlush) return this.sharedTodayFlush
    const counter = this.env.PLAYERS_TODAY
    if (!counter || !this.sharedToday.due(now)) return null
    const stub = counter.get(counter.idFromName(PLAYERS_TODAY_ID))
    const flight = this.sharedToday.flush(now, async entries => {
      const res = await stub.fetch(entries
        ? new Request('https://players-today/report', { method: 'POST', body: JSON.stringify({ entries }), signal: AbortSignal.timeout(PLAYERS_TODAY_TIMEOUT_MS) })
        : new Request('https://players-today/count', { signal: AbortSignal.timeout(PLAYERS_TODAY_TIMEOUT_MS) }))
      if (!res.ok) throw new Error(`players today ${res.status}`)
      return (await res.json() as { today?: unknown }).today as number
    }).catch(() => logEvent('error', { where: 'players_today' })).finally(() => {
      if (this.sharedTodayFlush === flight) this.sharedTodayFlush = null
    })
    this.sharedTodayFlush = flight
    this.state.waitUntil(flight)
    return flight
  }

  /**
   * Read the shared day total for `/presence` (#1314). Warm totals return immediately while any due
   * refresh runs in the background; when cold or past `PLAYERS_TODAY_FRESH_MS`, await the coalesced
   * flush up to `PLAYERS_TODAY_PRESENCE_WAIT_MS` before falling back to omitting `today`.
   */
  private async readSharedToday(now: number): Promise<number | null> {
    const flight = this.flushSharedToday(now)
    const warm = this.sharedToday.today(now)
    if (warm !== null || !flight) return warm
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        flight,
        new Promise<void>(resolve => { timer = setTimeout(resolve, PLAYERS_TODAY_PRESENCE_WAIT_MS) }),
      ])
    } finally {
      clearTimeout(timer)
    }
    return this.sharedToday.today(now)
  }

  private populationStore(): LobbyPopulationStore | null {
    const { sql } = this.state.storage
    return sql ? new LobbyPopulationStore(sql, PRESENCE_TTL_MS) : null
  }

  private async schedulePopulationExpiry(store: LobbyPopulationStore): Promise<void> {
    const storage = this.state.storage
    const scheduled = await storage.getAlarm?.()
    const next = store.nextExpiry()
    if (next === null) return
    if (scheduled == null || next < scheduled) await storage.setAlarm(Math.max(Date.now() + 1000, next))
  }

  private async recordPopulation(room: string, active: number, keys: unknown, now: number): Promise<void> {
    // A live room with a legacy report (no key list) cannot confirm a global zero. An explicit
    // empty list is complete: a room whose only active players are bots, its people paused (#759).
    const members = active === 0 ? [] : Array.isArray(keys)
      && keys.length <= MAX_ROOM_PLAYERS && keys.length <= active
      && keys.every(key => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key)) ? keys : null
    const storage = this.state.storage
    const store = this.populationStore()
    if (!store || !storage.transactionSync) return
    const roomKey = sha256Hex(`lobby-room:${room}`)
    try {
      if (!this.population) {
        if (!store.exists()) storage.transactionSync(() => store.create())
        this.population = this.loadPopulation(store, now)
      }
      storage.transactionSync(() => store.report(roomKey, members, now))
      if (members) this.population.report(roomKey, members, now)
      else this.population.awaitReport(roomKey, now)
      if (this.env.PLAYERS_TODAY) {
        if (members?.length) this.sharedToday.note(members.map(key => [key, now + LOBBY_POPULATION_DAY_MS] as const), now)
        this.flushSharedToday(now)
      }
      await this.schedulePopulationExpiry(store)
      this.populationStoreFailed = false
    } catch {
      // Keep seat assignment and room presence available if population storage is unhealthy.
      this.population = null
      this.populationStoreFailed = true
      logEvent('error', { where: 'lobby_population_store' })
    }
  }

  private async populationSnapshot(now: number, hasKnownRooms: boolean) {
    if (this.populationStoreFailed) return undefined
    if (!this.population) {
      try {
        const store = this.populationStore()
        if (!store) return undefined
        if (!store.exists()) {
          if (hasKnownRooms) return undefined
          if (!this.env.PLAYERS_TODAY) return { online: 0, today: 0 }
          // An empty host bound to the shared counter: its live zero is exact, but the day is the
          // counter's (other hosts may have counted players today), so it is read, never assumed 0.
          const today = await this.readSharedToday(now)
          return today === null ? { online: 0 } : { online: 0, today }
        }
        this.population = this.loadPopulation(store, now)
      } catch {
        return undefined
      }
    }
    // Only what is exact (#759). Just after this registry wakes, the live count waits for each
    // remembered room's next report (or its lease's end); the day's count, saved as reports arrive,
    // stays unless a live room's players' keys are unknown. Nothing exact: no snapshot at all.
    const local = this.population.known(now)
    const online = local.online !== undefined ? { online: local.online } : {}
    if (!this.env.PLAYERS_TODAY) return local.online !== undefined || local.today !== undefined ? local : undefined
    // Shared: the day's count is the counter's, or left out while it cannot be read. Never this
    // host's own smaller number in its place. The live count stays this host's. The read is kept
    // warm while rooms are still reporting, so the day's count is ready as soon as it can be.
    // A live room whose players' keys are unknown never reached the counter either: its day would
    // undercount, so it is withheld (still warmed in the background) until fresh complete reports or the lease's end.
    if (local.today === undefined) {
      this.flushSharedToday(now)
      return local.online !== undefined ? online : undefined
    }
    const today = await this.readSharedToday(now)
    if (today === null) return local.online !== undefined ? online : undefined
    return { ...online, today }
  }
  /** Only on the registry instance: the overflow runtime flag (ON by default unless killed via /overflow, #1274). */
  private overflowReady: Promise<boolean> | null = null
  /** Legacy snapshot entries need a tombstone until the old value expires. */
  private readonly legacyCounts = new Map<string, number>()

  private async loadPublicWorlds(registry: RoomRegistry): Promise<PublicWorldClaims> {
    const storage = this.state.storage
    const saved: PublicWorldClaim[] = []
    if (storage.list) {
      let start: string | undefined
      for (;;) {
        const page = await storage.list<PublicWorldClaim | null>({ prefix: PUBLIC_WORLD_STORAGE_PREFIX, start, limit: 128 })
        for (const [key, claim] of page) {
          start = key + '\0'
          if (claim) saved.push(claim)
        }
        if (page.size < 128) break
      }
    }
    return new PublicWorldClaims(room => registry.entry(room), (room, now) => registry.publicInUse(room, now),
      (recipe, now) => registry.publicWorldsInBiome(recipe, now), {
        put: claim => storage.put(PUBLIC_WORLD_STORAGE_PREFIX + claim.room, claim),
        remove: async room => {
          const key = PUBLIC_WORLD_STORAGE_PREFIX + room
          if (storage.delete) await storage.delete(key)
          else await storage.put(key, null)
        },
      }, saved)
  }

  private publicWorlds(registry: RoomRegistry): Promise<PublicWorldClaims> {
    return this.publicWorldsReady ??= this.loadPublicWorlds(registry)
  }

  private async loadRegistry(): Promise<RoomRegistry> {
    const storage = this.state.storage
    const now = Date.now()
    const old = await storage.get<Record<string, RegistryEntry>>('counts')
    const counts = new Map<string, RegistryEntry>()
    for (const [name, entry] of Object.entries(old ?? {})) {
      if (entry && now - entry.at <= STALE_MS) {
        this.legacyCounts.set(name, entry.at)
        counts.set(name, entry)
      }
    }
    if (storage.list) {
      let start: string | undefined
      for (;;) {
        const page = await storage.list<RegistryEntry | null>({ prefix: OCCUPANCY_PREFIX, start, limit: 128 })
        for (const [key, entry] of page) {
          start = key + '\0'
          const name = key.slice(OCCUPANCY_PREFIX.length)
          if (entry && now - entry.at <= STALE_MS) counts.set(name, entry)
          else counts.delete(name)
        }
        if (page.size < 128) break
      }
    }
    return new RoomRegistry(Object.fromEntries(counts))
  }

  private async saveOccupancy(room: string, entry: RegistryEntry | null, now: number): Promise<void> {
    const key = OCCUPANCY_PREFIX + room
    const legacyAt = this.legacyCounts.get(room) ?? -Infinity
    if (entry || now - legacyAt <= STALE_MS || !this.state.storage.delete) {
      await this.state.storage.put(key, entry)
    } else {
      this.legacyCounts.delete(room)
      await this.state.storage.delete(key)
    }
  }
  /** Only on the registry instance: when the last presence snapshot was written (ms). */
  private presenceAt = -Infinity
  /**
   * Only on the registry instance, in memory: each room's channel, from its reports, and when.
   * Kept only with the analytics binding; a room reporting nobody is forgotten at once, and the
   * rest are pruned by age (STALE_MS) at most once a minute, snapshot or not.
   */
  private readonly channels = new Map<string, { channel: string; at: number }>()
  private channelsPrunedAt = 0

  private noteChannel(room: string, players: number, channel: unknown): void {
    if (!this.env.ANALYTICS) return
    const now = Date.now()
    if (players <= 0) this.channels.delete(room)
    else if (channel === 'beta' || channel === 'production') this.channels.set(room, { channel, at: now })
    if (now - this.channelsPrunedAt >= 60_000) {
      this.channelsPrunedAt = now
      for (const [r, c] of this.channels) if (now - c.at > STALE_MS) this.channels.delete(r)
    }
  }
  /** On a room: the channel its latest connection came through (GEO_HEADER). */
  private channel = ''

  /**
   * Launch analytics: players and active players per planet, at most once per
   * PRESENCE_SNAPSHOT_MS, on report traffic (no timer: with nobody playing there is nothing
   * to write, and zero is read from the absence). At most one row per planet and channel
   * (a dozen or so), the channel being the one each room's players connected through.
   */
  private presenceSnapshot(registry: RoomRegistry): void {
    const now = Date.now()
    if (!this.env.ANALYTICS || now - this.presenceAt < PRESENCE_SNAPSHOT_MS) return
    this.presenceAt = now
    try {
      // One row per planet and channel (the channel each room's players connected through).
      const groups = new Map<string, { recipe: string; channel: string; players: number; active: number; rooms: number }>()
      for (const [room, e] of registry.live(now)) {
        const channel = this.channels.get(room)?.channel ?? '', recipe = e.recipeId ?? ''
        const g = groups.get(`${recipe} ${channel}`) ?? { recipe, channel, players: 0, active: 0, rooms: 0 }
        g.players += e.players; g.active += e.active ?? e.players; g.rooms++
        groups.set(`${recipe} ${channel}`, g)
      }
      for (const g of [...groups.values()].slice(0, 50)) {
        this.env.ANALYTICS.writeDataPoint(dataPoint('presence', { channel: g.channel, build: '', recipe: g.recipe, roomKind: '', device: '', backend: '', country: '', continent: '', aid: '' },
          { players: g.players, active: g.active, rooms: g.rooms }))
      }
    } catch { /* never affects the registry */ }
  }

  /** Launch analytics rows this room object writes, bounded per minute (server/analytics.ts). */
  // (Class fields initialise before the constructor's parameters are assigned: read env late.)
  private readonly rows = new RowBudget(ROOM_ROWS_PER_MINUTE, () => Date.now(), { writeDataPoint: (p) => this.env.ANALYTICS?.writeDataPoint(p) },
    (error) => logError('error', error, { where: 'analytics', room: this.tag() }))

  /** The registry instance's requests; see REGISTRY_ID. */
  private async registryFetch(req: Request, path: string): Promise<Response> {
    this.registryReady ??= this.loadRegistry()
    // Overflow starts ON by default on every cold boot/deploy (#1274);
    // POST /overflow {"on": false} persists an explicit emergency kill switch.
    this.overflowReady ??= this.state.storage.get<boolean>('overflow').then(on => on !== false)
    const registry = await this.registryReady
    if (path === '/public-worlds' || path === '/public-world-socket' || path === '/public-world-claim') {
      const worlds = await this.publicWorlds(registry)
      const room = new URL(req.url).searchParams.get('room') ?? ''
      const headers = { 'cache-control': 'no-store' }
      if (path === '/public-world-socket') {
        const target = worlds.forSocket(room, Date.now())
        return target ? Response.json(target, { headers }) : new Response(null, { status: 404, headers })
      }
      if (path === '/public-world-claim') {
        const attempt = await req.text()
        return new Response(null, { status: await worlds.consume(room, attempt, Date.now()) ? 204 : 409, headers })
      }
      if (req.method === 'GET') {
        const world = worlds.forGuest(room)
        return world ? Response.json(world, { headers }) : new Response(null, { status: 404, headers })
      }
      const proposal = cleanPublicWorldProposal(await req.json().catch(() => null))
      const result = proposal ? await worlds.reserve(proposal, Date.now()) : 'invalid-proposal'
      if (typeof result !== 'string') return Response.json(publicWorldReservation(result), { headers })
      return Response.json({ code: result }, { status: result === 'capacity' ? 503 : result === 'invalid-proposal' ? 400 : 409, headers })
    }
    if (path === '/public-rooms') {
      if (req.method === 'POST') {
        const query = readSearchQuery(await readCapped(req.body, PUBLIC_SEARCH_BODY_MAX).catch(() => null))
        if (query === null) return new Response(null, { status: 400 })
        const now = Date.now()
        const rooms = registry.publicPlayerCandidates(query, now, MAX_ROOM_PLAYERS)
        const players = await Promise.all(rooms.map(async room => {
          try {
            const signal = AbortSignal.any([req.signal, AbortSignal.timeout(1500)])
            signal.throwIfAborted()
            const response = await this.env.ROOMS.get(this.env.ROOMS.idFromName(room)).fetch(new Request('https://search/public-search-match', {
              method: 'POST', signal, body: JSON.stringify({ query, room }),
            }))
            if (!response.ok || signal.aborted) return []
            const names: unknown = await response.json()
            return signal.aborted ? [] : registry.publicPlayerHits(room, query, names, Date.now(), MAX_ROOM_PLAYERS)
          } catch { return [] }
        }))
        req.signal.throwIfAborted()
        return publicSearchResponse(registry.searchPublicWorlds(query, Date.now(), MAX_ROOM_PLAYERS), players.flat())
      }
      const result = registry.publicDirectory(new URL(req.url).searchParams, Date.now(), MAX_ROOM_PLAYERS)
      if (result === 'expired') return new Response('public room ranking expired', { status: 409, headers: { 'cache-control': 'no-store' } })
      if (!result) return new Response('invalid public room query', { status: 400 })
      return Response.json(result, { headers: { 'cache-control': 'no-store' } })
    }
    if (path === '/public-room-in-use') {
      const room = new URL(req.url).searchParams.get('room')
      return new Response(null, { status: isAnyPublicRoom(room) && registry.publicInUse(room, Date.now()) ? 204 : 404 })
    }
    if (path === '/assign' && req.method === 'POST') {
      // Overflow is ON by default; when switched off via POST /overflow {"on": false}, drain:
      // new arrivals go to the base room and nothing is reserved, while returning players keep
      // their existing overflow room.
      const open = await this.overflowReady
      const body = (await req.json().catch(() => null)) as Partial<AssignRequest> | null
      const base = isPublicBase(body?.base) ? body.base : PUBLIC_BASE
      const cap = typeof body?.cap === 'number' && Number.isInteger(body.cap) && body.cap > 0 ? body.cap : MAX_ROOM_PLAYERS
      const softCap = typeof body?.softCap === 'number' && Number.isInteger(body.softCap) && body.softCap > 0 && body.softCap < cap ? body.softCap : undefined
      const seat = registry.assign({ base, prefer: body?.prefer ?? null, full: body?.full ?? null, cap, ...(softCap !== undefined ? { softCap } : {}), open }, Date.now())
      return new Response(seat, { status: seat === null ? 503 : 200, headers: { 'x-overflow': open ? 'on' : 'off' } })
    }
    if (path === '/overflow') {
      if (req.method === 'POST') {
        const body = (await req.json().catch(() => null)) as { on?: unknown } | null
        if (typeof body?.on === 'boolean') {
          await this.state.storage.put('overflow', body.on)
          this.overflowReady = Promise.resolve(body.on)
          logEvent('overflow', { on: body.on })
        }
      }
      return new Response(JSON.stringify({ on: await this.overflowReady }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
    }
    if (path === '/report' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as { room?: unknown; players?: unknown; recipeId?: unknown; active?: unknown; held?: unknown; channel?: unknown; seed?: unknown; nameSeed?: unknown; populationKeys?: unknown; searchPrefixes?: unknown; clock?: unknown } | null
      if (body && typeof body.room === 'string' && typeof body.players === 'number') {
        const now = Date.now()
        const held = typeof body.held === 'number' ? body.held : 0
        const plain = plainRoomName(body.room)
        const worlds = createdPublicRoom(plain) ? await this.publicWorlds(registry) : null
        if (worlds && plain === body.room && !worlds.canReport(body.room, body.players, held)) return new Response(null, { status: 204 })
        await worlds?.seen(plain, now, body.nameSeed)
        const durability = registry.report(body.room, body.players, now, body.recipeId, body.active, body.held, body.seed, body.nameSeed, body.clock)
        registry.reportPublicSearch(body.room, body.searchPrefixes, now, MAX_ROOM_PLAYERS)
        const entry = registry.entry(body.room)
        this.noteChannel(body.room, body.players, body.channel)
        this.presenceSnapshot(registry)
        if (durability === 'save') await this.saveOccupancy(body.room, entry, now)
        const activeCount = entry ? (entry.active ?? entry.players) : 0
        await this.recordPopulation(body.room, activeCount, body.populationKeys, Date.now())
      }
      return new Response(null, { status: 204 })
    }
    const now = Date.now()
    const presence = path === '/presence' ? registry.presence(now) : null
    const body = presence
      ? { ...presence, population: await this.populationSnapshot(now, presence.byRecipe.length > 0) }
      : registry.totals(now)
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const path = url.pathname
    if (path === '/public-search-match') {
      // Binding-only request; never adopt sockets or start a room for a lookup.
      const room = this.room
      if (req.method !== 'POST' || url.hostname !== 'search' || !room) return new Response(null, { status: 404 })
      const match = await req.json().catch(() => null) as { query?: unknown; room?: unknown } | null
      const query = publicSearchQuery(match?.query)
      if (query === null || !match || match.room !== room.name || this.room !== room || req.signal.aborted) {
        return new Response(null, { status: 404 })
      }
      return Response.json(room.matchPublicSearch(query), { headers: { 'cache-control': 'no-store' } })
    }
    if (path === '/preview') {
      // Reading identity must not connect a player or bring an empty room into play.
      const saved = this.room?.snapshot() ?? this.snapshot
      const recipe = recipeIdForLook(saved?.params['terrain.look'] ?? 0)
      const world = saved && !saved.vacant && recipe ? {
        recipe, name: worldName(Number(saved.params['world.nameSeed'] ?? 0), Number(saved.params['world.seed'] ?? 1)),
      } : null
      return Response.json(world)
    }
    if (path === '/arch-clock') {
      // Binding-only, from a private room whose ring leads here (askClock): the clock a driver would find, and nothing else.
      // Like a lookup by name it starts no room, takes no socket and stores nothing.
      const ask = req.method === 'POST' && url.hostname === 'arch' ? await req.json().catch(() => null) as { recipe?: unknown } | null : null
      if (typeof ask?.recipe !== 'string') return new Response(null, { status: 404 })
      const seated = () => this.state.getWebSockets().some(ws => !!(ws.deserializeAttachment() as Attachment | null)?.info)
      return Response.json(this.room ? this.room.archClock(ask.recipe) : snapshotArchClock(this.snapshot, ask.recipe, seated(), Date.now()),
        { headers: { 'cache-control': 'no-store' } })
    }
    if (path === '/report' || path === '/totals' || path === '/presence' || path === '/assign' || path === '/overflow'
        || path === '/public-rooms' || path === '/public-room-in-use' || path === '/public-worlds'
        || path === '/public-world-socket' || path === '/public-world-claim') return this.registryFetch(req, path)
    const name = roomNameFor(req)
    const channel = channelOf(url.hostname)
    const authorization = req.headers.get(PUBLIC_WORLD_HEADER)
    const claim = releaseFromHeader(req.headers.get(RELEASE_HEADER))
    const mine = await ownVersion(req, this.env)
    let createdWorld: CreatedPublicWorld | undefined
    let pending = false
    if (createdPublicRoom(name)) {
      try {
        const data = JSON.parse(authorization ?? '') as { world: CreatedPublicWorld; pending: boolean }
        createdWorld = readPublicWorldHeader(JSON.stringify(data.world), name)
        pending = data.pending === true
      } catch { /* The exact generated room requires authorization from the Worker. */ }
      if (!createdWorld) {
        const rel = claim?.theirs ?? releaseOf(url.searchParams.get('rel')) ?? UNNAMED_RELEASE
        logRefusal({ room: name, rel, judged: mine ?? undefined }, CLOSE_ROOM_UNAVAILABLE, 'invalid_world_authorization')
        return socketRefusal(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
      }
    }
    // Same release, same room (#836): this object checks the seat the Worker chose (seatRefusal).
    if (seatRefusal(claim, mine, this.release, publicHost(url.hostname))) {
      logEvent('seat_refused', { room: roomTag(name), code: CLOSE_RELEASE, reason: 'release', theirs: claim?.theirs ?? null, said: claim?.current ?? null, mine })
      return socketRefusal(CLOSE_RELEASE, 'release', false)
    }
    const release = claim && claim.theirs !== claim.current ? { theirs: claim.theirs, current: mine ?? claim.current } : null
    const room = this.ensureRoom(name, channel, createdWorld)
    const pair = new WebSocketPair()
    const server = pair[1]
    this.state.acceptWebSocket(server)
    if (release && this.release !== release.theirs) {
      this.release = release.theirs
      this.state.waitUntil(this.state.storage.put('release', release.theirs))
    }
    // Anyone seated here while this object could not yet tell its own release is checked now.
    if (mine && !this.seatsChecked) {
      this.seatsChecked = true
      for (const ws of this.state.getWebSockets()) {
        if (ws === server) continue
        const rel = (ws.deserializeAttachment() as Attachment | null)?.rel
        if (rel !== undefined && rel !== (this.release ?? mine)) { try { ws.close(CLOSE_RELEASE, 'release') } catch { /* already gone */ } }
      }
    }
    // Only a numbered planet of the current release is refused when empty: its player is seated on
    // another copy of the same ground. A made planet has no other copy, and the directory vouched for
    // it; another release's room starts empty for the first of its players to come back (#1443).
    const requireOccupied = !createdWorld && !release && name.includes('#') && exactPublicRoom(url.searchParams.get('room') ?? '') === name
    const pt = readPlayersTodayDigest(req.headers.get(PLAYERS_TODAY_HEADER))
    server.serializeAttachment({
      room: name, channel, at: Date.now(), ...(requireOccupied ? { requireOccupied: true } : {}),
      ...(mine ? { judged: mine } : {}),
      ...(createdWorld ? { createdWorld } : {}), ...(pending ? { creationPending: true } : {}),
      ...(pt ? { pt } : {}), ...(release ? { release: release.theirs } : {}), ...(claim ? { rel: claim.theirs } : {}),
    } satisfies Attachment)
    const geo = geoFromHeader(req.headers.get(GEO_HEADER))
    if (geo.channel) this.channel = geo.channel
    room.setGeo(this.peer(server), geo)
    room.setPlayersTodayKey(this.peer(server), pt)
    room.connect(this.peer(server), channel)
    if (release) server.send(JSON.stringify({ type: 'release', current: release.current }))
    logEvent('socket_open', { room: room.tag, sockets: this.state.getWebSockets().length, ...(release ? { release: release.theirs } : {}), ...(mine ? { judged: mine } : {}) })
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
  }

  webSocketMessage(ws: HibernatingWebSocket, message: string | ArrayBuffer): void | Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null
    if (!att) return
    if (att.creationPending) return this.openPublicWorld(ws, message, att)
    this.deliver(ws, message, att)
  }

  private async openPublicWorld(ws: HibernatingWebSocket, message: string | ArrayBuffer, att: Attachment): Promise<void> {
    if (this.openingWorld.has(ws)) return
    const hello = typeof message === 'string' ? parseJson<{ type?: unknown; v?: unknown; claim?: unknown }>(message, 'hello') : null
    if (hello?.type !== 'hello' || hello.v !== PROTOCOL_VERSION || !isPublicWorldAttempt(hello.claim) || !att.createdWorld) {
      logRefusal(att, CLOSE_ROOM_UNAVAILABLE, 'invalid_creation_hello')
      ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
      return
    }
    this.openingWorld.add(ws)
    try {
      const url = new URL('https://registry/public-world-claim')
      url.searchParams.set('room', att.room)
      const result = await this.env.ROOMS.get(this.env.ROOMS.idFromName(REGISTRY_ID))
        .fetch(new Request(url, { method: 'POST', body: hello.claim }))
      if (ws.readyState !== 1) return
      if (!result.ok) {
        logRefusal(att, CLOSE_ROOM_UNAVAILABLE, 'creation_claim_denied')
        ws.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
        return
      }
      const { creationPending: _spent, ...joined } = att
      ws.serializeAttachment(joined)
      this.deliver(ws, message, joined, true)
    } catch {
      if (ws.readyState === 1) {
        logRefusal(att, CLOSE_BUSY, 'creation_claim_busy')
        ws.close(CLOSE_BUSY, 'busy')
      }
    } finally {
      this.openingWorld.delete(ws)
    }
  }

  private deliver(ws: HibernatingWebSocket, message: string | ArrayBuffer, att: Attachment, opening = false): void {
    const room = this.roomFor(ws)
    if (!room) return
    try {
      const peer = this.peer(ws)
      room.receive(peer, message, !opening && att.requireOccupied === true)
      this.report(room)
      this.keepClock(room)
      if (!att.info) {
        const info = room.info(peer)
        if (info) {
          const now = Date.now()
          const state = room.stateOf(peer)
          const kept = room.sessionOf(peer)
          const caps = room.capabilitiesOf(peer)
          const driving = room.drivingOf(peer)
          ws.serializeAttachment({ ...att, info, pv: room.profileVersionOf(peer), ...(driving !== undefined ? { driving } : {}), heardAt: now, token: room.token(peer), page: room.pageOf(peer), ...(room.pausedOf(peer) ? { paused: true } : {}), ...(state ? { state } : {}), ...(kept ? { session: kept.session, sv: kept.version } : {}), ...(room.automatedOf(peer) ? { auto: true as const } : {}), ...(caps.alpineRelief4 ? { alpineRelief4: true as const } : {}), ...(caps.terrainRevision ? { terrainRevision: caps.terrainRevision } : {}), ...(caps.buildSync ? { buildSync: true as const } : {}) } satisfies Attachment)
          if (state) this.stateWrittenAt.set(ws, now)
        }
      } else {
        // Cheap checks first (a bit and a number); the session and base64 state are copied only when a rewrite is due.
        const now = Date.now()
        // The player changed vehicle, name, colours or driving state (or was muted or renamed):
        // keep the socket's copy current at once. These are rare and budgeted by the room, so
        // there is no throttle; a state costs one number compared.
        const pv = room.profileVersionOf(peer)
        const info = pv >= 0 && pv !== att.pv ? room.info(peer) : null
        if (info) {
          const driving = room.drivingOf(peer)
          const { driving: _d, ...rest } = att
          att = { ...rest, info, pv, heardAt: now, ...(driving !== undefined ? { driving } : {}) }
          ws.serializeAttachment(att satisfies Attachment)
        }
        const version = room.sessionVersionOf(peer)
        const pauseOrSessionChanged = room.pausedOf(peer) !== Boolean(att.paused) || (version >= 0 && version !== att.sv)
        if (pauseOrSessionChanged && now - (this.pauseWrittenAt.get(ws) ?? 0) >= ATTACHMENT_PAUSE_MS) {
          // Pausing, resuming or a vehicle change: kept with the socket for a hibernation wake.
          // At most one rewrite per socket per ATTACHMENT_PAUSE_MS, however fast a client flips;
          // the latest value goes with the first message after that (a paused page sends one a second).
          const state = room.stateOf(peer)
          const kept = room.sessionOf(peer)
          const { paused: _was, state: _st, session: _s, sv: _v, ...rest } = att
          ws.serializeAttachment({ ...rest, heardAt: now, ...(room.pausedOf(peer) ? { paused: true } : {}), ...(state ? { state } : {}), ...(kept ? { session: kept.session, sv: kept.version } : {}) } satisfies Attachment)
          this.pauseWrittenAt.set(ws, now)
          if (state) this.stateWrittenAt.set(ws, now)
        } else if (!att.state || now - (this.stateWrittenAt.get(ws) ?? 0) >= 5_000) {
          // Capture the initial state immediately and refresh active poses periodically without copying analytics sessions.
          const state = room.stateOf(peer)
          this.stateWrittenAt.set(ws, now)
          if (state && state !== att.state) {
            ws.serializeAttachment({ ...att, state, heardAt: now } satisfies Attachment)
          } else if (now - (att.heardAt ?? 0) >= ATTACHMENT_HEARD_MS) {
            ws.serializeAttachment({ ...att, heardAt: now } satisfies Attachment)
          }
        }
      }
    } catch (error) {
      // Logged, then thrown on as before: the runtime's handling of a failed event is unchanged.
      logError('error', error, { where: 'message', room: room.tag })
      throw error
    }
  }

  webSocketClose(ws: HibernatingWebSocket, code: number, _reason: string, wasClean?: boolean): void {
    const att = ws.deserializeAttachment() as Attachment | null
    logEvent('socket_close', {
      room: this.tag(ws), player: att?.info?.id ?? null, code, clean: wasClean ?? null,
      openMs: att?.at ? Date.now() - att.at : null,
    })
    this.drop(ws)
    try {
      ws.close(code === 1005 ? 1000 : code, 'closed')
    } catch {
      // Already closed.
    }
  }

  webSocketError(ws: HibernatingWebSocket, error?: unknown): void {
    const att = ws.deserializeAttachment() as Attachment | null
    logError('socket_error', error, { room: this.tag(ws), player: att?.info?.id ?? null })
    this.drop(ws)
  }

  private drop(ws: HibernatingWebSocket): void {
    const room = this.roomFor(ws)
    if (!room) return
    room.disconnect(this.peer(ws))
    this.report(room)
    // Keep the public planet across a reload, even after a clean leave or an eviction.
    if (room.publicEmptyUntil > Date.now()) {
      this.clockAt = 0
      this.stopClock(room, 'empty')
      void this.state.storage.setAlarm(room.publicEmptyUntil)
      return
    }
    if (room.connectionCount === 0) {
      this.stopClock(room, 'empty')
      logEvent('room_cleanup', { room: room.tag, reason: 'empty' })
      // Keep 'banishes' apart from 'room' so 24 h and permanent banishes outlive an emptied room.
      if (this.state.storage.delete) this.state.waitUntil(this.state.storage.delete('room'))
      else this.state.storage.deleteAll()
      this.snapshot = undefined
      this.forgetBuild()
    } else if (room.heldCount === room.connectionCount) {
      // Nobody is connected, but places are held for players who may rejoin (game.rejoin).
      // Keep the storage for them, and come back when the holds have run out to tidy up:
      // with no sockets there are no messages to make the room notice the time.
      // This replaces any clock alarm: nobody connected means nothing to time.
      this.clockAt = 0
      this.stopClock(room, 'only_held')
      const deadline = room.holdDeadline || (Date.now() + REJOIN_GRACE * 1000)
      void this.state.storage.setAlarm(Math.max(Date.now() + 1000, deadline + 2000))
    }
  }

  /**
   * Run the room's own clock while it needs one (Room.needsClock): an alarm CLOCK_MS from
   * now, set again from alarm() each time it fires. Alarms are durable and survive an
   * eviction, unlike setTimeout, and each one is a billed request plus one row written, so
   * none is set while the room does not need it and an idle room can hibernate.
   */
  private keepClock(room: Room): void {
    if (this.clockAt || !room.needsClock) return
    this.clockAt = Date.now() + CLOCK_MS
    void this.state.storage.setAlarm(this.clockAt)
    if (!this.clockOn) {
      this.clockOn = true
      logEvent('clock_start', { room: room.tag })
    }
  }

  private stopClock(room: Room, reason: string): void {
    if (!this.clockOn) return
    this.clockOn = false
    logEvent('clock_stop', { room: room.tag, reason })
  }

  /**
   * The holds have run out: if nobody came back, the room is empty and forgets its world.
   *
   * An alarm wakes the object like any event, and after hibernation it wakes with no room in
   * memory although players are still connected (the room is rebuilt from their sockets on
   * the next message). "No room" must therefore never be read as "nobody here": that wiped
   * the storage under two connected players, and the room came back with default settings.
   * Any connected socket means the room is in use: then the alarm is the room's clock
   * (keepClock) and only ticks it, never tidying up.
   */
  async alarm(): Promise<void> {
    try {
      if (this.state.id && this.state.id.toString() === this.env.ROOMS.idFromName(REGISTRY_ID).toString()) {
        const store = this.populationStore()
        if (store?.exists()) {
          store.expireBatch(Date.now())
          const next = store.nextExpiry()
          if (next !== null) await this.state.storage.setAlarm(Math.max(Date.now() + 1000, next))
        }
        return
      }
      await this.runAlarm()
    } catch (error) {
      // Logged, then thrown on so the runtime retries the alarm as before.
      logError('error', error, { where: 'alarm', room: this.tag() })
      throw error
    }
  }

  private async runAlarm(): Promise<void> {
    this.clockAt = 0
    const sockets = this.state.getWebSockets()
    if (sockets.length > 0) {
      // In use: this is the room's clock (keepClock), not the cleanup. Tick on room time, so
      // the hill scores and races end while every page is quiet, then go again if still needed.
      const room = this.roomFor(sockets[0])
      if (!room) return
      // With sockets open, an alarm is always the clock's: after an eviction this object did
      // not see it start, but must still report it stopping.
      this.clockOn = true
      room.tick()
      this.report(room)
      this.keepClock(room)
      if (!this.clockAt) this.stopClock(room, 'not_needed')
      return
    }
    const until = this.room?.publicEmptyUntil ?? this.snapshot?.publicEmptyUntil
    if (until && until > Date.now()) {
      await this.state.storage.setAlarm(until)
      return
    }
    const room = this.room
    if (room) {
      room.tick()
      this.report(room)
      if (room.connectionCount > 0) {
        // An earlier clock or hold alarm fired while places are still held: keep storage and
        // reschedule cleanup for right after the latest remaining hold runs out (#462).
        const nextAt = room.holdDeadline
        if (nextAt > 0) await this.state.storage.setAlarm(Math.max(Date.now() + 1000, nextAt + 2000))
        return
      }
    } else {
      // Cold object woken by an alarm with zero sockets: an outstanding hill or race clock
      // alarm can fire before the reconnect hold window expires (#462). Preserve saved room
      // state while any persisted roster hold is still live and reschedule for hold expiry.
      const holdUntil = until ? 0 : snapshotHoldDeadline(this.snapshot, Date.now())
      if (holdUntil > 0) {
        await this.state.storage.setAlarm(holdUntil + 2000)
        return
      }
      // Every held place has expired: end their sessions as of when the room last saved them
      // (Room's analytics comment lists every ending).
      this.endRosterSessions()
      const created = this.snapshot?.createdWorld
      if (created) await this.reporter.report({ room: this.release ? releaseRoomId(created.room, this.release) : created.room, players: 0, held: 0, recipeId: created.recipeId }, created.seed)
    }
    logEvent('room_cleanup', { room: this.tag(), reason: 'holds_expired' })
    if (this.state.storage.delete) await this.state.storage.delete('room')
    else await this.state.storage.deleteAll()
    this.snapshot = undefined
    this.forgetBuild()
  }

  private endRosterSessions(): void {
    try {
      for (const entry of this.snapshot?.roster ?? []) {
        if (!entry.session) continue
        for (const row of endRows(entry.session, entry.at)) this.rows.write(row.event, row.common, row.extra)
      }
    } catch { /* never affects the room */ }
  }

  /**
   * This room's log tag on any path, including after an eviction: the room in memory, else the
   * room a socket's attachment names (rebuilding it, as the socket's own handling is about to),
   * else the tag kept in the stored snapshot. "unknown" only for an object with none of these
   * (an alarm on storage already wiped, or a snapshot stored before the tag was kept).
   */
  private tag(ws?: HibernatingWebSocket): string {
    return (ws ? this.roomFor(ws) : this.room)?.tag ?? this.snapshot?.tag ?? 'unknown'
  }

  /** After hibernation the object is rebuilt from scratch; rebuild the room from the sockets. */
  private roomFor(ws: HibernatingWebSocket): Room | null {
    if (this.room) return this.room
    const att = ws.deserializeAttachment() as Attachment | null
    return att ? this.ensureRoom(att.room, attachmentChannel(att), att.createdWorld) : null
  }

  /** Write or forget one part of the room's build (#542). Our copy follows, for a room made again in this object. */
  private storeBuild(key: string, value: unknown | null): void {
    if (value === null) {
      if (this.storedBuild[key] === undefined) return
      delete this.storedBuild[key]
      if (this.state.storage.delete) this.state.waitUntil(this.state.storage.delete(key))
      return
    }
    this.storedBuild[key] = value
    this.state.waitUntil(this.state.storage.put(key, value))
  }

  /**
   * The room's world is being forgotten, so its build goes with it: a stranger must never find a
   * base in storage. The room does this itself when its last player leaves; this covers the
   * cleanups made with no room in memory (a cold object woken after every hold ran out).
   */
  private forgetBuild(): void {
    for (const key of BUILD_STORE_KEYS) this.storeBuild(key, null)
  }

  /** Ask the private room a ring here leads to, in this object's own release, for its clock. It goes nowhere near the registry. */
  private async askClock(far: string, recipe: string): Promise<unknown> {
    const { ROOMS } = this.env
    const res = await ROOMS.get(ROOMS.idFromName(this.release ? releaseRoomId(far, this.release) : far))
      .fetch(new Request('https://arch/arch-clock', { method: 'POST', body: JSON.stringify({ recipe }), signal: AbortSignal.timeout(ARCH_CLOCK_WAIT_MS) }))
    return res.ok ? res.json() : null
  }

  private ensureRoom(name: string, channel?: Channel, createdWorld = this.snapshot?.createdWorld): Room {
    if (this.room) return this.room
    const room = new Room(name, {
      channel,
      createdWorld,
      onPersist: (s) => { this.snapshot = s; void this.state.storage.put('room', s) },
      banishes: this.banishes,
      onBanishes: (list) => void this.state.storage.put('banishes', list),
      onBuildStore: (key, value) => this.storeBuild(key, value),
      // No binding, no analytics work at all: no sessions, copies or extra roster saves.
      analytics: this.env.ANALYTICS ? (event, common, extra) => { this.rows.write(event, common, extra) } : undefined,
      creatorKeySha256: this.env.CREATOR_KEY_SHA256, reservedNames: this.env.CREATOR_RESERVED_NAMES,
      voice: voiceProvider(this.env),
      reportPlayer: this.env.PLAYER_REPORT_EMAIL ? createReportSender(this.env.PLAYER_REPORT_EMAIL) : null,
      track: p => this.state.waitUntil(p),
      askClock: (far, recipe) => this.askClock(far, recipe),
    })
    if (this.snapshot) room.restore(this.snapshot, this.storedBuild)
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment() as Attachment | null
      const socketChannel = attachmentChannel(att)
      if (att) room.setPlayersTodayKey(this.peer(ws), readPlayersTodayDigest(att.pt), att.auto === true)
      if (att?.info) room.adopt(this.peer(ws), att.info, att.token, att.paused === true, att.session, att.voiceReady === true, att.state, socketChannel, att.page, { alpineRelief4: att.alpineRelief4 === true, terrainRevision: att.terrainRevision, buildSync: att.buildSync === true, ...(att.heardAt !== undefined ? { heardAt: att.heardAt } : {}) }, att.driving, att.pv !== undefined)
      else room.connect(this.peer(ws), socketChannel)
    }
    this.room = room
    return room
  }

  private peer(ws: HibernatingWebSocket): Peer {
    let p = this.peers.get(ws)
    if (!p) {
      p = {
        send(data) {
          try {
            ws.send(data as string | Uint8Array<ArrayBuffer>)
          } catch {
            // The socket closed under us; its close event cleans up.
          }
        },
        setVoiceState(ready, channel) {
          try {
            const att = ws.deserializeAttachment() as Attachment | null
            if (att?.info) ws.serializeAttachment({ ...att, voiceReady: ready, voiceChannel: channel } satisfies Attachment)
          } catch {
            // The socket closed under us; nothing to persist.
          }
        },
        close(code, reason) {
          // A socket the room closes (replaced by its own player's new connection, silent,
          // full) must never be adopted as a player if the object hibernates and wakes before
          // the close completes: forget who it was.
          try {
            const att = ws.deserializeAttachment() as Attachment | null
            if (att && !att.info && code) {
              if (code === CLOSE_ROOM_UNAVAILABLE) logRefusal(att, code, 'emptied_before_hello')
              else if (reason && ['busy', 'expected hello', 'protocol', 'ejected', 'full', 'timeout'].includes(reason)) logRefusal(att, code, reason)
            }
            if (att?.info) ws.serializeAttachment({ room: att.room, channel: attachmentChannel(att), at: att.at, ...(att.release ? { release: att.release } : {}), ...(att.rel ? { rel: att.rel } : {}) } satisfies Attachment)
          } catch {
            // No attachment API on this socket: nothing to forget.
          }
          ws.close(code, reason)
        },
      }
      this.peers.set(ws, p)
    }
    return p
  }
}

/** The room's SFU client, or null where voice is not configured or switched off. */
function voiceProvider(env: Env) {
  const config = voiceConfig(env as unknown as Record<string, unknown>)
  return config ? new CloudflareRealtime(config) : null
}
