import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { Tank } from '../../src/vehicles/Tank'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { headlightCones } from '../../src/vehicles/effects/cones'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { params } from '../../shared/params'
import { harness } from './harness'

beforeAll(initPhysics)

function headMaterialOf(root: THREE.Object3D): THREE.MeshStandardMaterial | undefined {
  let found: THREE.MeshStandardMaterial | undefined
  root.traverse(o => {
    if (found || !(o instanceof THREE.Mesh)) return
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    for (const mat of mats) {
      const surfaces = mergedSurfaces.get(mat)
      if (!surfaces) continue
      const byName = surfaces.find(s => s.name === 'headlight')
      if (byName) { found = byName; return }
      const byHex = surfaces.find(s =>
        s.userData.showroom === 'lamp' && (s.color.getHex() === 0xd8dde4 || s.color.getHex() === 0xd8e4ff)
      )
      if (byHex) { found = byHex; return }
    }
  })
  return found
}

describe('vehicle body headlamps turn off in Zorb mode', () => {
  it('turns buggy, tank, and hovercraft headlamps off when zorbed and restores them when exited', async () => {
    const savedEnabled = headlightsEnabled.value
    const savedCones = headlightCones.value
    const fetch = vi.fn(() => Promise.reject(new Error('no network in this test')))
    vi.stubGlobal('fetch', fetch)
    headlightsEnabled.value = true
    params.set(headlightCones.def.id, 1)

    try {
      // 1. MiraBuggy
      {
        const h = harness()
        h.game.scene.userData.headlightLevel = 1
        const v = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 'buggy', () => new MiraBuggySkin())
        try {
          v.isLocal = false
          await v.waitForCoveredBody()
          const head = headMaterialOf(v.object)
          expect(head, 'buggy headlight material').toBeDefined()
          h.step(v, 5); v.update(1 / 60, 1)
          expect(head!.emissive.r).toBeGreaterThan(0)
          expect(head!.emissive.b).toBeGreaterThan(0)
          const full = head!.emissive.r
          h.game.scene.userData.headlightLevel = .625
          v.update(1 / 60, 1)
          // Always-on HDR DRL keeps lenses lit at twilight while still brightening toward full night.
          expect(head!.emissive.r).toBeGreaterThan(1)
          expect(head!.emissive.r).toBeLessThan(full)
          h.game.scene.userData.headlightLevel = 1

          v.input.zorb = true
          h.step(v, 30); v.update(1 / 60, 1)
          expect(v.zorbed).toBe(true)
          expect(head!.emissive.r).toBe(0)
          expect(head!.emissive.g).toBe(0)
          expect(head!.emissive.b).toBe(0)

          v.input.zorb = false
          for (let i = 0; i < 400 && v.zorbed; i++) h.step(v)
          h.step(v, 5); v.update(1 / 60, 1)
          expect(v.zorbed).toBe(false)
          expect(head!.emissive.r).toBeGreaterThan(0)
        } finally {
          v.dispose(); h.world.free()
        }
      }

      // 2. Tank
      {
        const h = harness()
        h.game.scene.userData.headlightLevel = 1
        const v = new Tank(h.game, h.terrain, new THREE.Vector3(0, 2, 0))
        try {
          v.isLocal = false
          const head = headMaterialOf(v.object)
          expect(head, 'tank headlight material').toBeDefined()
          h.step(v, 5); v.update(1 / 60, 1)
          expect(head!.emissive.r).toBeGreaterThan(0)

          v.input.zorb = true
          h.step(v, 30); v.update(1 / 60, 1)
          expect(v.zorbed).toBe(true)
          expect(head!.emissive.r).toBe(0)
          expect(head!.emissive.g).toBe(0)
          expect(head!.emissive.b).toBe(0)

          v.input.zorb = false
          for (let i = 0; i < 400 && v.zorbed; i++) h.step(v)
          h.step(v, 5); v.update(1 / 60, 1)
          expect(v.zorbed).toBe(false)
          expect(head!.emissive.r).toBeGreaterThan(0)
        } finally {
          v.dispose(); h.world.free()
        }
      }

      // 3. Hovercraft
      {
        const h = harness()
        h.game.scene.userData.headlightLevel = 1
        const v = new Hovercraft(h.game, h.terrain, new THREE.Vector3(0, 2, 0))
        try {
          v.isLocal = false
          const head = (v as unknown as { study: { levels: { head: THREE.MeshStandardMaterial }[] } }).study.levels[0].head
          expect(head, 'hovercraft headlight material').toBeDefined()
          h.step(v, 5); v.update(1 / 60, 1)
          expect(head.emissive.r).toBeGreaterThan(0)

          v.input.zorb = true
          h.step(v, 30); v.update(1 / 60, 1)
          expect(v.zorbed).toBe(true)
          expect(head.emissive.r).toBe(0)
          expect(head.emissive.g).toBe(0)
          expect(head.emissive.b).toBe(0)

          v.input.zorb = false
          for (let i = 0; i < 400 && v.zorbed; i++) h.step(v)
          h.step(v, 5); v.update(1 / 60, 1)
          expect(v.zorbed).toBe(false)
          expect(head.emissive.r).toBeGreaterThan(0)
        } finally {
          v.dispose(); h.world.free()
        }
      }
    } finally {
      vi.unstubAllGlobals()
      headlightsEnabled.value = savedEnabled
      params.set('light.headlightCones', savedCones)
    }
  })
})
