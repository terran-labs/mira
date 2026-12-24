/**
 * The whales' sky floor (issue #1089). One invariant.
 *
 * The bug it catches: a floor that is mirrored, turned or scaled against the sky. Such a floor
 * looks finished by itself and is wrong the moment a diver looks up, which is the one thing the
 * floor is for. Every body surfaceSky draws for the Tropic must have a stone lying in that body's
 * compass direction, at its angle from straight up laid along the floor's radius.
 */
import { expect, it } from 'vitest'
import { skyFloorRadius } from '../../shared/skyFloorParams'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import type { Vec3 } from '../../src/world/sky/skyMath'
import { floorObserver, stonesAt, type Stone } from '../../src/world/seabed/skyFloor/stones'

it('every light in the Tropic sky has a stone under it, and the unseen worlds have theirs', () => {
  const place = { x: 310, z: -140, size: 2048 }
  const radius = skyFloorRadius.value
  let above = 0
  for (const now of [0, 97, 311, 640, 1203, 2750]) {
    const stones: Stone[] = stonesAt('archipelago', place, radius, [], now)
    // Two clients with the room's settings and clock lay every stone in the same place, whatever each computed before.
    stonesAt('archipelago', { ...place, x: -50 }, radius, [], now + 400)
    expect(stonesAt('archipelago', place, radius, [], now)).toEqual(stones)
    const { hour, latitude, azimuth } = floorObserver(place, now)
    const sun: Vec3 = [0, 1, 0]
    const sky = surfaceSky('archipelago', now, hour, latitude, azimuth, sun)
    expect(sky.length).toBeGreaterThan(0)
    for (const body of [...sky.map(b => ({ id: b.id!, direction: b.direction })), { id: 'sun', direction: sun }]) {
      // Obsidian and Badlands are merged away and carry no stone (stones.ts, MERGED_AWAY, #1093).
      if (body.id === 'obsidian' || body.id === 'badlands') continue
      const stone = stones.find(s => s.id === body.id)
      expect(stone, `a stone for ${body.id}`).toBeDefined()
      const [dx, dy, dz] = body.direction
      if (dy <= 0.02) continue // below the horizon it waits on the shelf outside the ring
      above++
      const zenith = Math.acos(Math.min(1, dy))
      expect(Math.hypot(stone!.x, stone!.z)).toBeCloseTo(radius * zenith / (Math.PI / 2), 3)
      // Same compass bearing: east is +X, north is -Z, for the sky and the floor alike.
      const flat = Math.hypot(dx, dz)
      if (flat > 1e-3) {
        expect(stone!.x / Math.hypot(stone!.x, stone!.z)).toBeCloseTo(dx / flat, 4)
        expect(stone!.z / Math.hypot(stone!.x, stone!.z)).toBeCloseTo(dz / flat, 4)
      }
    }
    // This world is the centre stone, and worlds the sky does not draw are charted too.
    expect(stones[0]).toMatchObject({ kind: 'home', x: 0, z: 0 })
    expect(stones.some(s => s.kind === 'unseen')).toBe(true)
    for (const s of stones) expect(Number.isFinite(s.x) && Number.isFinite(s.z)).toBe(true)
  }
  expect(above).toBeGreaterThan(0)
})
