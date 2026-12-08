import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { postOn } from '../../src/fx/post/params'
import { ScorchMarks } from '../../src/weapons/impact/ScorchMarks'
import { warmGear, warmStats } from '../../src/weapons/warm'
import { attachWaterHalf, resetWaterSplitSurface, setWaterSplitSurface } from '../../src/world/water/sideOfSurface'

it('submits both empty scorch meshes behind cover and restores the sleeping impact pool', async () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let warm!: System
  const game = { scene, camera, add(s: System) { warm = s }, remove(s: System) { s.dispose?.() } } as unknown as Game
  setWaterSplitSurface(true, 0, true)
  const marks = new ScorchMarks()
  scene.add(marks.mesh)
  const release = warmGear(game, [], undefined, () => [marks.mesh])
  try {
    const endpoints = [marks.mesh, marks.beyond]
    const draw = () => {
      for (const mesh of endpoints) {
        const renderer = {} as Parameters<typeof mesh.onBeforeRender>[0]
        mesh.onBeforeRender(renderer, scene, camera, mesh.geometry, mesh.material as THREE.Material, new THREE.Group())
        expect(mesh.visible).toBe(true)
        expect(mesh.count).toBeGreaterThan(0)
      }
    }
    const visible = endpoints.map(mesh => mesh.visible)
    await warm.warmCovered!({ yieldFrame: async () => {}, draw })
    expect(endpoints.map(mesh => mesh.count)).toEqual([0, 0])
    expect(endpoints.map(mesh => mesh.visible)).toEqual(visible)
    expect(() => warm.drawCoveredGear!(() => { draw(); throw Error('draw interrupted') })).toThrow('draw interrupted')
    expect(endpoints.map(mesh => mesh.count)).toEqual([0, 0])
    expect(endpoints.map(mesh => mesh.visible)).toEqual(visible)

    marks.emit(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), 1, 1, new THREE.Color(), 1, 0)
    expect(marks.mesh.visible).toBe(true)
    expect(endpoints.map(mesh => mesh.count)).toEqual([1, 1])
    warm.drawCoveredGear!(draw)
    expect(endpoints.map(mesh => mesh.count)).toEqual([1, 1])
    marks.update(2)
    expect(marks.mesh.visible).toBe(false)
    expect(endpoints.map(mesh => mesh.count)).toEqual([0, 0])
  } finally {
    release(); marks.dispose(); resetWaterSplitSurface()
  }
})

it('keeps a far-side batch dormant when gear warms in a world without water', () => {
  const scene = new THREE.Scene()
  let warm!: System
  const game = { scene, camera: new THREE.PerspectiveCamera(), add(s: System) { warm = s }, remove(s: System) { s.dispose?.() } } as unknown as Game
  const near = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial())
  const far = new THREE.Mesh(near.geometry, near.material)
  setWaterSplitSurface(false, 0, false)
  const detach = attachWaterHalf(near, far, 1)
  const release = warmGear(game, [], undefined, () => [near, far])
  try {
    warm.drawCoveredMinimal!(() => {
      expect(near.visible).toBe(true)
      expect(far.visible).toBe(false)
    })
    setWaterSplitSurface(true, 0, true)
    warm.drawCoveredMinimal!(() => expect(far.visible).toBe(true))
  } finally {
    release(); detach(); resetWaterSplitSurface(); near.geometry.dispose(); near.material.dispose()
  }
})

it('keeps gear warm draws behind cover after a post effect change and releases the registration', async () => {
  const scene = new THREE.Scene(), systems: System[] = []
  const original = postOn.value
  const game = {
    scene, camera: new THREE.PerspectiveCamera(),
    add(system: System) { systems.push(system); return system },
    remove(system: System) { systems.splice(systems.indexOf(system), 1); system.dispose?.() },
  } as unknown as Game
  const geometry = new THREE.PlaneGeometry(), material = new THREE.MeshBasicMaterial()
  const release = warmGear(game, [[geometry, material]])
  try {
    const draw = () => {
      const real: THREE.Mesh[] = []
      scene.traverse(o => { if (o instanceof THREE.Mesh) real.push(o) })
      expect(real.map(mesh => [mesh.geometry, mesh.material])).toEqual([[geometry, material]])
    }
    await systems[0].warmCovered!({ yieldFrame: async () => {}, draw })
    expect(warmStats(game)?.left).toBe(0)
    params.set('post.on', !original)
    systems[0].update?.(1 / 60, 0)
    systems[0].prepareWorldDraw?.()
    expect(scene.children).toHaveLength(0)
    await systems[0].warmClimbLooks!({ yieldFrame: async () => {}, draw })
    expect(scene.children).toHaveLength(0)
    release()
    expect(warmStats(game)).toBeNull()
    expect(scene.children).toHaveLength(0)
    expect(systems).toHaveLength(0)
    params.set('post.on', original)
    expect(scene.children).toHaveLength(0)
  } finally {
    release(); params.set('post.on', original); geometry.dispose(); material.dispose()
  }
})
