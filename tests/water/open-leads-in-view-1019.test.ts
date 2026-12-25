/**
 * Open leads in a frozen sea (#1019), seen dry from the ice and dived into.
 *
 * Bugs these catch: the whole scene's materials rebuilt in view (a freeze of a second or more) the first
 * time a jet crosses a lead, because a frozen sea was taken to have no water; and anything transparent under
 * a lead's water, such as a narwhal's force field, drawn over that water instead of through it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { params } from '../../shared/params'
import { seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadPools } from '../../shared/seaLeadParams'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { resetDrawnSea } from '../../src/world/water/drawnSurface'
import { attachWaterHalf, hasWaterSplit, syncWaterHalves } from '../../src/world/water/sideOfSurface'
import { Underwater } from '../../src/world/water/underwater'

const counts = [seaLeadCount, seaLeadPools, seaLeadGreatCount, seaFloeBasins]
const saved = params.snapshot('all')
beforeEach(() => { applyPlanet('ice', 373048); snapSeaLevel() })
afterEach(() => { params.applySnapshot(saved); snapSeaLevel(); resetDrawnSea() })

/** The ice planet with the camera in the air, over ice until `kind` says water. */
function onTheIce() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
  const rock = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial())
  scene.add(new THREE.DirectionalLight(0xffffff, 2), rock)
  let kind: 'water' | null = null
  const terrain = {
    wrapSize: 2048, heightAt: () => -40, liquidKindAt: () => kind, liquidHeightAt: () => (kind ? seaLevel() : -Infinity),
  } as unknown as Terrain
  camera.position.set(0, seaLevel() + 12, 0)
  return { scene, camera, rock, terrain, reach: () => { kind = 'water' } }
}

describe('the first lead a player reaches', () => {
  it('rebuilds no material and no fog: the water was ready before play', () => {
    const { scene, camera, rock, terrain, reach } = onTheIce()
    const under = new Underwater({ scene, camera } as Game, terrain)
    try {
      const fog = (scene as unknown as { fogNode: unknown }).fogNode, version = rock.material.version
      expect(fog).toBeTruthy()
      under.update(1 / 60, 0)
      // Over the lead, then down into it.
      reach()
      for (let k = 0; k < 40; k++) { camera.position.y = seaLevel() + 12 - k * 0.5; under.update(1 / 60, k / 60) }
      expect((scene as unknown as { fogNode: unknown }).fogNode).toBe(fog)
      expect(rock.material.version).toBe(version)
    } finally { under.dispose() }
  })

  it('draws the half of a transparent thing that lies under the lead before the water, seen from the ice', () => {
    const { scene, camera, terrain } = onTheIce()
    const under = new Underwater({ scene, camera } as Game, terrain)
    const field = new THREE.Mesh(new THREE.SphereGeometry(3), new THREE.MeshBasicNodeMaterial({ transparent: true }))
    field.position.y = seaLevel() - 4
    scene.add(field)
    const beyond = field.clone(false) as THREE.Mesh
    const detach = attachWaterHalf(field, beyond, 5)
    try {
      under.update(1 / 60, 0)
      syncWaterHalves(camera.position.y)
      expect(hasWaterSplit()).toBe(true)
      expect(beyond.visible).toBe(true)
      expect(beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)

      // A frozen sea with no open water anywhere has nothing to be on the far side of.
      for (const c of counts) params.set(c.def.id, 0)
      under.update(1 / 60, 0)
      syncWaterHalves(camera.position.y)
      expect(hasWaterSplit()).toBe(false)
      expect(beyond.visible).toBe(false)
    } finally { detach(); under.dispose() }
  })
})
