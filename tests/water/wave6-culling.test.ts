import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { attachWaterHalf, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves } from '../../src/world/water/sideOfSurface'
import { CLIPMAP_LAYOUTS, Clipmap } from '../../src/world/water/clipmap'

describe('Wave 6 localized water-half and buried clipmap culling', () => {
  afterEach(() => {
    resetWaterSplitSurface()
  })

  it('culls localized beyond-water clones when both camera and object stay cleanly on one side of the sea', () => {
    const parent = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ transparent: true }))
    const beyond = new THREE.Mesh(parent.geometry, new THREE.MeshBasicMaterial({ transparent: true }))
    const detach = attachWaterHalf(parent, beyond, 2, 10)
    try {
      setWaterSplitSurface(true, 0, true)

      // Covered precompile (no cameraY): always visible so beyond-water pipelines compile up front.
      parent.position.set(0, 50, 0)
      syncWaterHalves()
      expect(beyond.visible).toBe(true)

      // Both camera (y=40) and object (y=50, bottom=40) cleanly above sea+margin (4): culled.
      syncWaterHalves(40)
      expect(beyond.visible).toBe(false)

      // Object drops near surface (y=12, bottom=2 <= 4): visible for smooth refraction split.
      parent.position.set(0, 12, 0)
      syncWaterHalves(40)
      expect(beyond.visible).toBe(true)

      // Camera dives deep underwater (y=-30), object high above sea (y=50): opposite sides -> visible!
      parent.position.set(0, 50, 0)
      syncWaterHalves(-30)
      expect(beyond.visible).toBe(true)

      // Both camera (y=-30) and object (y=-40, top=-30) cleanly deep underwater: culled.
      parent.position.set(0, -40, 0)
      syncWaterHalves(-30)
      expect(beyond.visible).toBe(false)
    } finally {
      detach()
      parent.geometry.dispose()
      ;(parent.material as THREE.Material).dispose()
      ;(beyond.material as THREE.Material).dispose()
    }
  })

  it('hides inner clipmap rings wholly buried under land while keeping coastal and outer rings visible', () => {
    const layout = CLIPMAP_LAYOUTS[2]
    const mat = new THREE.MeshBasicNodeMaterial()
    const clip = new Clipmap(layout, mat)
    try {
      // Simulate an inland plateau where rings up to 128 m half-extent sit over ground at +30 m,
      // while wider rings reach the sea at -10 m.
      clip.update(0, 0, 0, (_cx, _cz, halfExtent) => (halfExtent <= 128 ? 30 : -10))
      const meshes = clip.group.children as THREE.Mesh[]
      expect(meshes[0].visible).toBe(false)
      expect(meshes[1].visible).toBe(false)
      expect(meshes[2].visible).toBe(false)
      // Outer rings touching sea stay visible.
      expect(meshes[meshes.length - 1].visible).toBe(true)

      // Move to open sea: every ring becomes visible.
      clip.update(0, 0, 0, () => -20)
      for (const m of meshes) expect(m.visible).toBe(true)
    } finally {
      clip.dispose()
      mat.dispose()
    }
  })
})
