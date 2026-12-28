import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { ALPINE_BIG_CAST } from '../../src/world/creatures/alpineBig'
import { createCast, reshapeCast } from '../../src/world/creatures/cast'
import { GOLDEN_TROUT } from '../../src/world/creatures/goldenTrout'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { MOUNTAIN_GOATS_CAST } from '../../src/world/creatures/worldFauna/goats'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { changedGround, NotingSampler } from '../../src/world/terrain/groundTiles'
import { sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('keeps the high trail through a distant stroke and reuses the same goats when a stop is dug away', () => {
  const seed = 373048
  applyPlanet('alpine', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const settings = currentTerrainSettings(), made = generateTerrain(seed, settings)
  sealSeam(made)
  const sampler = new NotingSampler(made), scene = new THREE.Scene()
  const game = { scene, camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  function context(): WorldFaunaContext {
    const data = sampler.data, woods = forestOccupancy(data), { stillWater } = faunaGround(sampler, seaLevel())
    return { data, game, sampler, stillWater, liquidHeightAt: stillWater, clear: (x, z, r) => !woods.overlaps(x, z, r) }
  }
  const keep = new Keepsakes()
  let cast = createCast(context(), [MOUNTAIN_GOATS_CAST, ALPINE_BIG_CAST, GOLDEN_TROUT], keep)!
  const paint = (stamp: SculptStamp) => {
    const data = generateTerrain(seed, settings, { sculpt: [stamp] })
    sealSeam(data)
    data.made = made
    const changed = changedGround(sampler.data, data)!
    sampler.data = data
    cast = reshapeCast(cast, context(), asked => !changed.meets(asked), keep)!
  }
  try {
    const goats = cast.goats!, round = goats.bands(), stop = round.plan.groups[0].stops[0]
    const trout = cast.living.find(one => one.family === GOLDEN_TROUT)!.member
    const pad = made.layout.spawns[0]
    paint({ t: SCULPT.raise, x: pad.x + 35, z: pad.z, r: 12, a: 8 })
    expect(cast.goats!.bands()).toBe(round)
    expect(cast.living.find(one => one.family === GOLDEN_TROUT)!.member).toBe(trout)
    const y = sampler.heightAt(stop.x, stop.z)
    paint({ t: SCULPT.carve, x: stop.x, z: stop.z, r: 18, a: 12 })
    expect(sampler.heightAt(stop.x, stop.z)).toBeLessThan(y)
    expect(cast.goats).toBe(goats)
    expect(goats.bands()).not.toBe(round)
    const joined = createCast(context(), [MOUNTAIN_GOATS_CAST])!
    try {
      expect(goats.bands().plan.groups.map(g => g.stops)).toEqual(joined.goats!.bands().plan.groups.map(g => g.stops))
    } finally { joined.dispose() }
  } finally {
    cast.dispose()
    keep.dispose()
  }
}, 30_000)
