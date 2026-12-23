import { describe, expect, it } from 'vitest'
import { SWISH_CELL, SWISH_N, SwishField, coverSwishHold, type Footprint } from '../../src/world/terrain/swish'

// A buggy-sized footprint heading +x (east).
const buggy = (x: number, z: number, px = x, pz = z): Footprint => ({ x, z, px, pz, fx: 1, fz: 0, halfLength: 1.5, halfWidth: 1.05, w: 1 })
const RISE = 3, HOLD = coverSwishHold.value, DT = 1 / 60

/** Drive a buggy east from x0 to x1 at 10 m/s along z = 0, the camera following. */
function drive(field: SwishField, x0: number, x1: number): void {
  for (let x = x0; x < x1; x += 10 * DT) field.update(DT, x, 0, [buggy(x + 10 * DT, 0, x, 0)], 1, RISE)
}

describe('wheel tracks through the grass', () => {
  it.each([[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [0, 1, -1]])(
    'parts both sides along travel (%i, %i) with heading sign %i',
    (dx, dz, gear) => {
      const field = new SwishField()
      for (let step = 1; step <= 48; step++) {
        const t = step / 8
        const p = buggy(dx * t, dz * t, dx * (t - 0.125), dz * (t - 0.125))
        p.fx = dx * gear
        p.fz = dz * gear
        field.update(DT, p.x, p.z, [p], 1, RISE)
        for (const offset of [-0.75, 0, 0.75]) {
          const x = 3 * dx - offset * dz, z = 3 * dz + offset * dx
          if (field.bendAt(x, z) < 0.05) continue
          const push = field.pushAt(x, z)
          expect(push.x * dx + push.z * dz).toBeGreaterThan(0)
          if (offset) expect(offset * (push.z * dx - push.x * dz)).toBeGreaterThan(0)
        }
      }
    },
  )
  it('preserves the track direction across a recovered neighbour', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    field.update(HOLD + RISE * 0.55, 6, 0, [], 0, RISE)
    const inside = field.pushAt(3, 0.25), outside = field.pushAt(3, 0.75)
    expect(Math.hypot(inside.x, inside.z)).toBeGreaterThan(0)
    expect(outside).toEqual({ x: 0, z: 0 })
    const x = (inside.x + outside.x) / 2, z = (inside.z + outside.z) / 2
    expect(Math.atan2(z, x)).toBeCloseTo(Math.atan2(inside.z, inside.x))
  })
  it('leaves the grass lying in the track, then lets it rise without bouncing back', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    expect(field.bendAt(3, 0)).toBe(1)
    // Watch the cell after the buggy has gone on: it never rises then falls again.
    let last = field.bendAt(3, 0), frames = 0
    while (field.bendAt(3, 0) > 0 && frames < 60 * 20) {
      field.update(DT, 6, 0, [], 0, RISE); frames++
      const now = field.bendAt(3, 0)
      expect(now).toBeLessThanOrEqual(last)
      last = now
    }
    // Up within the hold and the rise time it was given, give or take a frame.
    expect(frames / 60).toBeLessThanOrEqual(HOLD + RISE + 2 * DT)
    expect(frames / 60).toBeGreaterThan(RISE)
  })
  it('leaves an unbroken track behind a fast vehicle', () => {
    const field = new SwishField()
    // 30 m/s: 0.5 m a frame, a cell a frame.
    for (let x = 0; x < 15; x += 0.5) field.update(DT, x, 0, [buggy(x + 0.5, 0, x, 0)], 1, RISE)
    for (let x = 1; x < 14; x += SWISH_CELL) expect(field.bendAt(x, 0)).toBeGreaterThan(0.9)
  })
  // Bug this catches: grass in a track pointing at the vehicle that has just driven over it.
  it('parts the track forward and outward', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    // Behind it, in the track it has left.
    const middle = field.pushAt(3.1, 0.1), left = field.pushAt(3.1, -0.8), right = field.pushAt(3.1, 0.8)
    expect(middle.x).toBeGreaterThan(0.5); expect(Math.abs(middle.z)).toBeLessThan(0.3)
    expect(left.z).toBeLessThan(0); expect(right.z).toBeGreaterThan(0)
    expect(left.x).toBeGreaterThan(0); expect(right.x).toBeGreaterThan(0)
    // Under its nose, where it has not yet passed.
    const ahead = field.pushAt(7.1, 0.1)
    expect(field.bendAt(7.1, 0.1)).toBeGreaterThan(0)
    expect(ahead.x).toBeGreaterThan(0)
  })
  // Bug this catches: a whole footprint laid the wrong way on the first frame after a pause,
  // when the drawn position steps back a few centimetres.
  it('keeps the lay of a track when the vehicle steps back for one frame', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    const before = field.pushAt(5.1, 0.1)
    field.update(DT, 6, 0, [buggy(5.95, 0, 6, 0)], 1, RISE)
    const after = field.pushAt(5.1, 0.1)
    expect(before.x).toBeGreaterThan(0.5)
    expect(after.x).toBeGreaterThan(0.5)
  })
  it('does not bend grass beside the track', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    expect(field.bendAt(3, 2)).toBe(0); expect(field.bendAt(3, -2)).toBe(0)
  })
  it('forgets tracks the camera has left behind, so the map never shows them repeated', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    // Out of the window and back, in no time at all: the old track was cleared on the way.
    field.update(0, 6 + SWISH_N * SWISH_CELL, 0, [], 0, RISE)
    field.update(0, 6, 0, [], 0, RISE)
    expect(field.bendAt(3, 0)).toBe(0)
  })
  it('keeps the track unbroken on a slow frame', () => {
    const field = new SwishField()
    // Five frames a second at 25 m/s: 5 m a frame.
    for (let x = 0; x < 15; x += 5) field.update(0.2, x, 0, [buggy(x + 5, 0, x, 0)], 1, RISE)
    for (let x = 1; x < 14; x += SWISH_CELL) expect(field.bendAt(x, 0)).toBeGreaterThan(0.5)
  })
  it('stamps nothing for a teleport, only where it lands', () => {
    const field = new SwishField()
    field.update(DT, 10, 0, [buggy(10, 0, -10, 0)], 1, RISE)
    expect(field.bendAt(10, 0)).toBe(1); expect(field.bendAt(0, 0)).toBe(0)
  })
})

