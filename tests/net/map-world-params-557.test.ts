/**
 * World-scoped minimap controls (map.show, map.bases, map.landmarks, map.minorFeatures, map.players)
 * sync through Room, enforce host-only control, persist per world, and round-trip cleanly (#557).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Peer, Room } from '../../server/room'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { params } from '../../shared/params'
import { HOST_ONLY_PARAMS } from '../../shared/chat'
import {
  MAP_HOST_ONLY_PARAM_IDS,
  mapBases,
  mapLandmarks,
  mapMinorFeatures,
  mapPlayers,
  mapShow,
} from '../../shared/mapParams'
import { applyRoomWorld } from '../../src/net/params'
import { exportWorld, parseWorld, type PropertyDef } from '../../src/ui/inspector/model'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(): void {}
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.json.length - 1; i >= 0; i--) if (this.json[i].type === type) return this.json[i] as never
    return undefined
  }
}

let room: Room
const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))
function join(name: string): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  send(peer, { type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: {}, largeWelcome: true })
  return { peer, id: peer.last('welcome')!.id }
}

const ALL_MAP_PARAMS = [mapShow, mapBases, mapLandmarks, mapMinorFeatures, mapPlayers] as const

beforeEach(() => {
  room = new Room('map-layers', { now: () => 100_000 })
  for (const p of ALL_MAP_PARAMS) params.set(p.def.id, true)
})

afterEach(() => {
  for (const p of ALL_MAP_PARAMS) params.set(p.def.id, true)
})

describe('world minimap layer params (#557)', () => {
  it('declares all five map.* params as world-scoped, host-only, and default true', () => {
    expect(MAP_HOST_ONLY_PARAM_IDS).toEqual([
      'map.show',
      'map.bases',
      'map.landmarks',
      'map.minorFeatures',
      'map.players',
    ])
    for (const p of ALL_MAP_PARAMS) {
      expect(p.def.scope).toBe('world')
      expect(p.def.default).toBe(true)
      expect(HOST_ONLY_PARAMS.has(p.def.id)).toBe(true)
    }
  })

  it('syncs host changes to every peer and persists them for late joiners', () => {
    const host = join('Host')
    const guest = join('Guest')

    for (const p of ALL_MAP_PARAMS) {
      send(host.peer, { type: 'param', id: p.def.id, value: false })
      expect(guest.peer.last('param')).toEqual({ type: 'param', id: p.def.id, value: false, from: host.id })
    }

    const lateWelcome = join('Late').peer.last('welcome')!.params
    for (const p of ALL_MAP_PARAMS) {
      expect(lateWelcome[p.def.id]).toBe(false)
    }
  })

  it('blocks non-host guests from changing map.* params even when sliders are unlocked', () => {
    const host = join('Host')
    const guest = join('Guest')
    send(host.peer, { type: 'param', id: mapShow.def.id, value: false })
    send(host.peer, { type: 'param', id: mapLandmarks.def.id, value: false })

    // Unlocked room: guest still cannot flip host-only map controls back on.
    send(guest.peer, { type: 'param', id: mapShow.def.id, value: true })
    expect(guest.peer.last('param')).toEqual({ type: 'param', id: mapShow.def.id, value: false, from: 0 })
    expect(host.peer.last('param')?.from).not.toBe(guest.id)

    send(guest.peer, { type: 'param', id: mapPlayers.def.id, value: false })
    expect(guest.peer.last('param')).toEqual({ type: 'param', id: mapPlayers.def.id, value: true, from: 0 })
    expect(host.peer.last('param')?.from).not.toBe(guest.id)
  })

  it('preserves host map.* choices across unlocked guest reset and restores defaults on host reset', () => {
    const host = join('Host')
    const guest = join('Guest')
    send(host.peer, { type: 'param', id: mapShow.def.id, value: false })
    send(host.peer, { type: 'param', id: mapBases.def.id, value: false })

    send(guest.peer, { type: 'reset' })
    const guestReset = host.peer.last('reset')!
    expect(guestReset.params[mapShow.def.id]).toBe(false)
    expect(guestReset.params[mapBases.def.id]).toBe(false)

    send(host.peer, { type: 'reset' })
    const hostReset = guest.peer.last('reset')!
    for (const p of ALL_MAP_PARAMS) {
      expect(hostReset.params[p.def.id] ?? p.def.default).toBe(true)
    }
  })

  it('applies via applyRoomWorld and round-trips in copied worlds while defaulting omitted legacy worlds to on', () => {
    applyRoomWorld({
      'map.show': false,
      'map.bases': false,
      'map.landmarks': true,
      'map.minorFeatures': false,
      'map.players': false,
    })
    expect(mapShow.value).toBe(false)
    expect(mapBases.value).toBe(false)
    expect(mapLandmarks.value).toBe(true)
    expect(mapMinorFeatures.value).toBe(false)
    expect(mapPlayers.value).toBe(false)

    const defs = params.all().map(p => p.def as PropertyDef)
    const exported = exportWorld(defs, id => params.get(id)?.value)
    expect(exported.values['map.show']).toBe(false)
    expect(exported.values['map.bases']).toBe(false)
    expect(exported.values['map.landmarks']).toBe(true)
    expect(exported.values['map.minorFeatures']).toBe(false)
    expect(exported.values['map.players']).toBe(false)

    const parsed = parseWorld(JSON.stringify(exported), defs)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      for (const p of ALL_MAP_PARAMS) {
        expect(parsed.entries.some(e => e.id === p.def.id)).toBe(true)
      }
    }

    // Legacy world without map.* keys defaults all five back to true (default-on for all players).
    applyRoomWorld({})
    for (const p of ALL_MAP_PARAMS) {
      expect(p.value).toBe(true)
    }
  })
})
