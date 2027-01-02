/**
 * Land shadows glide (issue 416), what must stay true: as the sun turns, the shade on the ground
 * changes a little every frame and never by a cliff in one, under a sun 5 and 10 degrees up
 * where a shadow is longest; the work is spread so no frame does a whole sweep; nothing it
 * holds is ever non-finite; and a new world starts clean.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Param } from '../../shared/params'
import { shaftLook } from '../../src/world/weather/shaftLooks'
import {
  LAND_EDGE_REACH, RESWEEP_DEG, RESWEEP_DEG_LOW, RESWEEP_MS, RESWEEP_MS_LOW, SHADE_CELLS, blurShade, createTerrainShade, landShadow,
  landEdgeSpan, landShadowAmount, landShadowGround, landShadowSky, landShadowSoftHeight, landShadowSoftness, landShadowStrength, landSunlightAt, resweepStep, sampleShadeGround, shadeEdge, sweepTerrainShade,
} from '../../src/world/weather/terrainShade'

const size = 2048, cells = SHADE_CELLS
/** A 120 m ridge across the world with lower hills round it: the owner's case. */
const terrain = {
  size,
  heightAt: (x: number, z: number) => 120 * Math.exp(-((x + 300) ** 2) / (2 * 90 ** 2)) + 18 * Math.sin(z * 0.011) * Math.cos(x * 0.007) + 20,
  onRegenerate: () => () => {},
}
const ground = sampleShadeGround(terrain, cells)
const half = THREE.DataUtils.fromHalfFloat
const sun = (degrees: number, turn = 0.3) => { const e = (degrees * Math.PI) / 180; return { x: Math.cos(e) * Math.cos(turn), y: Math.sin(e), z: Math.cos(e) * Math.sin(turn) } }

/** The share of sunlight on the ground of every cell, as the shader has it from the texture now. */
function sunlightNow(state: { data: Uint16Array; blend: number }, soft: number, span: number, out: Float32Array): Float32Array {
  const { data, blend } = state
  for (let i = 0, o = 0; i < out.length; i++, o += 4) {
    const top = half(data[o]) + (half(data[o + 2]) - half(data[o])) * blend
    const edge = half(data[o + 1]) + (half(data[o + 3]) - half(data[o + 1])) * blend
    out[i] = landSunlightAt(edge, Math.max(0, top - ground[i]), ground[i], ground[i], soft, 1, span)
  }
  return out
}
const greatest = (a: Float32Array, b: Float32Array) => { let most = 0; for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i])); return most }

let clock = 0
function withShade<T>(run: (shade: ReturnType<typeof createTerrainShade>) => T): T {
  const was = landShadow.value
  clock = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  ;(landShadow as Param<number>).value = 1
  const shade = createTerrainShade(terrain as never)
  try { return run(shade) } finally { shade.dispose(); (landShadow as Param<number>).value = was }
}
afterEach(() => vi.restoreAllMocks())

/** Three seconds of frames with the sun climbing from `from` degrees at `rate` degrees a second. */
function drive(shade: ReturnType<typeof createTerrainShade>, from: number, rate: number, fps = 60) {
  const frames = 3 * fps, y = Math.sin((from * Math.PI) / 180), soft = landShadowSoftHeight(36, y), span = landEdgeSpan(36, y)
  let before = new Float32Array(cells * cells), now = new Float32Array(cells * cells)
  shade.cast(sun(from))
  sunlightNow(shade.state, soft, span, before)
  let most = 0, total = 0, moved = 0, swaps = 0, sweepsBefore = shade.sweeps, mostWorkInAFrame = 0
  const deltas: number[] = []
  const start = new Float32Array(before)
  for (let f = 1; f <= frames; f++) {
    clock += 1000 / fps
    const sweeps = shade.sweeps
    shade.cast(sun(from + rate * f / fps))
    // The fog asks in the same frame; it must find the work done.
    shade.refresh(sun(from + rate * f / fps))
    mostWorkInAFrame = Math.max(mostWorkInAFrame, shade.sweeps - sweeps)
    sunlightNow(shade.state, soft, span, now)
    const delta = greatest(now, before)
    most = Math.max(most, delta); total += delta; deltas.push(delta)
    if (delta > 1e-4) moved++
    if (shade.sweeps !== sweeps) swaps++
    const t = before; before = now; now = t
  }
  deltas.sort((a, b) => a - b)
  return { most, median: deltas[deltas.length >> 1], mean: total / frames, moved, frames, swaps, sweeps: shade.sweeps - sweepsBefore, whole: greatest(before, start), mostWorkInAFrame }
}

