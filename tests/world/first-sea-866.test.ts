import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, seaSettled, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

/**
 * Bug caught: a page that opened on the Moon, whose sea stands 80 m down, and a tap on the Mire in
 * its lobby. The Mire is that visit's first world, and was built while the sea still glided up, so
 * its rivers and mushrooms were laid out for a level nobody else has (#866).
 */
const SEED = 562949
beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  snapSeaLevel(); setSeaClock(); vi.restoreAllMocks()
})

function build(): ProceduralTerrain {
  const systems: System[] = []
  const game = {
    scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(60, 1, 0.1, 20000), world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  } as unknown as Game
  return new ProceduralTerrain(game, worldSeed.value)
}
const mire = () => { applyPlanet('swamp', SEED, { nameSeed: 0, source: 'preset' }) }
const found = (terrain: ProceduralTerrain) => ({
  level: seaLevel(), rivers: terrain['waterRivers'](seaLevel()), grottos: terrain['grottos'].layout(),
})

it('the Mire has one sea level, one set of rivers and one set of grottos, however a player gets there', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25, 11))
  // The clock stands still, so a glide that has begun is still at its first level.
  setSeaClock(() => 100)
  mire(); snapSeaLevel()
  const plain = build(), opened = found(plain)
  plain.dispose()

  applyPlanet('moon', 1, { nameSeed: 0, source: 'preset' })
  snapSeaLevel()
  mire()
  expect(seaSettled()).toBe(false)
  const setting = params.get('world.lavaAltitude')!.value
  expect(seaLevel()).not.toBe(setting)
  const saved = params.snapshot('world')
  const first = build(), firstVisit = found(first)
  first.dispose()
  expect(firstVisit.level).toBe(setting)
  expect(firstVisit.rivers?.some(line => line.length > 1)).toBe(true)
  expect(firstVisit.grottos.length).toBeGreaterThan(0)
  expect(firstVisit).toEqual(opened)

  applyPlanet('volcanic', 1, { nameSeed: 0, source: 'preset' })
  snapSeaLevel()
  const travelled = build()
  mire()
  // The rebuild is queued as a microtask.
  await Promise.resolve()
  const fromAnother = found(travelled)
  travelled.dispose()
  expect(fromAnother).toEqual(firstVisit)

  for (const p of params.all()) params.set(p.def.id, p.def.default)
  snapSeaLevel()
  params.applySnapshot(saved, 'preset')
  const resumed = build(), after = found(resumed)
  resumed.dispose()
  expect(after).toEqual(firstVisit)
}, 60_000)
