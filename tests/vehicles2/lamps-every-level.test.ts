/** At night the player's headlights light the ground at every quality level: real lamps where the level has them, a lit patch where it has not (#1560). */
import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { presetCell, qualityLevel } from '../../src/core/quality'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { clearActivePoolLight, getActivePoolLight } from '../../src/vehicles/effects/poolLight'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'

const before = { level: qualityLevel.value, lamps: headlightsEnabled.value }
let detach = () => {}
afterEach(() => { detach(); params.set(qualityLevel.def.id, before.level); headlightsEnabled.value = before.lamps; clearActivePoolLight() })

for (const profile of ['desktop', 'mobile'] as const) for (const level of [0, 1, 2, 3, 4, 5] as const) it(`${profile}, level ${level}`, () => {
  params.set(qualityLevel.def.id, level)
  headlightsEnabled.value = presetCell('light.headlights', level, profile) as boolean
  const systems: System[] = [], scene = new T.Scene(), camera = new T.PerspectiveCamera(), object = new T.Group()
  scene.userData.headlightLevel = 1
  camera.position.set(0, 4, 10); camera.updateMatrixWorld(true)
  object.position.set(0, LAMP_POSES.buggy.restHeight, 0); object.updateMatrixWorld(true); scene.add(object)
  const game = {
    scene, camera, frames: 1, renderer: { toneMappingExposure: 1 },
    add(s: System) { systems.push(s); return s },
    remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
  } as unknown as Game
  const terrain = {
    size: 400, renderCellSize: 4, heightAt: () => 0, liquidHeightAt: () => null, liquidLevelAt: () => null, liquidKindAt: () => null,
    normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
  } as unknown as Terrain
  const vehicle = {
    kind: 'buggy', object, body: { translation: () => object.position, linvel: () => ({ x: 0, y: 0, z: 0 }) }, prevPos: new T.Vector3(), currPos: new T.Vector3(),
    input: { x: 0, y: 0, z: 0, brakes: false, special: false }, colors: { accent: '#40c0ff' }, wheelsGrounded: 4, wingsOpen: false, landedThisStep: false, landingImpact: 0, zorbed: false,
  } as unknown as Vehicle
  detach = attachVehicleEffects(game, terrain, vehicle, { local: true })
  ;(systems[0] as unknown as { update(dt: number): void }).update(1)
  expect(getActivePoolLight().intensity > 0).toBe(!headlightsEnabled.value)
})
