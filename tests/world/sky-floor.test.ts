/**
 * The whales' sky floor (issue #1089). Its invariants, each with the bug it catches.
 *
 * The bug it catches: a floor that is mirrored, turned or scaled against the sky. Such a floor
 * looks finished by itself and is wrong the moment a diver looks up, which is the one thing the
 * floor is for. Every body surfaceSky draws for the Tropic must have a stone lying in that body's
 * compass direction, at its angle from straight up laid along the floor's radius.
 */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { isMergedWorld } from '../../shared/recipes'
import { params } from '../../shared/params'
import { skyFloorDetail, skyFloorDrawn, skyFloorRadius } from '../../shared/skyFloorParams'
import type { Game } from '../../src/core/Game'
import { presetCell, presetFor, type QualityLevel } from '../../src/core/quality'
import { placeFinds, searchFinds, type FindTerrain } from '../../src/world/guide/worldIndex'
import { chartKnobs } from '../../src/world/seabed/skyFloor/layout'
import { LIGHTS_END } from '../../src/world/seabed/skyFloor/lights'
import { mountSkyFloor } from '../../src/world/seabed/skyFloor/mount'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import type { Vec3 } from '../../src/world/sky/skyMath'
import { clearOfHome, floorObserver, stonesAt, type Stone } from '../../src/world/seabed/skyFloor/stones'
import { findSkyFloorSite, hasSkyFloor } from '../../src/world/seabed/skyFloor/site'
import { contactGeometry, drapeContact } from '../../src/world/seabed/skyFloor/shape'
import { SkyFloor } from '../../src/world/seabed/skyFloor/SkyFloor'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { HeightSampler } from '../../src/world/terrain/sampler'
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
    const site = findSkyFloorSite(data, sea.sea, SkyFloor.reach(skyFloorRadius.value), open)
    expect(site, 'a site').not.toBeNull()
    // In the sea, and not through a reef, a wreck, a vent or a cave.
    expect(open.oceanDepthAt(site!.x, site!.z)).toBeGreaterThan(0)
  } finally {
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
})

/**
 * The bug it catches: the dark at a stone's foot cut off by a straight hard edge where the bed
 * bends under it, as on seed 19 on 25 December 2026. Every part of the patch dark enough to see
 * stays above the ground, wherever a ridge, a valley or the two together run under it.
 */
it('the dark at a stone\'s foot is never cut by the ground under it', () => {
  const shape = contactGeometry(1), at = shape.getAttribute('position').array as Float32Array
  const shade = shape.getAttribute('floorShade').array, index = shape.getIndex()!.array
  let deepest = 0
  for (const radius of [0.8, 3.3]) for (const bend of [-0.2, 0, 0.2]) for (let turn = 0; turn < 12; turn++) for (let off = -1; off <= 1; off += 0.125) {
    const cx = Math.cos(turn * 0.27), cz = Math.sin(turn * 0.27)
    const bed = (x: number, z: number) => 0.2 * x - 60 - bend * Math.abs(x * cx + z * cz - off * radius) - Math.abs(bend) * 0.4 * Math.abs(z * cx - x * cz)
    drapeContact(at, 0, 0, 0, radius, bed)
    for (let i = 0; i < index.length; i += 3) for (let e = 0; e < 3; e++) {
      const a = index[i + e], b = index[i + (e + 1) % 3]
      const out = (shade[a] + shade[b]) / 2
      if (out < 0.3 || out > 0.92) continue // Under the stone, or too faint to show an edge.
      for (const t of [0, 0.25, 0.5, 0.75]) {
        const p = [0, 1, 2].map(k => at[a * 3 + k] * (1 - t) + at[b * 3 + k] * t)
        deepest = Math.max(deepest, bed(p[0], p[2]) - p[1])
      }
    }
  }
  expect(deepest).toBeLessThanOrEqual(0)
})

/**
 * The bugs it catches: the map's mark or Search sending a player to bare sand, and lights nobody can
 * see from a boat. All three lead to one stone; the stone is there at the lightest graphics level;
 * the lights are drawn after the water, which would hide them by the depth of the bed; and a world
 * whose sea stops being water keeps none of it on the map.
 */
