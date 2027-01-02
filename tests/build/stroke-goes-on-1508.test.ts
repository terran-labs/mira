/**
 * What a brush stroke leaves alone besides the ground (#1508): tracks, trails, bubbles and the bots' games.
 *
 * The bugs this catches: every stroke by anybody in the room wipes everybody's tire tracks, boot prints and trails, a
 * diver's bubbles, or ends a tow a bot was giving; a track left hanging over ground a stroke carved away, or drawn
 * from there to where the vehicle is now; and things of one world still there in the next.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { HostBanter } from '../../src/bots/banter/HostBanter'
import type { Game } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import type { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import type { Terrain } from '../../src/world/Terrain'
import { recordSnowIndent, resetSnowIndents, setSnowIndentWorldSize, SNOW_INDENT_KIND_PRINT, syncSnowIndents } from '../../src/world/terrain/snowIndents'
import { UnderwaterBubbles } from '../../src/world/water/bubbles'
import { WaterEffects } from '../../src/world/water/WaterEffects'

beforeAll(initPhysics)
afterEach(() => { resetSnowIndents(); vi.restoreAllMocks() })

/** A world that tells its listeners of a stroke that moved the ground where `moved`, or of another world. */
function ground(over: Partial<Terrain> = {}) {
  const heard = new Set<() => void>()
  let moved: ((x: number, z: number) => boolean) | null = null
  const terrain = {
    size: 2048, heightAt: () => 0, surfaceAt: () => 'snow', lookIndex: () => 0,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    onRegenerate: (run: () => void) => { heard.add(run); return () => heard.delete(run) },
    regeneratedByReshape: () => moved !== null, groundMovedNear: (x: number, z: number) => moved?.(x, z) ?? true, ...over,
  } as unknown as Terrain
  return {
    terrain,
    stroke: (where: (x: number, z: number) => boolean) => { moved = where; for (const run of heard) run(); moved = null },
    anotherWorld: () => { for (const run of heard) run() },
  }
}

describe('tracks and trails', () => {
  function drive() {
    const world = ground(), scene = new THREE.Scene(), systems: { update?(dt: number): void; dispose?(): void }[] = []
    const game = {
      scene, camera: new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000), renderer: { toneMappingExposure: 1 }, world: {}, events: new EventTarget(),
      add: (s: typeof systems[0]) => { systems.push(s) }, remove: (s: typeof systems[0]) => { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1) },
    } as unknown as Game
    const at = new THREE.Vector3(0, 0.6, 0), wheels = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => ({ x, z, point: new THREE.Vector3() }))
    const vehicle = {
      kind: 'buggy', object: new THREE.Object3D(), colors: { primary: '#1e88e5', accent: '#4fc3f7' }, wheelsGrounded: 4, zorbed: false, mass: 24,
      body: { linvel: () => ({ x: 0, y: 0, z: -15 }), translation: () => at, rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }) },
      input: { x: 0, y: 1, z: 0, w: 0, brakes: false, special: false },
      getWheelEffects: () => wheels.map(w => ({ grounded: true, point: w.point, normal: new THREE.Vector3(0, 1, 0), slip: 0.2, width: 0.45 })),
    }
    const detach = attachVehicleEffects(game, world.terrain, vehicle as never, { local: true })
    const go = (metres: number) => {
      for (let i = 0; i < metres * 4; i++) {
        at.z -= 0.25
        vehicle.object.position.copy(at)
        for (const w of wheels) w.point.set(at.x + w.x, 0, at.z + w.z)
        for (const s of systems) s.update?.(1 / 60)
      }
    }
    const ribbon = (name: string) => {
      let found: RibbonBatch | undefined
      scene.traverse(o => { if (((o as THREE.Mesh).material as THREE.Material | undefined)?.name === name && o.userData.ribbon) found = o.userData.ribbon })
      return found!
    }
    /** The tracks that show, by where each stretch begins and how long it is. */
    const tracks = () => {
      const { mesh } = ribbon('vehicle-skid-marks'), { array, stride } = (mesh.geometry.getAttribute('position') as THREE.InterleavedBufferAttribute).data
      return Array.from({ length: mesh.geometry.drawRange.count / 6 }, (_, i) => {
        const q = i * 4 * stride
        return { z: array[q + 2], long: Math.hypot(array[q + 2 * stride] - array[q], array[q + 2 * stride + 2] - array[q + 2]) }
      }).filter(t => t.long > 0.01)
    }
    /** Somebody on foot went the same way: a boot print in the snow every metre. */
    const walk = (metres: number) => { for (let i = 0; i < metres; i++) recordSnowIndent(0, -i, 0, -i - 0.3, 0.1, 0.9, 60, 0, SNOW_INDENT_KIND_PRINT) }
    const prints = () => { setSnowIndentWorldSize(2048); return syncSnowIndents(0, -10, 2048) }
    return { ...world, go, walk, tracks, prints, trails: () => ribbon('vehicle-trails'), done: () => { detach(); for (const s of [...systems]) s.dispose?.() } }
  }

  it('stay wherever a stroke did not move the ground', () => {
    const { go, walk, tracks, prints, stroke, trails, done } = drive()
    try {
      go(24)
      walk(20)
      const laid = tracks(), dug = prints()
      expect(laid.length).toBeGreaterThan(20)
      expect(dug, 'boot prints in the snow').toBeGreaterThan(0)
      const cleared = vi.spyOn(trails(), 'clear')
      stroke(() => false)
      expect(tracks()).toEqual(laid)
      expect(prints()).toBe(dug)
      expect(cleared, 'trails in the air').not.toHaveBeenCalled()

      // One behind the vehicle takes the tracks there with it, and only those.
      stroke((_x, z) => z > -8)
      expect(tracks()).toEqual(laid.filter(t => t.z <= -8))
      expect(tracks().length).toBeLessThan(laid.length)
      expect(prints()).toBeLessThan(dug)
      expect(prints()).toBeGreaterThan(0)
      go(4)
      expect(tracks().every(t => t.z <= -7 && t.long < 3), 'and none is drawn back to it').toBe(true)
    } finally { done() }
  })

  it('begin anew behind a vehicle whose own ground moved, and in another world', () => {
    const { go, walk, tracks, prints, stroke, anotherWorld, done } = drive()
    try {
      go(12)
      walk(12)
      stroke(() => true)
      expect([tracks().length, prints()]).toEqual([0, 0])
      go(12)
      walk(12)
      expect(tracks().length).toBeGreaterThan(5)
      expect(tracks().every(t => t.z <= -10 && t.long < 3), 'no stretch from before the stroke').toBe(true)
      anotherWorld()
      expect([tracks().length, prints()]).toEqual([0, 0])
    } finally { done() }
  })
})

