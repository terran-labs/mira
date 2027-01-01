import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import '../../src/world/terrain/settings'
import { configureLiquidWaves, liquidWaveCrest, liquidWaveOffset, liquidWaves, liquidWavesAt, type LiquidBody } from '../../src/world/water/liquidWaves'
import { FAN_SECONDS, seaWaves, setWaterClock } from '../../src/world/water/seaWaves'
import {
  VISUAL_DETAIL_MAX, cpuDetailHeight, cpuPatchAt, modTau, seaDetailSnapshot, sharedNoiseTime,
} from '../../src/world/water/seaDetail'
import { prevailingWindBaseHeading, setWeatherClock, storminess, windDirection, windSpeed, gustiness } from '../../src/world/weather'

const RESET_IDS = [
  'water.chop', 'water.gusts', 'water.surfBreaks', 'water.detail', 'water.waveVisual',
  'water.waveHeight', 'water.waveTurn', 'weather.storminess', 'weather.windSpeed',
  'weather.gustiness', 'weather.windDirection', 'world.atmosphere', 'world.seed',
]

afterEach(() => {
  for (const id of RESET_IDS) {
    const p = params.get(id)
    if (p) params.set(id, p.def.default)
  }
  seaWaves.configure(2048, 0)
  configureLiquidWaves(2048)
  setWeatherClock(() => Date.now() / 1000)
  setWaterClock(() => 0)
  vi.useRealTimers()
})

const installClocks = (tFn: () => number, twFn: () => number = tFn) => {
  vi.useFakeTimers({ toFake: ['performance'] })
  setWeatherClock(twFn)
  setWaterClock(tFn)
  vi.advanceTimersByTime(5000)
}

