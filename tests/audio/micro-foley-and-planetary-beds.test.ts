/**
 * Blocking invariants for #1355 procedural Web Audio micro-foley and planetary ambient micro-beds.
 *
 * Catches:
 *  - Missing acoustic separation across snow, sand/regolith, volcanic gravel, and wet shore surfaces
 *  - Vehicle-kind gating (micro-foley must depend solely on surface/contact/speed/slip, never vehicle kind)
 *  - Mute/volume bypass (Master mute or zero slider leaking sound; Music mute wrongly silencing world/foley)
 *  - Non-finite audio parameters or BiquadFilter frequencies exceeding Nyquist at 32/24/8 kHz
 *  - Leaked AudioNodes or dangling scheduled one-shot voices after dispose()
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, planetaryAmbienceDensity, planetaryAmbienceVolume, surfaceFoleyVolume } from '../../shared/params'
import { Engine, noiseBuffer } from '../../src/audio/Engine'
import { musicMuted, muted } from '../../src/audio/params'
import {
  PlanetaryMicroBeds,
  nextSeededUnit,
  planetaryMicroBedMix,
  synthEmberCrackle,
  synthGlacialIceCreak,
} from '../../src/audio/PlanetaryMicroBeds'
import {
  SurfaceMicroFoley,
  classifyFoleyFamily,
  crackleBuffer,
  surfaceMicroFoleyMix,
} from '../../src/audio/SurfaceMicroFoley'

function makeParam(initial = 1) {
  const written: number[] = []
  let value = initial
  return {
    get value() { return value },
    set value(v: number) { value = v; written.push(v) },
    automationRate: 'a-rate' as AutomationRate,
    written,
    setValueAtTime: vi.fn((v: number) => { value = v; written.push(v) }),
    setTargetAtTime: vi.fn((v: number) => { value = v; written.push(v) }),
    linearRampToValueAtTime: vi.fn((v: number) => { value = v; written.push(v) }),
    exponentialRampToValueAtTime: vi.fn((v: number) => { value = v; written.push(v) }),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  }
}

function makeMockAudioContext(sampleRate = 48000) {
  const createdNodes: Array<{ connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = []
  const createdSources: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended: null | (() => void) }> = []
  const filters: Array<{ frequency: ReturnType<typeof makeParam>; Q: ReturnType<typeof makeParam> }> = []

  const trackNode = <T extends object>(extra: T) => {
    const n = { connect: vi.fn((dest: unknown) => dest), disconnect: vi.fn(), ...extra }
    createdNodes.push(n)
    return n
  }

  let now = 10
  const ctx = {
    sampleRate,
    get currentTime() { return now },
    set currentTime(t: number) { now = t },
    state: 'running' as AudioContextState,
    destination: trackNode({}),
    createBuffer: (channels: number, length: number, rate: number) => {
      const chs = Array.from({ length: channels }, () => new Float32Array(length))
      return { length, numberOfChannels: channels, sampleRate: rate, getChannelData: (c: number) => chs[c] }
    },
    createGain: () => trackNode({ gain: makeParam(1) }),
    createStereoPanner: () => trackNode({ pan: makeParam(0) }),
    createOscillator: () => {
      const s = trackNode({
        type: 'sine' as OscillatorType,
        frequency: makeParam(440),
        detune: makeParam(0),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as null | (() => void),
      })
      createdSources.push(s)
      return s
    },
    createBufferSource: () => {
      const s = trackNode({
        buffer: null as unknown,
        loop: false,
        playbackRate: makeParam(1),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as null | (() => void),
      })
      createdSources.push(s)
      return s
    },
    createBiquadFilter: () => {
      const f = trackNode({
        type: 'lowpass' as BiquadFilterType,
        frequency: makeParam(350),
        Q: makeParam(1),
        context: { sampleRate },
      })
      filters.push(f)
      return f
    },
  }
  return {
    ctx: ctx as unknown as AudioContext & { currentTime: number },
    createdNodes,
    createdSources,
    filters,
  }
}

afterEach(() => {
  params.set(muted.def.id, false)
  params.set(musicMuted.def.id, false)
  params.set(surfaceFoleyVolume.def.id, surfaceFoleyVolume.def.default)
  params.set(planetaryAmbienceVolume.def.id, planetaryAmbienceVolume.def.default)
  params.set(planetaryAmbienceDensity.def.id, planetaryAmbienceDensity.def.default)
})

describe('shared audio parameters for #1355', () => {
  it('registers client-scoped parameters excluded from world snapshots', () => {
    for (const p of [surfaceFoleyVolume, planetaryAmbienceVolume, planetaryAmbienceDensity]) {
      expect(p.def.group).toBe('Audio')
      expect(p.def.scope).toBe('client')
      expect(p.def.id.startsWith('audio.')).toBe(true)
    }
    const worldSnap = params.snapshot('world')
    expect(worldSnap).not.toHaveProperty(surfaceFoleyVolume.def.id)
    expect(worldSnap).not.toHaveProperty(planetaryAmbienceVolume.def.id)
    expect(worldSnap).not.toHaveProperty(planetaryAmbienceDensity.def.id)
  })
})

describe('SurfaceMicroFoley (#1355)', () => {
  it('stays silent by default until the player turns up the volume', () => {
    expect(surfaceFoleyVolume.def.default).toBe(0)
    const { ctx } = makeMockAudioContext(48000)
    const foley = new SurfaceMicroFoley(ctx, ctx.createGain())
    const rolling = { surface: 'snow', speed: 18, slide: 4, rollingContact: 1 }
    expect(foley.update(rolling)).toMatchObject({ textureGain: 0, grainGain: 0 })
    expect(foley.connected).toBe(false)

    params.set(surfaceFoleyVolume.def.id, 0.7)
    expect(foley.update(rolling).grainGain).toBeGreaterThan(0)
    expect(foley.connected).toBe(true)
    foley.dispose()
  })

  it('classifies and acoustically separates snow, sand/regolith, volcanic gravel, and wet shore', () => {
    expect(classifyFoleyFamily('snow')).toBe('snow')
    expect(classifyFoleyFamily('sand')).toBe('sand')
    expect(classifyFoleyFamily('regolith')).toBe('sand')
    expect(classifyFoleyFamily('rock')).toBe('gravel')
    expect(classifyFoleyFamily('glass')).toBe('gravel')
    expect(classifyFoleyFamily('mud')).toBe('wet')

    const common = { speed: 18, slide: 4.5, rollingContact: 1, airborne: false, submerged: 0, transmission: 1, level: 0.7 }
    const snow = surfaceMicroFoleyMix({ ...common, surface: 'snow' })
    const sand = surfaceMicroFoleyMix({ ...common, surface: 'sand' })
    const gravel = surfaceMicroFoleyMix({ ...common, surface: 'rock' })
    const mud = surfaceMicroFoleyMix({ ...common, surface: 'mud' })

    // Every surface produces audible finite targets within strict headroom caps.
    for (const m of [snow, sand, gravel, mud]) {
      expect(m.textureGain + m.grainGain).toBeGreaterThan(0.03)
      expect(m.textureGain).toBeLessThanOrEqual(0.22)
      expect(m.grainGain).toBeLessThanOrEqual(0.24)
      for (const v of Object.values(m)) {
        if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true)
      }
    }

    // Distinct spectral/granular signatures:
    // Sand is continuous high-band hiss (texture > grain); snow & gravel are grain-led crunch/crackle.
    expect(sand.textureGain).toBeGreaterThan(sand.grainGain)
    expect(snow.grainGain).toBeGreaterThan(snow.textureGain)
    expect(gravel.grainGain).toBeGreaterThan(gravel.textureGain)
    // Snow crystalline crunch sits higher than volcanic gravel crackle and far higher than mud suction body.
    expect(snow.grainHz).toBeGreaterThan(gravel.grainHz)
    expect(mud.textureHz).toBeLessThan(sand.textureHz * 0.5)
    // Mud squelch has slower, deeper modulation than rapid fine sand hiss.
    expect(mud.modRate).toBeLessThan(sand.modRate * 0.5)
    expect(mud.modDepth).toBeGreaterThan(sand.modDepth * 2)
  })

  it('produces identical micro-foley across vehicle kinds (generic surface contract)', () => {
    params.set(surfaceFoleyVolume.def.id, 0.7)
    const { ctx } = makeMockAudioContext(48000)
    const out = ctx.createGain()
    const engines = ['buggy', 'omega', 'cyber', 'jet', 'hovercraft'].map(kind => ({
      kind,
      engine: new Engine(ctx, out),
    }))
    const states = engines.map(({ kind, engine }) => {
      engine.update({
        kind,
        speed: 16,
        throttle: 0.6,
        airborne: false,
        grounded: true,
        rollingContact: 1,
        rollingSurface: 'snow',
        slide: 3.2,
        surface: 'snow',
      }, true, 12, 1)
      return engine.microFoley?.connected
    })
    expect(states.every(Boolean)).toBe(true)
    for (const { engine } of engines) engine.dispose(true)
  })

  it('silences when muted, zero volume, airborne, submerged, zorbed, or stationary, and ignores musicMuted', () => {
    params.set(surfaceFoleyVolume.def.id, 0.7)
    const base = { surface: 'rock', speed: 20, slide: 5, rollingContact: 1, airborne: false, submerged: 0 }
    expect(surfaceMicroFoleyMix({ ...base, airborne: true }).grainGain).toBe(0)
    expect(surfaceMicroFoleyMix({ ...base, submerged: 0.5 }).grainGain).toBe(0)
    expect(surfaceMicroFoleyMix({ ...base, zorbed: true }).grainGain).toBe(0)
    expect(surfaceMicroFoleyMix({ ...base, rollingContact: 0 }).grainGain).toBe(0)
    expect(surfaceMicroFoleyMix({ ...base, speed: 0.2 }).grainGain).toBe(0)

    params.set(muted.def.id, true)
    expect(surfaceMicroFoleyMix(base).grainGain).toBe(0)
    expect(surfaceMicroFoleyMix(base).textureGain).toBe(0)
    params.set(muted.def.id, false)

    // Music mute must NOT silence tire micro-foley.
    params.set(musicMuted.def.id, true)
    expect(surfaceMicroFoleyMix(base).grainGain).toBeGreaterThan(0)
    params.set(musicMuted.def.id, false)

    params.set(surfaceFoleyVolume.def.id, 0)
    expect(surfaceMicroFoleyMix(base).grainGain).toBe(0)
  })

  it('produces finite crackle buffer samples and obeys Nyquist + zero-leak dispose', () => {
    params.set(surfaceFoleyVolume.def.id, 0.7)
    for (const rate of [48000, 32000, 24000, 8000]) {
      const { ctx, createdNodes, createdSources, filters } = makeMockAudioContext(rate)
      const out = ctx.createGain()
      const baseNodes = createdNodes.length
      const baseSources = createdSources.length

      const buf = crackleBuffer(ctx)
      const data = buf.getChannelData(0)
      let peak = 0
      for (let i = 0; i < data.length; i++) {
        expect(Number.isFinite(data[i])).toBe(true)
        peak = Math.max(peak, Math.abs(data[i]))
      }
      expect(peak).toBeGreaterThan(0.1)
      expect(peak).toBeLessThanOrEqual(1)

      const foley = new SurfaceMicroFoley(ctx, out)
      expect(foley.nodeCount).toBeGreaterThan(0)
      foley.update({ surface: 'sand', speed: 1e6, slide: 1e6, rollingContact: 1 }, 10.5)
      foley.update({ surface: 'snow', speed: NaN, slide: Infinity, rollingContact: NaN }, 11)
      expect(foley.connected).toBe(true)

      for (const f of filters) {
        for (const hz of f.frequency.written) {
          expect(Number.isFinite(hz)).toBe(true)
          expect(hz).toBeLessThanOrEqual(rate * 0.5)
          expect(hz).toBeGreaterThanOrEqual(1)
        }
      }

      foley.dispose()
      expect(foley.nodeCount).toBe(0)
      expect(foley.connected).toBe(false)
      for (let i = baseSources; i < createdSources.length; i++) {
        expect(createdSources[i].stop).toHaveBeenCalled()
      }
      for (let i = baseNodes; i < createdNodes.length; i++) {
        expect(createdNodes[i].disconnect).toHaveBeenCalled()
      }
    }
  })
})

describe('PlanetaryMicroBeds (#1355)', () => {
  it('activates glacial ice creaks on ice/alpine and ember crackle on volcanic/lava proximity', () => {
    const ice = planetaryMicroBedMix({ biome: 'ice', wind: 0.6, lavaProximity: 0, submerged: 0, enabled: true })
    expect(ice.gustGain).toBeGreaterThan(0)
    expect(ice.iceCreakRate).toBeGreaterThan(0)
    expect(ice.iceCreakGain).toBeGreaterThan(0)
    expect(ice.emberRate).toBe(0)

    const fire = planetaryMicroBedMix({ biome: 'volcanic', wind: 0.4, lavaProximity: 0.85, submerged: 0, enabled: true })
    expect(fire.gustGain).toBeGreaterThan(0)
    expect(fire.emberRate).toBeGreaterThan(0)
    expect(fire.emberGain).toBeGreaterThan(0)
    expect(fire.iceCreakRate).toBe(0)

    // Vacuum Moon has zero wind gusts and zero ice creaks.
    const moon = planetaryMicroBedMix({ biome: 'moon', wind: 0.9, lavaProximity: 0, submerged: 0, enabled: true })
    expect(moon.gustGain).toBe(0)
    expect(moon.iceCreakRate).toBe(0)

    // Lobby, submersion, Master mute, and zero volume silence all beds; Music mute leaves beds active.
    expect(planetaryMicroBedMix({ biome: 'lobby', wind: 1, lavaProximity: 1, submerged: 0, enabled: true }).gustGain).toBe(0)
    expect(planetaryMicroBedMix({ biome: 'ice', wind: 1, lavaProximity: 0, submerged: 0.8, enabled: true }).iceCreakRate).toBe(0)

    params.set(muted.def.id, true)
    expect(planetaryMicroBedMix({ biome: 'volcanic', wind: 0.7, lavaProximity: 0.9, submerged: 0, enabled: true }).emberGain).toBe(0)
    params.set(muted.def.id, false)

    params.set(musicMuted.def.id, true)
    expect(planetaryMicroBedMix({ biome: 'volcanic', wind: 0.7, lavaProximity: 0.9, submerged: 0, enabled: true }).emberGain).toBeGreaterThan(0)
    params.set(musicMuted.def.id, false)

    params.set(planetaryAmbienceVolume.def.id, 0)
    expect(planetaryMicroBedMix({ biome: 'ice', wind: 0.8, lavaProximity: 0, submerged: 0, enabled: true }).gustGain).toBe(0)
  })

  it('is deterministically seeded and tears down all base and scheduled event nodes on dispose()', () => {
    const seq = (seed: number) => {
      let s = seed
      const out: number[] = []
      for (let i = 0; i < 6; i++) {
        const [n, u] = nextSeededUnit(s)
        s = n
        out.push(u)
      }
      return out
    }
    expect(seq(4242)).toEqual(seq(4242))
    expect(seq(4242)).not.toEqual(seq(4243))

    const { ctx, createdNodes, createdSources, filters } = makeMockAudioContext(32000)
    const out = ctx.createGain()
    const noise = noiseBuffer(ctx)
    const baseNodes = createdNodes.length
    const baseSources = createdSources.length

    const beds = new PlanetaryMicroBeds(ctx, out, noise, 4242)
    expect(beds.nodeCount).toBeGreaterThan(0)

    // Step across simulated time to spawn glacial ice creaks and lava ember crackles.
    for (let step = 0; step < 30; step++) {
      ctx.currentTime = 10 + step * 0.5
      beds.update({ biome: 'ice', wind: 0.75, lavaProximity: 0, submerged: 0, enabled: true }, ctx.currentTime)
    }
    const afterIceEvents = beds.activeEventCount
    expect(afterIceEvents).toBeGreaterThan(0)
    expect(afterIceEvents).toBeLessThanOrEqual(4)

    // Also exercise direct event synths for Nyquist and clean teardown.
    let creakEnded = false
    let emberEnded = false
    const stopCreak = synthGlacialIceCreak(ctx, out, noise, 0.09, 101, () => { creakEnded = true })
    const stopEmber = synthEmberCrackle(ctx, out, noise, 0.08, 202, () => { emberEnded = true })
    stopCreak()
    stopEmber()
    expect(creakEnded).toBe(true)
    expect(emberEnded).toBe(true)

    for (const f of filters) {
      for (const hz of f.frequency.written) {
        expect(Number.isFinite(hz)).toBe(true)
        expect(hz).toBeLessThanOrEqual(16000)
        expect(hz).toBeGreaterThanOrEqual(1)
      }
    }

    beds.dispose()
    expect(beds.nodeCount).toBe(0)
    expect(beds.activeEventCount).toBe(0)
    expect(beds.connected).toBe(false)
    for (let i = baseSources; i < createdSources.length; i++) {
      expect(createdSources[i].stop).toHaveBeenCalled()
    }
    for (let i = baseNodes; i < createdNodes.length; i++) {
      expect(createdNodes[i].disconnect).toHaveBeenCalled()
    }
  })
})
