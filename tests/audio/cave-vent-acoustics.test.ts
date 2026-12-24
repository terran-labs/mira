import * as THREE from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import {
  CAVERN_WIND_MIN,
  CavernAcoustics,
  THERMAL_VENT_FAR,
  THERMAL_VENT_PEAK,
  cavernAcousticsAt,
  cavernWindAttenuation,
  seaCaveEnclosureAt,
  thermalVentProximityAt,
} from '../../src/audio/CavernAcoustics'
import { UnderwaterAmbience } from '../../src/audio/UnderwaterAmbience'
import { WeatherWind } from '../../src/audio/weatherWind'
import type { AudioTerrain } from '../../src/audio/WorldAudio'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import type { SeaCavernPlacement } from '../../src/world/terrain/caves/seaCaveLayout'

function makeParam(initial = 0) {
  return {
    value: initial,
    automationRate: 'a-rate',
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(function (this: { value: number }, v: number) { this.value = v }),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  }
}

function makeMockAudioContext() {
  const nodes: Array<{
    connect: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
    start: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
    kind: string
    loop?: boolean
    gain?: ReturnType<typeof makeParam>
    frequency?: ReturnType<typeof makeParam>
    Q?: ReturnType<typeof makeParam>
    delayTime?: ReturnType<typeof makeParam>
    pan?: ReturnType<typeof makeParam>
  }> = []

  const makeNode = (kind: string) => {
    const n = {
      kind,
      type: 'lowpass',
      buffer: null as AudioBuffer | null,
      loop: false,
      onended: null as (() => void) | null,
      gain: makeParam(0),
      frequency: makeParam(440),
      Q: makeParam(1),
      delayTime: makeParam(0),
      pan: makeParam(0),
      connect: vi.fn(function (target: unknown) { return target }),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }
    nodes.push(n)
    return n
  }

  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    createGain: () => makeNode('gain'),
    createBiquadFilter: () => makeNode('biquad'),
    createDelay: () => makeNode('delay'),
    createBufferSource: () => makeNode('bufferSource'),
    createOscillator: () => makeNode('oscillator'),
    createStereoPanner: () => makeNode('panner'),
    createChannelMerger: () => makeNode('merger'),
    createBuffer: (_ch: number, len: number) => ({
      length: len,
      numberOfChannels: 1,
      sampleRate: 48000,
      getChannelData: () => new Float32Array(len),
    }),
  }

  return { ctx: ctx as unknown as AudioContext, rawCtx: ctx, nodes }
}

function makeThroughCavern(overrides: Partial<CavernPlacement> = {}): CavernPlacement {
  const groundHeights = new Float32Array(40 * 40).fill(68)
  const groundVolcanic = new Float32Array(40 * 40).fill(0)
  return {
    x: 0,
    z: 0,
    y: 20,
    dirX: 1,
    dirZ: 0,
    length: 120,
    bend: 0,
    tunnelHalf: 6.5,
    tunnelHeight: 7,
    chamberLong: 0,
    chamberWide: 0,
    chamberHeight: 0,
    apron: 12,
    portal: 14,
    exitPortal: 106,
    exitY: 20,
    through: true,
    archetype: 'tight-tunnel',
    centreX: 60,
    centreZ: 0,
    clearRadius: 85,
    seed: 101,
    hasCrystals: false,
    ground: { ix0: 480, iz0: 492, nx: 40, nz: 40, heights: groundHeights, volcanic: groundVolcanic },
    ...overrides,
  }
}

function makeTerrain(opts: {
  size?: number
  cell?: number
  caverns?: CavernPlacement[]
  thermalVents?: { x: number; y: number; z: number; height: number }[]
} = {}): AudioTerrain {
  const size = opts.size ?? 4096
  const cell = opts.cell ?? 4
  return {
    size,
    heightAt: () => 20,
    data: {
      size,
      cell,
      caverns: opts.caverns ?? [],
    },
    thermalVentSites: () => opts.thermalVents ?? [],
  } as unknown as AudioTerrain
}

function makeSubmergedCavern(cx: number, cz: number, floorY = -28): SeaCavernPlacement {
  const groundHeights = new Float32Array(40 * 40).fill(floorY + 14)
  const groundVolcanic = new Float32Array(40 * 40).fill(0)
  return {
    x: cx - 40,
    z: cz,
    y: floorY,
    dirX: 1,
    dirZ: 0,
    length: 80,
    bend: 0,
    tunnelHalf: 8,
    tunnelHeight: 9,
    chamberLong: 16,
    chamberWide: 15.5,
    chamberHeight: 11,
    chamberS: 40,
    apron: 12,
    portal: 10,
    exitPortal: 70,
    exitY: floorY,
    through: true,
    archetype: 'cavern',
    submerged: true,
    centreX: cx,
    centreZ: cz,
    clearRadius: 72,
    seed: 705,
    hasCrystals: true,
    ground: { ix0: 480, iz0: 492, nx: 40, nz: 40, heights: groundHeights, volcanic: groundVolcanic },
  }
}

