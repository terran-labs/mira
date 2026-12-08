// Far-side water clones of world-space batches (sideOfSurface.ts WaterHalfExtent, heightEnvelope.ts).
// Bugs it catches: a clone skipped while some live content is on the far side of the sea (a dust
// cloud dipping under, a trail over the water), a clone left drawing nothing, a storm swell taller
// than the old fixed margin, or a clone hidden while a warm-up or covered entry needs it drawn.
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'

// The sea's swell, settable per test: the culling margin follows its amplitudes.
const swell = { amplitudes: [0.4, 0.3] }
vi.mock('../../src/world/water/liquidWaves', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/world/water/liquidWaves')>()
  return { ...original, liquidWaves: () => ({ components: swell.amplitudes.map(amplitude => ({ kx: 0, kz: 0, phase: 0, amplitude })) }) }
})
const { attachWaterHalf, holdWaterHalves, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves } = await import('../../src/world/water/sideOfSurface')
const { HeightEnvelope } = await import('../../src/world/water/heightEnvelope')

const clock = { value: 0 }
function batch() {
  const parent = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent: true }))
  const beyond = new THREE.Mesh(parent.geometry, new THREE.MeshBasicMaterial({ transparent: true }))
  const heights = new HeightEnvelope()
  const detach = attachWaterHalf(parent, beyond, 3, undefined, heights.extent(clock))
  return { parent, beyond, heights, detach }
}

afterEach(() => { holdWaterHalves(false); resetWaterSplitSurface(); clock.value = 0; swell.amplitudes = [0.4, 0.3] })

describe('height envelope', () => {
  it('spans what is alive and forgets what has expired', () => {
    const e = new HeightEnvelope(), out = { min: 0, max: 0, empty: false }
    e.add(10, 12, 2, 0); e.add(-3, 1, 6, 0)
    expect(e.read(1, out)).toBe(true)
    expect([out.min, out.max, out.empty]).toEqual([-3, 12, false])
    e.read(3, out)
    expect([out.min, out.max]).toEqual([-3, 1])
    e.read(7, out)
    expect(out.empty).toBe(true)
    e.add(NaN, 1, 9, 7)
    expect(e.read(8, out)).toBe(false)
    expect(e.read(10, out)).toBe(true)
  })
})

describe('far-side clones of world-space batches', () => {
  it('skips the clone only while the camera and every live height are on one side', () => {
    const { beyond, heights, detach } = batch()
    try {
      setWaterSplitSurface(true, 0, true)
      heights.add(20, 30, 5, 0)
      syncWaterHalves(40); expect(beyond.visible).toBe(false)
      // A particle reaching down to 2 m, inside the margin: drawn.
      heights.add(2, 6, 5, 0)
      syncWaterHalves(40); expect(beyond.visible).toBe(true)
      // The camera under the sea sees the whole cloud beyond the surface: drawn.
      clock.value = 0
      syncWaterHalves(-20); expect(beyond.visible).toBe(true)
    } finally { detach() }
  })

  it('skips the clone of a batch with nothing alive, and draws it when the extent is unknown', () => {
    const { beyond, heights, detach } = batch()
    try {
      setWaterSplitSurface(true, 0, true)
      syncWaterHalves(40); expect(beyond.visible).toBe(false)
      heights.add(Infinity, 1, 5, 0)
      syncWaterHalves(40); expect(beyond.visible).toBe(true)
    } finally { detach() }
  })

  it('draws every clone in covered precompile and while the gear warm-up holds them', () => {
    const { beyond, heights, detach } = batch()
    try {
      setWaterSplitSurface(true, 0, true)
      heights.add(20, 30, 5, 0)
      syncWaterHalves(); expect(beyond.visible).toBe(true)
      holdWaterHalves(true)
      syncWaterHalves(40); expect(beyond.visible).toBe(true)
      holdWaterHalves(false)
      syncWaterHalves(40); expect(beyond.visible).toBe(false)
    } finally { detach() }
  })

  it('widens the margin past 4 m for a storm swell', () => {
    const { beyond, heights, detach } = batch()
    try {
      setWaterSplitSurface(true, 0, true)
      heights.add(6, 10, 5, 0)
      syncWaterHalves(40); expect(beyond.visible).toBe(false) // calm: 6 m is clear of the 4 m margin
      swell.amplitudes = [3, 3] // a 6 m swell: the surface can rise to 6 m, the margin is 7 m
      syncWaterHalves(40); expect(beyond.visible).toBe(true)
    } finally { detach() }
  })
})