describe('water', () => {
  it('keeps a diver\'s bubbles through a stroke, and none of them in another world', () => {
    const { terrain, stroke, anotherWorld } = ground({ heightAt: () => -40, liquidKindAt: () => 'water', liquidHeightAt: () => 0 })
    const bubbles = new UnderwaterBubbles(new THREE.Scene(), terrain, new THREE.PerspectiveCamera())
    bubbles.field.emit(0, -20, 0, 12, 2, terrain, 40)
    const up = bubbles.field.particles.length
    expect(up).toBeGreaterThan(0)
    stroke(() => true)
    expect(bubbles.field.particles.length).toBe(up)
    anotherWorld()
    expect(bubbles.field.particles.length).toBe(0)
    bubbles.dispose()
  })

  it('clears wakes, spray and the view under water for another world only, and looks for new water after either', () => {
    const cleared: string[] = [], part = (name: string) => ({ clear: () => cleared.push(name), reset: () => cleared.push(name) }), looked = vi.fn()
    const effects = Object.assign(Object.create(WaterEffects.prototype), {
      underwater: part('underwater'), waterline: part('waterline'), motes: part('plankton'), spray: part('spray'), lavaSpray: part('lava spray'), ripples: part('ripples'),
      lens: {}, entryCrossings: new Map(), vehicleWaterSurf: new Map(), hideUnusedLiquidMeshes: looked,
    }) as { resetForWorld(sameWorld?: boolean): void; lastHasW: boolean | null }
    effects.lastHasW = true
    effects.resetForWorld(true)
    expect([cleared, effects.lastHasW, looked.mock.calls.length]).toEqual([[], null, 1])
    effects.resetForWorld()
    expect(cleared.sort()).toEqual(['lava spray', 'plankton', 'ripples', 'spray', 'underwater', 'waterline'])
    expect(looked).toHaveBeenCalledTimes(2)
  })
})

it('a bot\'s tow, its ride and a campfire gathering go on through a stroke, and end with the world', () => {
  const { terrain, stroke, anotherWorld } = ground()
  const banter = new HostBanter({ time: 0 } as never, terrain as never, { id: 1, chat: { lines: [], onHear: () => () => {} } } as never, { setCreatureEncounterSpeaker() {}, vehicles: [], brainList: [] } as never)
  const ended: string[] = [], game = (name: string) => ({ dispose: () => ended.push(name), clear() {}, resetWorld: () => ended.push(name) })
  const games = { rescue: game('rescue'), grappleRide: game('ride'), skyTow: game('tow'), solarCampfire: game('campfire'), podBreach: game('leap'), play: game('play') }
  Object.assign(banter, games)
  stroke(() => true)
  expect(ended).toEqual([])
  expect(banter).toMatchObject(games)
  anotherWorld()
  expect(ended.sort()).toEqual(['campfire', 'leap', 'play', 'rescue', 'ride', 'tow'])
  expect([banter.rescue, banter.grappleRide, banter.skyTow, banter.solarCampfire]).toEqual([null, null, null, null])
  Object.assign(banter, { play: null })
  banter.dispose()
})
