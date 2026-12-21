/**
 * Zero-count WebGPU draw skip (#408) and inline TSL Fn() return hygiene (#775).
 *
 * Bugs caught:
 *  - Three.js r187 issuing `GPURenderPassEncoder.draw(0, ...)` or `drawIndexed(0, ...)`
 *    when a dynamic geometry has `drawRange.count === 0` (such as `groundcover-merged` with
 *    zero visible sectors or a pooled ribbon batch before `settle()`).
 *  - `MonumentSystem`'s `createArchitecturalSolidMaterial({ includeSunken: true })` emitting
 *    `THREE.TSL: Return statement used in an inline 'Fn()'` during shader compilation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { installEmptyDrawSkip, shouldSkipEmptyDraw } from '../../src/core/emptyDrawSkip'
import { createArchitecturalSolidMaterial } from '../../src/world/terrain/MonumentSystem'
import { buildStages } from '../lib/shaderScope'

describe('empty WebGPU draw skip (#408)', () => {
  it('skips 0-vertex and 0-instance direct draws while preserving positive, batched, and indirect draws', () => {
    expect(shouldSkipEmptyDraw({ getDrawParameters: () => ({ vertexCount: 0, instanceCount: 1 }) })).toBe(true)
    expect(shouldSkipEmptyDraw({ getDrawParameters: () => ({ vertexCount: 6, instanceCount: 0 }) })).toBe(true)
    expect(shouldSkipEmptyDraw({ getDrawParameters: () => ({ vertexCount: 3, instanceCount: 1 }) })).toBe(false)
    expect(shouldSkipEmptyDraw({ getDrawParameters: () => null })).toBe(false)
    expect(shouldSkipEmptyDraw({ object: { isBatchedMesh: true }, getDrawParameters: () => ({ vertexCount: 0, instanceCount: 1 }) })).toBe(false)
    expect(shouldSkipEmptyDraw({ getIndirect: () => ({}), getDrawParameters: () => ({ vertexCount: 0, instanceCount: 1 }) })).toBe(false)
  })

  it('wraps WebGPUBackend.draw once and drops empty draws without affecting non-empty draws', () => {
    const inner = vi.fn()
    const backend = { isWebGPUBackend: true, draw: inner }
    const renderer = { backend } as unknown as THREE.WebGPURenderer

    installEmptyDrawSkip(renderer)
    installEmptyDrawSkip(renderer) // idempotent

    backend.draw({ getDrawParameters: () => ({ vertexCount: 0, instanceCount: 1 }) } as never, {})
    backend.draw({ getDrawParameters: () => ({ vertexCount: 12, instanceCount: 0 }) } as never, {})
    expect(inner).not.toHaveBeenCalled()

    const live = { getDrawParameters: () => ({ vertexCount: 6, instanceCount: 1 }) }
    const info = { render: { drawCalls: 0 } }
    backend.draw(live as never, info)
    expect(inner).toHaveBeenCalledTimes(1)
    expect(inner).toHaveBeenCalledWith(live, info)
  })
})

describe('architectural-solid inline Fn() return hygiene (#408, #775)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('compiles wet (includeSunken: true) and dry architectural materials with zero inline Fn() return warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const includeSunken of [true, false]) {
      const material = createArchitecturalSolidMaterial({ includeSunken })
      const geom = new THREE.BoxGeometry()
      const count = geom.getAttribute('position').count
      geom.setAttribute('surf', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
      geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
      const mesh = new THREE.Mesh(geom, material)
      try {
        buildStages(mesh, THREE.WGSLNodeBuilder)
        buildStages(mesh, THREE.GLSLNodeBuilder)
      } finally {
        geom.dispose()
        material.dispose()
      }
    }
    const inlineReturnWarns = warnSpy.mock.calls
      .map(args => args.map(String).join(' '))
      .filter(msg => msg.includes("Return statement used in an inline 'Fn()'"))
    expect(inlineReturnWarns).toEqual([])
  })
})
