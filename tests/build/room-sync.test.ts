/**
 * A room carries what its host built, shaped, painted and laid (#542). What must stay true:
 *  - a guest, and someone who joins later, holds the same pieces, stamps, plants and paths as the host;
 *  - a client that never said it reads builds is sent none, and is not told the room carries them;
 *  - only whoever started the world changes its build, and that right never passes on with the host
 *    seat; anyone else's send changes nothing and is answered with the room's own;
 *  - nothing a client sends reaches the room unchecked: unknown kinds, broken numbers and
 *    oversized lists are dropped;
 *  - the room's list of kinds and finishes is the game's (the room cannot import the mesh code).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILD_META_KEY, BUILD_STORE_KEYS, IDLE_RESET_MS, buildHalfKey, Room } from '../../server/room'
import { MAX_NAME_LENGTH, encodeState } from '../../shared/protocol'
import { REJOIN_GRACE } from '../../src/modes/params'
import {
  BUILD_BASE_WEIGHT, BUILD_FINISHES, BUILD_KINDS, BUILD_SENDS_PER_10S, MAX_BUILD_AUTHORS, MAX_BUILD_PARKED, MAX_BUILD_PIECES, MAX_BUILD_PONDS, MAX_BUILD_RIVERS, MAX_BUILD_ROAD_POINTS, MAX_BUILD_ROADS,
  MAX_BUILD_SCATTER, MAX_BUILD_STAMPS, buildParts, cleanBuildPaths, cleanBuildPieces, cleanBuildRows, cleanBuildScatter, cleanBuildStamps, type BuildHalf,
} from '../../shared/buildState'
import { MAX_PIECES, PIECE_KINDS, PlacementCache, parseSave, pieceTops, serializeSave } from '../../src/build/playerBase'
import { RoomBuild } from '../../src/build/roomBuild'
import { clearArrival, piecesToHold } from '../../src/build/vehicleGuard'
import { ARCH_PALETTES } from '../../src/world/architecture/grammar'
import { MAX_RIVERS, MAX_ROADS, MAX_ROAD_POINTS, parsePaths, type PlayerPaths } from '../../src/world/terrain/playerPaths'
import { MAX_PARKED, MAX_SCATTER, SCATTER, parseScatter, scatterKey, type ScatterStamp } from '../../src/world/terrain/scatter'
import { joinRoom } from './joinRoom'
import { MAX_BRUSH, MAX_PONDS, MAX_STAMPS, MIN_BRUSH, SCULPT, parseSculpt, sculptKey, type SculptStamp } from '../../src/world/terrain/sculpt'

const KEY = 'mira:7:3'
let clock = 0
let room: Room

const join = (name: string, reads = true, resume = '', copy = new RoomBuild(), aid = '') => joinRoom(room, name, reads, resume, copy, aid)

const pieces = (count: number) => Array.from({ length: count }, (_, i) => ({ id: i + 1, k: i % 2 ? 'dome' : 'pad', x: i * 3.25, y: 40, z: -i, r: 0.5, s: 1, g: 1 as const }))
const plants = (count: number): ScatterStamp[] => parseScatter(Array.from({ length: count }, (_, i) => ({ k: i % 3, x: i * 2.5, z: -i - 1, r: 30, d: 0.5, s: 1000 + i })))
const roads = (): PlayerPaths => parsePaths({ v: 1, r: [[0, 0, 40, 0, 80, 30], Array.from({ length: 128 }, (_, i) => i * 9.5)], s: [[-120, 300.4], [55, -70]] })
const stamps = (count: number): SculptStamp[] => Array.from({ length: count }, (_, i) => ({ t: SCULPT.raise, x: i, z: -i, r: 30, a: 4 }))

afterEach(() => { vi.useRealTimers() })
beforeEach(() => {
  clock = 100_000
  room = new Room('build', { now: () => clock })
})

describe('a room carries its host\'s build', () => {
  it('gives a guest and a later joiner the pieces and stamps the host holds', () => {
    const host = join('Host')
    const guest = join('Guest')
    expect(host.copy.live && host.copy.mayEdit).toBe(true)
    expect(guest.copy.live).toBe(true)
    expect(guest.copy.mayEdit).toBe(false)

    host.copy.push('s', KEY, stamps(400))
    host.copy.push('r', KEY, roads())
    host.copy.push('c', KEY, plants(300))
    expect(guest.copy.ready(KEY)).toBe(false)
    host.copy.push('p', KEY, pieces(100))
    guest.pump()
    expect(guest.copy.ready(KEY)).toBe(true)
    expect(guest.copy.scatter(KEY)).toEqual(plants(300))
    expect(guest.copy.scatter(KEY)).toEqual(host.copy.scatter(KEY))
    expect(guest.copy.paths(KEY)).toEqual(roads())
    expect(guest.copy.paths(KEY)).toEqual(host.copy.paths(KEY))
    expect(guest.copy.paths(KEY)!.r.length).toBe(2)
    expect(guest.copy.paths(KEY)!.s.length).toBe(2)
    expect(guest.copy.pieces(KEY)).toEqual(host.copy.pieces(KEY))
    expect(guest.copy.land(KEY)).toEqual(host.copy.land(KEY))
    expect(guest.copy.pieces(KEY)!.length).toBe(100)
    expect(guest.copy.land(KEY)!.length).toBe(400)

    const late = join('Late')
    expect(late.welcome.buildWorld).toBe(KEY)
    expect(late.copy.pieces(KEY)).toEqual(host.copy.pieces(KEY))
    expect(late.copy.land(KEY)).toEqual(host.copy.land(KEY))
    expect(late.copy.scatter(KEY)).toEqual(host.copy.scatter(KEY))
    expect(late.copy.paths(KEY)).toEqual(host.copy.paths(KEY))
    // Another world's build is not this one's.
    expect(late.copy.pieces('mira:8:3')).toBeNull()
  })

  it('sends an older client no build and does not tell it the room carries one', () => {
    const host = join('Host')
    const old = join('Old', false)
    host.copy.push('p', KEY, pieces(3))
    expect(old.welcome.buildSync).toBeUndefined()
    expect(old.peer.of('build')).toEqual([])
    const lateOld = join('LateOld', false)
    expect(lateOld.peer.of('build')).toEqual([])
  })

  it('lets only whoever started the world change it, and answers anyone else with its own', () => {
    const host = join('Host')
    const guest = join('Guest')
    host.copy.push('p', KEY, pieces(2))
    guest.pump()
    // A guest's client that believes it may edit: the room is what refuses.
    guest.lie()
    guest.copy.push('p', KEY, pieces(9))
    expect(guest.copy.pieces(KEY)!.length).toBe(9)
    guest.pump()
    expect(guest.peer.of('build-no').map(m => m.why)).toEqual(['closed'])
    expect(guest.copy.pieces(KEY)!.length).toBe(2)
    expect(join('Late').copy.pieces(KEY)!.length).toBe(2)
  })

  // The room hands the host seat to a guest when the host's tab has been hidden for a few seconds.
  it('does not let a guest who is handed the host seat replace the build, or empty it by naming another world', () => {
    const owner = join('Owner')
    const guest = join('Guest')
    owner.copy.push('p', KEY, pieces(4))
    ;(room as unknown as { host: number }).host = guest.welcome.id
    expect(join('Watcher').welcome.game).toMatchObject({ host: guest.welcome.id, builder: owner.welcome.id })
    for (const [q, w, d] of [[1, KEY, []], [2, 'mira:9:9', pieces(1)]] as const)
      room.receive(guest.peer, JSON.stringify({ type: 'build', h: 'p', w, q, i: 0, n: 1, d }))
    const seen = join('Late')
    expect(seen.welcome.buildWorld).toBe(KEY)
    expect(seen.copy.pieces(KEY)!.length).toBe(4)
    // Back at the tab, no longer the host, and still the one who builds.
    clock += 3000
    room.receive(owner.peer, JSON.stringify({ type: 'build', h: 'p', w: KEY, q: 90, i: 0, n: 1, d: pieces(6) }))
    expect(join('Later').copy.pieces(KEY)!.length).toBe(6)
  })

  it('leaves the build closed while whoever started the world is gone, and theirs again when they return', () => {
    const aid = 'a'.repeat(32)
    const owner = join('Owner', true, 'owner-token-0123456789abcdef', new RoomBuild(), aid)
    const guest = join('Guest', true, 'guest-token-0123456789abcdef', new RoomBuild(), 'b'.repeat(32))
    owner.copy.push('p', KEY, pieces(4))
    room.disconnect(owner.peer)
    clock += REJOIN_GRACE * 1000 + 1000
    room.tick()
    guest.pump()
    expect(guest.peer.of('game').at(-1)!.game).toMatchObject({ host: guest.welcome.id, builder: 0 })
    expect(guest.copy.builderHere).toBe(false)
    expect(guest.copy.mayEdit).toBe(false)
    expect(guest.copy.pieces(KEY)!.length).toBe(4)
    // The same browser in a new tab: a new player to the room, and the same builder.
    const back = join('Owner', true, 'other-token-0123456789abcdef', new RoomBuild(), aid)
    guest.pump()
    expect(back.welcome.id).not.toBe(owner.welcome.id)
    expect(back.copy.mayEdit).toBe(true)
    expect(back.copy.pieces(KEY)!.length).toBe(4)
    expect(guest.copy.builderHere).toBe(true)
    expect(guest.copy.mayEdit).toBe(false)
    // The others are told who builds now at once, not at the next game message.
    expect(guest.peer.of('game').at(-1)!.game.builder).toBe(back.welcome.id)
  })

  // Somebody closes the game on their computer and opens the same world on their phone.
  it('passes to the host once whoever started the world has left for good with nothing standing in it', () => {
    for (const emptied of [false, true]) {
      room = new Room('t', { now: () => clock })
      const token = 'owner-token-0123456789abcdef', owner = join('Owner', true, token), guest = join('Guest', true, 'guest-token-0123456789abcdef')
      // Something stood here once, and its builder took it all away again before leaving.
      if (emptied) for (const [q, d] of [[1, pieces(2)], [2, []]] as const) room.receive(owner.peer, JSON.stringify({ type: 'build', h: 'p', w: KEY, q, i: 0, n: 1, d }))
      room.disconnect(owner.peer)
      guest.pump()
      // Their place is kept for a dropped connection, and the world with it.
      expect(guest.copy.mayEdit).toBe(false)
      clock += REJOIN_GRACE * 1000 + 1000
      room.tick()
      guest.pump()
      expect(guest.copy.mayEdit, `emptied ${emptied}`).toBe(true)
      guest.copy.push('p', KEY, pieces(3))
      guest.pump()
      expect(guest.peer.of('build-no')).toEqual([])
      expect(join('Late').copy.pieces(KEY)!.length).toBe(3)
      // Whoever left comes back to a world that is somebody else's now.
      expect(join('Owner', true, token).copy.mayEdit).toBe(false)
    }
  })

  it('is still there, and still its builder\'s, after their tab has been hidden longer than an idle world is kept', () => {
    for (const [name, built] of [['t', true], ['t', false], ['public-alpine', false]] as const) {
      room = new Room(name, { now: () => clock })
      const owner = join('Owner')
      if (built) owner.copy.push('p', KEY, pieces(3))
      for (let t = 0; t < IDLE_RESET_MS * 2; t += 1000) {
        clock += 1000
        room.receive(owner.peer, encodeState({ id: owner.welcome.id, t: 1, p: [0, 41, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0 }, speed: 0, paused: true } as never))
        room.tick()
      }
      // A hidden tab holds a private world for as long as it is connected (#965), and a public one with nothing built for nobody.
      expect(owner.peer.of('reset').length > 0, `${name}, built ${built}`).toBe(name !== 't')
      if (!built) continue
      const stranger = join('Stranger')
      expect(stranger.copy.pieces(KEY)!.length).toBe(3)
      expect(stranger.copy.mayEdit).toBe(false)
      expect(owner.copy.mayEdit).toBe(true)
    }
  })

  it('remembers who started the world through a restart, whoever is back first', () => {
    const tokens = ['owner-token-0123456789abcdef', 'guest-token-0123456789abcdef']
    join('Owner', true, tokens[0])
    join('Guest', true, tokens[1])
    const saved = JSON.parse(JSON.stringify(room.snapshot()))
    room = new Room('t', { now: () => clock })
    room.restore(saved)
    clock += 1000
    expect(join('Guest', true, tokens[1]).copy.mayEdit).toBe(false)
    expect(join('Owner', true, tokens[0]).copy.mayEdit).toBe(true)
  })

  it('gives an emptied world to whoever starts it next', () => {
    const owner = join('Owner')
    room.disconnect(owner.peer)
    expect(join('Next').copy.mayEdit).toBe(true)
    expect(join('Guest').copy.mayEdit).toBe(false)
  })

  it('keeps the last whole half sent and drops sends past its limit', () => {
    const host = join('Host')
    const send = (count: number, q: number) => buildParts('p', pieces(count)).forEach((d, i, all) =>
      room.receive(host.peer, JSON.stringify({ type: 'build', h: 'p', w: KEY, q, i, n: all.length, d })))
    for (let q = 1; q <= BUILD_SENDS_PER_10S; q++) send(q, q)
    expect(join('A').copy.pieces(KEY)!.length).toBe(BUILD_SENDS_PER_10S)
    send(50, 500)
    expect(join('B').copy.pieces(KEY)!.length).toBe(BUILD_SENDS_PER_10S)
    clock += 11_000
    send(4, 501)
    expect(join('C').copy.pieces(KEY)!.length).toBe(4)
  })

  it('drops what does not pass and never holds more than a world may', () => {
    const host = join('Host')
    const junk = [
      { id: 1, k: 'pad', x: 0, y: 0, z: 0 },
      { id: 2, k: 'cannon', x: 0, y: 0, z: 0 },
      { id: 3, k: 'pad', x: 1e9, y: 0, z: 0 },
      { id: 4, k: 'span', x: 0, y: 0, z: 0 },
      { id: 5, k: '__proto__', x: 0, y: 0, z: 0 },
      null, 7, 'pad', [1, 2, 3],
    ]
    room.receive(host.peer, JSON.stringify({ type: 'build', h: 'p', w: KEY, q: 1, i: 0, n: 1, d: junk }))
    room.receive(host.peer, JSON.stringify({ type: 'build', h: 's', w: KEY, q: 2, i: 0, n: 1, d: [[0, 1, 2, 9999, 3], [9, 0, 0, 5, 1], [1, null, 0, 5, 1], 'x', { t: 0 }] }))
    // A name that is not a world's, a half that does not exist, and a part count past the limit.
    room.receive(host.peer, JSON.stringify({ type: 'build', h: 'p', w: 'bad key!', q: 3, i: 0, n: 1, d: pieces(3) }))
    room.receive(host.peer, JSON.stringify({ type: 'build', h: 'x', w: KEY, q: 4, i: 0, n: 1, d: pieces(3) }))
    room.receive(host.peer, JSON.stringify({ type: 'build', h: 'p', w: KEY, q: 5, i: 0, n: 500, d: pieces(3) }))
    const seen = join('Guest').copy
    expect(seen.pieces(KEY)!.map(p => p.k)).toEqual(['pad'])
    expect(seen.land(KEY)).toEqual([{ t: 0, x: 1, z: 2, r: 160, a: 3 }])

    expect(cleanBuildPieces(pieces(MAX_BUILD_PIECES + 50)).length).toBe(MAX_BUILD_PIECES)
    // Plants: an unknown kind, a broken number and a wrong shape go; radius and density are clamped.
    expect(cleanBuildScatter([[0, 1, 2, 9999, 7, 5], [9, 0, 0, 30, 0.5, 1], [1, 0, null, 30, 0.5, 1], [1, 0, 0, 30, 0.5], { k: 0 }, 'x']))
      .toEqual([[0, 1, 2, 160, 1, 5]])
    expect(cleanBuildScatter(Array.from({ length: MAX_BUILD_SCATTER + 50 }, (_, i) => [0, i, 0, 30, 0.5, i])).length).toBe(MAX_BUILD_SCATTER)
    // Paths: an odd count, a broken number, a point out of the world and a road too long go.
    expect(cleanBuildPaths([[0, 0, 10, 10], [5, 5], [1, 2, 3], [0, 0, 1e9, 0], [0, Number.NaN], Array.from({ length: 130 }, () => 1), 'x', null]))
      .toEqual([[0, 0, 10, 10], [5, 5]])
    const many = [...Array.from({ length: MAX_BUILD_ROADS + 5 }, (_, i) => [0, 0, 50, i]), ...Array.from({ length: MAX_BUILD_RIVERS + 5 }, (_, i) => [i, i])]
    expect(cleanBuildPaths(many).filter(l => l.length > 2).length).toBe(MAX_BUILD_ROADS)
    expect(cleanBuildPaths(many).filter(l => l.length === 2).length).toBe(MAX_BUILD_RIVERS)
    expect(cleanBuildStamps(stamps(MAX_BUILD_STAMPS + 50).map(s => [s.t, s.x, s.z, s.r, s.a])).length).toBe(MAX_BUILD_STAMPS)
  })

  it('keeps the host\'s last edits through a dropped connection, and gives them to the room', () => {
    vi.useFakeTimers()
    const token = 'host-token-0123456789abcdef'
    const host = join('Host', true, token)
    const guest = join('Guest')
    host.copy.push('s', KEY, stamps(4))
    host.copy.push('r', KEY, roads())
    host.copy.push('c', KEY, plants(6))
    host.copy.push('p', KEY, pieces(3))
    // A second edit inside the gap between sends has not gone out when the connection drops.
    host.copy.push('p', KEY, pieces(5))
    guest.pump()
    expect(guest.copy.pieces(KEY)!.length).toBe(3)
    room.disconnect(host.peer)
    const back = join('Host', true, token, host.copy)
    expect(back.welcome.id).toBe(host.welcome.id)
    expect(back.copy.mayEdit).toBe(true)
    vi.advanceTimersByTime(3000)
    guest.pump()
    expect(back.copy.pieces(KEY)!.length).toBe(5)
    expect(guest.copy.pieces(KEY)).toEqual(back.copy.pieces(KEY))
    expect(guest.copy.land(KEY)).toEqual(back.copy.land(KEY))
    expect(guest.copy.scatter(KEY)).toEqual(back.copy.scatter(KEY))
    expect(guest.copy.paths(KEY)).toEqual(back.copy.paths(KEY))
  })

  it('does not double what the room already has when only its answer was lost', () => {
    const copy = new RoomBuild()
    const sent: unknown[] = []
    const link = { send: (m: unknown) => { sent.push(m) }, builder: () => 1, me: () => 1 }
    copy.onWelcome(true, undefined, link)
    copy.push('p', KEY, pieces(3))
    copy.onWelcome(true, KEY, link)
    sent.length = 0
    copy.onAuthors({ w: KEY, you: 0, lost: [0, 0], list: [{ a: 0, name: 'Host' }, { a: 1, name: 'Friend' }] })
    copy.onPart({ h: 'p', w: KEY, rev: 9, i: 0, n: 1, d: pieces(7), ns: [1, 2, 3, 4, 5, 6, 7], as: [0, 0, 0, 1, 1, 1, 1] })
    expect(copy.pieces(KEY)!.length).toBe(7)
    expect(sent).toEqual([])
  })

  it('lets a build go with the last player, so a stranger never finds or saves it', () => {
    const host = join('Host')
    host.copy.push('p', KEY, pieces(3))
    room.disconnect(host.peer)
    const next = join('Stranger')
    expect(next.welcome.buildWorld).toBeUndefined()
    expect(next.copy.pieces(KEY)).toBeNull()
  })

  it('knows exactly the kinds and finishes the game builds', () => {
    expect(Object.fromEntries(PIECE_KINDS.map(k => [k.id, k.form ?? 'piece']))).toEqual({ ...BUILD_KINDS })
    expect([...BUILD_FINISHES].sort()).toEqual(Object.keys(ARCH_PALETTES).sort())
    // Every stamp kind the game makes passes the room, with the game's own limits.
    expect(MAX_BUILD_STAMPS).toBe(MAX_STAMPS)
    expect(MAX_BUILD_PONDS).toBe(MAX_PONDS)
    expect(MAX_BUILD_PIECES).toBe(MAX_PIECES)
    expect(MAX_BUILD_SCATTER).toBe(MAX_SCATTER)
    expect(MAX_BUILD_PARKED).toBe(MAX_PARKED)
    // The vehicles a stamp of trees keeps off travel with it; on any other stamp they are junk.
    expect(cleanBuildScatter([[0, 1, 2, 30, 0.5, 7, 3.3, -4.4], [2, 1, 2, 30, 1, 7, 3.3, -4.4], [0, 1, 2, 30, 0.5, 7, 3.3]])).toEqual([[0, 1, 2, 30, 0.5, 7, 3.3, -4.4]])
    expect([MAX_BUILD_ROADS, MAX_BUILD_ROAD_POINTS, MAX_BUILD_RIVERS]).toEqual([MAX_ROADS, MAX_ROAD_POINTS, MAX_RIVERS])
    // What the game stores passes the room unchanged, so host and guests make the same world.
    for (const k of Object.values(SCATTER)) expect(cleanBuildScatter([[k, 12.3, -4.5, 30, 0.5, 77]])).toEqual([[k, 12.3, -4.5, 30, 0.5, 77]])
    const stored = roads()
    expect(cleanBuildPaths([...stored.r, ...stored.s])).toEqual([...stored.r, ...stored.s])
    for (const t of Object.values(SCULPT)) {
      const kept = cleanBuildStamps([[t, 10, -10, 9999, 2], [t, 10, -10, 0, 2]])
      expect(kept.map(s => s[3])).toEqual([MAX_BRUSH, MIN_BRUSH])
      expect(parseSculpt(kept.map(([t, x, z, r, a]) => ({ t, x, z, r, a }))).length).toBe(2)
    }
    const ponds = Array.from({ length: MAX_PONDS + 9 }, (_, i) => [SCULPT.pond, i, 0, 30, 0])
    expect(cleanBuildStamps([...ponds, [SCULPT.raise, 0, 0, 30, 2]]).length).toBe(MAX_PONDS + 1)
  })

  it('holds no more whole bases than devices can carry, by the same count in a save and in the room', () => {
    const base = (id: number) => ({ id, k: 'base-star', x: id * 170, y: 0, z: 0, r: 0, s: 1, g: 1 as const, seed: id })
    const most = Math.floor(MAX_BUILD_PIECES / BUILD_BASE_WEIGHT)
    // Bases that do not fit are left out, and the pieces after them still stand where there is room.
    const many = [pieces(1)[0], ...Array.from({ length: most + 20 }, (_, i) => base(i + 2)), { ...pieces(1)[0], id: 999 }]
    const kept = cleanBuildPieces(many).map(p => p.id)
    expect(kept.length).toBe(most + 1)
    expect(kept.at(-1)).toBe(999)
    expect(parseSave({ v: 1, n: 1000, pieces: many }, 0).pieces.map(p => p.id)).toEqual(kept)
    expect(cleanBuildRows('p', { d: many, ns: many.map(p => p.id), as: many.map(() => 0) }).map(r => r.n)).toEqual(kept)
  })

  it('fits every part of a full world under the room\'s message limit', () => {
    const full = Array.from({ length: MAX_BUILD_PIECES }, (_, i) => ({
      id: 1e9 - i, k: 'span', x: -8191.99, y: -5999.99, z: -8191.99, r: -999.9999, s: 1.799, g: 0,
      x2: -8170.01, y2: -5999.99, z2: -8170.01, g2: 0, seed: 0xffffffff, c: 'volcanic',
    }))
    const wide = Array.from({ length: MAX_BUILD_STAMPS }, () => [3, -8191.9, -8191.9, 159.9, -1999.9, 2145])
    const thick = Array.from({ length: MAX_BUILD_SCATTER }, () => [0, -8191.9, -8191.9, 159.9, 0.5, 2147483646, -8191.9, -8191.9, -8191.9, -8191.9])
    const long = [...Array.from({ length: MAX_BUILD_ROADS }, () => Array.from({ length: MAX_BUILD_ROAD_POINTS * 2 }, () => -8191.9)), ...Array.from({ length: MAX_BUILD_RIVERS }, () => [-8191.9, -8191.9])]
    for (const [half, list] of [['p', cleanBuildPieces(full)], ['s', cleanBuildStamps(wide)], ['c', cleanBuildScatter(thick)], ['r', cleanBuildPaths(long)]] as const) {
      expect(list.length).toBeGreaterThan(0)
      for (const d of buildParts<unknown>(half, list)) {
        const all = d.map(() => 1e6), as = d.map(() => 63), envelope = { type: 'build', h: half, w: 'w'.repeat(96), i: 99, n: 99, d }
        expect(JSON.stringify({ ...envelope, rev: 1e9, ns: all, as }).length).toBeLessThan(8192)
        // The one a client sends, with the most friends a build remembers named in its last part.
        expect(JSON.stringify({ ...envelope, q: 1e9, as, who: Array.from({ length: MAX_BUILD_AUTHORS - 1 }, () => 'n'.repeat(MAX_NAME_LENGTH)) }).length, half).toBeLessThan(8192)
      }
    }
  })
})

/** Storage as the room server keeps it: whatever the room asked to store, by key, as a copy. */
function storage() {
  const kept: Record<string, unknown> = {}
  return { kept, store: (key: string, value: unknown | null) => { if (value === null) delete kept[key]; else kept[key] = JSON.parse(JSON.stringify(value)) } }
}
/** How many items of a half are in storage. */
const stored = (disk: { kept: Record<string, unknown> }, half: BuildHalf) => (disk.kept[buildHalfKey(half)] as { d: unknown[] }).d.length
const OWNER = 'owner-token-0123456789abcdef', GUEST = 'guest-token-0123456789abcdef'