describe('mountain cavern and through-tunnel acoustics (#662)', () => {
  it('ramps enclosure smoothly through tight bores and cathedral tunnels and stays 0 outdoors or on the roof', () => {
    const tight = makeThroughCavern({ archetype: 'tight-tunnel', hasCrystals: false })
    const cathedral = makeThroughCavern({
      x: 500,
      centreX: 560,
      archetype: 'grand-cathedral',
      tunnelHalf: 8.5,
      tunnelHeight: 9.5,
      chamberS: 60,
      chamberLong: 24,
      chamberWide: 20,
      chamberHeight: 18,
      hasCrystals: true,
    })
    const terrain = makeTerrain({ caverns: [tight, cathedral] })

    // Outdoors before entry portal and beyond exit portal: strictly 0.
    expect(cavernAcousticsAt(terrain, { x: 0, y: 22, z: 0 }).enclosure).toBe(0)
    expect(cavernAcousticsAt(terrain, { x: 120, y: 22, z: 0 }).enclosure).toBe(0)

    // Driving over the mountain top above the roof: strictly 0.
    expect(cavernAcousticsAt(terrain, { x: 60, y: 74, z: 0 }).enclosure).toBe(0)

    // Smooth monotonic rise entering tight bore, full enclosure at center, smooth decay exiting.
    const entrySamples = [6, 12, 18, 26, 36, 60].map((x) => cavernAcousticsAt(terrain, { x, y: 22.5, z: 0 }).enclosure)
    expect(entrySamples[0]).toBe(0)
    for (let i = 1; i < entrySamples.length; i++) {
      expect(entrySamples[i]).toBeGreaterThanOrEqual(entrySamples[i - 1])
    }
    expect(entrySamples.at(-1)).toBeCloseTo(1, 3)

    const exitSamples = [60, 84, 94, 102, 108, 114].map((x) => cavernAcousticsAt(terrain, { x, y: 22.5, z: 0 }).enclosure)
    for (let i = 1; i < exitSamples.length; i++) {
      expect(exitSamples[i]).toBeLessThanOrEqual(exitSamples[i - 1])
    }
    expect(exitSamples.at(-1)).toBe(0)

    // Compare cavernScale: cathedral vault >> tight bore, and crystal shimmer only inside crystal cavern.
    const inTight = cavernAcousticsAt(terrain, { x: 60, y: 22.5, z: 0 })
    const inCathedral = cavernAcousticsAt(terrain, { x: 560, y: 23, z: 0 })
    expect(inTight.enclosure).toBeCloseTo(1, 3)
    expect(inCathedral.enclosure).toBeCloseTo(1, 3)
    expect(inTight.scale).toBeLessThan(0.35)
    expect(inCathedral.scale).toBeGreaterThan(0.88)
    expect(inTight.hasCrystals).toBe(0)
    expect(inCathedral.hasCrystals).toBeGreaterThan(0.95)

    // Toroidal world wrap parity: position shifted by +4096 m resolves identically.
    const wrapped = cavernAcousticsAt(terrain, { x: 560 + 4096, y: 23, z: -4096 })
    expect(wrapped.enclosure).toBeCloseTo(inCathedral.enclosure, 4)
    expect(wrapped.scale).toBeCloseTo(inCathedral.scale, 4)
  })

  it('attenuates exterior surface wind inside tunnels and recovers smoothly at portals', () => {
    expect(cavernWindAttenuation(0)).toBe(1)
    expect(cavernWindAttenuation(1)).toBeCloseTo(CAVERN_WIND_MIN, 5)
    let prev = 1
    for (let e = 0.05; e <= 1.0001; e += 0.05) {
      const a = cavernWindAttenuation(e)
      expect(a).toBeLessThanOrEqual(prev)
      expect(a).toBeGreaterThanOrEqual(CAVERN_WIND_MIN)
      prev = a
    }

    const { ctx } = makeMockAudioContext()
    const out = ctx.createGain()
    const wind = new WeatherWind(ctx, out)
    const pos = new THREE.Vector3(0, 40, 0)
    const rot = new THREE.Quaternion()
    const outdoor = wind.update(pos, rot, 1.0, true, 1, 0)
    expect(wind.windAtten).toBe(1)
    const sheltered = wind.update(pos, rot, 1.2, true, 1, 1)
    expect(wind.windAtten).toBeCloseTo(CAVERN_WIND_MIN, 5)
    if (outdoor > 0) expect(sheltered).toBeCloseTo(outdoor * CAVERN_WIND_MIN, 4)
    const portal = wind.update(pos, rot, 1.4, true, 1, 0.2)
    expect(wind.windAtten).toBeGreaterThan(CAVERN_WIND_MIN)
    expect(wind.windAtten).toBeLessThan(1)
    expect(Number.isFinite(portal)).toBe(true)
    wind.dispose()
  })

  it('keeps cavern reverb wet send strictly 0 outdoors, scales for tight vs cathedral, and disposes cleanly', () => {
    const { ctx, nodes } = makeMockAudioContext()
    const out = ctx.createGain()
    const noise = ctx.createBuffer(1, 1024, 48000)
    const cav = new CavernAcoustics(ctx, out, noise)
    const ownedCount = cav.nodeCount
    expect(ownedCount).toBeGreaterThan(10)

    // Outdoors: strictly 0 wet send, never connects wet output to destination bus.
    expect(cav.update(0, 0, 0, true, 0.45, 0)).toBe(0)
    expect(cav.reverbWet).toBe(0)

    // Tight bore vs grand cathedral wet level.
    const wetTight = cav.update(1, 0.2, 0, true, 0.45, 1)
    const wetCathedral = cav.update(1, 0.95, 1, true, 0.45, 2)
    expect(wetTight).toBeGreaterThan(0.25)
    expect(wetCathedral).toBeGreaterThan(wetTight)

    // Back outdoors / disabled: strictly 0.
    expect(cav.update(0, 0, 0, true, 0.45, 3)).toBe(0)
    expect(cav.update(1, 0.9, 1, false, 0.45, 4)).toBe(0)
    expect(cav.reverbWet).toBe(0)

    // Clean disposal stops all sources and disconnects every owned node once.
    const owned = nodes.slice(1) // index 0 is external `out`
    cav.dispose()
    expect(cav.nodeCount).toBe(0)
    for (const n of owned) {
      expect(n.disconnect).toHaveBeenCalled()
    }
  })
})

