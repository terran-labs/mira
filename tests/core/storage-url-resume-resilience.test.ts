import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { dailySeed } from '../../shared/publicWorldIdentity'
import { LOSS_KEY, LossRecorder, parseLossRecord } from '../../src/core/lossRecord'
import { snapshotPixelRatio } from '../../src/core/snapshotScale'
import { parseResume, prepareResume, RESUME_KEY, ResumeSession, safeResumePosition, type ResumeSnapshot } from '../../src/core/resume'
import { applyStartWorld } from '../../src/core/startWorld'
import { canonicalRoom, isDefaultRoom, roomFromQuery, roomLabel } from '../../src/core/roomAddress'
import { creatorKey, forgetCreatorKey, storeCreatorKey, takeCreatorKey } from '../../src/core/creatorKey'
import { localStore, NO_STORAGE, sessionStore } from '../../src/core/safeStorage'
import { readSavedWorlds, SAVED_WORLDS_KEY, SavedWorldStore } from '../../src/ui/galaxy/savedWorlds'
import { currentPlanet } from '../../src/world/planets'

const baseRenderer = {
  getPixelRatio: () => 1,
  domElement: { width: 390, height: 664 },
  info: { memory: { textures: 10, texturesSize: 1000, geometries: 10, attributesSize: 1000, renderTargets: 2, programs: 4, total: 2000 } },
}
const baseCtx = { level: () => 2, rung: () => 0, view: () => 'playing', frames: () => 42 }

const validResume = (overrides: Partial<ResumeSnapshot> = {}): ResumeSnapshot => ({
  version: 1,
  savedAt: Date.now(),
  room: 'lobby',
  seed: 42,
  wasHost: true,
  world: { 'world.seed': 42 },
  kind: 'buggy',
  colors: { body: '#123456', accent: '#abcdef' },
  p: [10, 12, 20],
  q: [0, 0, 0, 1],
  v: [0, 0, 0],
  w: [0, 0, 0],
  wingsOpen: false,
  special: false,
  zorbed: false,
  cameraMode: 0,
  timeOfDay: 11,
  ...overrides,
})

afterEach(() => {
  vi.unstubAllGlobals()
  params.set(worldSeed.def.id, 1, 'preset')
})

describe('LossRecorder corrupted storage & SecurityError resilience', () => {
  it('rejects malformed, partial, non-object, prototype-polluting, and oversized loss records without crashing reportLines()', () => {
    const poisonedPayloads = [
      '',
      '{truncated',
      'null',
      '123',
      '"hello"',
      '[]',
      '{}',
      '{"__proto__":{"polluted":true}}',
      JSON.stringify({ at: 'now', sinceStartS: 1, api: 'WebGPU', reason: null, message: '', weDisposed: false, level: 2, rung: 0, pixelRatio: 1, canvas: null, visibility: 'visible', view: 'playing', frames: 1, memory: null, liveBytes: null, commandBuffers: null, recent: [] }),
      JSON.stringify({ at: 'now', sinceStartS: 1, api: 'WebGPU', reason: null, message: '', weDisposed: false, level: 2, rung: 0, pixelRatio: 1, canvas: [390, 664], visibility: 'visible', view: 'playing', frames: 1, memory: null, liveBytes: null, commandBuffers: null, recent: null }),
      JSON.stringify({ at: 'now', sinceStartS: 1, api: 'WebGPU', reason: null, message: '', weDisposed: false, level: 2, rung: 0, pixelRatio: 1, canvas: [390, 664], visibility: 'visible', view: 'playing', frames: 1, memory: { textures: 'bad' }, liveBytes: null, commandBuffers: null, recent: [] }),
      ' '.repeat(64 * 1024 + 8),
    ]
    for (const raw of poisonedPayloads) {
      expect(parseLossRecord(raw)).toBeNull()
      const storage = { getItem: () => raw, setItem: () => {} }
      const recorder = new LossRecorder(baseRenderer, baseCtx, storage)
      expect(recorder.previous).toBeNull()
      expect(() => recorder.reportLines()).not.toThrow()
    }
  })

  it('survives SecurityError and QuotaExceededError on storage read and write', () => {
    const hostileStorage = {
      getItem: () => { throw new DOMException('Blocked', 'SecurityError') },
      setItem: () => { throw new DOMException('Quota exceeded', 'QuotaExceededError') },
    }
    const recorder = new LossRecorder(baseRenderer, baseCtx, hostileStorage)
    expect(recorder.previous).toBeNull()
    expect(() => recorder.record({ api: 'WebGPU', reason: 'destroyed', message: '' }, false)).not.toThrow()
    expect(recorder.reportLines().length).toBeGreaterThan(0)
  })
})