/**
 * The room server sleeps when nobody is sending and wakes with only what it stored. The bugs:
 *  - a room that slept with people in it forgot its build, so a later joiner saw no base until the
 *    builder's next edit, and then only that half of it;
 *  - a base left in storage after everyone had gone, found by the next stranger into that room;
 *  - a world reset leaving the old world's base in the room for the next joiner.
 */
describe('a room keeps its build while it sleeps', () => {
  it('gives a later joiner every half after the room wakes', () => {
    const disk = storage()
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    const owner = join('Owner', true, OWNER)
    join('Guest', true, GUEST)
    owner.copy.push('s', KEY, stamps(400))
    owner.copy.push('r', KEY, roads())
    owner.copy.push('c', KEY, plants(300))
    owner.copy.push('p', KEY, pieces(100))
    expect(Object.keys(disk.kept).sort()).toEqual([...BUILD_STORE_KEYS].sort())
    const saved = JSON.parse(JSON.stringify(room.snapshot()))
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    room.restore(saved, disk.kept)
    clock += 1000
    const late = join('Late')
    expect(late.welcome.buildWorld).toBe(KEY)
    expect(late.copy.ready(KEY)).toBe(true)
    expect(late.copy.pieces(KEY)).toEqual(owner.copy.pieces(KEY))
    expect(late.copy.land(KEY)).toEqual(owner.copy.land(KEY))
    expect(late.copy.scatter(KEY)).toEqual(owner.copy.scatter(KEY))
    expect(late.copy.paths(KEY)).toEqual(owner.copy.paths(KEY))
    // Still the builder's alone, and their next half replaces the stored one.
    expect(join('Guest', true, GUEST).copy.mayEdit).toBe(false)
    const back = join('Owner', true, OWNER)
    expect(back.copy.mayEdit).toBe(true)
    back.copy.push('p', KEY, pieces(3))
    // Stored once nobody has built for a moment.
    clock += 2500
    room.tick()
    expect(stored(disk, 'p')).toBe(3)
    expect(join('Later').copy.land(KEY)!.length).toBe(400)
  })

  it('fits a full half in one stored value', () => {
    const disk = storage()
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    const owner = join('Owner')
    owner.copy.push('s', KEY, Array.from({ length: MAX_STAMPS }, (_, i) => ({ t: SCULPT.raise, x: i * 1.123456, z: -i * 2.654321, r: MAX_BRUSH, a: 4.25 })))
    clock += 3000
    owner.copy.push('c', KEY, plants(MAX_SCATTER))
    clock += 3000
    owner.copy.push('p', KEY, pieces(MAX_PIECES))
    clock += 3000
    owner.copy.push('r', KEY, parsePaths({ v: 1, r: Array.from({ length: MAX_ROADS }, (_, r) => Array.from({ length: MAX_ROAD_POINTS * 2 }, (_, i) => r * 100.125 + i * 9.5)), s: Array.from({ length: MAX_RIVERS }, (_, i) => [i * 50.5, -i * 70.25]) }))
    expect(stored(disk, 's')).toBe(MAX_STAMPS)
    expect(stored(disk, 'c')).toBe(MAX_SCATTER)
    expect(stored(disk, 'p')).toBe(MAX_PIECES)
    expect(stored(disk, 'r')).toBe(MAX_ROADS + MAX_RIVERS)
    // The smallest limit any Durable Object storage has for one value, well under the room's own.
    for (const key of BUILD_STORE_KEYS) expect(JSON.stringify(disk.kept[key]).length, key).toBeLessThan(128 * 1024)
  })

  it('keeps the stored build while a place is held, and forgets it when the last hold runs out', () => {
    const disk = storage()
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    const owner = join('Owner', true, OWNER)
    owner.copy.push('p', KEY, pieces(5))
    room.disconnect(owner.peer)
    expect(disk.kept[BUILD_META_KEY]).toBeDefined()
    clock += REJOIN_GRACE * 1000 + 1000
    room.tick()
    expect(disk.kept).toEqual({})
  })

  it('never hands a base left in storage by an earlier world to the next one', () => {
    const disk = storage()
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    join('Owner').copy.push('p', KEY, pieces(5))
    const left = { ...disk.kept }
    // A later world in the same room, started by somebody else, wakes beside those leftovers.
    clock += 60_000
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    join('Stranger', true, GUEST)
    const saved = JSON.parse(JSON.stringify(room.snapshot()))
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    Object.assign(disk.kept, left)
    room.restore(saved, disk.kept)
    const late = join('Late')
    expect(late.welcome.buildWorld).toBeUndefined()
    expect(late.peer.of('build')).toEqual([])
    expect(disk.kept).toEqual({})
  })

  it('drops the build when the world is reset', () => {
    const disk = storage()
    room = new Room('build', { now: () => clock, onBuildStore: disk.store })
    const owner = join('Owner')
    owner.copy.push('p', KEY, pieces(5))
    expect(join('Before').copy.pieces(KEY)!.length).toBe(5)
    room.receive(owner.peer, JSON.stringify({ type: 'reset' }))
    expect(disk.kept).toEqual({})
    const late = join('Late')
    expect(late.welcome.buildWorld).toBeUndefined()
    expect(late.peer.of('build')).toEqual([])
  })
})

