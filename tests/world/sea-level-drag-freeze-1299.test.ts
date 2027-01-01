import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { Minimap } from '../../src/ui/Minimap'
import { GLIDE_SECONDS, seaLevel, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { MAP_GRID } from '../../src/world/terrain/mapColours'
import { worldSeaKind } from '../../src/world/terrain/settings'

const initialSea = worldLavaAltitude.value, initialKind = worldSeaKind.value
afterEach(() => {
  params.set(worldLavaAltitude.def.id, initialSea, 'local')
  params.set(worldSeaKind.def.id, initialKind, 'local')
  snapSeaLevel()
  setSeaClock()
})

// Exercise the real pixel loops without constructing a renderer, collider or DOM.
function maps(frozen: boolean) {
  let now = 0
  setSeaClock(() => now += 0.001)
  params.set(worldSeaKind.def.id, 1, 'local')
  params.set(worldLavaAltitude.def.id, 0, 'local')
  snapSeaLevel()
  const leads = { key: frozen ? 'ice0' : '', plan: { sea: 0 } }
  const waterRivers = vi.fn(() => undefined)
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    data: { size: 2048, settings: { look: 1, kind: 1, dry: 0, snowLine: 2 }, layout: { summitHeight: 10 },
      roadDist: [], lava: { rivers: [], pools: [], lake: null } },
    sampler: { heightAt: () => -10 }, version: 1, building: 0, pending: false, mapHold: -1, leads, iceTop: frozen ? 0 : -Infinity,
    waterRivers, heightAt: () => -10, viewHeightAt: undefined, liquidKindAt: undefined, summit: undefined,
  })
  const image = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }
  const orbit = vi.fn()
  const sky = Object.assign(Object.create(AlienSkyMesh.prototype), {
    orbitTile: { value: { set() {} } }, orbitMap: { image, set needsUpdate(value: boolean) { orbit(value) } },
  }) as AlienSkyMesh
  const pixels = 8
  const ctx = { createImageData: vi.fn(() => ({ data: new Uint8ClampedArray(pixels * pixels * 4) })), putImageData() {} }
  const mini = Object.assign(Object.create(Minimap.prototype), {
    terrain, pixels, element: { dataset: {} }, base: { getContext: () => ctx }, cutaways: { prepare() {} },
    draw() {}, placeNorth() {}, keyChecked: 0, baked: 0, bakes: 0,
  }) as Minimap
  // Give every call a chance to pass the minimap's redraw throttle.
  let drawTime = performance.now()
  function frame() {
    terrain.stepMapColours()
    sky.updateOrbitMap(terrain, 0, 0)
    mini.update(drawTime += 2000)
  }
  const counts = () => [waterRivers.mock.calls.length, orbit.mock.calls.length, ctx.createImageData.mock.calls.length]
  frame()
  return { frame, counts, terrain, leads, advance: (dt: number) => { now += dt } }
}

describe('sea level drag (#1299)', () => {
  it.each([false, true])('holds both maps across a retarget and shares one settled grid (frozen=%s)', frozen => {
    const { frame, counts, terrain, leads, advance } = maps(frozen)
    expect(counts()).toEqual([1, 1, 1])
    const original = terrain.mapGrid
    for (const target of [-1, -2]) {
      params.set(worldLavaAltitude.def.id, target, 'remote')
      advance(GLIDE_SECONDS / 2)
      if (frozen) terrain.iceTop = seaLevel()
      const live = terrain.mapColourKey()
      frame()
      expect(terrain.mapColourKey()).not.toBe(live) // Jellies and mantas must still clear.
      expect(counts()).toEqual([1, 1, 1])
      expect(terrain.mapGrid).toBe(original)
    }
    advance(GLIDE_SECONDS)
    if (frozen) {
      terrain.iceTop = -2
      leads.key = 'ice-2'
      leads.plan.sea = -2
    }
    // Even on a slow runner the generator completes at least one row per call.
    for (let i = 0; i <= MAP_GRID; i++) frame()
    expect(counts()).toEqual([2, 2, 2])
    expect(terrain.mapGrid).not.toBe(original)
    if (!frozen) expect(terrain.mapGrid[0]).not.toBe(original[0])
  })

  it('keeps animals clear during a stroke but holds the old world until the new ground arrives', () => {
    const { terrain, advance } = maps(false)
    const before = terrain.mapColourKey()
    terrain.building = 1
    params.set(worldLavaAltitude.def.id, -1, 'remote')
    advance(GLIDE_SECONDS / 3)
    const moving = terrain.mapColourKey()
    expect(moving).not.toBe(before)
    terrain.staged = true
    advance(GLIDE_SECONDS / 3)
    expect(terrain.mapColourKey()).toBe(moving)
    terrain.groundOf = terrain.building
    terrain.version++
    expect(terrain.mapColourKey()).not.toBe(moving)
  })

  it('still updates both pictures for a new world, a freeze and a change of sea kind', () => {
    const { frame, counts, terrain } = maps(false)
    terrain.version++
    frame()
    expect(counts()).toEqual([2, 2, 2])
    terrain.iceTop = 0
    frame()
    expect(counts()).toEqual([3, 3, 3])
    terrain.iceTop = -Infinity
    frame()
    params.set(worldSeaKind.def.id, 0, 'local')
    frame()
    expect(counts()).toEqual([5, 5, 5])
  })
})