describe('snapshotPixelRatio bounds resilience', () => {
  it('preserves exact ratios across valid DPRs (0.5 to 4) and guards zero, negative, and non-finite inputs', () => {
    expect(snapshotPixelRatio(1, 2, 1280, 2048)).toBeCloseTo(1.6, 6)
    expect(snapshotPixelRatio(0.5, 4, 1000, 2048)).toBeCloseTo(2.048, 6)
    expect(snapshotPixelRatio(1, 3, 390, 2048)).toBe(3)
    expect(snapshotPixelRatio(2, 1, 1280, 2048)).toBe(2)

    const cases: [number, number, number, number][] = [
      [1, Number.NaN, 1280, 2048],
      [Number.NaN, 2, 1280, 2048],
      [1, 2, 1280, Number.NaN],
      [1, Number.POSITIVE_INFINITY, 0, 2048],
      [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, -100, -100],
      [0, 0, 1280, 2048],
      [-1, -2, 0, 0],
    ]
    for (const [cur, dev, side, max] of cases) {
      const ratio = snapshotPixelRatio(cur, dev, side, max)
      expect(Number.isFinite(ratio) && ratio > 0, `(${cur},${dev},${side},${max}) -> ${ratio}`).toBe(true)
    }
  })
})

describe('safeStorage, creatorKey, ResumeSession, and SavedWorldStore resilience', () => {
  it('returns null from safeStorage helpers when global getters throw SecurityError', () => {
    const desc = {
      configurable: true,
      get() { throw new DOMException('Blocked', 'SecurityError') },
    }
    const prevLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const prevSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    try {
      Object.defineProperty(globalThis, 'localStorage', desc)
      Object.defineProperty(globalThis, 'sessionStorage', desc)
      expect(localStore()).toBeNull()
      expect(sessionStore()).toBeNull()
      expect(creatorKey()).toBeNull()
      expect(storeCreatorKey('A'.repeat(40))).toBe(false)
      expect(() => forgetCreatorKey()).not.toThrow()
      expect(NO_STORAGE.getItem('x')).toBeNull()
      expect(() => NO_STORAGE.setItem('x', 'y')).toThrow()
    } finally {
      if (prevLocal) Object.defineProperty(globalThis, 'localStorage', prevLocal)
      else delete (globalThis as Record<string, unknown>).localStorage
      if (prevSession) Object.defineProperty(globalThis, 'sessionStorage', prevSession)
      else delete (globalThis as Record<string, unknown>).sessionStorage
    }
  })

  it('strips malformed percent-encoded #creator= fragments without throwing', () => {
    const taken = takeCreatorKey('https://mira.cc/?planet=alpine#creator=%E0%A4%A&keep=1')
    expect(taken).toEqual({ key: null, href: 'https://mira.cc/?planet=alpine#keep=1' })
  })

  it('rejects hostile and oversized resume JSON and survives blocked sessionStorage on save()', () => {
    for (const raw of ['', '{bad', 'null', '[]', '123', '{"__proto__":{"version":1}}', 'x'.repeat(256 * 1024 + 1)]) {
      expect(parseResume(raw)).toBeNull()
    }
    const throwingStorage = {
      getItem: () => { throw new DOMException('Blocked', 'SecurityError') },
      setItem: () => { throw new DOMException('Quota exceeded', 'QuotaExceededError') },
    }
    expect(prepareResume(new URLSearchParams(), throwingStorage)).toBeNull()

    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    const snap = validResume()
    const session = new ResumeSession({
      game: { input: { state: { special: false } } },
      player: { kind: 'buggy', colors: snap.colors, wingsOpen: false, zorbed: true, getState: () => snap },
      terrain: { size: 100, heightAt: () => 5 },
      room: 'lobby',
      saved: null,
      storage: throwingStorage,
    } as never)
    try {
      session.update(2)
      expect(() => session.save()).not.toThrow()
    } finally {
      session.dispose()
    }
  })

  it('preserves no-reset pose resume in deep water, deep lava, cavern floor, Zorb, and across all vehicle kinds', () => {
    const kinds = ['buggy', 'jet', 'hovercraft', 'tank', 'cyber', 'omega', 'rey'] as const
    for (const kind of kinds) {
      const snap = validResume({ kind, zorbed: kind === 'buggy', p: [20, 6, -15] })
      expect(parseResume(JSON.stringify(snap))?.kind).toBe(kind)
      // Submerged beneath deep water / lava surface (surface at y=40, seabed at y=2)
      expect(safeResumePosition(snap, { size: 2048, heightAt: () => 2 })).toBe(true)
      // Inside a cavern whose mountain roof is at y=80, cavern floor at y=5
      expect(safeResumePosition(snap, { size: 2048, heightAt: () => 80, supportBelow: () => 5 })).toBe(true)
      // A non-finite pose is rejected; one the ground has risen over is kept, and lifted on restore.
      expect(safeResumePosition({ ...snap, p: [20, Number.NaN, -15] }, { size: 2048, heightAt: () => 2 })).toBe(false)
      expect(safeResumePosition({ ...snap, p: [20, 1.5, -15] }, { size: 2048, heightAt: () => 2 })).toBe(true)
    }
  })

  it('rejects hostile saved-world payloads and handles hostile URL query strings cleanly', () => {
    const defs = params.all().map(p => p.def)
    for (const raw of ['{bad', 'null', '[]', '123', '{"__proto__":{"version":1,"entries":[]}}']) {
      expect(() => readSavedWorlds(raw, defs)).toThrow()
    }
    const store = new SavedWorldStore(() => defs, () => ({
      getItem: () => null,
      setItem: () => { throw new DOMException('Full', 'QuotaExceededError') },
    }))
    expect(() => store.save(params.snapshot('world'))).toThrow()
    expect(SAVED_WORLDS_KEY).toBe('mira.savedWorlds.v1')
    expect(LOSS_KEY).toBe('mira.lastDeviceLoss')
    expect(RESUME_KEY).toBe('mira.resume.v1')

    const none = { getItem: () => null }
    // Bare invalid ?seed=NaN or ?seed= falls back cleanly to a fresh Volcanic world with a valid random seed
    for (const q of ['seed=NaN', 'seed=', 'seed=abc', 'world=corrupt']) {
      const res = applyStartWorld(new URLSearchParams(q), none, () => 4242)
      expect(res.source, q).toBe('fresh')
      expect(worldSeed.value, q).toBe(4242)
      expect(currentPlanet().id, q).toBe('volcanic')
    }
    // ?planet=alpine&seed=NaN falls back to today's UTC daily Alpine seed cleanly (#2063)
    applyStartWorld(new URLSearchParams('planet=alpine&seed=NaN'), none, () => 4242)
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(dailySeed('alpine'))

    // Hostile composite query string never throws and yields finite, valid room/world state
    const hostile = new URLSearchParams('planet=bogus&seed=1e30&room=../../evil&vehicle=bogus&gfx=999&gfx=-5&name=<script>alert(1)</script>')
    expect(() => applyStartWorld(hostile, none, () => 4242)).not.toThrow()
    expect(Number.isInteger(worldSeed.value) && worldSeed.value >= 1 && worldSeed.value <= 999999).toBe(true)
    expect(canonicalRoom(roomFromQuery(hostile))).toBe('evil')
    expect(isDefaultRoom(roomFromQuery(new URLSearchParams('room=../../../')))).toBe(true)
    expect(roomLabel('../../../')).toBe('Public room')
    expect(roomFromQuery(new URLSearchParams(`room=${'a'.repeat(500)}`)).length).toBe(64)
    expect(canonicalRoom('a'.repeat(500)).length).toBe(32)
  })
})