describe('what a guest builds from the room\'s pieces', () => {
  it('is the base the host gets from their own save, fused decks included', () => {
    const host = join('Host')
    const guest = join('Guest')
    // Two overlapping terraces (one island, decks that fuse), a dome apart, and a ramp.
    const own = parseSave({ v: 1, pieces: [
      { id: 1, k: 'terrace', x: 10.123456, y: 40.5, z: -3.3333333, r: 0.7853981, s: 1.2345678, g: 1 },
      { id: 2, k: 'terrace', x: 24.9, y: 40.5, z: -3.3, r: 0, s: 1, g: 1, c: 'desert' },
      { id: 3, k: 'dome', x: 400, y: 12, z: 250, r: 1, s: 1, g: 1 },
      { id: 4, k: 'span', x: 30, y: 44, z: 0, r: 0, s: 1, g: 0, x2: 60, y2: 30, z2: 5, g2: 1 },
    ] })
    host.copy.push('p', KEY, own.pieces)
    guest.pump()
    const world = { look: 0, ground: () => 30 }
    const plans = (pieces: unknown) => JSON.stringify(new PlacementCache().placements(parseSave({ v: 1, pieces }), world))
    // The host's own after a reload, and what the room handed the guest.
    const reloaded = plans(JSON.parse(serializeSave(own)).pieces)
    expect(plans(guest.copy.pieces(KEY))).toBe(reloaded)
    expect(plans(host.copy.pieces(KEY))).toBe(reloaded)
    expect(reloaded).toContain('"fuseDecks":true')
  })
})

