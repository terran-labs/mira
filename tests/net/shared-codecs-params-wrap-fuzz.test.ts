/**
 * Fuzz and edge-case invariant tests for shared/ wire codecs, parameter registry,
 * toroidal wrap math, room/seed/world parsers, GPU feature codes, chat buckets,
 * creature events, and wave kinematics.
 */
import { describe, expect, it } from 'vitest'
import { packChargeAim, unpackChargeAim } from '../../shared/chargeAim'
import { ChatBucket, cleanChatText } from '../../shared/chat'
import { CREATURE_ASIDE, CREATURE_PLANS, CREATURE_VISIT, creatureTripFits, decodeCreatureEvent, encodeCreatureEvent } from '../../shared/creatureEvents'
import { cleanDeviceLabel, cleanDeviceModel } from '../../shared/device'
import { cleanFeatureCodes, featureCodes, gpuFamily, gpuVendor } from '../../shared/gpu'
import { readLobbyPopulation } from '../../shared/lobbyPopulation'
import { stripBadgeLookalikes } from '../../shared/nameMarks'
import { params, sanitize, voiceVolume, worldGravity, worldLavaAltitude, worldSeed } from '../../shared/params'
import { hoverSubMode } from '../../shared/previewParams'
import {
  cleanBotKind, cleanColor, cleanDropReport, cleanKind, cleanTrim, cleanVehicleConfig, cleanZone,
  decodeState, encodeState, inZone, parseJson, STATE_BYTES, tileSize, type WireState,
} from '../../shared/protocol'
import { publicPlanetIdentity } from '../../shared/publicPlanetNames'
import { createdPublicRoom, exactPublicBase, exactPublicRoom, publicAvailabilitySlot, publicDirectorySlot, publicRoomAddress, publicSlot } from '../../shared/publicRooms'
import { isPublicSearchRoom, publicSearchQuery } from '../../shared/publicSearch'
import { canonicalNameSeed, canonicalSeed, publicRecipeOf } from '../../shared/publicWorldIdentity'
import { cleanRecipeId, RECIPE_IDS } from '../../shared/recipes'
import { cleanReportReason, cleanReportText } from '../../shared/report'
import { cleanIceServers, cleanPublishSdp, cleanSdp } from '../../shared/voice'
import { buildWaves, waveOffset, wavePhases, waveSlope, waveVerticalSpeed } from '../../shared/water/waves'
import { nearestImage, wrapCoord, wrapDelta, wrapDistance } from '../../shared/wrap'

const BASE_STATE: WireState = {
  id: 7,
  t: 1731600000.25,
  p: [12, 4, -8],
  q: [0, 0, 0, 1],
  v: [5, 0, -10],
  w: [0, 0.2, 0],
  input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false },
}

