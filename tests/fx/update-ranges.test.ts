// Joining neighbouring upload ranges (src/fx/updateRanges.ts). Bugs it catches: an item written
// but left out of every range (stale on the GPU), an item uploaded that was never marked, or a
// burst of neighbouring writes still costing one upload each.
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { markRange, uploadChanged } from '../../src/fx/updateRanges'

const covered = (ranges: readonly { start: number; count: number }[], size: number) => {
  const on = new Array<boolean>(size).fill(false)
  for (const r of ranges) for (let i = r.start; i < r.start + r.count; i++) on[i] = true
  return on
}

describe('markRange', () => {
  it('covers exactly the items the plain ranges would, for any order of writes', () => {
    let seed = 3
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    for (let trial = 0; trial < 200; trial++) {
      const size = 300
      const joined = new THREE.BufferAttribute(new Float32Array(size), 1)
      const plain = new THREE.BufferAttribute(new Float32Array(size), 1)
      const n = 1 + Math.floor(rand() * 30)
      // Mostly ring-like runs, sometimes a jump back or a repeat.
      let at = Math.floor(rand() * 200)
      for (let k = 0; k < n; k++) {
        const count = 1 + Math.floor(rand() * 16)
        if (rand() < 0.2) at = Math.floor(rand() * (size - count))
        if (at + count > size) at = 0
        markRange(joined, at, count); plain.addUpdateRange(at, count)
        at += rand() < 0.8 ? count : Math.floor(rand() * 4)
      }
      expect(covered(joined.updateRanges, size)).toEqual(covered(plain.updateRanges, size))
      expect(joined.updateRanges.length).toBeLessThanOrEqual(plain.updateRanges.length)
    }
  })

  it('makes one range of twenty neighbouring particle births, and two across the ring seam', () => {
    const a = new THREE.BufferAttribute(new Float32Array(64 * 3), 3)
    for (let i = 0; i < 20; i++) markRange(a, i * 3, 3)
    expect(a.updateRanges).toEqual([{ start: 0, count: 60 }])
    a.clearUpdateRanges()
    for (let i = 60; i < 68; i++) markRange(a, (i % 64) * 3, 3)
    expect(a.updateRanges).toEqual([{ start: 180, count: 12 }, { start: 0, count: 12 }])
  })
})

describe('uploadChanged', () => {
  it('uploads a prefix only when it differs from what it last sent, and keeps what lies past it', () => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(8 * 3), 3)
    const version = () => a.version
    a.array.fill(1)
    expect(uploadChanged(a, 4)).toBe(true)
    expect(a.updateRanges).toEqual([{ start: 0, count: 12 }])
    let v = version()
    a.clearUpdateRanges()
    // The same numbers again: nothing sent.
    expect(uploadChanged(a, 4)).toBe(false)
    expect(uploadChanged(a, 2)).toBe(false)
    expect(version()).toBe(v)
    // More slots than were ever sent: sent.
    expect(uploadChanged(a, 6)).toBe(true)
    v = version(); a.clearUpdateRanges()
    // One word changed, then changed back: each is a change from the last upload.
    a.array[5] = 2
    expect(uploadChanged(a, 6)).toBe(true)
    a.array[5] = 1
    expect(uploadChanged(a, 6)).toBe(true)
    // A shorter upload leaves the GPU's later slots as they were sent, so they still compare.
    a.array[1] = 9
    expect(uploadChanged(a, 1)).toBe(true)
    expect(uploadChanged(a, 6)).toBe(false)
    // Negative zero is not zero; NaN repeats.
    a.array[0] = -0
    expect(uploadChanged(a, 6)).toBe(true)
    a.array[2] = NaN
    expect(uploadChanged(a, 6)).toBe(true)
    expect(uploadChanged(a, 6)).toBe(false)
    expect(version()).toBeGreaterThan(v)
  })
})