describe('joining a room that has been built in', () => {
  const flat = () => 30
  const dome = parseSave({ v: 1, pieces: [{ id: 1, k: 'dome', x: 100, y: 30, z: 100, r: 0, s: 1, g: 1 }] }).pieces
  const plaza = parseSave({ v: 1, pieces: [{ id: 2, k: 'plaza', x: 0, y: 40, z: 0, r: 0, s: 1, g: 1 }] }).pieces

  // What is solid is asked of the built colliders (built-solid.test.ts holds that against real
  // ones). Here the judge is a stand-in: a wall 4 m thick along x = 100, and the ground under the
  // plaza's floor.
  const REST = 0.9
  const wall = (x: number, _y: number, _z: number) => Math.abs(x - 100) < 2
  const underPlaza = (x: number, y: number, z: number) => Math.hypot(x, z) < 30 && y < 40

  it('brings a vehicle saved in a wall out to clear ground, and leaves one inside the piece alone', () => {
    const to = clearArrival({ x: 101, y: 30 + REST, z: 100 }, REST, dome, 0, flat, wall)
    expect(to).not.toBeNull()
    expect(wall(to!.x, to!.y + REST, to!.z)).toBe(false)
    expect(Math.hypot(to!.x - 101, to!.z - 100)).toBeLessThanOrEqual(6)
    // Parked inside the dome, clear of its walls: a place to be, whatever the dome's radius.
    expect(clearArrival({ x: 106, y: 30 + REST, z: 100 }, REST, dome, 0, flat, wall)).toBeNull()
    // With nothing to say what is solid, nothing is moved.
    expect(clearArrival({ x: 101, y: 30 + REST, z: 100 }, REST, dome, 0, flat)).toBeNull()
  })

  it('brings a vehicle saved under a foundation up onto its deck, and leaves one standing on it alone', () => {
    // On the ground at 30 where a plaza now stands with its floor at 40.
    const floor = pieceTops(plaza[0])[0].y
    expect(clearArrival({ x: 3, y: 30 + REST, z: 2 }, REST, plaza, 0, flat, underPlaza)).toEqual({ x: 3, y: floor, z: 2 })
    expect(clearArrival({ x: 3, y: floor + REST, z: 2 }, REST, plaza, 0, flat, underPlaza)).toBeNull()
  })

  it('keeps the build on show through a reconnect to the same world, and calls only the first welcome a join', () => {
    const host = join('Host')
    const guest = join('Guest')
    host.copy.push('p', KEY, pieces(3))
    guest.pump()
    expect(guest.copy.joined).toBe(guest.copy.epoch)
    // Welcomed again to the room still holding this world: nothing vanishes, and it is no join.
    guest.copy.onWelcome(true, KEY, { send: () => {}, builder: () => 1, me: () => 2 })
    expect(guest.copy.pieces(KEY)!.length).toBe(3)
    expect(guest.copy.joined).not.toBe(guest.copy.epoch)
    // Not one to change until the room has said again what it holds.
    expect(guest.copy.ready(KEY)).toBe(false)
    // Welcomed to a room holding nothing, or another world: the old build goes.
    guest.copy.onWelcome(true, undefined, { send: () => {}, builder: () => 1, me: () => 2 })
    expect(guest.copy.pieces(KEY)).toBeNull()
    expect(guest.copy.joined).toBe(guest.copy.epoch)
  })
})