describe('underwater hydrothermal vent and sea-cave acoustics (#694)', () => {
  it('measures hydrothermal vent proximity strictly underwater and handles toroidal wrapping', () => {
    const terrain = makeTerrain({
      thermalVents: [{ x: 100, y: -32, z: -200, height: 6 }],
    })
    const mouthY = -32 + 6 * 0.65

    // Above water: strictly 0 even directly over the vent.
    expect(thermalVentProximityAt(terrain, { x: 100, y: mouthY, z: -200 }, 0)).toBe(0)
    expect(thermalVentProximityAt(terrain, { x: 100, y: 5, z: -200 }, -5)).toBe(0)

    // Underwater distance envelope: 0 beyond 65 m, rising smoothly, 1 inside 18 m.
    expect(thermalVentProximityAt(terrain, { x: 100 + THERMAL_VENT_FAR + 1, y: mouthY, z: -200 }, 28)).toBe(0)
    const midFar = thermalVentProximityAt(terrain, { x: 100 + 48, y: mouthY, z: -200 }, 28)
    const midNear = thermalVentProximityAt(terrain, { x: 100 + 28, y: mouthY, z: -200 }, 28)
    const peak = thermalVentProximityAt(terrain, { x: 100 + THERMAL_VENT_PEAK - 2, y: mouthY, z: -200 }, 28)
    expect(midFar).toBeGreaterThan(0)
    expect(midNear).toBeGreaterThan(midFar)
    expect(peak).toBe(1)

    // Toroidal wrap parity.
    expect(thermalVentProximityAt(terrain, { x: 100 + 4096, y: mouthY, z: -200 }, 28)).toBe(1)
  })

  it('detects underwater sea-cave interior strictly underwater with smooth portal transitions and keeps airborne cavern acoustics off', () => {
    const sub = makeSubmergedCavern(240, -160, -28)
    const terrain = makeTerrain({ caverns: [sub] })

    // Above water: strictly 0.
    expect(seaCaveEnclosureAt(terrain, { x: 240, y: -23, z: -160 }, 0)).toBe(0)

    // Airborne cavern acoustics must ignore submerged sea caves.
    expect(cavernAcousticsAt(terrain, { x: 240, y: -23, z: -160 }).enclosure).toBe(0)

    // Open ocean far away: strictly 0.
    expect(seaCaveEnclosureAt(terrain, { x: 0, y: -23, z: 0 }, 23)).toBe(0)

    // Above the cave roof: strictly 0.
    expect(seaCaveEnclosureAt(terrain, { x: 240, y: -12, z: -160 }, 12)).toBe(0)

    // Outside entry portal -> inside mouth -> deep central chamber -> outside exit portal.
    const outsideEntry = seaCaveEnclosureAt(terrain, { x: 200, y: -23, z: -160 }, 23)
    const insideMouth = seaCaveEnclosureAt(terrain, { x: 214, y: -23, z: -160 }, 23)
    const center = seaCaveEnclosureAt(terrain, { x: 240, y: -23, z: -160 }, 23)
    const outsideExit = seaCaveEnclosureAt(terrain, { x: 280, y: -23, z: -160 }, 23)
    expect(outsideEntry).toBe(0)
    expect(insideMouth).toBeGreaterThan(0)
    expect(center).toBeCloseTo(1, 3)
    expect(outsideExit).toBe(0)
  })

  it('synthesizes vent rumble/bubbles and sea-cave stone/crystal voices strictly underwater and disposes cleanly', () => {
    const { ctx, rawCtx, nodes } = makeMockAudioContext()
    const out = ctx.createGain()
    const noise = ctx.createBuffer(1, 1024, 48000)
    const amb = new UnderwaterAmbience(ctx, out, noise, 42)

    // Above water: zero voices started.
    amb.update(0, 20, 1, { ventProximity: 1, seaCaveEnclosure: 1 })
    expect(nodes.some((n) => n.start.mock.calls.length > 0)).toBe(false)

    // Underwater near a hydrothermal vent and inside a sea cave: beds + bubble grains + crystal shimmer fire.
    rawCtx.currentTime = 1.0
    amb.update(26, 4, 1, { ventProximity: 0.9, seaCaveEnclosure: 0.85 })
    rawCtx.currentTime = 1.5
    amb.update(26, 4, 1, { ventProximity: 0.9, seaCaveEnclosure: 0.85 })
    rawCtx.currentTime = 2.5
    amb.update(26, 4, 1, { ventProximity: 0.9, seaCaveEnclosure: 0.85 })

    const startedOscs = nodes.filter((n) => n.kind === 'oscillator' && n.start.mock.calls.length > 0)
    const startedLoops = nodes.filter((n) => n.kind === 'bufferSource' && n.loop && n.start.mock.calls.length > 0)
    expect(startedLoops.length).toBe(2) // vent rumble bed + sea-cave vault bed
    expect(startedOscs.length).toBeGreaterThanOrEqual(2) // bubble grains + crystal shimmer

    // Clean disposal disconnects every created node once.
    const created = nodes.slice(1) // index 0 is external `out`
    amb.dispose()
    for (const n of created) {
      expect(n.disconnect).toHaveBeenCalledOnce()
    }
  })
})

