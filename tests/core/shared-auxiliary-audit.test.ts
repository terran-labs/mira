import { describe, expect, it } from 'vitest'
import { CHARGE_OFF, ChargeAimReporter } from '../../shared/chargeAim'
import { buildWaves, shoalFactor, waveOffset, wavePhases, waveSlope, waveVerticalSpeed } from '../../shared/water/waves'
import {
  MAX_SURF_BREAKS, evalSurfField, evalSurfVertexHeight, packSurfUniformFrame, placeSurfBreaks, setActiveSurfBreaks, type SurfBreak, type Vec4Like,
} from '../../shared/water/surfBreaks'
import { cleanFrames } from '../../shared/crashText'
import { ChatBucket } from '../../shared/chat'
import { decideUniverseLifecycle, recordUniverseRoomReport, type UniversePlanet, type UniverseSnapshot } from '../../shared/universe'
import { cleanIceServers, cleanSdp } from '../../shared/voice'
import { gpuFamily } from '../../shared/gpu'
import { RECIPE_IDS } from '../../shared/recipes'

describe('shared auxiliary water, chargeAim, crashText, chat, universe, voice, and gpu audit', () => {
  it('guards ChargeAimReporter.step against non-finite now and charge', () => {
    const reporter = new ChargeAimReporter(0.15, 0.75)
    expect(reporter.step(NaN, 0.5, [0, 0, -1])).toBeNull()
    expect(reporter.step(1.0, NaN, [0, 0, -1])).toBeNull()
    const started = reporter.step(1.0, 0.5, [0, 0, -1])
    expect(started).not.toBeNull()
    expect(started!).toBeGreaterThanOrEqual(0)
    // Non-finite charge ends an active charge cleanly.
    expect(reporter.step(1.2, NaN, [0, 0, -1])).toBe(CHARGE_OFF)
    // Subsequent finite charge still works cleanly (sentAt was not poisoned).
    expect(reporter.step(1.5, 0.4, [0, 0, -1])).not.toBeNull()
  })

  it('guards shared/water/waves against non-finite dominantLength, coordinates, and phases', () => {
    expect(shoalFactor(2, Infinity)).toBe(1)
    expect(shoalFactor(2, NaN)).toBe(1)

    const set = buildWaves({ tileSize: 2048, height: 2, length: 40, direction: 0, gravity: 9.81, seed: 1 })
    const phases = wavePhases(set, 1.5)
    expect(waveOffset(set, phases, NaN, 0)).toBe(0)
    expect(waveOffset(set, phases, 0, Infinity)).toBe(0)
    expect(waveSlope(set, phases, NaN, 0)).toEqual({ x: 0, z: 0 })
    expect(waveVerticalSpeed(set, phases, 0, NaN)).toBe(0)

    const badPhases = [NaN, Infinity, 0, 0, 0]
    expect(Number.isFinite(waveOffset(set, badPhases, 10, 20))).toBe(true)
    const slope = waveSlope(set, badPhases, 10, 20)
    expect(Number.isFinite(slope.x + slope.z)).toBe(true)
    expect(Number.isFinite(waveVerticalSpeed(set, badPhases, 10, 20))).toBe(true)
  })

  it('guards shared/water/surfBreaks against non-finite coordinates, time, gravity, cellStep, and uniform scale', () => {
    const sampleBreak: SurfBreak = {
      cx: 0, cz: 0, ux: 1, uz: 0, rx: 140, rz: 110, wavelength: 50, phase0: 0, groupPhase0: 0, heightScale: 1,
    }
    const out = evalSurfField([sampleBreak], 2048, NaN, 0, 10, 1, 9.81, 6.5)
    expect(out.height).toBe(0)
    expect(Number.isFinite(out.dhdx + out.dhdz + out.dhdt + out.crest + out.foam + out.weight)).toBe(true)

    expect(evalSurfField([sampleBreak], 2048, 0, 0, 10, NaN, 9.81, 6.5).height).toBe(0)
    expect(evalSurfField([sampleBreak], 2048, 0, 0, 10, 1, 9.81, Infinity).height).toBe(0)
    expect(evalSurfVertexHeight([sampleBreak], 2048, NaN, 0, 10, 1, 9.81, 6.5, 4)).toBe(0)
    expect(evalSurfVertexHeight([sampleBreak], 2048, 0, 0, 10, NaN, 9.81, 6.5, NaN)).toBe(0)

    expect(placeSurfBreaks({
      seed: 1, size: 2048, resolution: 33, cell: 64, heights: new Float32Array(33 * 33), settings: { look: 3, dry: 0 },
    }, NaN)).toEqual([])

    const makeVec4 = (): Vec4Like => ({ x: 0, y: 0, z: 0, w: 0 })
    const geom = Array.from({ length: MAX_SURF_BREAKS }, makeVec4)
    const dir = Array.from({ length: MAX_SURF_BREAKS }, makeVec4)
    const phase = Array.from({ length: MAX_SURF_BREAKS }, makeVec4)
    const world = makeVec4()
    setActiveSurfBreaks([sampleBreak], NaN)
    const count = packSurfUniformFrame(NaN, NaN, false, false, geom, dir, phase, world, 1)
    expect(count).toBe(1)
    expect(Number.isFinite(phase[0].x + phase[0].y + phase[0].z)).toBe(true)
    expect(Number.isFinite(world.x + world.y)).toBe(true)
    expect(packSurfUniformFrame(1, 9.81, false, false, geom, dir, phase, world, NaN)).toBe(0)
    setActiveSurfBreaks([], 2048)
  })

  it('hardens cleanFrames against path traversal and huge inputs, and ChatBucket against non-finite config', () => {
    expect(cleanFrames('/src/../../etc/passwd.js:1:1 < /assets/app.js:10:2')).toBe('/assets/app.js:10:2')
    const huge = `${'/assets/a.js:1:1 < '.repeat(500)}`
    expect(cleanFrames(huge).split(' < ')).toHaveLength(3)

    const bucket = new ChatBucket(NaN, NaN, NaN)
    expect(bucket.take(1000)).toBe(true)
    expect(bucket.take(1000)).toBe(false)
    expect(Number.isFinite(bucket.wait(1000))).toBe(true)
  })

  it('guards universe lifecycle against non-finite now and lastCreatedAt', () => {
    const planet: UniversePlanet = {
      id: 'p1', generation: 1, biome: 'alpine', kind: 'anchor', createdAt: 1000,
    }
    const unchanged = recordUniverseRoomReport(planet, {
      generation: 1, sequence: 1, observedAt: 5000, connectedHumans: 1, held: 0, emptySince: null,
    }, NaN)
    expect(unchanged).toBe(planet)

    const planets: UniversePlanet[] = RECIPE_IDS.map((biome, i) => ({
      id: `a-${i}`,
      generation: 1,
      biome,
      kind: 'anchor',
      createdAt: 1000,
      report: { generation: 1, sequence: 1, observedAt: 5000, connectedHumans: biome === 'alpine' ? 8 : 0, held: 0, emptySince: null },
    }))
    const snapshot: UniverseSnapshot = {
      planets,
      lastCreatedAt: { alpine: NaN },
    }
    // Creation cooldown still enforced via planet.createdAt (1000 -> 5000 is < 10_000 ms cooldown).
    expect(decideUniverseLifecycle(snapshot, 5000)).toBeNull()
  })

  it('rejects NUL/control bytes in voice SDP/ICE URLs and caps oversized GPU renderer strings', () => {
    expect(cleanSdp('v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n\0')).toBeNull()
    expect(cleanIceServers([{ urls: ['stun:example.com:3478\x00evil', 'stun:ok.example.com:3478'] }])).toEqual([
      { urls: ['stun:ok.example.com:3478'] },
    ])
    const hugeRenderer = `ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 ${'x'.repeat(20000)})`
    expect(gpuFamily(hugeRenderer).length).toBeLessThanOrEqual(40)
  })
})