describe('shared/params sanitize, listener isolation, and applySnapshot hardening', () => {
  it('rejects null, empty strings, booleans, objects, and Symbols on numeric params without throwing or clamping to 0', () => {
    const hostileValues: unknown[] = [
      null,
      undefined,
      '',
      '   ',
      false,
      true,
      [],
      {},
      Symbol('x'),
      { valueOf() { throw new Error('boom') } },
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]
    for (const raw of hostileValues) {
      expect(() => sanitize(worldGravity.def, raw)).not.toThrow()
      expect(sanitize(worldGravity.def, raw)).toBe(worldGravity.def.default)
      expect(sanitize(worldSeed.def, raw)).toBe(worldSeed.def.default)
    }
    // Valid numeric strings still coerce cleanly.
    expect(sanitize(worldGravity.def, ' 4.5 ')).toBe(4.5)
    expect(sanitize(worldSeed.def, '42.6')).toBe(43)
    // Negative zero is normalized to +0.
    expect(Object.is(sanitize(worldLavaAltitude.def, -0), 0)).toBe(true)
    expect(Object.is(sanitize(worldLavaAltitude.def, '-0'), 0)).toBe(true)
  })

  it('coerces booleans on 0/1 numeric toggles like hover.subMode while still rejecting hostile values and continuous sliders', () => {
    const prev = hoverSubMode.value
    try {
      expect(sanitize(hoverSubMode.def, false)).toBe(0)
      expect(sanitize(hoverSubMode.def, true)).toBe(1)
      params.set(hoverSubMode.def.id, false)
      expect(hoverSubMode.value).toBe(0)
      params.set(hoverSubMode.def.id, true)
      expect(hoverSubMode.value).toBe(1)

      const choiceToggle = { id: 'test.choiceToggle', label: 'Toggle', group: 'Test', scope: 'client' as const, default: 1, choices: [0, 1] as const }
      expect(sanitize(choiceToggle, false)).toBe(0)
      expect(sanitize(choiceToggle, true)).toBe(1)

      for (const bad of [null, undefined, '', '   ', [], {}, Symbol('sub'), Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => sanitize(hoverSubMode.def, bad)).not.toThrow()
        expect(sanitize(hoverSubMode.def, bad)).toBe(hoverSubMode.def.default)
      }

      // Continuous 0..1 sliders (step < 1) still reject booleans instead of jumping to 0 or 1.
      expect(sanitize(voiceVolume.def, false)).toBe(voiceVolume.def.default)
      expect(sanitize(voiceVolume.def, true)).toBe(voiceVolume.def.default)
    } finally {
      params.set(hoverSubMode.def.id, prev)
    }
  })

  it('enforces one-sided min or max bounds and sanitizes hostile boolean inputs cleanly', () => {
    const minOnly = { id: 'test.minOnly', label: 'Min', group: 'Test', scope: 'client' as const, default: 5, min: 2 }
    const maxOnly = { id: 'test.maxOnly', label: 'Max', group: 'Test', scope: 'client' as const, default: 5, max: 10 }
    expect(sanitize(minOnly, -50)).toBe(2)
    expect(sanitize(minOnly, 999)).toBe(999)
    expect(sanitize(maxOnly, 50)).toBe(10)
    expect(sanitize(maxOnly, -99)).toBe(-99)

    const boolTrue = { id: 'test.bTrue', label: 'B', group: 'Test', scope: 'client' as const, default: true }
    const boolFalse = { id: 'test.bFalse', label: 'B', group: 'Test', scope: 'client' as const, default: false }
    for (const raw of [null, undefined, {}, [], Symbol('b'), Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(sanitize(boolTrue, raw)).toBe(true)
      expect(sanitize(boolFalse, raw)).toBe(false)
    }
    expect(sanitize(boolTrue, 0)).toBe(false)
    expect(sanitize(boolFalse, 1)).toBe(true)
  })

  it('isolates throwing listeners during params.set and completes applySnapshot across inherited/null payloads', () => {
    const prevGravity = worldGravity.value
    const prevLava = worldLavaAltitude.value
    const seen: string[] = []
    const offBad = params.onChange(() => { throw new Error('listener exploded') })
    const offGood = params.onChange((id) => { seen.push(id) })
    try {
      const proto = { 'world.gravity': 2.5 }
      const payload = Object.create(proto) as Record<string, unknown>
      payload['world.lavaAltitude'] = 12
      expect(() => params.applySnapshot(null as unknown as Record<string, unknown>, 'remote')).not.toThrow()
      expect(() => params.applySnapshot(payload, 'remote')).not.toThrow()
      // Inherited property must be ignored; own property must apply and notify healthy listeners.
      expect(worldGravity.value).toBe(prevGravity)
      expect(worldLavaAltitude.value).toBe(12)
      expect(seen).toContain('world.lavaAltitude')
    } finally {
      offBad()
      offGood()
      params.set('world.gravity', prevGravity, 'remote')
      params.set('world.lavaAltitude', prevLava, 'remote')
    }
  })
})

describe('shared/wrap toroidal math boundary and non-finite resilience', () => {
  it('never returns NaN or escapes [-size/2, size/2) on extreme, seam, or non-positive inputs', () => {
    const sizes = [1024, 2048, 4096, 1, 3]
    const samples = [
      -0, 0, -512, 512, -1024, 1024, -1024.0000000001, 1023.9999999999,
      -2048, 2048, 1e12, -1e12, 1e16, -1e16, 1e20, -1e20,
      Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
    ]
    for (const size of sizes) {
      const half = size * 0.5
      for (const v of samples) {
        const w = wrapCoord(v, size)
        expect(Number.isFinite(w)).toBe(true)
        expect(w).toBeGreaterThanOrEqual(-half)
        expect(w).toBeLessThan(half)
        expect(Object.is(w, -0)).toBe(false)
      }
    }

    // Non-positive or non-finite world size degrades without NaN.
    for (const badSize of [0, -2048, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(wrapCoord(10, badSize)).toBe(10)
      expect(wrapCoord(Number.NaN, badSize)).toBe(0)
      expect(nearestImage(10, -50, badSize)).toBe(10)
      expect(wrapDelta(3, 15, badSize)).toBe(12)
      expect(wrapDistance(0, 0, 3, 4, badSize)).toBe(5)
    }

    // Non-finite coordinates in wrapDistance must stay NaN so inZone never falsely matches.
    expect(Number.isNaN(wrapDistance(Number.NaN, 0, 0, 0, 2048))).toBe(true)
    const zone = { x: 0, z: 0, inner: 0, outer: 20, yMin: -10, yMax: 50 }
    expect(inZone(zone, [Number.NaN, 0, 0], 2048)).toBe(false)
    expect(inZone(zone, [10, 0, 0], Number.POSITIVE_INFINITY)).toBe(true)
  })
})

describe('shared/protocol binary and JSON fuzz hardening', () => {
  it('clamps signed-byte -128 input axes to [-1, 1] in decodeState', () => {
    const bytes = encodeState(BASE_STATE)
    // Offset 63..66 are input x, y, z, w signed bytes; 0x80 is Int8(-128).
    bytes[63] = 0x80
    bytes[64] = 0x80
    bytes[65] = 0x80
    bytes[66] = 0x80
    const decoded = decodeState(bytes)!
    expect(decoded).not.toBeNull()
    expect(decoded.input.x).toBe(-1)
    expect(decoded.input.y).toBe(-1)
    expect(decoded.input.z).toBe(-1)
    expect(decoded.input.w).toBe(-1)
  })

  it('keeps tileSize at the medium 2048 m default on null, empty string, booleans, objects, and Symbols', () => {
    for (const bad of [null, undefined, '', '   ', false, true, [], {}, Symbol('tile'), 'junk', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => tileSize(bad)).not.toThrow()
      expect(tileSize(bad)).toBe(2048)
    }
    expect(tileSize(0)).toBe(1024)
    expect(tileSize('0')).toBe(1024)
    expect(tileSize(1)).toBe(2048)
    expect(tileSize(2)).toBe(4096)
    expect(tileSize(-5)).toBe(1024)
    expect(tileSize(99)).toBe(4096)
  })

  it('survives hostile random binary buffers and malformed JSON/helpers without throwing', () => {
    let rng = 0x12345678
    const nextByte = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
      return rng & 0xff
    }
    for (let i = 0; i < 200; i++) {
      const len = i < 150 ? STATE_BYTES : (i % 100)
      const buf = new Uint8Array(len)
      for (let j = 0; j < len; j++) buf[j] = nextByte()
      if (len === STATE_BYTES && i % 2 === 0) buf[0] = 1
      const res = decodeState(buf)
      if (res) {
        expect(Number.isFinite(res.t)).toBe(true)
        expect(res.p.every(Number.isFinite)).toBe(true)
        expect(res.q.every(Number.isFinite)).toBe(true)
        expect(res.v.every(Number.isFinite)).toBe(true)
        expect(res.w.every(Number.isFinite)).toBe(true)
        expect(res.input.x).toBeGreaterThanOrEqual(-1)
        expect(res.input.x).toBeLessThanOrEqual(1)
        expect(res.input.y).toBeGreaterThanOrEqual(-1)
        expect(res.input.y).toBeLessThanOrEqual(1)
        expect(res.input.z).toBeGreaterThanOrEqual(-1)
        expect(res.input.z).toBeLessThanOrEqual(1)
        expect(res.input.w).toBeGreaterThanOrEqual(-1)
        expect(res.input.w).toBeLessThanOrEqual(1)
      }
    }

    expect(parseJson('{"__proto__":{"type":"ping"}}')).toBeNull()
    expect(parseJson(null as unknown as string)).toBeNull()
    expect(parseJson('[]')).toBeNull()
    expect(cleanDropReport([])).toBeNull()
    expect(cleanZone({ x: 0, z: 0, inner: 5, outer: 2, yMin: 0, yMax: 10 })).toBeNull()
    expect(cleanColor('#12345g')).toBeNull()
    expect(cleanTrim('#0c0e11')).toBeUndefined()
    expect(cleanKind('__proto__')).toBeNull()
    expect(cleanBotKind('tank')).toBeNull()
    expect(cleanVehicleConfig(-1)).toBe(0)
    expect(cleanVehicleConfig(1.5)).toBe(0)
  })
})

describe('shared/gpu, creatureEvents, chat, water/waves, and public room parsers', () => {
  it('featureCodes ignores Object.prototype keys and non-strings', () => {
    expect(featureCodes(['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty'])).toBe('')
    expect(featureCodes(['shader-f16', 'toString', 'timestamp-query'])).toBe('f16,ts')
    expect(cleanFeatureCodes('ts,toString')).toBeNull()
    expect(cleanFeatureCodes('ts,f16')).toBe('f16,ts')
    expect(gpuVendor(null, undefined, '')).toBe('unknown')
    expect(gpuFamily('ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max, Unspecified Version)')).toBe('Apple M2 Max')
  })

  it('creatureTripFits and decodeCreatureEvent reject prototype keys and non-finite timestamps', () => {
    expect(creatureTripFits({ kind: 'toString' as unknown as number, start: 0, end: 10 }, 0)).toBe(false)
    expect(creatureTripFits({ kind: CREATURE_VISIT, start: Number.NaN, end: 10 }, 0)).toBe(false)
    expect(creatureTripFits({ kind: CREATURE_VISIT, start: 0, end: Number.POSITIVE_INFINITY }, 0)).toBe(false)
    expect(creatureTripFits({ kind: CREATURE_ASIDE, start: 10, end: 20 }, Number.NaN)).toBe(false)
    expect(creatureTripFits({ kind: CREATURE_VISIT, start: 10, end: 20 }, 10)).toBe(true)

    const valid = encodeCreatureEvent({ plan: CREATURE_PLANS.sierraDeer, group: 0, member: 0, kind: CREATURE_VISIT, start: 10, end: 20, x: 40, z: -40, who: 1 })
    expect(decodeCreatureEvent(valid)).not.toBeNull()
    expect(decodeCreatureEvent([CREATURE_PLANS.sierraDeer, 0, 0, CREATURE_VISIT, -1e308, 1e308, 0, 0, 1])).toBeNull()
    expect(decodeCreatureEvent([99, 0, 0, CREATURE_VISIT, 10, 20, 0, 0, 1])).toBeNull()
  })

  it('ChatBucket ignores non-finite clocks without poisoning tokens', () => {
    const bucket = new ChatBucket(2, 5, 1000)
    expect(bucket.take(1000)).toBe(true)
    expect(bucket.take(Number.NaN)).toBe(true)
    expect(bucket.take(Number.POSITIVE_INFINITY)).toBe(false)
    expect(Number.isFinite(bucket.wait(1000))).toBe(true)
    expect(bucket.take(6000)).toBe(true)
    expect(cleanChatText('\u202ehello\x00world')).toBe('helloworld')
  })

  it('buildWaves and wavePhases stay finite on degenerate settings and clocks', () => {
    const set = buildWaves({
      tileSize: 0,
      height: Number.NaN,
      length: Number.NaN,
      direction: Number.NaN,
      gravity: -5,
      seed: Number.POSITIVE_INFINITY,
    })
    const phases = wavePhases(set, Number.NaN)
    expect(phases.every(Number.isFinite)).toBe(true)
    expect(Number.isFinite(waveOffset(set, phases, 10, 20))).toBe(true)
    const slope = waveSlope(set, phases, 10, 20)
    expect(Number.isFinite(slope.x) && Number.isFinite(slope.z)).toBe(true)
    expect(Number.isFinite(waveVerticalSpeed(set, phases, 10, 20))).toBe(true)
  })

  it('public rooms, search, planet names, chargeAim, voice, report, and device cleaners handle edge inputs', () => {
    expect(publicSlot('0')).toBeNull()
    expect(publicSlot('01')).toBeNull()
    expect(publicSlot('1025')).toBeNull()
    expect(publicDirectorySlot('2049')).toBeNull()
    expect(exactPublicBase('public-__proto__#1')).toBeNull()
    expect(exactPublicRoom('public-alpine#0')).toBeNull()
    expect(publicRoomAddress('public-alpine#1')).toBeNull()
    expect(publicRoomAddress('public-alpine')).toBe('public-alpine#1')
    expect(publicAvailabilitySlot('alpine', 'public-alpine#1')).toBe(1)
    expect(createdPublicRoom('public-alpine#1025~not-a-uuid')).toBeNull()
    expect(publicRecipeOf('public-alpine#2')).toBe('alpine')
    expect(publicPlanetIdentity('__proto__', 2)).toBeNull()
    expect(publicPlanetIdentity('alpine', 1)).toBeNull()
    expect(publicPlanetIdentity('alpine', 2)).not.toBeNull()
    expect(isPublicSearchRoom(null)).toBe(false)
    expect(publicSearchQuery('   !!!   ')).toBeNull()
    for (const r of RECIPE_IDS) {
      expect(cleanRecipeId(r)).toBe(r)
      const s = canonicalSeed(r)
      expect(Number.isInteger(s) && s >= 1 && s <= 999998).toBe(true)
      const ns = canonicalNameSeed(r)
      expect(Number.isInteger(ns) && ns >= 1 && ns <= 999999998).toBe(true)
    }

    const packed = packChargeAim(Number.NaN, [Number.NaN, Number.POSITIVE_INFINITY, 0])
    const unpacked = unpackChargeAim(packed)
    expect(unpacked).not.toBeNull()
    expect(unpacked!.d.every(Number.isFinite)).toBe(true)
    expect(unpackChargeAim(-1)).toBeNull()

    expect(cleanSdp(123)).toBeNull()
    expect(cleanPublishSdp('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=rtpmap:111 opus/48000/2\r\n', '0')).not.toBeNull()
    expect(cleanIceServers('not-array')).toEqual([])
    expect(cleanReportText('a\r\nbcc: evil@example.com', 64)).toBe('a bcc: evil@example.com')
    expect(cleanReportReason('other', 'line1\r\nline2')?.note).toBe('line1 line2')
    expect(cleanDeviceLabel('__proto__')).toBeUndefined()
    expect(cleanDeviceModel('Pixel 11 Pro')).toBe('Pixel 11 Pro')
    expect(readLobbyPopulation({ online: -1 })).toBeNull()
    expect(stripBadgeLookalikes('★Mira\u202e')).toBe('Mira')
  })
})