describe('a piece built where a guest is driving', () => {
  it('waits for that guest to be clear of it, and nothing already standing is ever taken away', () => {
    const flat = () => 30
    const at = (id: number, x: number) => parseSave({ v: 1, pieces: [{ id, k: 'plaza', x, y: 30, z: 0, r: 0, s: 1, g: 1 }] }).pieces[0]
    const old = at(1, 0), fresh = at(2, 300)
    const guest = { x: 302, y: 31, z: 1 }
    expect([...piecesToHold([old], [old, fresh], [guest], 2048, flat)]).toEqual([2])
    // Driven clear: it comes in with the next look. Parked on what already stands: nothing changes.
    expect(piecesToHold([old], [old, fresh], [{ ...guest, x: 400 }], 2048, flat).size).toBe(0)
    // Pieces come from the room as new objects each time.
    expect(piecesToHold([{ ...old }], [{ ...old }], [{ x: 1, y: 31, z: 1 }], 2048, flat).size).toBe(0)
    expect(piecesToHold([], [fresh], [], 2048, flat).size).toBe(0)
  })
})

describe('what is saved here and what a room hands back', () => {
  it('compare equal, so a host keeps saving after a reconnect', async () => {
    const { landFor, saveLand } = await import('../../src/build/landStore')
    const { saveScatter, scatterFor } = await import('../../src/build/scatterStore')
    const host = join('Host'), guest = join('Guest')
    // As the brushes make them: places to the last digit.
    const land: SculptStamp[] = [{ t: SCULPT.raise, x: 10.123456, z: -7.98765, r: 18, a: 4 }, { t: SCULPT.level, x: 33.3333, z: 0.05, r: 22.4, a: 41.23456 }]
    const trees: ScatterStamp[] = [{ k: SCATTER.trees, x: 1.23456, z: 9.87654, r: 30, d: 0.6, s: 99, v: [2.22222, 3.33333] }]
    saveLand(KEY, land)
    saveScatter(KEY, trees)
    host.copy.push('s', KEY, land)
    host.copy.push('c', KEY, trees)
    guest.pump()
    expect(sculptKey(landFor(KEY))).toBe(sculptKey(guest.copy.land(KEY)!))
    expect(scatterKey(scatterFor(KEY))).toBe(scatterKey(guest.copy.scatter(KEY)!))
    expect(guest.copy.scatter(KEY)![0].v).toEqual([2.2, 3.3])
    saveScatter(KEY, [])
  })
})

