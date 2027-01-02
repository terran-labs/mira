/**
 * Local room server over Node `ws`. `npm run server`, then point the client at
 * ws://localhost:8787 (the default in development).
 *
 *   PORT=8787 npm run server
 *   MIRA_CHANNEL=beta npm run server  // use beta world defaults in local rooms
 *   MIRA_DEV_MIRROR_PRESENCE=0 npm run server  // use only local player counts
 */
import { CLOSE_BUSY, CLOSE_ROOM_UNAVAILABLE, MAX_ROOM_PLAYERS, PROTOCOL_VERSION, maxClientFrameBytes, parseJson } from '../shared/protocol'
import { createdPublicRoom, exactPublicBase, exactPublicRoom, MEET_ROOM_SOFT_CAP } from '../shared/publicRooms'
import type { Channel } from '../shared/channel'
import { createServer } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { TrailBook } from './driverTrails'
import { CLOCK_MS, Room } from './room'
import { parseRequestUrl, roomName } from './util'
import { logError, logEvent } from './log'
import { CloudflareRealtime, voiceConfig } from './voiceProvider'
import { isPublicBase, PRESENCE_TTL_MS, RoomRegistry } from './registry'
import { PUBLIC_SEARCH_BODY_MAX } from '../shared/publicSearch'
import { allowPublicSearch, publicSearchResponse, readSearchQuery } from './publicSearch'
import { PresenceReporter } from './presenceReporter'
import { DevLobbyPopulation } from './devLobbyPopulation'
import { cleanPublicWorldProposal, PublicWorldClaims, publicWorldReservation } from './publicWorldCreation'
import { createNodeRoomService } from './nodeRoomServer'

const port = Number(process.env.PORT ?? 8787)
const channel: Channel = process.env.MIRA_CHANNEL === 'beta' ? 'beta' : 'production'
// Room voice, when the four VOICE_* values are in this process's environment (server/voiceProvider.ts).
const devVoiceConfig = voiceConfig(process.env)
const devVoice = devVoiceConfig ? new CloudflareRealtime(devVoiceConfig) : null

// Empty rooms are dropped immediately. Keep their anonymous routes across
// reconnects, with a hard cap even when a test creates many room names.
const history = new Map<string, TrailBook>()
setInterval(() => {
  for (const book of history.values()) book.prune(Date.now())
}, 60_000).unref()

const service = createNodeRoomService({
  Room: Room as never,
  CLOCK_MS,
  WebSocketServer,
  WebSocket,
  roomName,
  parseRequestUrl,
  maxClientFrameBytes,
  CLOSE_BUSY,
  CLOSE_ROOM_UNAVAILABLE,
  MAX_ROOM_PLAYERS,
  PROTOCOL_VERSION,
  parseJson,
  RoomRegistry: RoomRegistry as never,
  isPublicBase,
  PRESENCE_TTL_MS,
  PresenceReporter: PresenceReporter as never,
  LobbyPopulation: DevLobbyPopulation,
  PublicWorldClaims: PublicWorldClaims as never,
  cleanPublicWorldProposal,
  publicWorldReservation,
  createdPublicRoom,
  exactPublicBase,
  exactPublicRoom,
  MEET_ROOM_SOFT_CAP,
  PUBLIC_SEARCH_BODY_MAX,
  allowPublicSearch,
  publicSearchResponse,
  readSearchQuery,
}, {
  resolveChannel: () => channel,
  roomOptions: {
    trailBook(name: string) {
      const book = history.get(name) ?? new TrailBook()
      history.delete(name)
      history.set(name, book)
      if (history.size > 128) history.delete(history.keys().next().value!)
      return book
    },
    creatorKeySha256: process.env.CREATOR_KEY_SHA256,
    devOpenPortalCreator: process.env.CREATOR_KEY_SHA256 === undefined,
    reservedNames: process.env.CREATOR_RESERVED_NAMES,
    voice: devVoice,
  },
  logEvent,
  logError,
})

const http = createServer((req, res) => {
  if (service.handleHttp(req, res)) return
  res.writeHead(200, { 'content-type': 'text/plain' })
  const counts = [...service.rooms.values()].map((r) => `${r.name}: ${r.playerCount ?? 0}`)
  res.end(`Mira room server\n${counts.join('\n')}\n`)
})

http.on('upgrade', (req, socket, head) => {
  service.handleUpgrade(req, socket, head)
})

http.listen({ port, host: process.env.HOST ?? '127.0.0.1' }, () =>
  console.log(`Mira room server on ws://localhost:${port}/ws?room=<name>`))