describe('sea following the prevailing wind', () => {
  it('never steps: the surface is continuous across a change of wave fans', () => {
    seaWaves.configure(2048, 11)
    let t = 0
    installClocks(() => t)
    const at = (time: number) => { t = time; return seaWaves.offsetAt(123, -456, -50, 0) }
    for (const boundary of [FAN_SECONDS * 7, FAN_SECONDS * 8]) {
      const before = at(boundary - 1e-3)
      const after = at(boundary + 1e-3)
      expect(Math.abs(before)).toBeGreaterThan(1e-4)
      expect(Math.abs(after - before)).toBeLessThan(0.01)
    }
  })

  it('scales swell, short-wave energy, chop and inland waves monotonically from calm to gale', () => {
    const T = 5000
    installClocks(() => T)
    configureLiquidWaves(2048)
    seaWaves.configure(2048, 7)
    const lake: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }

    const measure = (s: number, atmo = 1) => {
      params.set(storminess.def.id, s)
      params.set('world.atmosphere', atmo)
      const w = seaWaves.waves
      const snap = seaDetailSnapshot(T, T)
      const inl = liquidWavesAt(lake, T)
      const inlAmp = inl.components.reduce((acc, c) => acc + c.amplitude, 0)
      return {
        swellAmp: w.amplitude,
        shortShare: w.components[4].amplitude / Math.max(1e-6, w.components[0].amplitude),
        chop: snap.chopStrength,
        inlandAmp: inlAmp,
        windStrength: snap.windStrength,
      }
    }

    const calm = measure(0)
    const airless = measure(1, 0)
    const mid = measure(0.5)
    const gale = measure(1)

    expect(airless.windStrength).toBe(0)
    expect(airless.swellAmp).toBeCloseTo(calm.swellAmp, 10)
    expect(airless.chop).toBeCloseTo(calm.chop, 10)

    expect(calm.swellAmp).toBeGreaterThan(0.05)
    expect(calm.swellAmp).toBeLessThan(mid.swellAmp * 0.4)
    expect(mid.swellAmp).toBeLessThan(gale.swellAmp)
    expect(calm.shortShare).toBeLessThan(mid.shortShare)
    expect(mid.shortShare).toBeLessThan(gale.shortShare)
    expect(calm.chop).toBeLessThan(mid.chop * 0.25)
    expect(mid.chop).toBeLessThan(gale.chop)
    expect(calm.inlandAmp).toBeLessThan(mid.inlandAmp * 0.3)
    expect(mid.inlandAmp).toBeLessThan(gale.inlandAmp)
  })

  it('invalidates cached sea and inland waves immediately when wind or world sliders change at frozen time', () => {
    const T = 12345
    installClocks(() => T)
    seaWaves.configure(2048, 5)
    configureLiquidWaves(2048)
    const lake: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }

    const hBefore = seaWaves.waves.amplitude
    const kBefore = { kx: seaWaves.waves.components[0].kx, kz: seaWaves.waves.components[0].kz }
    const lBefore = liquidWaves(lake).components[0].kx

    params.set(storminess.def.id, 1)
    expect(seaWaves.waves.amplitude).toBeGreaterThan(hBefore)

    params.set(windSpeed.def.id, 30)
    const galeSwell = seaWaves.waves.amplitude
    params.set(storminess.def.id, 0.2)
    expect(seaWaves.waves.amplitude).toBeLessThan(galeSwell)

    params.set(windDirection.def.id, 90)
    const kAfterDir = { kx: seaWaves.waves.components[0].kx, kz: seaWaves.waves.components[0].kz }
    expect(kAfterDir).not.toEqual(kBefore)
    expect(liquidWaves(lake).components[0].kx).not.toBe(lBefore)

    const beforeAtmo = seaWaves.waves.amplitude
    params.set('world.atmosphere', 0)
    expect(seaWaves.waves.amplitude).toBeLessThan(beforeAtmo)

    params.set('world.atmosphere', 1)
    params.set(worldSeed.def.id, 99)
    const kAfterSeed = { kx: seaWaves.waves.components[0].kx, kz: seaWaves.waves.components[0].kz }
    expect(kAfterSeed).not.toEqual(kAfterDir)
  })

  it('rotates swell, inland waves, chop wind basis and gust patches cleanly with windDirection', () => {
    const T = 4000
    installClocks(() => T)
    params.set(storminess.def.id, 0.8)
    params.set(gustiness.def.id, 0.8)
    const lake: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }

    params.set(windDirection.def.id, 0)
    const h0 = prevailingWindBaseHeading()
    const snap0 = seaDetailSnapshot(T, T)
    const sea0 = { ...seaWaves.waves.components[0] }
    const inl0 = { ...liquidWaves(lake).components[0] }
    const patch0 = cpuPatchAt(140, -85, snap0)

    params.set(windDirection.def.id, 90)
    const h90 = prevailingWindBaseHeading()
    const snap90 = seaDetailSnapshot(T, T)
    const sea90 = { ...seaWaves.waves.components[0] }
    const inl90 = { ...liquidWaves(lake).components[0] }
    // Rotating point (140, -85) by +90 deg gives (-(-85), 140) = (85, 140), preserving wind-frame coords.
    const patch90 = cpuPatchAt(85, 140, snap90)

    expect(h90 - h0).toBeCloseTo(Math.PI / 2, 10)
    expect(snap90.windCos).toBeCloseTo(-snap0.windSin, 10)
    expect(snap90.windSin).toBeCloseTo(snap0.windCos, 10)
    expect(Math.hypot(sea90.kx + sea0.kz, sea90.kz - sea0.kx)).toBeLessThan(0.01)
    expect(Math.hypot(inl90.kx + inl0.kz, inl90.kz - inl0.kx)).toBeLessThan(0.015)
    expect(patch90).toBeCloseTo(patch0, 10)
  })

  it('keeps gust patches flat when calm or gusts=0 and advects rough patches downwind', () => {
    const T = 8000
    installClocks(() => T)
    params.set(windDirection.def.id, 15)

    params.set(storminess.def.id, 0)
    expect(cpuPatchAt(100, 200)).toBe(1)

    params.set(storminess.def.id, 0.8)
    params.set(gustiness.def.id, 0)
    expect(cpuPatchAt(100, 200)).toBe(1)

    params.set(gustiness.def.id, 0.9)
    params.set('water.gusts', 0)
    expect(cpuPatchAt(100, 200)).toBe(1)

    params.set('water.gusts', 1)
    const snap0 = seaDetailSnapshot(T, T)
    const samples: number[] = []
    for (let x = -400; x <= 400; x += 80) {
      for (let z = -400; z <= 400; z += 80) {
        const p = cpuPatchAt(x, z, snap0)
        expect(p).toBeGreaterThanOrEqual(0)
        expect(p).toBeLessThanOrEqual(1)
        samples.push(p)
      }
    }
    expect(Math.max(...samples) - Math.min(...samples)).toBeGreaterThan(0.25)

    // After dt = 8s, shifting sample coords downwind preserves patch correlation better than shifting upwind.
    const dt = 8
    const shift = 5.4 * dt
    const dx = snap0.windCos * shift
    const dz = snap0.windSin * shift
    const snap1 = seaDetailSnapshot(T + dt, T)
    let downErr = 0, upErr = 0
    for (let x = -300; x <= 300; x += 60) {
      for (let z = -300; z <= 300; z += 60) {
        const p0 = cpuPatchAt(x, z, snap0)
        downErr += Math.abs(cpuPatchAt(x + dx, z + dz, snap1) - p0)
        upErr += Math.abs(cpuPatchAt(x - dx, z - dz, snap1) - p0)
      }
    }
    expect(downErr).toBeLessThan(upErr)
  })

  it('produces identical sea state across two clients at realistic epoch time and stays float32-safe', () => {
    const T_EPOCH = 1_795_935_123.456
    params.set(storminess.def.id, 0.85)
    params.set(gustiness.def.id, 0.7)
    params.set(windDirection.def.id, 42)
    params.set('world.seed', 13)
    const seaBody: LiquidBody = { kind: 'sea', liquid: 'water', frozen: false }
    const lakeBody: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }

    // Client A evaluates immediately at T_EPOCH
    installClocks(() => T_EPOCH)
    seaWaves.configure(2048, 13)
    configureLiquidWaves(2048)
    const snapA = seaDetailSnapshot()
    const seaA = seaWaves.offsetAt(123.4, -567.8, -40, 0)
    const inlA = liquidWaves(lakeBody).components.map((c) => ({ ...c }))
    const seaFieldA = liquidWaves(seaBody).components.map((c) => ({ ...c }))
    const patchA = cpuPatchAt(35.2, -19.7, snapA)
    const detailA = cpuDetailHeight(35.2, -19.7, 25, -15, 0.5)

    // Client B evaluates after seeing a completely different time & seed earlier, then syncing to T_EPOCH
    installClocks(() => 100)
    params.set('world.seed', 999)
    seaWaves.configure(4096, 999)
    configureLiquidWaves(4096)
    void seaWaves.offsetAt(0, 0, -40, 0)
    void liquidWaves(lakeBody)

    params.set('world.seed', 13)
    installClocks(() => T_EPOCH)
    seaWaves.configure(2048, 13)
    configureLiquidWaves(2048)
    const snapB = seaDetailSnapshot()
    const seaB = seaWaves.offsetAt(123.4, -567.8, -40, 0)
    const inlB = liquidWaves(lakeBody).components.map((c) => ({ ...c }))
    const seaFieldB = liquidWaves(seaBody).components.map((c) => ({ ...c }))
    const patchB = cpuPatchAt(35.2, -19.7, snapB)
    const detailB = cpuDetailHeight(35.2, -19.7, 25, -15, 0.5)

    expect(seaB).toBe(seaA)
    expect(inlB).toEqual(inlA)
    expect(seaFieldB).toEqual(seaFieldA)
    expect(snapB).toEqual(snapA)
    expect(patchB).toBe(patchA)
    expect(detailB).toBe(detailA)

    expect(snapA.noiseT).toBeGreaterThanOrEqual(0)
    expect(snapA.noiseT).toBeLessThanOrEqual(1800)
    for (const ph of [...snapA.phases, snapA.gustPhaseA, snapA.gustPhaseB, snapA.lapPhase, snapA.surfPhase]) {
      expect(ph).toBeGreaterThanOrEqual(0)
      expect(ph).toBeLessThan(Math.PI * 2)
    }
    expect(Math.abs(detailA)).toBeLessThanOrEqual(VISUAL_DETAIL_MAX + 1e-12)
    expect(sharedNoiseTime(1800.25, 1800)).toBeCloseTo(1799.75, 10)
    expect(modTau(-0.5)).toBeCloseTo(Math.PI * 2 - 0.5, 10)
  })

  it('no wave comes over the crest a floor is built clear of, and some come near it', () => {
    let t = 0
    installClocks(() => t)
    params.set('water.surfBreaks', 0)
    configureLiquidWaves(2048)
    seaWaves.configure(2048, 7)
    for (const kind of ['sea', 'inland'] as const) for (const liquid of ['water', 'lava'] as const) {
      const body: LiquidBody = { kind, liquid, frozen: false }, crest = liquidWaveCrest(body)
      const highest = (storm: number, depth: number) => {
        params.set(storminess.def.id, storm); params.set(windSpeed.def.id, params.get(windSpeed.def.id)!.def.max!)
        let top = 0
        for (t = 100; t < 130; t += 0.7) for (let x = -300; x < 300; x += 7) top = Math.max(top, liquidWaveOffset(body, x, x * 0.37, depth))
        return top
      }
      for (const [storm, depth] of [[0, 40], [1, 0.2], [1, 2], [1, 40]]) expect(highest(storm, depth), `${kind}, ${liquid}, storm ${storm}, ${depth} m deep`).toBeLessThanOrEqual(crest + 1e-9)
      expect(highest(1, 40), `${kind}, ${liquid}`).toBeGreaterThan(crest * 0.6)
    }
  })
})
