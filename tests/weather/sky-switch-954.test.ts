/**
 * Switching weather.lightMap in play (issue 954, src/world/terrain/ProceduralTerrain.ts).
 *
 * What a player would see if this failed: the ground changing its light in the open, with a long frame, before the
 * settings veil is up; or a switch that never arrives because the veil was given up.
 */
import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { createWorld, initPhysics } from '../../src/core/physics'
import { createTerrain } from '../../src/world'
import { applyPlanet } from '../../src/world/planets'
import { lightMap } from '../../src/world/weather/skyReach'

afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

it('packs no ground on a switch until the veil is up, and still lands without one', async () => {
  await initPhysics()
  // Not a volcanic world: its fire flora loads later and paints on a browser canvas.
  applyPlanet('archipelago', 7, { source: 'preset' })
  const systems: System[] = [], veils: (() => void)[] = []
  // Nothing is drawn: only the terrain is built, and the veil is the moment this test calls what it was handed.
  const game = {
    scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(60, 1, 0.1, 20000), world: createWorld(9.81),
    renderer: { toneMappingExposure: 1, backend: {}, coordinateSystem: THREE.WebGPUCoordinateSystem }, time: 0, coveredIdle: false,
    isApplyingQuality: false, quality: { preparePostChange: (_: string, apply: () => void) => { veils.push(apply) } },
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  }
  const terrain = createTerrain(game as unknown as Game, 7) as unknown as { clip: { field: { atlas: THREE.DataTexture } }; dispose(): void }
  try {
    const land = systems.find(s => s.warmClimbLooks)!
    const frame = () => { land.prepareWorldDraw?.(); land.update?.(1 / 60, 1) }
    const drawn = () => { const v = terrain.clip.field.atlas.image.data as Float32Array; return Buffer.from(v.buffer, v.byteOffset, v.byteLength) }
    frame()
    const shipped = Buffer.from(drawn())

    params.set(lightMap.def.id, 1)
    for (let i = 0; i < 5; i++) frame()
    expect(veils.length).toBe(1)
    expect(drawn().equals(shipped)).toBe(true)

    // The veil goes up: still nothing until it reaches the terrain.
    game.isApplyingQuality = true
    veils[0]()
    for (let i = 0; i < 5; i++) frame()
    expect(drawn().equals(shipped)).toBe(true)
    await land.warmClimbLooks!({ draw() {}, yieldFrame: async () => {} })
    game.isApplyingQuality = false
    expect(drawn().equals(shipped)).toBe(false)
    const lit = Buffer.from(drawn())

    // Switched back with the veil given up before the terrain's turn: the frames that follow take it.
    params.set(lightMap.def.id, 0)
    veils[1]()
    for (let i = 0; i < 200 && !drawn().equals(shipped); i++) {
      // Never half of a change: what is drawn is all of the one or all of the other.
      expect(drawn().equals(lit)).toBe(true)
      frame()
    }
    expect(drawn().equals(shipped)).toBe(true)
  } finally {
    terrain.dispose()
    game.world.free()
  }
}, 60_000)
