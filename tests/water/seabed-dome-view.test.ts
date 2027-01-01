/**
 * The view from inside a seabed dome (#542), as the lens climbs out of its moonpool.
 *
 * Bug this catches: surfacing into the dome, the lens within the waterline band of the moonpool's
 * water turned on the per-pixel waterline split, which shows every pixel above the moonpool as open
 * air. The glass then showed open sky and mountains thirty metres under the sea, every time a
 * player came up the ramp (capture on 24 December 2026, frame 3). Above the band it was right.
 *
 * What must hold from just under the moonpool's water up to the dome's crown: the whole view takes
 * the pocket path (no waterline split; the sea's look on; the camera marked as in a pocket, so
 * water surfaces pick their side per pixel), and deeper in the moonpool it is plain water again.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Underwater, waterUnderwater, underwaterAmountForCamera } from '../../src/world/water/underwater'
import { LENS_BAND, lensNearSeaNow } from '../../src/world/water/drawnSurface'
import { cameraInPocket, cameraInWater } from '../../src/world/water/daylight'
import { pocketSurface, setDryPockets, type DryPocket } from '../../src/world/water/dryPocket'

afterEach(() => setDryPockets([]))

/** A dome whose floor is at 9 on a sea floor at 0, under a sea whose surface is at 40. */
const SEA = 40
const POCKET: DryPocket = { x: 0, z: 0, baseY: 9, waterY: 7.8, radius: 16.6, wellR: 10, bedY: -6 }

function world() {
  setDryPockets([POCKET])
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const level = (x: number, z: number, y?: number) => {
    if (y !== undefined) { const s = pocketSurface(x, y, z); if (s === s) return s }
    return SEA
  }
  const terrain = { liquidKindAt: () => 'water', liquidHeightAt: level, liquidLevelAt: level, heightAt: () => 0 } as unknown as Terrain
  return { effect: new Underwater({ scene, camera } as Game, terrain), camera }
}

describe('surfacing into a seabed dome', () => {
  it('shows the sea beyond the glass at every height from just under the moonpool to the crown', () => {
    const previous = waterUnderwater.value
    waterUnderwater.value = true
    const { effect, camera } = world()
    try {
      // Up the ramp's line, 3 m from the centre: under the moonpool's water, through its surface,
      // the waterline band above it, and on up into the dome's air.
      const heights = [POCKET.waterY - LENS_BAND * 0.8, POCKET.waterY - 0.3, POCKET.waterY + 0.05, POCKET.waterY + 0.25,
        POCKET.waterY + LENS_BAND * 0.9, POCKET.baseY + 1.7, POCKET.baseY + 12]
      for (const y of heights) {
        camera.position.set(0, y, -3)
        for (let i = 0; i < 40; i++) effect.update(1 / 60, 0)
        const at = `lens at ${(y - POCKET.waterY).toFixed(2)} m from the moonpool's water`
        expect(lensNearSeaNow(), `${at}: no waterline split`).toBe(false)
        expect(underwaterAmountForCamera(camera), `${at}: the sea's look`).toBe(1)
        expect(cameraInWater.value, at).toBe(1)
        expect(cameraInPocket.value, at).toBe(1)
      }
      // Deep in the moonpool the camera is simply in water, and no longer counted as in the dome.
      camera.position.set(0, POCKET.waterY - 4, -3)
      for (let i = 0; i < 40; i++) effect.update(1 / 60, 0)
      expect(cameraInPocket.value).toBe(0)
      expect(cameraInWater.value).toBe(1)
    } finally { effect.dispose(); waterUnderwater.value = previous }
  })

  it('leaves a lens at an ordinary lake surface with its waterline split', () => {
    const previous = waterUnderwater.value
    waterUnderwater.value = true
    setDryPockets([])
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const terrain = { liquidKindAt: () => 'water', liquidHeightAt: () => 0, liquidLevelAt: () => 0, heightAt: () => -5 } as unknown as Terrain
    const effect = new Underwater({ scene, camera } as Game, terrain)
    try {
      camera.position.set(0, 0.25, 0)
      for (let i = 0; i < 10; i++) effect.update(1 / 60, 0)
      expect(cameraInPocket.value).toBe(0)
      expect(lensNearSeaNow()).toBe(true)
    } finally { effect.dispose(); waterUnderwater.value = previous }
  })
})
