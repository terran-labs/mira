import { describe, expect, it } from 'vitest'
import { cleanZone, inZone } from '../../shared/protocol'
import { computeHillZone } from '../../src/modes/hill'

const spawn = (x: number, z: number) => () => ({ position: { x, z } })

describe('computeHillZone', () => {
  it('counts a buggy on the switchback landing when the summit has an open ridge road', () => {
    const landing = { x: 125, y: 180, z: -36 }
    const zone = computeHillZone({
      heightAt: () => 0, spawnPoint: spawn(0, 0),
      summit: () => ({ x: 0, z: 0, rimRadius: 45, rimHeight: 180, lake: null, landing }),
    })
    expect(inZone(zone, [landing.x, landing.y, landing.z])).toBe(true)
    expect(inZone(zone, [45, 180, 0])).toBe(false)
  })

  it('makes a ring around the rim road, clear of the lava lake', () => {
    const zone = computeHillZone({
      heightAt: () => 0,
      spawnPoint: spawn(900, 900),
      summit: () => ({ x: 500, z: -200, rimRadius: 60, rimHeight: 200, lake: { radius: 40, surface: 180 } }),
    })
    expect(zone).toEqual({ x: 500, z: -200, inner: 46, outer: 74, yMin: 185, yMax: 225 })
    expect(cleanZone(zone)).toEqual(zone)
    expect(inZone(zone, [560, 201, -200])).toBe(true)
    expect(inZone(zone, [500, 181, -200])).toBe(false) // in the lake
    expect(inZone(zone, [560, 150, -200])).toBe(false) // below the band
  })

  it('keeps the inner edge out of a lake wider than the road ring allows', () => {
    const zone = computeHillZone({
      heightAt: () => 0,
      spawnPoint: spawn(0, 0),
      summit: () => ({ x: 0, z: 0, rimRadius: 60, rimHeight: 10, lake: { radius: 55, surface: 0 } }),
    }, 2)
    expect(zone.inner).toBe(57)
    expect(zone.outer).toBe(88)
  })

  it('without a summit, uses a disc at spawn point 0, wherever that is', () => {
    const flat = computeHillZone({ heightAt: () => 5, spawnPoint: spawn(-700, 320), summit: () => null })
    expect(flat).toMatchObject({ x: -700, z: 320, inner: 0, outer: 25, yMin: -1 })
    expect(computeHillZone({ heightAt: () => 5, spawnPoint: spawn(1, 2) })).toMatchObject({ x: 1, z: 2 })
  })
})

import { StuckTimer, inStickyLiquid } from '../../src/modes/Koth'

describe('inStickyLiquid', () => {
  const at = { x: 0, y: 4.9, z: 0 }
  it('counts any liquid when the terrain cannot tell lava from water', () => {
    expect(inStickyLiquid({ liquidHeightAt: () => 5 }, at)).toBe(true)
    expect(inStickyLiquid({ liquidHeightAt: () => 4 }, at)).toBe(false)
    expect(inStickyLiquid({ liquidHeightAt: () => -Infinity }, at)).toBe(false)
    expect(inStickyLiquid({}, at)).toBe(false)
  })
  it('counts only lava when it can: water never sticks', () => {
    expect(inStickyLiquid({ liquidHeightAt: () => 5, liquidKindAt: () => 'lava' }, at)).toBe(true)
    expect(inStickyLiquid({ liquidHeightAt: () => 5, liquidKindAt: () => 'water' }, at)).toBe(false)
  })
})

describe('StuckTimer', () => {
  // 'returned' is for the host's bots only (net/index.ts hops a bot to a pad). A player's timer is
  // given an infinite delay (LocalRescue), so it never returns: nothing moves a player out of lava.
  it('reports stuck once, then says a bot is due back on its pad after the delay', () => {
    const t = new StuckTimer()
    expect(t.step(10, false, 3)).toBe(null)
    expect(t.step(11, true, 3)).toBe('stuck')
    expect(t.stuck).toBe(true)
    expect(t.step(12, true, 3)).toBe(null)
    expect(t.step(13.9, true, 3)).toBe(null)
    expect(t.step(14, true, 3)).toBe('returned')
    expect(t.stuck).toBe(false)
    // Back on the pad, clear of the lava: nothing more to report.
    expect(t.step(14.1, false, 3)).toBe(null)
  })
  it('lets a vehicle crawl out, but only once it has been clear for half a second', () => {
    const t = new StuckTimer()
    expect(t.step(1, true, 3)).toBe('stuck')
    expect(t.step(1.5, false, 3)).toBe(null)
    // Bobbed back under: the clear time starts again and it is still the same stuck.
    expect(t.step(1.7, true, 3)).toBe(null)
    expect(t.step(2, false, 3)).toBe(null)
    expect(t.step(2.4, false, 3)).toBe(null)
    expect(t.step(2.5, false, 3)).toBe('crawled')
    expect(t.stuck).toBe(false)
    expect(t.step(3, true, 3)).toBe('stuck')
  })
  it('never returns a player: with the infinite delay a player gets, it stays stuck until it crawls out', () => {
    const t = new StuckTimer()
    expect(t.step(1, true, Infinity)).toBe('stuck')
    expect(t.step(1e6, true, Infinity)).toBe(null)
    expect(t.stuck).toBe(true)
  })
  it('forgets the countdown when cleared', () => {
    const t = new StuckTimer()
    t.step(1, true, 3)
    t.clear()
    expect(t.stuck).toBe(false)
    expect(t.step(2, false, 3)).toBe(null)
  })
})

import { type Peer, Room } from '../../server/room'
import { MODE_KOTH, MODE_TAG, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'

describe('Room koth.zone invalidation on terrain changes', () => {
  it('clears a cached hill zone when world.seed changes so re-entering KotH never serves the old world zone', () => {
    const room = new Room('hill-seed-clear', { now: () => 1000 })
    const sent: ServerMessage[] = []
    const peer: Peer = {
      send: (d) => { if (typeof d === 'string') sent.push(JSON.parse(d)) },
      close: () => {},
    }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Alice', params: {} }))
    room.receive(peer, JSON.stringify({ type: 'param', id: 'game.mode', value: MODE_KOTH }))
    const oldZone = { x: 2.11, z: -457.26, inner: 0, outer: 14, yMin: 258.2, yMax: 298.2 }
    room.receive(peer, JSON.stringify({ type: 'zone', zone: oldZone }))
    room.receive(peer, JSON.stringify({ type: 'param', id: 'game.mode', value: MODE_TAG }))
    room.receive(peer, JSON.stringify({ type: 'param', id: 'world.seed', value: 4242 }))
    room.receive(peer, JSON.stringify({ type: 'param', id: 'game.mode', value: MODE_KOTH }))
    const lastGame = [...sent].reverse().find((m): m is Extract<ServerMessage, { type: 'game' }> => m.type === 'game')
    expect(lastGame?.game.mode).toBe(MODE_KOTH)
    expect(lastGame?.game.koth.zone).toBeNull()
  })
})
