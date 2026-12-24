/**
 * Detached meshes wearing shared materials must be retired so Three.js WebGPU frees their
 * RenderObjects and uniform buffers instead of accumulating them across world switches.
 *
 * Covers the three unbounded detached RenderObject leaks isolated by the 5-cycle WebGPU probe:
 *  1. SolarTonneau.setEnabled(false) and dispose() (src/vehicles/cyber/solarTonneau.ts)
 *  2. ConiferForest.unbake() and dispose() (src/world/terrain/conifers/coniferForest.ts)
 *  3. CreatureShieldVisual.dispose() (src/world/creatures/shieldVisual.ts)
 */
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { RETIRE_FRAMES, freeRetired, retiredCounts, type RetireRenderer } from '../../src/core/retire'
import { SolarTonneau, coverFrame } from '../../src/vehicles/cyber/solarTonneau'
import { acquireZorbShieldShared, releaseZorbShieldShared } from '../../src/vehicles/zorb'
import { CreatureShieldVisual } from '../../src/world/creatures/shieldVisual'
import { ConiferForest } from '../../src/world/terrain/conifers/coniferForest'

function drainRetired(): void {
  const emptyRenderer: RetireRenderer = { _objects: { _renderObjects: new Set() } }
  for (let i = 0; i <= RETIRE_FRAMES + 1; i++) freeRetired(emptyRenderer)
}

