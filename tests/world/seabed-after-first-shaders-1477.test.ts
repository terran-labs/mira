/**
 * A world opened by a link asks for its first shaders before it plants its seabed (#1477).
 * Bug this catches: a vehicle saved on a reef sinks into it, because the reef's colliders came after the first physics step;
 * or a landing on dry ground whose sea stays bare.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default); snapSeaLevel() })

function open() {
  applyPlanet('archipelago', 4, { nameSeed: 0, source: 'preset' }); snapSeaLevel()
  const systems: System[] = [], world = createWorld(9.81)
  const game = {
    scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(60, 1, 0.1, 20000), world, canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
    holdDraws: true, firstAsksDue: true,
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  }
  const terrain = new ProceduralTerrain(game as unknown as Game, worldSeed.value)
  const at = { x: 0, y: 0, z: 0 }, place = (dry: boolean) => {
    const size = terrain.size
    for (let i = 0; i < 4000; i++) {
      at.x = ((i * 0.6180339887) % 1 - 0.5) * size; at.z = ((i * 0.7548776662) % 1 - 0.5) * size
      const over = terrain['sampler'].heightAt(at.x, at.z) - terrain.liquidLevelAt(at.x, at.z)
      if (dry ? over > 3 : over < -3) return
    }
    throw new Error('no such place')
  }
  terrain['seam'] = { player: { body: { translation: () => at } }, others: () => [] } as never
  const own = systems.find(s => s.entryGround)!, reef = terrain['benthic'], life = terrain['seabed']
  return { game, terrain, at, place, own, tick: () => { reef.update(); life.update() }, planted: () => [reef.group.children.length > 0, life['built']], clean: () => { terrain.dispose(); world.free() } }
}

it('plants after the first shaders on dry ground, and before the first step where a vehicle could rest on a reef', () => {
  const dry = open()
  try {
    dry.place(true); dry.tick(); dry.tick()
    expect(dry.planted()).toEqual([false, false])
    const roots = [...dry.own.afterFirstAsks!()]
    expect(dry.planted()).toEqual([true, true])
    expect(roots.length, 'their shaders are asked for next').toBe(2)
    expect([...dry.own.afterFirstAsks!()], 'only once').toEqual([])
  } finally { dry.clean() }

  const wet = open()
  try {
    wet.place(false); wet.tick()
    expect(wet.planted()).toEqual([true, true])
    expect([...wet.own.afterFirstAsks!()]).toEqual([])
  } finally { wet.clean() }

  // A link that looks for a clear place asks where the kelp stands.
  const asked = open()
  try {
    asked.place(true); asked.tick()
    asked.terrain.meetClear(asked.at.x, asked.at.z, 2)
    expect(asked.planted()).toEqual([true, true])
  } finally { asked.clean() }

  // The room can seat a player elsewhere, and an entry can end early.
  const given = open()
  try {
    given.place(true); given.tick()
    given.game.holdDraws = false
    given.tick()
    expect(given.planted()).toEqual([true, true])
  } finally { given.clean() }
}, 60_000)
