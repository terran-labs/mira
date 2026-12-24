import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { identityFaunaFrame, type FaunaFrame } from '../../src/world/creatures/worldFauna/species'
import { SkyViewLut } from '../../src/world/sky/SkyViewLut'
import { atmoLive } from '../../src/world/sky/planetaryAtmo'

function nearSeamFrame(originX: number, originZ: number): FaunaFrame {
  const base = identityFaunaFrame()
  const dx = originX - base.origin.x
  const dz = originZ - base.origin.z
  return {
    ...base,
    origin: { x: originX, z: originZ },
    lake: { ...base.lake, centre: { x: base.lake.centre.x + dx, z: base.lake.centre.z + dz } },
    inlet: { ...base.inlet, x: base.inlet.x + dx, z: base.inlet.z + dz },
    toWorld: (p) => {
      const w = base.toWorld(p)
      return { x: w.x + dx, z: w.z + dz }
    },
  }
}

describe('world fauna wrap-seam visibility, tile shift, and sky LUT non-finite guards', () => {
  it('keeps Sierra wildlife visible and shifts group to the camera tile image across the wrap seam', () => {
    const wrapSize = 2048
    const frame = nearSeamFrame(1000, 0)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    // Camera is 38 m away across the +-1024 m seam from frame.origin (1000, 0).
    camera.position.set(-1010, 4, 0)
    const fakeGame = { scene, camera, isPaused: false } as unknown as Parameters<typeof createAlpineFauna>[0]

    const flatLand = () => 1
    const fauna = createAlpineFauna(
      fakeGame,
      flatLand,
      () => 0,
      false,
      undefined,
      frame,
      undefined,
      undefined,
      wrapSize,
    )
    try {
      fauna.update(1.0)
      fauna.update(1.2)
      const group = scene.getObjectByName('Sierra wildlife')
      expect(group).toBeDefined()
      expect(group!.visible).toBe(true)
      // Nearest image of x = 1000 relative to camera x = -1010 is -1048 (offset -2048).
      expect(group!.position.x).toBe(-wrapSize)
      expect(group!.position.z).toBe(0)

      // At least one planned animal root is visible across the seam instead of culled at 2010 m.
      const visibleAnimals = group!.children.filter(
        (c) => c.visible && (c.name.includes('Mule deer') || c.name.includes('Spotted fawn') || c.name.includes('Cottontail')),
      )
      expect(visibleAnimals.length).toBeGreaterThan(0)

      // Non-finite camera coordinates must not poison state or throw.
      camera.position.set(NaN, 4, Infinity)
      expect(() => fauna.update(1.4)).not.toThrow()

      // Moving to the canonical side returns group offset cleanly to 0.
      camera.position.set(1005, 4, 0)
      fauna.update(1.6)
      expect(group!.visible).toBe(true)
      expect(group!.position.x).toBe(0)
    } finally {
      fauna.dispose()
    }
  })

  it('skips SkyViewLut redraws when inputs contain non-finite values instead of caching NaN', () => {
    const prevOn = atmoLive.on
    atmoLive.on = 1
    const sunDirection = { value: new THREE.Vector3(0, 1, 0) }
    const lut = new SkyViewLut({
      sunDirection,
      mieDirectionalG: { value: 0.76 },
      mieParams: { value: new THREE.Vector4(1, 1, 1, 1) },
      glowTint: { value: new THREE.Color(1, 1, 1) },
      duskTint: { value: new THREE.Color(1, 1, 1) },
      sunTerms: { value: new THREE.Vector4(1, 1, 1, 1) },
      gradePlanetarySky: (ray) => ray.light,
    })
    const renderer = {
      getMRT: () => null,
      setMRT: vi.fn(),
      setRenderTarget: vi.fn(),
      autoClear: true,
    } as unknown as THREE.WebGPURenderer
    try {
      sunDirection.value.set(NaN, 1, 0)
      lut.update(renderer)
      expect(lut.stats.renders).toBe(0)
      expect(lut.stats.skips).toBe(1)
    } finally {
      lut.dispose()
      atmoLive.on = prevOn
    }
  })
})
