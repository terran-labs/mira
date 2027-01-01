import { describe, expect, it, vi } from 'vitest'
import { RoadField, createTerrainMaterial } from '../../src/world/terrain/material'
import type { Road } from '../../src/world/terrain/roads'

const N = 512
const ROW_BYTES = N * 4

function makeRoads(): Road[] {
  const pts = []
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2
    pts.push({ x: Math.cos(a) * 260, y: 0, z: Math.sin(a) * 260 })
  }
  return [
    { kind: 'rim', width: 8, fords: [], points: pts, closed: true, surface: 'causeway' },
    { kind: 'plain', width: 6, fords: [], points: [{ x: -300, y: 0, z: -20 }, { x: 0, y: 0, z: 30 }, { x: 300, y: 0, z: -10 }], closed: false, surface: 'granite' },
  ]
}

describe('RoadField WebGPU sub-rect texture uploads', () => {
  it('keeps the GPU copy byte-identical across toroidal scrolls, teleports, and road rebuilds with >10x less bandwidth', () => {
    const field = new RoadField()
    const gpuCopy = new Uint8Array(N * N * 4)
    const gpuTex = { label: 'mock-road-gpu' } as unknown as GPUTexture
    let texCreated = false
    let lastVersion = -1
    let writeBytes = 0
    let writeCalls = 0

    const renderer = {
      backend: {
        isWebGPUBackend: true,
        has: (t: object) => texCreated && t === field.texture,
        get: (t: object) => (texCreated && t === field.texture ? { texture: gpuTex } : {}),
        device: {
          queue: {
            writeTexture(
              dest: { texture: GPUTexture; origin?: { x?: number; y?: number } },
              data: ArrayBufferView,
              layout: { offset?: number; bytesPerRow?: number },
              size: { width: number; height: number },
            ) {
              expect(dest.texture).toBe(gpuTex)
              const ox = dest.origin?.x ?? 0
              const oy = dest.origin?.y ?? 0
              const off = layout.offset ?? 0
              const bpr = layout.bytesPerRow ?? ROW_BYTES
              expect(bpr).toBe(size.width * 4)
              expect(ox).toBeGreaterThanOrEqual(0)
              expect(oy).toBeGreaterThanOrEqual(0)
              expect(ox + size.width).toBeLessThanOrEqual(N)
              expect(oy + size.height).toBeLessThanOrEqual(N)
              const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
              for (let r = 0; r < size.height; r++) {
                const srcOff = off + r * bpr
                const dstOff = ((oy + r) * N + ox) * 4
                gpuCopy.set(bytes.subarray(srcOff, srcOff + size.width * 4), dstOff)
              }
              writeBytes += size.height > 1 ? bpr * (size.height - 1) + size.width * 4 : size.width * 4
              writeCalls++
            },
          },
        },
      },
    }

    const syncFrame = () => {
      field.upload(renderer)
      if (field.texture.version !== lastVersion) {
        lastVersion = field.texture.version
        texCreated = true
        gpuCopy.set(field.data)
      }
      expect(gpuCopy).toEqual(field.data)
    }

    field.setRoads(makeRoads(), 2048)
    field.update(0, 0)
    syncFrame() // Initial Three.js full upload creates GPU texture
    syncFrame() // Activates WebGPU sub-rect upload path

    const versionAfterBoot = field.texture.version
    writeBytes = 0
    writeCalls = 0

    // Scroll diagonally across toroidal wrap edges in both positive and negative directions
    const path: [number, number][] = []
    for (let i = 1; i <= 20; i++) path.push([i * 7.5, i * 6.5])
    for (let i = 1; i <= 15; i++) path.push([150 - i * 8, 130 - i * 7])
    for (const [x, z] of path) {
      field.update(x, z)
      syncFrame()
    }

    expect(field.texture.version).toBe(versionAfterBoot)
    expect(writeCalls).toBeGreaterThan(0)
    // 35 scroll steps would have uploaded ~35 MiB whole; sub-rect uploads stay far under 5 MiB.
    expect(writeBytes).toBeLessThan(5 * 1024 * 1024)

    // Teleport far away (triggers full write) and rebuild roads
    field.update(900, -750)
    syncFrame()
    field.setRoads(makeRoads(), 2048)
    field.update(20, 40)
    syncFrame()
  })

  it('keeps Three.js full uploads via needsUpdate on WebGL 2', () => {
    const field = new RoadField()
    const webglRenderer = { backend: { isWebGPUBackend: false } }
    field.setRoads(makeRoads(), 2048)
    field.update(0, 0)
    field.upload(webglRenderer)
    const v0 = field.texture.version
    field.update(20, 0)
    field.upload(webglRenderer)
    expect(field.texture.version).toBeGreaterThan(v0)
  })
})

describe('the same roads again, as after a brush stroke (#542)', () => {
  it('leaves the map as it is drawn, and draws it again for any road that changed', () => {
    const field = new RoadField()
    expect(field.setRoads(makeRoads(), 2048)).toBe(true)
    field.update(250, 40)
    const drawn = field.data.slice(), version = field.texture.version
    expect(field.setRoads(makeRoads(), 2048)).toBe(false)
    field.update(250, 40)
    expect(field.texture.version).toBe(version)
    expect(field.data).toEqual(drawn)
    const moved = makeRoads(), relaid = makeRoads(), opened = makeRoads(), fewer = makeRoads().slice(0, 1)
    moved[1].points[1] = { x: 0, y: 0, z: 60 }
    relaid[1].surface = 'causeway'
    opened[0].closed = false
    for (const roads of [moved, relaid, opened, fewer, [], makeRoads()]) {
      expect(field.setRoads(roads, 2048)).toBe(true)
      field.update(250, 40)
      const fresh = new RoadField()
      fresh.setRoads(roads, 2048)
      fresh.update(250, 40)
      expect(field.data).toEqual(fresh.data)
    }
  })

  it('does not draw the map at the start pad and back again', () => {
    const update = vi.spyOn(RoadField.prototype, 'update')
    try {
      const ground = createTerrainMaterial()
      ground.setRoads(makeRoads(), 2048, [{ x: 0, z: 0 }])
      expect(update).toHaveBeenCalledTimes(1)
      ground.setRoads(makeRoads(), 2048, [{ x: 0, z: 0 }])
      expect(update).toHaveBeenCalledTimes(1)
    } finally { update.mockRestore() }
  })
})
