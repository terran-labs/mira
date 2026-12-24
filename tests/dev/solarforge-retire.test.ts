import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { freeRetired, RETIRE_FRAMES, type RetireRenderer } from '../../src/core/retire'
import { buggyShape } from '../../src/dev/vehicleLab/exhibits/buggyShape'

function flushRetired(): void {
  const renderer: RetireRenderer = { _objects: { _renderObjects: new Set() } }
  for (let i = 0; i < RETIRE_FRAMES + 1; i++) freeRetired(renderer)
}

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse(o => { if (o instanceof THREE.Mesh) out.push(o) })
  return out
}

describe('SolarForge and Vehicle Lab retire detached WebGPU meshes', () => {
  it('retires replaced and disposed meshes in buggyShape regenerate and dispose', async () => {
    const prevDoc = globalThis.document
    const prevWin = globalThis.window
    const prevLoc = globalThis.location
    const prevHistory = globalThis.history
    const fakeEl = { style: { cssText: '' }, textContent: '', remove() {} }
    const fakeWin = {} as Record<string, unknown>
    fakeWin.parent = fakeWin
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWin })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        createElement: () => fakeEl,
        body: { append() {} },
        querySelectorAll: () => [],
      },
    })
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: { href: 'http://127.0.0.1/vehicle-lab.html?vehicle=buggy-shape', search: '?vehicle=buggy-shape' },
    })
    Object.defineProperty(globalThis, 'history', {
      configurable: true,
      value: { replaceState() {} },
    })
    try {
      const [info] = await buggyShape.designs()
      const model = await buggyShape.build(info, {} as never)
      const firstMeshes = collectMeshes(model.object)
      expect(firstMeshes.length).toBeGreaterThan(0)
      const disposedFirst = new Set<THREE.Object3D>()
      for (const m of firstMeshes) m.addEventListener('dispose', () => disposedFirst.add(m))

      // Trigger LOD regenerate (replaces meshes while keeping shared preview materials)
      model.setLod?.(1)
      flushRetired()
      for (const m of firstMeshes) expect(disposedFirst.has(m)).toBe(true)

      // Trigger final dispose
      const secondMeshes = collectMeshes(model.object)
      expect(secondMeshes.length).toBeGreaterThan(0)
      const disposedSecond = new Set<THREE.Object3D>()
      for (const m of secondMeshes) m.addEventListener('dispose', () => disposedSecond.add(m))

      model.dispose?.()
      flushRetired()
      for (const m of secondMeshes) expect(disposedSecond.has(m)).toBe(true)
    } finally {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc })
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWin })
      Object.defineProperty(globalThis, 'location', { configurable: true, value: prevLoc })
      Object.defineProperty(globalThis, 'history', { configurable: true, value: prevHistory })
    }
  })
})
