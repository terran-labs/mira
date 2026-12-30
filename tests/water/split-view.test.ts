// Issue 79: at a lake, river or lava surface the underwater look is decided per pixel, so a lens
// half in the water shows a split frame. The bug this catches: the whole frame switching (lights
// dimmed for the air half too) when the lens centre crosses, or the split never handing back.
import { describe, expect, it } from 'vitest'
import { DirectionalLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { Underwater, liquidSurfaceSlope, waterUnderwater } from '../../src/world/water/underwater'
import { lensCoverNow, lensNearSeaNow, waterSplitView } from '../../src/world/water/drawnSurface'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const LAKE = 50

function setup(kind: 'water' | 'lava' = 'water') {
  const scene = new Scene(), camera = new PerspectiveCamera(60, 1.6, 0.1, 1000), sun = new DirectionalLight(0xffffff, 2)
  scene.add(sun)
  const terrain = { liquidKindAt: () => kind, liquidHeightAt: () => LAKE, liquidLevelAt: () => LAKE } as unknown as Terrain
  const effect = new Underwater({ scene, camera } as Game, terrain)
  const at = (y: number) => { camera.position.set(0, LAKE + y, 0); camera.lookAt(0, LAKE + y, -10); camera.updateMatrixWorld() }
  return { camera, sun, effect, at }
}

describe('split view at the liquid surface', () => {
  it('follows the stream downhill without tipping the lens toward the bank', () => {
    const stream = {
      liquidFlowAt: () => ({ x: 3, z: 4 }),
      liquidHeightAt: (x: number, z: number) => LAKE - 0.2 * (0.6 * x + 0.8 * z) + 0.5 * (0.8 * x - 0.6 * z),
    }
    const { sx, sz } = liquidSurfaceSlope(stream, 0, 0, LAKE, 'water')
    expect(0.6 * sx + 0.8 * sz).toBeCloseTo(-0.2)
    expect(0.8 * sx - 0.6 * sz).toBeCloseTo(0)
  })

  it('decides the medium per pixel near the surface and keeps the lights whole there', () => {
    const s = setup(), previous = waterUnderwater.value
    waterUnderwater.value = true
    try {
      s.at(0); for (let i = 0; i < 20; i++) s.effect.update(0.1)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(s.camera)).toBe('split')
      expect(s.sun.intensity).toBe(2)
      s.at(-0.3); for (let i = 0; i < 20; i++) s.effect.update(0.1)
      expect(lensCoverNow(s.camera)).toBe('under')
      expect(s.sun.intensity).toBe(2)
      s.at(0.6); s.effect.update(0.1)
      expect(lensCoverNow(s.camera)).toBe('above')
      // Deep under, the lens-wide look as before: the lights carry the dimming.
      s.at(-4); for (let i = 0; i < 20; i++) s.effect.update(0.1)
      expect(lensNearSeaNow()).toBe(false)
      expect(lensCoverNow(s.camera)).toBe(null)
      expect(s.sun.intensity).toBeLessThan(2)
    } finally { s.effect.dispose(); waterUnderwater.value = previous }
    expect(lensNearSeaNow()).toBe(false)
  })

  it('hands lava to the split view too, and the switch returns lakes to the lens-wide look', () => {
    const lava = setup('lava'), previous = waterUnderwater.value
    waterUnderwater.value = true
    try {
      lava.at(0.05); lava.effect.update(0.1)
      expect(lensNearSeaNow()).toBe(true)
    } finally { lava.effect.dispose() }
    const s = setup()
    try {
      waterSplitView.value = false
      s.at(0); s.effect.update(0.1)
      expect(lensNearSeaNow()).toBe(false)
    } finally { s.effect.dispose(); waterSplitView.value = true; waterUnderwater.value = previous }
  })

  it('ignores off-pool drops when fitting surface slope and stays off when underwater look is disabled', () => {
    const previous = waterUnderwater.value
    waterUnderwater.value = true
    const bankTerrain = {
      liquidKindAt: (x: number, z: number) => (Math.hypot(x, z) < 0.2 ? 'water' : null),
      liquidHeightAt: (x: number, z: number) => (Math.hypot(x, z) < 0.2 ? LAKE : 0),
      liquidLevelAt: () => LAKE,
    } as unknown as Terrain
    const slope = liquidSurfaceSlope(bankTerrain, 0, 0, LAKE, 'water')
    expect(Math.abs(slope.sx)).toBeLessThanOrEqual(2)
    expect(Math.abs(slope.sz)).toBeLessThanOrEqual(2)
    expect(slope).toEqual({ sx: 0, sz: 0 })

    const scene = new Scene(), camera = new PerspectiveCamera(60, 1.6, 0.1, 1000)
    const effect = new Underwater({ scene, camera } as Game, bankTerrain)
    try {
      camera.position.set(0, LAKE, 0); camera.lookAt(0, LAKE, -10); camera.updateMatrixWorld()
      effect.update(0.1)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(camera)).toBe('split')

      waterUnderwater.value = false
      effect.update(0.1)
      expect(lensNearSeaNow()).toBe(false)
      expect(lensCoverNow(camera)).toBe(null)
    } finally { effect.dispose(); waterUnderwater.value = previous }
  })
})