describe('whose shaped ground the terrain is made with', () => {
  it('is the room\'s for everyone where the room carries builds, and the old solo rule where it does not', async () => {
    const { landInPlay, saveLand } = await import('../../src/build/landStore')
    const own: SculptStamp[] = [{ t: SCULPT.raise, x: 0, z: 0, r: 30, a: 5 }]
    saveLand(KEY, own)

    // No room, or a room server that does not carry builds: the player's own, alone only.
    expect(landInPlay(KEY, 0).length).toBe(1)
    expect(landInPlay(KEY, 1)).toEqual([])
    const off = new RoomBuild()
    expect(landInPlay(KEY, 0, off).length).toBe(1)
    expect(landInPlay(KEY, 3, off)).toEqual([])

    // A room that carries builds: company changes nothing. The host's own until the room holds
    // this world's, then the room's for host and guest alike; a guest never gets their own.
    const host = join('Host')
    const guest = join('Guest')
    expect(landInPlay(KEY, 1, host.copy)).toEqual(own)
    expect(landInPlay(KEY, 1, guest.copy)).toEqual([])
    host.copy.push('s', KEY, stamps(3))
    guest.pump()
    expect(landInPlay(KEY, 1, host.copy).length).toBe(3)
    expect(landInPlay(KEY, 1, guest.copy)).toEqual(landInPlay(KEY, 1, host.copy))
    expect(landInPlay(KEY, 0, guest.copy).length).toBe(3)
  })
})
