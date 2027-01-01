// The puddle map sent to the GPU as changed squares on WebGPU (src/world/terrain/vegBlend.ts
// PuddleField.upload). Bugs it catches: a square that changed left unsent (stale shade on the
// ground), a square written from the wrong texels or to the wrong place, the whole map sent
// every pass again, and WebGL losing its full uploads.
import { describe, expect, it } from 'vitest'
import { PUDDLE_N, PuddleField } from '../../src/world/terrain/vegBlend'

/** Plants on a jittered grid, as a meadow: a few thousand, fixed for the test. */
const plants: [number, number, number, number][] = []
let seed = 7
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
for (let x = -60; x < 140; x += 1.3) for (let z = -60; z < 60; z += 1.3) plants.push([x + rand(), z + rand(), 0.6 + rand() * 0.8, 0.2 + rand() * 0.8])

/** One pass centred on (x, z), as the ground cover runs it. */
function pass(field: PuddleField, x: number, z: number): void {
  field.begin(x, z)
  for (const [px, pz, scale, weight] of plants) field.splat(px, pz, scale, weight)
  field.end()
}

/** The GPU's copy of the map, kept as the renderer keeps it: three's whole map on a version change, and `upload`'s squares. */
function gpuMirror(field: PuddleField) {
  const gpu = new Uint8Array(PUDDLE_N * PUDDLE_N), texture = {} as GPUTexture
  let version = -1, made = false, written = 0, writes = 0, full = 0
  const renderer = {
    backend: {
      isWebGPUBackend: true,
      has: () => made,
      get: () => ({ texture }),
      device: {
        queue: {
          writeTexture(dest: { texture: GPUTexture; origin: { x: number; y: number } }, data: Uint8Array, layout: { bytesPerRow: number }, size: { width: number; height: number }) {
            expect(dest.texture).toBe(texture)
            expect(layout.bytesPerRow).toBe(size.width)
            expect(dest.origin.x + size.width).toBeLessThanOrEqual(PUDDLE_N)
            expect(dest.origin.y + size.height).toBeLessThanOrEqual(PUDDLE_N)
            for (let y = 0; y < size.height; y++) gpu.set(data.subarray(y * size.width, (y + 1) * size.width), (dest.origin.y + y) * PUDDLE_N + dest.origin.x)
            written += size.width * size.height; writes++
          },
        },
      },
    },
  }
  /** One frame: the render update first, then three binds the texture. */
  const frame = () => {
    field.upload(renderer)
    if (field.texture.version !== version) { version = field.texture.version; gpu.set(field.data); full++; made = true }
  }
  return { gpu, frame, stats: () => ({ written, writes, full }) }
}

describe('puddle map uploads', () => {
  it('keeps the last whole map while a dense meadow is still being shaded', () => {
    const field = new PuddleField(), mirror = gpuMirror(field)
    pass(field, 0, 0)
    mirror.frame()
    const complete = mirror.gpu.slice()
    field.begin(4, 0)
    field.splat(4, 0, 1, 1)
    mirror.frame()
    expect(Buffer.compare(field.data, complete)).toBe(0)
    expect(Buffer.compare(mirror.gpu, complete)).toBe(0)
    field.splat(8, 0, 1, 1)
    field.end()
    mirror.frame()
    expect(field.valueAt(4, 0)).toBeGreaterThan(0)
    expect(field.valueAt(8, 0)).toBeGreaterThan(0)
    expect(Buffer.compare(mirror.gpu, field.data)).toBe(0)
  })

  it('leaves the GPU holding exactly the map after every pass, writing only what changed', () => {
    const field = new PuddleField(), mirror = gpuMirror(field)
    const same = () => expect(Buffer.compare(Buffer.from(mirror.gpu), Buffer.from(field.data))).toBe(0)
    mirror.frame(); same()
    let passes = 0
    // Drive east, then turn north, a pass every 1.6 m as the cover runs them, a frame or two each.
    for (let x = 0; x < 60; x += 1.6) { pass(field, x, 0); passes++; mirror.frame(); same(); mirror.frame(); same() }
    for (let z = 0; z < 30; z += 1.6) { pass(field, 60, z); passes++; mirror.frame(); same() }
    // A pass that draws nothing (out where nothing grows), then back among the plants.
    pass(field, 1000, 1000); mirror.frame(); same()
    pass(field, 60, 30); mirror.frame(); same()
    // A pass at the same place changes nothing and writes nothing.
    const before = mirror.stats().writes
    pass(field, 60, 30); mirror.frame(); same()
    expect(mirror.stats().writes).toBe(before)
    const { written, full } = mirror.stats()
    // Three sent the map when it made the texture and for the first pass; every later pass went as squares.
    expect(full).toBe(2)
    expect(written).toBeGreaterThan(0)
    expect(written).toBeLessThan(passes * PUDDLE_N * PUDDLE_N / 2)
  })

  it('leaves WebGL to three, which sends the whole map after every pass that drew', () => {
    const field = new PuddleField()
    field.upload({ backend: { isWebGPUBackend: false } })
    const v0 = field.texture.version
    pass(field, 0, 0)
    expect(field.texture.version).toBeGreaterThan(v0)
    const v1 = field.texture.version
    field.upload({ backend: { isWebGPUBackend: false } })
    pass(field, 1.6, 0)
    expect(field.texture.version).toBeGreaterThan(v1)
  })
})