describe('NaN and non-finite acoustic safety', () => {
  it('returns finite bounded values for every sensor and processor under non-finite inputs', () => {
    const terrain = makeTerrain({
      caverns: [makeThroughCavern(), makeSubmergedCavern(20, 20, -25)],
      thermalVents: [{ x: 10, y: -20, z: 10, height: 5 }],
    })
    for (const bad of [NaN, Infinity, -Infinity]) {
      const sample = cavernAcousticsAt(terrain, { x: bad, y: 20, z: 0 })
      expect(sample).toEqual({ enclosure: 0, scale: 0, hasCrystals: 0, wide: 0, high: 0, long: 0 })
      expect(cavernWindAttenuation(bad)).toBe(1)
      expect(thermalVentProximityAt(terrain, { x: bad, y: -18, z: 10 }, 20)).toBe(0)
      expect(thermalVentProximityAt(terrain, { x: 10, y: -18, z: 10 }, bad)).toBe(0)
      expect(seaCaveEnclosureAt(terrain, { x: 20, y: bad, z: 20 }, 20)).toBe(0)
      expect(seaCaveEnclosureAt(terrain, { x: 20, y: -20, z: 20 }, bad)).toBe(0)
    }

    const { ctx } = makeMockAudioContext()
    const cav = new CavernAcoustics(ctx, ctx.createGain(), ctx.createBuffer(1, 512, 48000))
    expect(cav.update(NaN, Infinity, -Infinity, true, NaN, 1)).toBe(0)
    expect(Number.isFinite(cav.reverbWet)).toBe(true)
    cav.dispose()
  })
})