describe('track map uploads', () => {
  /**
   * The GPU's copy of the map, kept the way the renderer keeps it: three uploads the whole map
   * whenever the texture's version moves, and `upload` writes rows into it directly.
   */
  function gpuMirror(field: SwishField) {
    const gpu = new Uint8Array(field.data.length)
    let version = -1, made = false, rowBytes = 0, fullBytes = 0, rowWrites = 0
    const texture = {} as GPUTexture
    const renderer = {
      backend: {
        isWebGPUBackend: true,
        device: {
          queue: {
            writeTexture(dest: { texture: GPUTexture; origin: { x: number; y: number } }, data: Uint8Array, layout: { offset: number; bytesPerRow: number }, size: { width: number; height: number }) {
              expect(dest.texture).toBe(texture)
              expect(dest.origin.x).toBe(0)
              expect(size.width).toBe(SWISH_N)
              expect(layout.bytesPerRow).toBe(SWISH_N * 4)
              expect(layout.offset).toBe(dest.origin.y * SWISH_N * 4)
              expect(dest.origin.y + size.height).toBeLessThanOrEqual(SWISH_N)
              const bytes = size.height * SWISH_N * 4
              gpu.set(data.subarray(layout.offset, layout.offset + bytes), layout.offset)
              rowBytes += bytes; rowWrites++
            },
          },
        },
        has: () => made,
        get: () => ({ texture }),
      },
    }
    /** One frame's draw: the render update first, then three binds the texture. */
    const frame = () => {
      field.upload(renderer)
      if (field.texture.version !== version) { version = field.texture.version; gpu.set(field.data); fullBytes += gpu.length; made = true }
    }
    return { gpu, frame, stats: () => ({ rowBytes, fullBytes, rowWrites }) }
  }

  it('leaves the GPU holding exactly the map, frame after frame, with only changed rows written', () => {
    const field = new SwishField(), mirror = gpuMirror(field)
    const check = () => { mirror.frame(); expect(Buffer.compare(Buffer.from(mirror.gpu), Buffer.from(field.data))).toBe(0) }
    check()
    let frames = 0, changedFrames = 0
    const step = (dt: number, camX: number, camZ: number, prints: Footprint[]) => {
      const before = field.data.slice()
      field.update(dt, camX, camZ, prints, prints.length, RISE)
      if (Buffer.compare(Buffer.from(before), Buffer.from(field.data)) !== 0) changedFrames++
      frames++
      check()
    }
    // Two vehicles, one crossing the other's track, the camera following the first.
    for (let x = -20; x < 30; x += 10 * DT) {
      const other = buggy(5, x * 0.7, 5, x * 0.7 - 7 * DT)
      other.fx = 0; other.fz = 1
      step(DT, x, 0, [buggy(x + 10 * DT, 0, x, 0), other])
    }
    // A diagonal drive that scrolls the window both ways.
    for (let t = 0; t < 6; t += DT) {
      const p = buggy(30 - 8 * t, 6 * t, 30 - 8 * (t - DT), 6 * (t - DT))
      p.fx = -0.8; p.fz = 0.6
      step(DT, p.x, p.z, [p])
    }
    // Everything rises back with the camera still, then a jump far away clears the map.
    for (let i = 0; i < 60 * 5; i++) step(DT, -18, 36, [])
    step(DT, -18, 36, [buggy(-18, 36, -18, 36)])
    step(DT, 500, 500, [buggy(500, 500, 500, 500)])
    for (let i = 0; i < 30; i++) step(DT, 500, 500, [])
    const { rowBytes, fullBytes } = mirror.stats()
    // Three uploaded the map when it made the texture, and once more for the first change (row
    // writes start at the render after the texture exists); every later change went as rows,
    // fewer bytes than whole maps.
    expect(fullBytes).toBe(2 * field.data.length)
    expect(changedFrames).toBeGreaterThan(frames / 2)
    expect(rowBytes).toBeGreaterThan(0)
    expect(rowBytes).toBeLessThan(changedFrames * field.data.length)
  })

  it('uploads the whole map through three until the texture is on a WebGPU device', () => {
    const field = new SwishField()
    const v0 = field.texture.version
    drive(field, 0, 2)
    expect(field.texture.version).toBeGreaterThan(v0)
    // A WebGL renderer: nothing written, three keeps uploading the whole map.
    const v1 = field.texture.version
    field.upload({ backend: { isWebGPUBackend: false } })
    drive(field, 2, 3)
    expect(field.texture.version).toBeGreaterThan(v1)
  })

  it('joins nearby changed rows into one write and keeps distant ones apart', () => {
    const field = new SwishField(), runs: [number, number][] = []
    const internals = field as unknown as { rowDirty: Uint8Array; anyDirty: boolean }
    // Two clean rows between changed ones are written with them; three are not.
    for (const r of [2, 3, 5, 9, 12, 40, 95]) internals.rowDirty[r] = 1
    internals.anyDirty = true
    field.takeDirtyRows((row, rows) => runs.push([row, rows]))
    expect(runs).toEqual([[2, 4], [9, 4], [40, 1], [95, 1]])
    runs.length = 0
    field.takeDirtyRows((row, rows) => runs.push([row, rows]))
    expect(runs).toEqual([])
  })
})