it.each([3, 7, 17])('Tropic seed %i: the lights, the map and Search lead to the centre stone', seed => {
  const drawn = skyFloorDrawn.value, kind = worldSeaKind.value
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let floor: ReturnType<typeof mountSkyFloor> | null = null
  try {
    applyPlanet('archipelago', seed)
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data)
    const none = { sites: () => [], grottoSites: () => [] }
    // The real terrain's own list of landmarks, without building everything it draws.
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype) as object, { data: { ...data, spaceBases: [], monument: null, arches: [], caverns: [], caves: [], architectures: [] }, spaceBases: { built: [] }, sunken: none, grottos: none, skyFloorMark: null }) as unknown as ProceduralTerrain
    const marks = () => terrain.landmarks().filter(l => l.kind === 'skyfloor')
    const search = (words: string) => searchFinds(placeFinds({ size: data.size, heightAt: (x, z) => sampler.heightAt(x, z), landmarks: () => terrain.landmarks() } as FindTerrain), words, { x: 0, z: 0 }, data.size)
    floor = mountSkyFloor({ scene, camera } as unknown as Game, { data: () => data, placed: site => terrain.setSkyFloor(site) })
    skyFloorDrawn.value = 0 // The lightest levels.
    floor.renderUpdate!(0, 0)
    const site = floor.site()!
    expect(marks()).toMatchObject([{ x: site.x, z: site.z }])
    for (const words of ['sky floor', 'star map', 'whales', 'seabed', 'constellation']) expect(search(words)[0], words).toMatchObject({ name: 'Sky floor', x: site.x, z: site.z })

    // A diver at the stone.
    camera.position.set(site.x + 6, site.y + 3, site.z)
    floor.renderUpdate!(0, 0)
    const { group, stones, lights, placed } = floor.floor!
    expect(group.visible).toBe(true)
    expect(stones.reduce((sum, batch) => sum + batch.count, 0)).toBe(1)
    expect(placed[0]).toMatchObject({ kind: 'home', x: 0, z: 0 })
    expect([group.position.x, group.position.z]).toEqual([site.x, site.z])

    // A boat over it, on the next copy of the tile.
    camera.position.set(site.x + data.size + 20, seaLevel() + 4, site.z)
    floor.renderUpdate!(0, 0)
    expect(lights.mesh.visible).toBe(true)
    expect(lights.mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
    expect(lights.foot.value.x).toBeCloseTo(site.x + data.size, 3)
    expect(lights.foot.value.z).toBeCloseTo(site.z, 3)
    expect(lights.foot.value.y + lights.run.value.x).toBeCloseTo(seaLevel() - LIGHTS_END, 3)

    params.set(worldSeaKind.def.id, 0)
    floor.renderUpdate!(0, 0)
    expect(marks()).toEqual([])
    expect(search('sky floor')).toEqual([])
    expect(lights.mesh.visible).toBe(false)
  } finally {
    floor?.dispose!()
    skyFloorDrawn.value = drawn
    params.set(worldSeaKind.def.id, kind)
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
})

/**
 * The bug it catches: Tropic starts at Medium on phones, where setting water.skyFloorDetail to 0
 * strips the inner rings and compass spokes from the whales' sky floor chart (#1938).
 */
it('enables full sky floor chart detail on mobile Medium+ while keeping Minimal and Low at 0 (#1938)', () => {
  for (const level of [0, 1] as QualityLevel[]) {
    expect(presetCell('water.skyFloorDetail', level, 'mobile'), `mobile level ${level} cell`).toBe(0)
    expect(presetFor(level, 'mobile')['water.skyFloorDetail'], `mobile level ${level} preset`).toBe(0)
  }
  for (const level of [2, 3, 4, 5] as QualityLevel[]) {
    expect(presetCell('water.skyFloorDetail', level, 'mobile'), `mobile level ${level} cell`).toBe(1)
    expect(presetFor(level, 'mobile')['water.skyFloorDetail'], `mobile level ${level} preset`).toBe(1)
  }

  const prevDrawn = skyFloorDrawn.value, prevDetail = skyFloorDetail.value
  const scene = new THREE.Scene()
  const floor = new SkyFloor(scene)
  try {
    const mobileMedium = presetFor(2, 'mobile')
    expect(mobileMedium['water.skyFloor']).toBe(1)
    expect(mobileMedium['water.skyFloorDetail']).toBe(1)
    skyFloorDrawn.value = Number(mobileMedium['water.skyFloor'])
    skyFloorDetail.value = Number(mobileMedium['water.skyFloorDetail'])

    const radius = skyFloorRadius.value, seed = 7, sea = 0, bedY = -60
    const site = { x: 120, y: bedY, z: -80, depth: sea - bedY, relief: 0, crowded: 0 }
    const outerOnly = chartKnobs(radius, seed, 0)
    const fullChart = chartKnobs(radius, seed, 1)
    expect(fullChart.length).toBeGreaterThan(outerOnly.length)
    expect(new Set(outerOnly.map(k => k.part))).toEqual(new Set(['horizon', 'north']))
    expect(new Set(fullChart.map(k => k.part))).toEqual(new Set(['horizon', 'north', 'ring', 'spoke']))

    floor.place(site, { seed, size: 2048, recipe: 'archipelago', sea, heightAt: () => bedY }, radius)
    floor.update(new THREE.Vector3(site.x, bedY + 24, site.z + 0.5), sea)
    expect(floor.group.visible).toBe(true)
    expect(floor.near.visible).toBe(true)
    expect(floor.near.count).toBe(fullChart.length)
    expect(floor.near.count).toBeGreaterThan(outerOnly.length)
  } finally {
    floor.dispose()
    skyFloorDrawn.value = prevDrawn
    skyFloorDetail.value = prevDetail
  }
})