describe('WebGPU detached RenderObject teardown', () => {
  it('disposes SolarTonneau InstancedMeshes and retires dropped meshes on disable and dispose', () => {
    drainRetired()
    const scene = new THREE.Scene()
    const sharedMat = new THREE.MeshStandardNodeMaterial()
    const tonneau = new SolarTonneau(coverFrame(true), 0, {
      frame: sharedMat,
      cell: sharedMat,
      tonneau: sharedMat,
      liner: sharedMat,
      strut: sharedMat,
    })
    scene.add(tonneau.object)
    tonneau.setEnabled(true)

    const collectMeshes = (): THREE.Mesh[] => {
      const out: THREE.Mesh[] = []
      tonneau.object.traverse(o => { if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh) })
      return out
    }

    const firstMeshes = collectMeshes()
    expect(firstMeshes.length).toBe(6)
    const firstInstanced = firstMeshes.filter(m => m instanceof THREE.InstancedMesh)
    expect(firstInstanced.length).toBe(4)
    const firstPlain = firstMeshes.filter(m => !(m instanceof THREE.InstancedMesh))
    expect(firstPlain.length).toBe(2)

    const instDisposeSpies = firstInstanced.map(m => vi.spyOn(m, 'dispose'))
    const plainDisposeEvents = new Set<string>()
    for (const m of firstPlain) {
      m.addEventListener('dispose', () => { plainDisposeEvents.add(m.name) })
    }

    // Disabling must dispose all 4 InstancedMeshes immediately and retire the 2 plain meshes.
    tonneau.setEnabled(false)
    for (const spy of instDisposeSpies) expect(spy).toHaveBeenCalledTimes(1)
    expect(retiredCounts().pending).toBeGreaterThanOrEqual(6)
    drainRetired()
    expect(plainDisposeEvents).toEqual(new Set(['cyber-solar-vault', 'cyber-solar-housing']))

    // Re-enabling and disposing must also dispose InstancedMeshes and retire the whole subtree.
    tonneau.setEnabled(true)
    const secondMeshes = collectMeshes()
    const secondDisposeEvents = new Set<string>()
    for (const m of secondMeshes) {
      m.addEventListener('dispose', () => { secondDisposeEvents.add(m.name) })
    }

    tonneau.dispose()
    expect(tonneau.object.parent).toBeNull()
    expect(retiredCounts().pending).toBeGreaterThan(0)
    drainRetired()
    expect(secondDisposeEvents).toEqual(new Set([
      'cyber-solar-frame',
      'cyber-solar-cells',
      'cyber-solar-cover',
      'cyber-solar-struts',
      'cyber-solar-vault',
      'cyber-solar-housing',
    ]))
    expect(retiredCounts().pending).toBe(0)

    // Repeat dispose is a safe no-op.
    tonneau.dispose()
    expect(retiredCounts().pending).toBe(0)
    sharedMat.dispose()
  })

  it('retires ConiferForest impostor mesh cleanly on unbake() and dispose() with safe idempotency', () => {
    drainRetired()
    const scene = new THREE.Scene()
    const atlas = new THREE.DataTexture(new Uint8Array([40, 80, 40, 255]), 1, 1)
    const material = new THREE.MeshStandardNodeMaterial({ map: atlas })
    const forest = new ConiferForest(
      [{ x: 0, y: 0, z: 0, yaw: 0, girth: 1, height: 1, tint: 1, variant: 0 }],
      2048,
      material,
      false,
    )
    scene.add(forest.group)

    const mockRenderer = {
      autoClear: true,
      getRenderTarget: () => null,
      getClearColor: (target: THREE.Color) => target.setHex(0),
      getClearAlpha: () => 1,
      setClearColor: () => {},
      setRenderTarget: () => {},
      render: () => {},
    } as unknown as THREE.WebGPURenderer

    // Bake -> unbake retires the impostor mesh once.
    forest.bake(mockRenderer, 16)
    const firstImpostor = forest.group.getObjectByName('Conifer impostors') as THREE.Mesh
    expect(firstImpostor).toBeDefined()
    let firstDisposed = 0
    firstImpostor.addEventListener('dispose', () => { firstDisposed++ })

    forest.unbake()
    expect(forest.baked).toBe(false)
    expect(firstImpostor.parent).toBeNull()
    expect(retiredCounts().pending).toBeGreaterThanOrEqual(1)
    // Calling unbake() again is a no-op.
    const pendingAfterFirstUnbake = retiredCounts().pending
    forest.unbake()
    expect(retiredCounts().pending).toBe(pendingAfterFirstUnbake)
    drainRetired()
    expect(firstDisposed).toBe(1)

    // Re-bake -> dispose retires the impostor mesh and is idempotent on repeat dispose.
    forest.bake(mockRenderer, 16)
    const secondImpostor = forest.group.getObjectByName('Conifer impostors') as THREE.Mesh
    expect(secondImpostor).toBeDefined()
    let secondDisposed = 0
    secondImpostor.addEventListener('dispose', () => { secondDisposed++ })

    forest.dispose()
    expect(forest.group.parent).toBeNull()
    expect(forest.baked).toBe(false)
    drainRetired()
    expect(secondDisposed).toBe(1)
    expect(retiredCounts().pending).toBe(0)

    forest.dispose()
    expect(retiredCounts().pending).toBe(0)
    material.dispose()
    atlas.dispose()
  })

  it('retires both CreatureShieldVisual halves on dispose() without disposing a live shared Zorb material', () => {
    drainRetired()
    const scene = new THREE.Scene()
    const playerLease = acquireZorbShieldShared()
    const visual = new CreatureShieldVisual(scene)

    let meshDisposed = 0
    let beyondDisposed = 0
    visual.mesh.addEventListener('dispose', () => { meshDisposed++ })
    visual.beyond.addEventListener('dispose', () => { beyondDisposed++ })

    visual.dispose()
    expect(visual.mesh.parent).toBeNull()
    expect(visual.beyond.parent).toBeNull()
    expect(retiredCounts().pending).toBeGreaterThanOrEqual(2)

    // Repeat dispose is a safe no-op and must not queue duplicate retirements.
    const pendingOnce = retiredCounts().pending
    visual.dispose()
    expect(retiredCounts().pending).toBe(pendingOnce)

    drainRetired()
    expect(meshDisposed).toBe(1)
    expect(beyondDisposed).toBe(1)
    expect(retiredCounts().pending).toBe(0)

    // Shared Zorb shield material remains alive for the player's active lease.
    const verifyLease = acquireZorbShieldShared()
    expect(verifyLease.shield).toBe(playerLease.shield)
    releaseZorbShieldShared()
    releaseZorbShieldShared()
  })
})