describe('land shadows glide', () => {
  it('records how far the shadow passes over or under each cell, evenly as the light turns', () => {
    // At a cell near a shadow's end the signed clearance changes in step with the light's pitch:
    // half way between two lights' pitches it is half way between their two values.
    const at = (degrees: number) => { const signed = new Float32Array(cells * cells); sweepTerrainShade(ground, cells, size, sun(degrees, 0), 0, undefined, undefined, signed); return signed }
    const pitch = (degrees: number) => Math.tan((degrees * Math.PI) / 180)
    const a = at(5), b = at(5.2), mid = at((Math.atan((pitch(5) + pitch(5.2)) / 2) * 180) / Math.PI)
    const off: number[] = []
    for (let i = 0; i < a.length; i++) {
      if (Math.abs(a[i]) > 3 || Math.abs(b[i]) > 3) continue
      off.push(Math.abs(mid[i] - (a[i] + b[i]) / 2))
    }
    off.sort((x, y) => x - y)
    expect(off.length).toBeGreaterThan(200)
    // Nearly every cell: the few that differ are where one ridge's shadow gives way to another's.
    expect(off[off.length >> 1]).toBeLessThan(0.02)
    expect(off[Math.floor(off.length * 0.9)]).toBeLessThan(0.25)
    // And the edge field holds it within reach of the ground, whatever comes in.
    const edge = shadeEdge(Float32Array.of(-1e9, -1, 0, 1, 1e9, NaN, Infinity), new Float32Array(7))
    expect(Array.from(edge)).toEqual([-LAND_EDGE_REACH, -1, 0, 1, LAND_EDGE_REACH, -LAND_EDGE_REACH, LAND_EDGE_REACH])
  })

  it('sweeps on smaller turns of a low sun, where a shadow is longest', () => {
    expect(resweepStep(1)).toEqual({ degrees: RESWEEP_DEG, ms: RESWEEP_MS })
    const five = resweepStep(Math.sin((5 * Math.PI) / 180)), ten = resweepStep(Math.sin((10 * Math.PI) / 180))
    expect(five.degrees).toBeLessThan(ten.degrees)
    expect(ten.degrees).toBeLessThan(RESWEEP_DEG)
    expect(five.degrees).toBeGreaterThanOrEqual(RESWEEP_DEG_LOW)
    expect(five.ms).toBeGreaterThanOrEqual(RESWEEP_MS_LOW)
    for (const y of [NaN, -1, 0, Infinity]) { const step = resweepStep(y); expect(Number.isFinite(step.degrees + step.ms)).toBe(true); expect(step.degrees).toBeGreaterThan(0) }
  })

  // The owner's two cases, at a ten minute day (0.6 degrees a second) and a fast two minute one.
  for (const degrees of [5, 10]) for (const rate of [0.6, 3]) {
    it(`moves the shadow a little every frame under a sun ${degrees} degrees up turning ${rate} degrees a second`, () => {
      const result = withShade(shade => drive(shade, degrees, rate))
      // The shadow did move a long way over the three seconds: this is not a still picture.
      expect(result.whole).toBeGreaterThan(0.6)
      expect(result.sweeps).toBeGreaterThan(4)
      // No cliff and no hop: the most any cell changes in a frame is near what it changes in an
      // ordinary frame. A shadow that waited and then jumped would have a worst frame many times its usual one.
      console.log(`sun ${degrees} deg, ${rate} deg/s: most ${result.most.toFixed(3)}, median ${result.median.toFixed(3)}, moved ${result.moved}/${result.frames}, sweeps ${result.sweeps}`)
      expect(result.most).toBeLessThan(Math.max(0.12, result.median * 2.5))
      // It moves on most frames, not only on the frames a sweep lands.
      expect(result.moved).toBeGreaterThan(result.frames * 0.7)
      expect(result.moved).toBeGreaterThan(result.swaps * 3)
    })
  }

  it('changes far less in a frame than the sweeps it glides between differ', () => {
    // What a swap without the blend would show: the sunlight of two sweeps a step apart.
    const step = resweepStep(Math.sin((5 * Math.PI) / 180)).degrees
    const soft = landShadowSoftHeight(36, Math.sin((5 * Math.PI) / 180))
    const span = landEdgeSpan(36, Math.sin((5 * Math.PI) / 180))
    const lit = (degrees: number) => {
      const signed = new Float32Array(cells * cells)
      const shade = sweepTerrainShade(ground, cells, size, sun(degrees), 0, undefined, undefined, signed)
      const clear = blurShade(shade, ground, cells), edge = blurShade(shade, ground, cells, signed)
      return Float32Array.from(clear, (c, i) => landSunlightAt(edge[i], c, ground[i], ground[i], soft, 1, span))
    }
    const swap = greatest(lit(5), lit(5 + step))
    const glide = withShade(shade => drive(shade, 5, 0.6)).most
    expect(glide).toBeLessThan(swap * 0.5)
  })

  it('spreads a sweep over frames, and shows a new world whole at once', () => {
    withShade(shade => {
      shade.cast(sun(8))
      // The first sweep of a world is whole: there is nothing to glide from.
      expect(shade.sweeps).toBe(1)
      expect(shade.state.blend).toBe(1)
      expect(shade.state.sweeping).toBe(false)
      // A turn of the light starts a sweep that is not shown in the frame it starts.
      clock += 400
      shade.cast(sun(8.5))
      expect(shade.state.sweeping).toBe(true)
      expect(shade.sweeps).toBe(1)
      let frames = 0
      while (shade.state.sweeping && frames < 40) { clock += 16; shade.cast(sun(8.5)); frames++ }
      expect(frames).toBeGreaterThanOrEqual(4)
      expect(frames).toBeLessThan(40)
      expect(shade.sweeps).toBe(2)
      // Shown from the sweep before, then on to the new one, and it rests there.
      expect(shade.state.blend).toBe(0)
      for (let i = 0; i < 60; i++) { clock += 16; shade.cast(sun(8.5)) }
      expect(shade.state.blend).toBe(1)
      expect(shade.sweeps).toBe(2)
    })
  })

  it('publishes the current sun shadow immediately after background restore', () => {
    const current = withShade(shade => {
      shade.cast(sun(8))
      clock += 400
      shade.cast(sun(9))
      expect(shade.state.sweeping).toBe(true)
      shade.cast(sun(12), 1, true)
      expect(shade.state.sweeping).toBe(false)
      expect(shade.state.blend).toBe(1)
      return shade.state.data.slice()
    })
    const fresh = withShade(shade => {
      shade.cast(sun(12))
      return shade.state.data.slice()
    })
    expect(current).toEqual(fresh)
  })

  // A vehicle keeps the light it had as it crosses to another world (#993): a wrong share here is a jump on its hull.
  it('tells the share of the light left at a point as the ground there is shaded', () => {
    withShade(shade => {
      const light = sun(8), all = new Float32Array(cells * cells), metres = landShadowSoftness.value, strength = landShadowStrength.value
      shade.cast(light)
      sunlightNow(shade.state, landShadowSoftHeight(metres, light.y), landEdgeSpan(metres, light.y), all)
      const amount = landShadowAmount(1, strength, light.y, shaftLook().land), sky = amount * landShadowSky.value / strength, below = amount * landShadowGround.value / strength
      const middle = (n: number) => (n + 0.5) * size / cells - size / 2
      const place = (i: number) => ({ x: middle(i % cells), y: ground[i], z: middle(Math.floor(i / cells)) })
      const cellOf = (x: number) => (cells / 2) * cells + Math.floor((x / size + 0.5) * cells)
      // Behind the ridge from the sun, before it, and a place on some shadow's edge.
      const behind = cellOf(-450), before = cellOf(-100), edge = all.findIndex(share => share > 0.2 && share < 0.8)
      expect([all[behind], all[before]]).toEqual([0, 1])
      expect(edge).toBeGreaterThan(-1)
      for (const i of [behind, before, edge]) {
        const at = place(i), left = shade.lightLeft(at)
        expect(left.sun).toBeCloseTo(1 - amount * (1 - all[i]), 5)
        expect(left.sky).toBeCloseTo(1 - sky * (1 - all[i]), 5)
        expect(left.ground).toBeCloseTo(1 - below * (1 - all[i]), 5)
        // Once round the world is the same place.
        expect(shade.lightLeft({ ...at, x: at.x + size }).sun).toBeCloseTo(left.sun, 5)
        // Over the shadow's top it is in the sun.
        expect(shade.lightLeft({ ...at, y: 400 })).toEqual({ sun: 1, sky: 1, ground: 1 })
      }
      // Under the moon the light from below stays whole (#1842): the owner chose the night's shade without it.
      shade.cast(light, 1, false, 0)
      expect(shade.lightLeft(place(behind))).toMatchObject({ ground: 1 })
      expect(shade.lightLeft(place(behind)).sky).toBeCloseTo(1 - sky, 5)
      ;(landShadow as Param<number>).value = 0
      shade.cast(light)
      expect(shade.lightLeft(place(behind))).toEqual({ sun: 1, sky: 1, ground: 1 })
    })
  })
  it('holds nothing non-finite whatever the light, and a new world starts clean', () => {
    withShade(shade => {
      const finite = () => { const d = shade.state.data; for (let i = 0; i < d.length; i++) if (!Number.isFinite(half(d[i]))) return false; return Number.isFinite(shade.state.blend) }
      for (const light of [sun(6), { x: NaN, y: 0.2, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: Infinity, y: 1, z: 0 }, sun(0.01), sun(-4), sun(7)]) {
        clock += 250
        expect(() => { shade.cast(light); shade.refresh(light) }).not.toThrow()
        expect(finite()).toBe(true)
        expect(shade.state.blend).toBeGreaterThanOrEqual(0)
        expect(shade.state.blend).toBeLessThanOrEqual(1)
      }
    })
    // Disposed and made again, as on a change of world: whole and at rest from its first sweep.
    withShade(shade => {
      shade.cast(sun(9))
      expect(shade.sweeps).toBe(1)
      expect(shade.state.blend).toBe(1)
      const d = shade.state.data
      // Both sweeps in the texture are the same one: the first frame mixes nothing stale in.
      for (let o = 0; o < d.length; o += 4) { if (d[o] !== d[o + 2] || d[o + 1] !== d[o + 3]) throw new Error(`texel ${o / 4} holds two different sweeps`) }
    })
  })
})
