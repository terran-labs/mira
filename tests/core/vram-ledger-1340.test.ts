import { describe, expect, it } from 'vitest'
import { BufferGeometry, Float32BufferAttribute, RenderTarget, StorageBufferAttribute, Texture } from 'three/webgpu'
import { createVramLedger } from '../../src/core/vramLedger'
import { releaseVehicleGeometry, retainVehicleGeometry } from '../../src/vehicles/skins/geometryLifetime'
import { createSkyShade } from '../../src/world/weather/skyShade'

describe('GPU allocation lifetimes', () => {
  it('skips even the allocation arguments while disabled', () => {
    const ledger = createVramLedger(false)
    let calls = 0
    ledger?.track(new Texture(), 'unused', ++calls)
    expect(calls).toBe(0)
  })

  it('releases world textures and shared vehicle buffers after their last user leaves', () => {
    const ledger = createVramLedger(true)!
    const start = ledger.beginScope()
    for (const size of [256, 512]) {
      const shade = createSkyShade({ size }, { heights() { throw new Error('No sweep expected') } })
      ledger.track(shade.texture, 'sky', shade.texture.image.data!.byteLength)
      const position = new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
      const geometry = new BufferGeometry().setAttribute('position', position)
      retainVehicleGeometry(geometry)
      retainVehicleGeometry(geometry)
      ledger.track(geometry, 'body', position.array.byteLength)
      releaseVehicleGeometry(geometry)
      shade.dispose()
      expect(ledger.endScope(start).leakedBytes()).toBe(position.array.byteLength)
      releaseVehicleGeometry(geometry)
    }
    expect(ledger.endScope(start).leakedEntries()).toEqual([])
    expect(ledger.endScope(start).leakedBytes()).toBe(0)
  })

  it('distinguishes successive viewport allocations on the same render target', () => {
    const ledger = createVramLedger(true)!
    const target = new RenderTarget(8, 4, { depthBuffer: false })
    ledger.track(target, 'old', 128)
    const start = ledger.beginScope()
    target.setSize(4, 8)
    ledger.track(target, 'resized', 128)
    ledger.track(target, 'duplicate', 128)
    const snapshot = ledger.endScope(start)
    target.dispose()
    target.dispose()
    expect(snapshot.leakedEntries()).toEqual([{ kind: 'RenderTarget', label: 'resized', bytes: 128 }])
    expect(ledger.endScope(start).leakedBytes()).toBe(0)
  })

  it('reports exact survivors in overlapping scopes without counting older allocations', () => {
    const ledger = createVramLedger(true)!
    const old = new Texture(), texture = new Texture()
    const buffer = new StorageBufferAttribute(new Float32Array(8), 4)
    ledger.track(old, 'persistent', 4096)
    const outer = ledger.beginScope()
    ledger.track(texture, 'albedo', 256)
    const inner = ledger.beginScope()
    ledger.track(buffer, 'instances', buffer.array.byteLength)
    expect(ledger.endScope(inner).leakedBytes()).toBe(32)
    expect(ledger.endScope(outer).leakedBytes()).toBe(288)
    expect(ledger.endScope(outer).leakedEntries()).toEqual([
      { kind: 'Texture', label: 'albedo', bytes: 256 },
      { kind: 'StorageBufferAttribute', label: 'instances', bytes: 32 },
    ])
    texture.dispose()
    buffer.dispose()
    expect(ledger.endScope(outer).leakedBytes()).toBe(0)
    old.dispose()
  })
})
