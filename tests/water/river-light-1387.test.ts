import { expect, it, vi } from 'vitest'
import type { Node } from 'three/webgpu'
import { focusedLight, wetShare } from '../../src/world/water/projectedLight'
import { bedLies, bedZones } from '../../src/world/water/sediment'

// Evaluate the shader expressions themselves on scalars. A second implementation of the
// pattern would keep moving even if the live one stopped reading the clock.
vi.mock('three/tsl', () => ({
  add: (a: number, b: number) => a + b,
  sub: (a: number, b: number) => a - b,
  mul: (a: number, b: number) => a * b,
  sin: Math.sin, abs: Math.abs,
  smoothstep: (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
  },
}))
const scalar = (v: number) => v as unknown as Node<'float'>

it.each([0, 0.8])('moves the projected web in still and running water (flow %f)', flow => {
  const strip = (seconds: number) => Array.from({ length: 64 }, (_, i) =>
    focusedLight(scalar(14 + i / 16), scalar(97.8), scalar(seconds + flow * Math.sin(seconds))))
  expect(strip(1)).not.toEqual(strip(1 + 1 / 60))
  expect(strip(1)).not.toEqual(strip(2))
})

it.each([3, 27])('fades to zero inside the last part of a %i m water footprint', radius => {
  const coverage = (r: number) => Number(wetShare(scalar(radius ** 2), scalar(r ** 2)))
  expect(coverage(0)).toBe(1)
  expect(coverage(radius * 0.9)).toBeGreaterThan(coverage(radius * 0.99))
  expect(coverage(radius * 0.99)).toBeGreaterThan(0)
  expect(coverage(radius)).toBe(0)
  expect(coverage(radius + 0.01)).toBe(0)
})

it('lets silt settle in deep pools and exposes cobbles on scoured banks and bars', () => {
  const bed = (depth: number, slope: number, patch: number) =>
    bedZones(scalar(depth), scalar(slope), scalar(0.1), scalar(patch)) as unknown as { silt: number; stone: number }
  const deep = bed(3, 0, 0), bar = bed(0.3, 0, -0.4)
  expect(deep.silt).toBeGreaterThan(bar.silt)
  expect(deep.stone).toBeLessThan(bed(3, 0.5, 0).stone)
  expect(bar.stone).toBeLessThan(bed(0.3, 0, 0.4).stone)
})

it('keeps loose stones on a bank and off an upright wall, where they smeared into stripes (#1383)', () => {
  const lies = (slope: number, rock: number) => Number(bedLies(scalar(slope), scalar(rock)))
  expect(lies(0, 1)).toBe(1)
  expect(lies(0.23, 1)).toBe(1) // 40 degrees, about as steep as loose stone lies
  expect(lies(1, 1)).toBe(0)
  expect(lies(0.6, 0)).toBe(1) // no rock to show there: lawn stood green under the water
})
