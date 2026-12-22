import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { attachVehicleEffects, isEffectDiscontinuity } from '../../src/vehicles/effects'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

function maxQuadLength(scene: THREE.Scene): { used: number; maxLen: number } {
  let batch: { used: number; mesh: THREE.Mesh } | null = null
  scene.traverse(o => {
    const u = o.userData?.ribbon
    if (u && (o as THREE.Mesh).material && ((o as THREE.Mesh).material as THREE.Material).name === 'vehicle-skid-marks') {
      batch = u
    }
  })
  if (!batch) return { used: 0, maxLen: 0 }
  const b = batch as { used: number; mesh: THREE.Mesh }
  const pos = b.mesh.geometry.getAttribute('position') as THREE.InterleavedBufferAttribute
  const arr = pos.data.array as Float32Array
  const S = pos.data.stride
  const drawQuads = Math.floor(b.mesh.geometry.drawRange.count / 6)
  let maxLen = 0
  for (let i = 0; i < drawQuads; i++) {
    const q = i * 4 * S
    const ax = (arr[q] + arr[q + S]) * 0.5
    const ay = (arr[q + 1] + arr[q + S + 1]) * 0.5
    const az = (arr[q + 2] + arr[q + S + 2]) * 0.5
    const bx = (arr[q + 2 * S] + arr[q + 3 * S]) * 0.5
    const by = (arr[q + 2 * S + 1] + arr[q + 3 * S + 1]) * 0.5
    const bz = (arr[q + 2 * S + 2] + arr[q + 3 * S + 2]) * 0.5
    maxLen = Math.max(maxLen, Math.hypot(bx - ax, by - ay, bz - az))
  }
  return { used: b.used, maxLen }
}

describe('Tire-track portal and short-teleport discontinuity guard', () => {
  it('flags physically unreachable single-frame jumps while preserving high-speed driving and hitches', () => {
    // 18 m portal jump at 15 m/s in one 60 Hz frame is a discontinuity
    expect(isEffectDiscontinuity(18 * 18, 15, 1 / 60)).toBe(true)
    // 10 m short portal jump at 15 m/s is also caught
    expect(isEffectDiscontinuity(10 * 10, 15, 1 / 60)).toBe(true)
    // Normal Buggy top-speed driving (102 m/s at 60 Hz = 1.7 m, at 20 Hz = 5.1 m) stays unbroken
    expect(isEffectDiscontinuity(1.7 * 1.7, 102, 1 / 60)).toBe(false)
    expect(isEffectDiscontinuity(5.1 * 5.1, 102, 1 / 20)).toBe(false)
    // Fast Jet flight (150 m/s at 30 Hz = 5.0 m) stays unbroken
    expect(isEffectDiscontinuity(5.0 * 5.0, 150, 1 / 30)).toBe(false)
    // Non-finite distances always reset
    expect(isEffectDiscontinuity(NaN, 15, 1 / 60)).toBe(true)
  })

  it('ends marks cleanly and resumes without stretched ribbons across an 18 m portal transit', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const systems: Array<{ update?(dt: number): void; dispose?(): void }> = []
    const game = {
      scene,
      camera,
      renderer: { toneMappingExposure: 1 },
      world: {},
      events: new EventTarget(),
      add(s: { update?(dt: number): void; dispose?(): void }) { systems.push(s) },
      remove(s: { update?(dt: number): void; dispose?(): void }) {
        const idx = systems.indexOf(s)
        if (idx >= 0) systems.splice(idx, 1)
      },
    } as unknown as Game

    const terrain = {
      size: 2048,
      heightAt: () => 0,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
      surfaceAt: () => 'grass',
      lookIndex: () => 2,
    } as unknown as Terrain

    const pos = new THREE.Vector3(0, 0.6, 0)
    const vel = { x: 0, y: 0, z: -15 }
    const wheelPoints = [
      new THREE.Vector3(-1, 0, -1),
      new THREE.Vector3(1, 0, -1),
      new THREE.Vector3(-1, 0, 1),
      new THREE.Vector3(1, 0, 1),
    ]
    const syncWheels = () => {
      wheelPoints[0].set(pos.x - 1, 0, pos.z - 1)
      wheelPoints[1].set(pos.x + 1, 0, pos.z - 1)
      wheelPoints[2].set(pos.x - 1, 0, pos.z + 1)
      wheelPoints[3].set(pos.x + 1, 0, pos.z + 1)
    }
    syncWheels()

    const vehicle = {
      kind: 'buggy',
      object: new THREE.Object3D(),
      body: { linvel: () => vel, translation: () => pos, rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }) },
      input: { x: 0, y: 1, z: 0, w: 0, brakes: false, special: false },
      colors: { primary: '#1e88e5', accent: '#4fc3f7' },
      wheelsGrounded: 4,
      zorbed: false,
      mass: 24,
      getWheelEffects: () => wheelPoints.map(pt => ({
        grounded: true,
        point: pt,
        normal: new THREE.Vector3(0, 1, 0),
        slip: 0.2,
        width: 0.45,
      })),
    }
    vehicle.object.position.copy(pos)

    const detach = attachVehicleEffects(game, terrain, vehicle as never, { local: true })
    try {
      const step = (dt: number) => {
        vehicle.object.position.copy(pos)
        syncWheels()
        for (const s of systems) s.update?.(dt)
      }

      // Drive forward 10 frames (2.5 m) to lay initial continuous tracks
      for (let i = 0; i < 10; i++) {
        pos.z -= 15 * (1 / 60)
        step(1 / 60)
      }
      const before = maxQuadLength(scene)
      expect(before.used).toBeGreaterThan(0)
      expect(before.maxLen).toBeLessThan(3)

      // Short 18 m Portal Gun jump (under old 30 m threshold!) and keep driving 10 more frames
      pos.x += 18
      pos.z += 6
      step(1 / 60)
      for (let i = 0; i < 10; i++) {
        pos.z -= 15 * (1 / 60)
        step(1 / 60)
      }
      const after = maxQuadLength(scene)
      expect(after.used).toBeGreaterThan(before.used)
      expect(after.maxLen).toBeLessThan(3)
    } finally {
      detach()
      for (const s of systems) s.dispose?.()
    }
  })
})
