/**
 * The whales' sky floor (issue #1089). Three invariants.
 *
 * The bug it catches: a floor that is mirrored, turned or scaled against the sky. Such a floor
 * looks finished by itself and is wrong the moment a diver looks up, which is the one thing the
 * floor is for. Every body surfaceSky draws for the Tropic must have a stone lying in that body's
 * compass direction, at its angle from straight up laid along the floor's radius.
 */
import { expect, it } from 'vitest'
import { isMergedWorld } from '../../shared/recipes'
import { skyFloorRadius } from '../../shared/skyFloorParams'
import { enterCelestialSystem, surfaceSky, surfaceWorlds } from '../../src/world/sky/ephemeris'
import type { Vec3 } from '../../src/world/sky/skyMath'
import { clearOfHome, floorObserver, stonesAt, type Stone } from '../../src/world/seabed/skyFloor/stones'
import { findSkyFloorSite, hasSkyFloor } from '../../src/world/seabed/skyFloor/site'
import { SkyFloor } from '../../src/world/seabed/skyFloor/SkyFloor'
import { applyPlanet } from '../../src/world/planets'
import { lobbyOrbitPlanets, ORDINARY_BODY, planetById } from '../../src/world/planetRecipes'
import { planetDeclinations } from '../../src/world/seabed/skyFloor/declinations'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { whaleSharkWorldOf } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from './sharedTerrain'

it('every light in the Tropic sky has a stone under it, and the unseen worlds have theirs', () => {
  const place = { x: 310, z: -140, size: 2048 }
  const radius = skyFloorRadius.value
  let above = 0
  for (const now of [0, 97, 311, 640, 1203, 2750]) {
    const stones: Stone[] = stonesAt('archipelago', place, radius, [], now)
    // Two clients with the room's settings and clock lay every stone in the same place, whatever each computed before.
    stonesAt('archipelago', { ...place, x: -50 }, radius, [], now + 400)
    expect(stonesAt('archipelago', place, radius, [], now)).toEqual(stones)
    const { hour, latitude, azimuth, longitude } = floorObserver(place, now)
    const sun: Vec3 = [0, 1, 0]
    const sky = surfaceSky('archipelago', now, hour, latitude, azimuth, sun, longitude)
    expect(sky.length).toBeGreaterThan(0)
    for (const body of [...sky.map(b => ({ id: b.id!, direction: b.direction })), { id: 'sun', direction: sun }]) {
      // A recipe merged into another world is no world of its own and carries no stone (#1093).
      if (isMergedWorld(body.id)) continue
      const stone = stones.find(s => s.id === body.id)
      expect(stone, `a stone for ${body.id}`).toBeDefined()
      const [dx, dy, dz] = body.direction
      if (dy <= 0.02) continue // below the horizon it waits on the shelf outside the ring
      above++
      const zenith = Math.acos(Math.min(1, dy))
      // At its angle from overhead, but round the centre stone and never through it.
      expect(Math.hypot(stone!.x, stone!.z)).toBeCloseTo(Math.max(clearOfHome(stone!.radius), radius * zenith / (Math.PI / 2)), 3)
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

/**
 * The bug it catches: the floor silently absent from the whales' world. On 24 December 2026 the
 * site search asked for level ground where daylight reaches, the Tropic has none, and no seed
 * laid a floor; nothing failed until a capture went looking for it five hours later. Pinned to
 * worlds, not to a depth or a place: wherever the search's own rule puts it, there is one.
 */
it.each([3, 7, 17])('Tropic seed %i lays a sky floor on open sea bed', seed => {
  try {
    applyPlanet('archipelago', seed)
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const sea = { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }
    expect(hasSkyFloor(data, sea.sea, sea.seaKind, sea.frozen)).toBe(true)
    const open = whaleSharkWorldOf(data, sea)
    const site = findSkyFloorSite(data, sea.sea, SkyFloor.reach(skyFloorRadius.value), 'archipelago', open)
    expect(site, 'a site').not.toBeNull()
    // In the sea, and not through a reef, a wreck, a vent or a cave.
    expect(open.oceanDepthAt(site!.x, site!.z)).toBeGreaterThan(0)
  } finally {
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
})

/**
 * The bug it catches: the site search steering by planets that do not hang over this world, or by
 * the right ones seen from the wrong side. The floor would then lie where its stones race. From the
 * pole a planet's height is its declination, so the sky in play must show what the search was told.
 */
it('the site search reads the planets that stand over the Tropic', () => {
  const worlds = [...lobbyOrbitPlanets(), planetById('ares')!]
  enterCelestialSystem(worlds.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: 0 })), 'archipelago')
  const told = [...planetDeclinations('archipelago')].sort((a, b) => a - b)
  const seen = surfaceWorlds('archipelago', 640, 12, 90, 0, [0, 1, 0])
    .filter(b => worlds.some(p => p.id === b.id && p.body?.parent === undefined))
    .map(b => Math.asin(b.direction[1]) * 180 / Math.PI).sort((a, b) => a - b)
  expect(told.length).toBeGreaterThan(3)
  expect(told).toHaveLength(seen.length)
  // Within the shift of standing on the surface and not at the planet's centre.
  told.forEach((degrees, i) => expect(Math.abs(degrees - seen[i])).toBeLessThan(2))
})
