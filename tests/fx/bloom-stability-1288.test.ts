import { describe, expect, it } from 'vitest'
import { vec4 } from 'three/tsl'
import { BLOOM_TENT, evalBloomSoftKnee, fastBloom } from '../../src/fx/post/FastBloomNode'

const overlap = (a: number, b: number, x: number) => Math.max(0, Math.min(b, x + 1) - Math.max(a, x))

// Hold the scene fixed except for a two-pixel-wide lamp. Integrate a scanline
// through its middle. Even perfect vertical coverage cannot fix a horizontal gap.
function sweep(width: number, base: number, legacy: boolean) {
  const cell = width / base
  const start = Math.floor(100.5 * width / 440)
  const extract = (v: number) => evalBloomSoftKnee(v, v, v, 3, 1.35, 0.72)[0]
  return Array.from({ length: 16 }, (_, frame) => {
    const left = start + frame / 4
    const source = (x: number) => 10 * overlap(left, left + 2, x)
    let flux = 0
    for (let i = Math.floor(left / cell) - 1; i <= Math.ceil((left + 2) / cell); i++) {
      const lo = i * cell, hi = (i + 1) * cell
      if (legacy) {
        // Old High sampled a centre and four diagonals, one source pixel away.
        const at = (dx: number) => {
          const x = (lo + hi) / 2 + dx - 0.5, f = x - Math.floor(x)
          return extract(Math.min(6, source(Math.floor(x)) * (1 - f) + source(Math.floor(x) + 1) * f))
        }
        const taps = [at(-1), at(0), at(1)]
        const weights = taps.map((t, j) => (j === 1 ? 0.5 : 0.25) / (1 + t))
        flux += cell * taps.reduce((s, v, j) => s + v * weights[j], 0) / weights.reduce((a, b) => a + b)
      } else {
        for (let x = Math.floor(lo); x < Math.ceil(hi); x++) {
          const v = source(x), over = Math.max(0, v - 4.5)
          const compressed = v - over + over * 1.5 / (over + 1.5)
          flux += extract(compressed) * overlap(lo, hi, x)
        }
      }
    }
    return flux
  })
}

describe('tiny lights in motion (#1288)', () => {
  it('keeps the lamp lit across the blind spot in the old Retina High footprint', () => {
    const before = sweep(4080, 440, true)
    expect(Math.max(...before)).toBeGreaterThan(0)
    expect(Math.min(...before)).toBe(0)
    const node = fastBloom(vec4(0)).setResolutionScale(0.5).setMaxBaseSize(1024)
    try {
      for (const [width, height] of [[4080, 2374], [7680, 4320]]) {
        node.setSize(width, height)
        const rt = node._downTargets[0]
        const { _cellSize } = node as unknown as { _cellSize: { value: { x: number; y: number } } }
        expect(_cellSize.value.x * rt.width).toBeCloseTo(width)
        expect(_cellSize.value.y * rt.height).toBeCloseTo(height)
        const after = sweep(width, rt.width, false)
        const mean = after.reduce((a, b) => a + b) / after.length
        const rms = Math.sqrt(after.reduce((s, v) => s + (v - mean) ** 2, 0) / after.length)
        expect(Math.min(...after)).toBeGreaterThan(0)
        expect(rms / mean).toBeLessThan(0.1)
      }
    } finally { node.dispose() }
  })

  it('reconstructs a centred impulse with equal energy and smooth falloff in every direction', () => {
    const { center, edge, corner } = BLOOM_TENT
    expect(center + 4 * edge + 4 * corner).toBeCloseTo(1)
    const linear = (x: number) => Math.max(0, 1 - Math.abs(x))
    const response = (x: number, y: number) => {
      let sum = 0
      for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) {
        const weight = a && b ? corner : a || b ? edge : center
        sum += weight * linear(x - a) * linear(y - b)
      }
      return sum
    }
    for (const radius of [0.5, 1, 1.25]) {
      const ring = Array.from({ length: 32 }, (_, j) => {
        const theta = j * Math.PI / 16
        return response(radius * Math.cos(theta), radius * Math.sin(theta))
      })
      expect(Math.max(...ring) - Math.min(...ring)).toBeLessThan(0.1 * response(0, 0))
      expect(Math.max(...ring)).toBeLessThan(response(0, 0))
    }
  })
})
