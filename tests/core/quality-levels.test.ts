import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { PostChain } from '../../src/fx/post/PostChain'
import { Game } from '../../src/core/Game'
import { applyChannelDefaults, params } from '../../shared/params'
import '../../src/fx/params'
import '../../src/fx/post/params'
import { FRAME_CAP_KEY, LEVELS, LEVEL_KEY, LOAD_KEY, MANUAL_KEY, MAX_RATIO_KEY, PRESET_IDS, PROFILE_KEY, QualityController, RESOLUTION_KEY, STATE_KEY, graphicsLevel, loadSavedQuality, presetFor, qualityLevel, qualityProfile, type QualityLevel, type QualityState } from '../../src/core/quality'
import { postBloom, postClouds, postFlare, postHeat, postMotionBlur } from '../../src/fx/post/params'
import { keepPicks } from '../../src/world/arch/archTransit'

const VSYNC = 1000 / 60
type Store = { entries: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
const store = (seed: Record<string, string> = {}): Store => {
  const entries = new Map(Object.entries(seed))
  return { entries, getItem: k => entries.get(k) ?? null, setItem: (k, v) => { entries.set(k, v) }, removeItem: k => { entries.delete(k) } }
}
const metrics = (frameMs: number, fresh = 0) => ({ frameMs, fps: 1000 / frameMs, physicsMs: 1, drawCalls: 100, triangles: 1000, firstFrameMs: 1, pipelinesLive: 10, pipelinesFresh: fresh })
interface Device { local?: Store; session?: Store; search?: string; memoryGB?: number; dpr?: number; adapter?: 'available' | 'fallback' | 'none'; userAgent?: string; /** Opened in a background tab. */ hidden?: boolean }
/** A controller on a stubbed browser. `adapter` shapes what the WebGPU probe finds. */
async function boot(device: Device = {}) {
  const local = device.local ?? store(), session = device.session ?? store(), events: unknown[] = [], heard = new Map<string, () => void>()
  vi.stubGlobal('window', { localStorage: local, sessionStorage: session, devicePixelRatio: device.dpr ?? 2, addEventListener: (type: string, hear: () => void) => { heard.set(type, hear) }, removeEventListener() {}, dispatchEvent: (e: { detail: unknown }) => { events.push(e.detail); return true } })
  vi.stubGlobal('document', { hidden: device.hidden ?? false, addEventListener: (type: string, hear: () => void) => { heard.set(type, hear) }, removeEventListener() {} })
  const gpu = device.adapter === 'none' ? undefined : { requestAdapter: async () => ({ isFallbackAdapter: device.adapter === 'fallback', limits: { maxTextureDimension2D: 16384 } }) }
  vi.stubGlobal('navigator', { userAgent: device.userAgent ?? 'anything', maxTouchPoints: 5, deviceMemory: device.memoryGB, gpu })
  vi.stubGlobal('location', { search: device.search ?? '' })
  const c = new QualityController()
  await c.initialize()
  return { c, local, session, events, heard }
}
/** Feed play frames for `ms` of simulated time. */
function play(c: QualityController, ms: number, frameMs = VSYNC, judge = true) { for (let t = 0; t < ms; t += frameMs) c.frame(metrics(frameMs), judge) }
afterEach(() => { vi.unstubAllGlobals(); params.set('gfx.auto', true); params.set('gfx.cap60', false); params.set('gfx.frameCap', 0); params.set('gfx.maxPixelRatio', 2); params.set('gfx.quality', 4); for (const id of PRESET_IDS) { const def = params.get(id)?.def; if (def) params.set(id, def.default) } })

describe('level presets', () => {
  it('keeps a manual terrain distance through a reload and releases it when terrain Auto returns', async () => {
    // A changed radius owns only the terrain axis. Resolution remains free to ease.
    applyChannelDefaults('beta')
    try {
      const first = await boot()
      first.c.setLevel(4)
      const expected = first.c.getQualityState().preset['terrain.lodRadius']
      expect(params.get('terrain.lodRadius')!.value).toBe(expected)
      params.set('terrain.lodRadius', 94)
      expect(params.get('terrain.lodRadius')!.value).toBe(96)
      expect(params.get('terrain.autoDetail')!.value).toBe(false)
      play(first.c, 24000, 50)
      expect(first.c.governor.settings.pixelRatio).toBeLessThan(LEVELS[4].pixelRatio)
      expect(params.get('terrain.lodRadius')!.value).toBe(96)
      first.c.dispose()
      const again = await boot({ local: first.local })
      try {
        expect(params.get('terrain.lodRadius')!.value).toBe(96)
        params.set('terrain.autoDetail', true)
        expect(params.get('terrain.lodRadius')!.value).toBe(expected)
        expect(again.c.getQualityState().overrides).not.toHaveProperty('terrain.lodRadius')
        params.set('terrain.lodMaxStep', 48)
        expect(params.get('terrain.lodMaxStep')!.value).toBe(32)
        expect(params.get('terrain.autoDetail')!.value).toBe(true)
        params.set('terrain.lodRadius', 48)
        again.c.clearOverride('terrain.lodRadius')
        expect(params.get('terrain.autoDetail')!.value).toBe(true)
        expect(params.get('terrain.lodMaxStep')!.value).toBe(32)
        again.c.clearOverride('terrain.lodMaxStep')
        expect(params.get('terrain.lodMaxStep')!.value).toBe(again.c.getQualityState().preset['terrain.lodMaxStep'])
      } finally { again.c.dispose() }
    } finally { applyChannelDefaults('production') }
  })
  it('ignores new mesh controls while adaptive terrain detail is off', async () => {
    params.set('terrain.adaptiveDetail', false)
    const { c } = await boot()
    try {
      params.set('terrain.lodRadius', 96)
      params.set('terrain.lodMaxStep', 16)
      expect(params.get('terrain.lodRadius')!.value).toBe(32)
      expect(params.get('terrain.lodMaxStep')!.value).toBe(0)
      expect(c.getQualityState().overrides).toEqual({})
    } finally {
      c.dispose()
      params.set('terrain.adaptiveDetail', true)
    }
  })
  it('gives every level a complete preset of the registered parameters', () => {
    const registered = PRESET_IDS.filter(id => params.get(id))
    expect(registered.length).toBeGreaterThan(10)
    for (const level of LEVELS.keys()) expect(Object.keys(presetFor(level as QualityLevel)).sort()).toEqual([...registered].sort())
  })
  it('owns only local parameters, and uses nothing in its wording that names a device class', () => {
    for (const id of PRESET_IDS) { const def = params.get(id)?.def; if (def) expect(def.scope, id).toBe('client') }
    const wording = [...LEVELS.map(l => l.name), qualityLevel.def.label, graphicsLevel.def.label].join(' ')
    expect(wording).not.toMatch(/safe|mobile|desktop|tablet|phone|unmeasured/i)
  })
  it('never turns a feature down again at a higher level', () => {
    const at = (level: QualityLevel, id: string) => presetFor(level)[id]
    // Minimal shares Low's drawing path: drawn straight to the canvas, every shader was built twice at entry (#1252).
    for (const level of [0, 1, 2, 3, 4, 5] as const) expect(at(level, 'post.on')).toBe(true)
    expect(LEVELS[0].postTier).toBe(LEVELS[1].postTier)
    for (const id of PRESET_IDS.filter(id => params.get(id))) {
      const detail = (level: QualityLevel) => {
        const value = Number(at(level, id))
        if (id === 'gfx.lateShaders') return 1 - value // More coverage means less deferred work.
        if (id === 'terrain.clipmapSpacing') return 1 / value
        if (id === 'terrain.lodMaxStep') return value === 0 ? 0 : 1 / value
        return value
      }
      for (let level = 1; level <= 5; level++)
        expect(detail(level as QualityLevel), `${id} at ${level}`).toBeGreaterThanOrEqual(detail((level - 1) as QualityLevel))
    }
  })
})

describe('choosing the starting level', () => {
  it.each([false, true])('restores a fine-tuned preset after Ultrashot (failure=%s)', async fail => {
    const { c, local, session } = await boot()
    try {
      c.setLevel(2)
      params.set('post.heat', 0.17)
      const before = c.getQualityState()
      const saved = new Map(local.entries), tab = new Map(session.entries)
      let ratio = 0.75
      vi.stubGlobal('devicePixelRatio', 3)
      vi.stubGlobal('innerWidth', 1920)
      vi.stubGlobal('innerHeight', 1080)
      vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback())
      const copyFrame = () => {
        expect(ratio).toBe(2)
        expect(qualityLevel.value).toBe(5)
        expect(params.get('post.heat')!.value).toBe(presetFor(5)['post.heat'])
        expect(c.governor.auto).toBe(false)
        expect(local.entries).toEqual(saved)
        expect(session.entries).toEqual(tab)
        if (fail) throw new Error('capture failed')
        return 'frame'
      }
      const game = Object.assign(Object.create(Game.prototype), {
        paused: true, started: true, systems: [], quality: c, drawWorldCapture() {}, async finishWorldFrame() {}, copyFrame,
        renderer: { backend: {}, getPixelRatio: () => ratio, setPixelRatio: (next: number) => { ratio = next } },
        redrawPaused: vi.fn(),
      })
      const capture = () => game.ultrashot()
      if (fail) await expect(capture()).rejects.toThrow('capture failed')
      else expect(await capture()).toBe('frame')
      expect(ratio).toBe(0.75)
      expect(game.redrawPaused).toHaveBeenCalledOnce()
      expect(c.getQualityState()).toEqual(before)
      expect(params.get('post.heat')!.value).toBe(0.17)
      expect(local.entries).toEqual(saved)
    } finally { c.dispose() }
  })

  it('skips the glass veil if the crossing prepared the graph or the player dropped the pick', () => {
    let crossing = true, needed = true, veils = 0
    const shell = { applyGlassMaterial(_load: () => Promise<void>) { veils++ } }
    const kept = keepPicks({ manualChange() {}, showPick() {} }, shell, () => crossing, () => needed)
    shell.applyGlassMaterial(async () => {})
    needed = crossing = false
    kept.update()
    expect(veils).toBe(0)
    needed = true
    kept.update()
    expect(veils).toBe(0)
  })

  it('tries the remaining glass loads after one fails', async () => {
    let crossing = true, done: Promise<void> | undefined
    const shell = { applyGlassMaterial(load: () => Promise<void>) { done = load() } }
    const kept = keepPicks({ manualChange() {}, showPick() {} }, shell, () => crossing)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const next = vi.fn(async () => {})
    try {
      shell.applyGlassMaterial(async () => { throw new Error('unavailable') })
      shell.applyGlassMaterial(next)
      crossing = false
      kept.update()
      await done
      expect(next).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })

  it('keeps what a player picks while a crossing changes the worlds, shows it at once, and makes it when the far world is on show', async () => {
    const { c } = await boot()
    try {
      c.setLevel(3)
      let crossing = true
      const veils: string[] = []
      // As the shell: each of the two brings its veil up.
      c.manualChange = (level, apply) => { veils.push(`level ${level}`); apply() }
      const shell = { applyGlassMaterial(load: () => Promise<void>) { veils.push('glass'); void load() } }
      const kept = keepPicks(c, shell, () => crossing)
      const loaded: string[] = []
      c.setLevel(5); c.stepDown(); c.stepDown(); c.stepDown()
      shell.applyGlassMaterial(async () => { loaded.push('liquid') })
      shell.applyGlassMaterial(async () => { loaded.push('its shaders') })
      kept.update()
      // No veil, the world as it was, and the last pick in the settings.
      expect([veils, loaded, c.governor.level, c.getQualityState().level, c.getQualityState().picked]).toEqual([[], [], 3, 3, 2])
      crossing = false
      kept.update()
      await Promise.resolve()
      expect([veils, loaded]).toEqual([['level 2', 'glass'], ['liquid', 'its shaders']])
      expect([c.governor.level, c.governor.levelPinned, c.getQualityState().picked]).toEqual([2, true, null])
      // Once, and with no crossing everything is as it was.
      kept.update()
      c.setLevel(4)
      expect([veils, c.governor.level]).toEqual([['level 2', 'glass', 'level 4'], 4])
    } finally { c.dispose() }
  })

  it('restores the saved level, fine tuning and governor after a diagnostic sweep', async () => {
    const { c, local } = await boot({ adapter: 'available' })
    play(c, 100)
    c.setLevel(2)
    params.set('post.heat', 0.17)
    const previous = c.getQualityState(), settings = local.getItem(STATE_KEY)
    const governor = c.governor, transitions = [...c.levelChanges]
    const sweep = c.beginDiagnosticSweep()
    try {
      sweep.step(0)
      c.setLevel(5)
      expect(local.getItem(STATE_KEY)).toBe(settings)
    } finally { sweep.restore() }
    expect(c.governor).toBe(governor)
    expect(c.getQualityState()).toEqual(previous)
    expect(c.levelChanges).toEqual(transitions)
    expect(params.get('post.heat')!.value).toBe(previous.overrides['post.heat'])
    expect(local.getItem(STATE_KEY)).toBe(settings)
    c.dispose()
  })

  it('caps the actual WebGL renderer after an available GPU probe without raising crash caps', async () => {
    for (const gpu of [true, false]) {
      const { c } = await boot({ adapter: 'available' })
      c.attachRenderer({ backend: { isWebGPUBackend: gpu }, setPixelRatio() {} } as unknown as Parameters<QualityController['attachRenderer']>[0])
      expect(c.getQualityState()).toMatchObject({ level: gpu ? 3 : 2, ceiling: gpu ? 5 : 2 })
      c.dispose()
    }
    const { c } = await boot({ adapter: 'available', session: store({ [LOAD_KEY]: '2' }) })
    c.attachRenderer({ backend: { isWebGPUBackend: false }, setPixelRatio() {} } as unknown as Parameters<QualityController['attachRenderer']>[0])
    expect(c.getQualityState()).toMatchObject({ level: 1, ceiling: 1 })
    c.dispose()
  })

  it('lets a capable device climb to the top from its first visit, whatever it says it is', async () => {
    const { c } = await boot({ adapter: 'available' })
    const state = c.getQualityState()
    expect(state).toMatchObject({ ceiling: LEVELS.length - 1, pinned: false, auto: true })
    expect(qualityLevel.value).toBe(state.level)
    c.dispose()
  })
  it('holds a software adapter and the WebGL path below the top, and starts a small device lower', async () => {
    const capable = await boot({ adapter: 'available' }), start = capable.c.getQualityState().level; capable.c.dispose()
    for (const adapter of ['fallback', 'none'] as const) {
      const weak = await boot({ adapter }), { level, ceiling } = weak.c.getQualityState()
      expect(ceiling, adapter).toBeLessThan(LEVELS.length - 1)
      expect(level, adapter).toBeLessThanOrEqual(ceiling); weak.c.dispose()
    }
    const small = await boot({ adapter: 'available', memoryGB: 2 })
    expect(small.c.getQualityState().level).toBeLessThan(start); small.c.dispose()
  })
  it('starts the next visit where this one settled, with the fine-tuning', async () => {
    const first = await boot({ adapter: 'available' })
    first.c.setLevel(5); params.set('post.motionBlur', 0)
    params.set('post.heat', 0.6)
    first.c.dispose()
    const again = await boot({ adapter: 'available', local: first.local })
    expect(again.c.getQualityState()).toMatchObject({ level: 5, pinned: true, overrides: { 'post.motionBlur': 0, 'post.heat': 0.6 } })
    expect(postHeat.value).toBe(0.6)
    expect(params.get('post.motionBlur')!.value).toBe(0); expect(params.get('post.gi')!.value).toBeGreaterThan(0)
    again.c.dispose()
  })
  it('lets a strong device reach Ultra by itself and saves it for the second visit', async () => {
    const first = await boot({ adapter: 'available' })
    // Four minutes of play at the display rate, opening a menu every half minute.
    for (let i = 0; i < 8; i++) { play(first.c, 30000); first.c.frame(metrics(VSYNC), false) }
    expect(first.c.getQualityState()).toMatchObject({ level: 5, rung: 0, easing: null, pinned: false })
    for (const id of ['post.clouds', 'post.ao', 'post.gi']) expect(params.get(id)!.value, id).toBe(first.c.getQualityState().preset[id])
    // One level at a time, and nobody's hand but the governor's.
    expect(first.c.levelChanges.every(r => r.to === r.from + 1 && r.by === 'governor')).toBe(true)
    first.c.dispose()
    const again = await boot({ adapter: 'available', local: first.local })
    expect(again.c.getQualityState().level).toBe(5); again.c.dispose()
  })
  it('carries over the settings of the three earlier tiers, then removes them', async () => {
    for (const [old, level] of [['0', 0], ['1', 2], ['2', 4]] as const) {
      const session = store({ [LEVEL_KEY]: old, [MANUAL_KEY]: '1' })
      const { c, local } = await boot({ adapter: 'available', session })
      expect(c.getQualityState()).toMatchObject({ level, pinned: true })
      play(c, 100)
      expect(session.entries.has(LEVEL_KEY)).toBe(false); expect(session.entries.has(MANUAL_KEY)).toBe(false)
      expect(JSON.parse(local.entries.get(STATE_KEY)!)).toMatchObject({ level, pinned: true })
      c.dispose()
    }
    expect(loadSavedQuality([store({ [LEVEL_KEY]: '2' })])).toEqual({ level: 4, auto: true, pinned: false, overrides: {} })
  })
  it('treats corrupt or foreign saved state as a first visit', async () => {
    for (const text of ['{', 'null', '{"level":"high"}', '[]']) expect(loadSavedQuality([store({ [STATE_KEY]: text })]), text).toBeNull()
    expect(loadSavedQuality([store({ [STATE_KEY]: '{"level":9,"overrides":{"post.gi":"x","world.seed":3,"post.bloom":0.2}}' })])).toEqual({ level: 5, auto: true, pinned: false, overrides: { 'post.bloom': 0.2 } })
    const { c } = await boot({ adapter: 'available', local: store({ [STATE_KEY]: '{' }) })
    expect(c.getQualityState().level).toBe(3); c.dispose()
  })
  it('starts a level lower after an unfinished load and will not climb back past it', async () => {
    const local = store({ [STATE_KEY]: JSON.stringify({ level: 5, auto: true, pinned: false, overrides: {} }) })
    const { c, session } = await boot({ adapter: 'available', local, session: store({ [LOAD_KEY]: '5' }) })
    expect(c.getQualityState()).toMatchObject({ level: 4, ceiling: 4 })
    expect(session.entries.get(LOAD_KEY)).toBe('4')
    play(c, 100); expect(session.entries.has(LOAD_KEY)).toBe(false)
    c.dispose()
  })
  describe('after an automatic drop (#1226)', () => {
    const PHONE = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
    const saved = (local: Store) => JSON.parse(local.entries.get(STATE_KEY)!)
    const state = (level: number, more = {}) => store({ [STATE_KEY]: JSON.stringify({ level, auto: true, pinned: false, overrides: {}, dropped: true, ...more }) })
    /** A save from before #1226: it does not say why its level is low. */
    const older = (level: number, more = {}) => state(level, { dropped: undefined, ...more })
    const slow = (c: QualityController, to: number) => { for (let i = 0; i < 60 && c.getQualityState().level > to; i++) play(c, 10_000, 45) }
    /** The player switches away from the page, or back to it. */
    const show = (b: { heard: Map<string, () => void> }, shown: boolean) => { (document as unknown as { hidden: boolean }).hidden = !shown; b.heard.get('visibilitychange')!() }
    /** The page is closed or reloaded: a browser sends pagehide, then hides the page. */
    const leave = (b: { c: QualityController; heard: Map<string, () => void> }) => { b.heard.get('pagehide')!(); show(b, false); b.c.dispose() }
    /** Open the game in a new tab (no crash marker of its own) on a phone, up to the galaxy. */
    const open = async (device: Device) => { const b = await boot({ adapter: 'available', userAgent: PHONE, ...device }); b.c.finishLobbyLoad(); return b }
    /** One visit that enters a world: the level it opened at. `crash` ends it while the world loads, with no goodbye from the page. */
    const visit = async (device: Device, crash = false) => {
      const { c } = await open(device), { level } = c.getQualityState()
      c.beginEntryLoad(); if (!crash) c.finishEntryLoad()
      c.dispose(); return level
    }

    it('brings a phone that ran hot once back to its normal start, one level a visit', async () => {
      const first = await open({}), local = first.local
      first.c.beginEntryLoad(); first.c.finishEntryLoad()
      expect(first.c.getQualityState().level).toBe(2)
      slow(first.c, 0); expect(saved(local)).toMatchObject({ level: 0, dropped: true })
      first.c.dispose()
      expect(await visit({ local })).toBe(1)
      expect(await visit({ local })).toBe(2)
      expect(saved(local)).toMatchObject({ level: 2, dropped: false })
      expect(await visit({ local })).toBe(2)
    })
    it('keeps #932 in-session thermal and slow-frame step-down intact while letting the next visit recover', async () => {
      const first = await open({}), local = first.local
      // Mirror Game's #932 rule: only a level just dropped from may climb visibly in play.
      first.c.governor.canClimbVisible = level => level <= 1
      first.c.beginEntryLoad(); first.c.finishEntryLoad()
      expect(first.c.getQualityState().level).toBe(2)
      slow(first.c, 0)
      expect(first.c.getQualityState().level).toBe(0)
      expect(saved(local)).toMatchObject({ level: 0, dropped: true })
      // Twenty cool minutes in the same visit climb at most to 1 (#932), never to 2 in view.
      play(first.c, 20 * 60_000, VSYNC)
      expect(first.c.getQualityState().level).toBe(1)
      expect(saved(local)).toMatchObject({ level: 1, dropped: true })
      first.c.dispose()
      // Fresh visit recovers cleanly to Medium (2) and commits it after entry load.
      expect(await visit({ local })).toBe(2)
      expect(saved(local)).toMatchObject({ level: 2, dropped: false })
    })
    it('never starts a phone that is always slow above its normal start', async () => {
      const local = store()
      for (let n = 0; n < 3; n++) {
        const { c } = await open({ local })
        expect(c.getQualityState().level).toBe(2)
        c.beginEntryLoad(); c.finishEntryLoad()
        slow(c, 1); expect(saved(local)).toMatchObject({ level: 1, dropped: true }); c.dispose()
      }
    })
    it('keeps the lower level in the save until a world has loaded at the higher one', async () => {
      const { c, local } = await open({ local: state(1) })
      expect(c.getQualityState().level).toBe(2)
      expect(saved(local)).toMatchObject({ level: 1, dropped: true })
      c.beginEntryLoad(); expect(saved(local)).toMatchObject({ level: 1, crashed: 2 })
      c.finishEntryLoad(); expect(saved(local)).toMatchObject({ level: 2, dropped: false }); expect(saved(local)).not.toHaveProperty('crashed')
      c.dispose()
    })
    it('never tries a level again after it crashed, in a new tab or in the same one', async () => {
      for (const from of [state, older]) for (const sameTab of [true, false]) {
        const local = from(1), session = store()
        expect(await visit({ local, session }, true)).toBe(2)
        for (let n = 0; n < 3; n++) expect(await visit({ local, session: sameTab && n === 0 ? session : store() })).toBe(1)
      }
    })
    it('remembers a crash through a later drop', async () => {
      const local = store()
      await visit({ local, session: store({ [LOAD_KEY]: '2' }) }) // Medium did not finish loading: this visit is at Low.
      expect(saved(local)).toMatchObject({ level: 1, dropped: false, crashed: 2 })
      const hot = await open({ local }); slow(hot.c, 0); expect(saved(local)).toMatchObject({ level: 0, dropped: true, crashed: 2 }); hot.c.dispose()
      for (let n = 0; n < 4; n++) expect(await visit({ local })).toBe(1)
    })
    it('counts leaving or hiding the page during a load as no crash, and a lost graphics device as one', async () => {
      const left = await open({ local: state(1) }); left.c.beginEntryLoad(); leave(left)
      expect(await visit({ local: left.local }), 'left').toBe(2)
      const hidden = await open({ local: state(1) }); hidden.c.beginEntryLoad(); show(hidden, false); hidden.c.dispose()
      expect(await visit({ local: hidden.local }), 'hidden').toBe(2)
      // A phone may take the device back while the page is hidden. Only a loss in view speaks of the level,
      // and it still does when the player reads the notice, looks at another app and comes back.
      for (const [story, next] of [['lost in view', 1], ['lost in view, then away and back', 1], ['lost while away', 2]] as const) {
        const renderer = { _isDeviceLost: false, backend: { isWebGPUBackend: true }, setPixelRatio() {} }, b = await open({ local: state(1) })
        b.c.attachRenderer(renderer as unknown as Parameters<QualityController['attachRenderer']>[0])
        b.c.beginEntryLoad()
        if (story === 'lost while away') show(b, false)
        renderer._isDeviceLost = true
        if (story === 'lost in view, then away and back') show(b, false)
        if (story !== 'lost in view') show(b, true)
        if (story === 'lost while away') expect(b.session.entries.has(LOAD_KEY), 'lost while away keeps no load marker on return').toBe(false)
        leave(b)
        for (let n = 0; n < 2; n++) expect(await visit({ local: b.local, session: n === 0 ? b.session : store() }), story).toBe(next)
      }
      // On a first visit too, clicking Reload after a device loss in view during entry load drops one level.
      const renderer = { _isDeviceLost: false, backend: { isWebGPUBackend: true }, setPixelRatio() {} }, first = await open({})
      first.c.attachRenderer(renderer as unknown as Parameters<QualityController['attachRenderer']>[0])
      first.c.beginEntryLoad()
      renderer._isDeviceLost = true
      leave(first)
      expect(first.session.entries.get(LOAD_KEY)).toBe('2')
      expect(await visit({ local: first.local, session: first.session })).toBe(1)
      expect(await visit({ local: first.local })).toBe(1)
    })
    it('does not take a hidden tab the phone closed for a crash, on a first visit or a later one', async () => {
      for (const make of [() => store(), () => state(1)]) for (const hidden of [false, true]) {
        const local = make(), session = store(), b = await boot({ adapter: 'available', userAgent: PHONE, local, session, hidden })
        expect(b.c.getQualityState().level).toBe(2)
        if (!hidden) { expect(session.entries.get(LOAD_KEY)).toBe('2'); b.c.beginEntryLoad(); show(b, false) } else b.c.beginEntryLoad()
        expect(session.entries.has(LOAD_KEY)).toBe(false); expect(saved(local)).not.toHaveProperty('crashed')
        b.c.dispose() // Closed without a word. The browser opens the same tab again, with its own notes.
        expect(await visit({ local, session })).toBe(2)
      }
      // A tab opened hidden and closed before the graphics probe has answered: the constructor alone must leave no marker.
      const session = store(); (await boot({ userAgent: PHONE, session, hidden: true })).c.dispose()
      session.entries.clear(); const early = new QualityController(); expect(session.entries.has(LOAD_KEY)).toBe(false); early.dispose()
    })
    it('counts a crash after the player came back to the page', async () => {
      for (const local of [store(), state(1)]) {
        const session = store(), b = await open({ local, session })
        b.c.beginEntryLoad(); show(b, false); show(b, true); b.c.dispose()
        expect(await visit({ local, session })).toBe(1)
        expect(saved(local)).toMatchObject({ level: 1, crashed: 2 })
        expect(await visit({ local })).toBe(1)
      }
    })
    it('brings the level back after Auto was off for a while', async () => {
      const local = state(1, { auto: false })
      expect(await visit({ local })).toBe(1)
      const { c } = await open({ local }); c.setAuto(true); expect(c.getQualityState().level).toBe(1); c.dispose()
      expect(await visit({ local })).toBe(2)
    })
    it('raises a save from before this once, unless the player held its level', async () => {
      expect(await visit({ local: older(1) })).toBe(2)
      expect(await visit({ local: older(1, { auto: false }) })).toBe(1)
      expect(await visit({ local: older(1, { pinned: true }) })).toBe(1)
    })
    it('leaves a level the player chose after a drop, and one held with Auto off', async () => {
      const { c, local } = await open({})
      slow(c, 1); c.setLevel(1); c.setAuto(true); c.dispose()
      expect(await visit({ local })).toBe(1)
      expect(await visit({ local: state(1, { auto: false }) })).toBe(1)
      expect(await visit({ local: state(1, { pinned: true }) })).toBe(1)
    })
    it('lets the player choose a level that crashed, and forgets the crash once they do', async () => {
      const { c, local } = await open({ local: state(1, { crashed: 2 }) })
      c.setLevel(0); expect(saved(local)).toMatchObject({ level: 0, crashed: 2 })
      c.setLevel(2); expect(saved(local)).toMatchObject({ level: 2, pinned: true }); expect(saved(local)).not.toHaveProperty('crashed')
      c.dispose()
    })
    it('goes no higher than the start this graphics stack allows', async () => {
      const start = async (device: Device) => visit({ userAgent: 'anything', ...device })
      expect(await start({ local: state(0), adapter: 'fallback' })).toBe(0)
      expect(await start({ local: state(1), adapter: 'none' })).toBe(2)
      expect(await start({ local: state(2) })).toBe(3)
    })
  })
  it('takes a level from the address for one page load without saving it', async () => {
    const { c, local } = await boot({ adapter: 'available', search: '?gfx=1' })
    expect(c.getQualityState()).toMatchObject({ level: 1, pinned: true })
    expect(local.entries.has(STATE_KEY)).toBe(false)
    c.dispose()
  })
})

describe('levels, fine-tuning and the governor', () => {
  it('restores only the next scene scale on the first High draw after shedding terrain on mobile', async () => {
    const dpr = 2.625, resolution = 0.65
    const local = store({
      [PROFILE_KEY]: '1', [RESOLUTION_KEY]: String(resolution), [FRAME_CAP_KEY]: '60',
      [STATE_KEY]: JSON.stringify({ level: 4, pinned: false, auto: true, overrides: {} }),
    })
    const { c } = await boot({ local, dpr })
    const canvas = { width: 411, height: 853 } as HTMLCanvasElement
    const renderer = new THREE.WebGPURenderer({ canvas })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), frame = new THREE.NodeFrame()
    frame.renderer = renderer
    Object.assign(renderer, { _nodes: { nodeFrame: frame }, getContext: () => null })
    const chain = new PostChain({ quality: c }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    // Run the scene pass resize under the real post quad, stopping at GPU submission.
    const draw = vi.spyOn(renderer, 'render').mockImplementation(object => {
      const pass = chain.vehicleWarmContext
      if (object instanceof THREE.QuadMesh && pass instanceof THREE.PassNode) pass.updateBefore(frame)
    })
    try {
      c.attachRenderer(renderer)
      const g = c.governor
      expect(c.getQualityState()).toMatchObject({ level: 4, pinned: false, auto: true })
      const ratio = Math.round(dpr * resolution * 100) / 100
      const output = [canvas.width, canvas.height]
      chain.render(renderer, scene, camera)
      const floor = g.ladder.at(-1)!
      const pressureUntil = (done: () => boolean) => {
        for (let ms = 0; ms < 120000 && !done(); ms += 25) c.frame(metrics(25))
        expect(done()).toBe(true)
      }
      const checkDraw = (scale: number) => {
        chain.render(renderer, scene, camera)
        expect(renderer.getPixelRatio()).toBe(ratio)
        expect([canvas.width, canvas.height]).toEqual(output)
        expect(c.postBudget).toBe(0)
        expect(chain.tier).toBe('base')
        expect(params.get('terrain.lodRadius')!.value).toBe(floor.terrainRadius)
        expect(params.get('terrain.lodMaxStep')!.value).toBe(presetFor(g.level)['terrain.lodMaxStep'])
        const target = chain.drawnSceneTarget()!
        expect([target.width, target.height]).toEqual(output.map(size => Math.floor(size * scale)))
        expect(params.get('post.taauScale')!.value).toBeCloseTo(scale)
      }
      pressureUntil(() => g.rung === g.ladder.length - 1)
      expect(g.level).toBe(4)
      checkDraw(floor.taauScale!)
      pressureUntil(() => g.level < 4)
      expect(g.level).toBe(3)
      const next = g.ladder.filter(r => r.post === floor.post && r.taauScale! > floor.taauScale!).at(-1)!
      checkDraw(next.taauScale!)
      c.frame(metrics(VSYNC))
      checkDraw(next.taauScale!)
    } finally {
      draw.mockRestore()
      chain.dispose()
      c.dispose()
      params.set(qualityProfile.def.id, qualityProfile.def.default)
    }
  })
  it('applies the whole preset when the player changes level, and steps stop at the ends', async () => {
    const { c } = await boot({ adapter: 'available' })
    c.setLevel(5)
    for (const [id, value] of Object.entries(presetFor(5))) expect(params.get(id)!.value, id).toBe(value)
    expect(c.getQualityState()).toMatchObject({ level: 5, pinned: true, postTier: 'full' })
    expect(c.stepUp()).toBe(false)
    for (let level = 4; level >= 0; level--) { expect(c.stepDown()).toBe(true); expect(params.get('lava.particleBudget')!.value).toBe(LEVELS[level].particles) }
    expect(c.stepDown()).toBe(false); expect(c.getQualityState()).toMatchObject({ level: 0, postTier: 'base' })
    // Every change the player made is on record, and choosing the same level again is not a change.
    expect(c.levelChanges.map(r => [r.from, r.to, r.by, r.covered])).toEqual([[3, 5, 'player', true], [5, 4, 'player', true], [4, 3, 'player', true], [3, 2, 'player', true], [2, 1, 'player', true], [1, 0, 'player', true]])
    params.set('post.on', false); c.setLevel(0)
    expect(c.levelChanges).toHaveLength(6); expect(params.get('post.on')!.value).toBe(true); expect(c.getQualityState().overrides).toEqual({})
    c.dispose()
  })
  it('never writes a shared world parameter, at any level', async () => {
    const { c } = await boot({ adapter: 'available' })
    const before = JSON.stringify(params.snapshot('world'))
    for (const level of [0, 5, 2, 4, 1, 3]) c.setLevel(level)
    expect(JSON.stringify(params.snapshot('world'))).toBe(before)
    c.dispose()
  })
  it('keeps a hand-set value when the governor changes level, and clears it when the player does', async () => {
    const { c } = await boot({ adapter: 'available' })
    c.setLevel(4); c.setAuto(true)
    params.set('post.motionBlur', 0); params.set('lava.particleBudget', 480)
    expect(c.getQualityState().overrides).toEqual({ 'post.motionBlur': 0, 'lava.particleBudget': 480 })
    // The governor gives up a level under sustained slow frames.
    play(c, 60000, 40)
    expect(c.getQualityState().level).toBeLessThan(4)
    expect(c.levelChanges.at(-1)).toMatchObject({ by: 'governor' })
    expect(params.get('post.motionBlur')!.value).toBe(0); expect(params.get('lava.particleBudget')!.value).toBe(480)
    expect(params.get('post.ao')!.value).toBe(presetFor(c.getQualityState().level)['post.ao'])
    expect(Object.keys(c.getQualityState().overrides)).toHaveLength(2)
    // One value handed back to the level.
    c.clearOverride('lava.particleBudget')
    expect(params.get('lava.particleBudget')!.value).toBe(LEVELS[c.getQualityState().level].particles)
    // The player's own level change clears the rest.
    c.setLevel(4)
    expect(c.getQualityState().overrides).toEqual({})
    expect(params.get('post.motionBlur')!.value).toBe(presetFor(4)['post.motionBlur'])
    c.dispose()
  })
  it('covers a new vehicle look before the next draw, including a reset during a pending edit (#151)', async () => {
    const { c } = await boot({ adapter: 'available' })
    try {
      const id = 'gfx.vehicleShading', shade = params.get(id)!
      const pending: (() => void)[] = []
      c.preparePostChange = (_label, apply) => pending.push(apply)
      const finishChange = () => {
        expect(pending).toHaveLength(1)
        pending.shift()!()
      }
      c.setLevel(2)
      const initial = Number(shade.value)
      const other = initial === shade.def.min ? shade.def.max! : shade.def.min!
      const post = !params.get('post.on')!.value
      params.set('post.on', post)
      expect(pending).toHaveLength(0)

      params.set(id, other)
      finishChange()
      expect(c.getQualityState().overrides[id]).toBe(other)
      c.clearOverride(id)
      finishChange()
      expect(shade.value).toBe(initial)
      expect(c.getQualityState().overrides).toEqual({ 'post.on': post })

      params.set(id, other)
      finishChange()
      c.clearOverrides()
      finishChange()
      expect(shade.value).toBe(initial)
      expect(c.getQualityState().overrides).toEqual({})

      // A reset before the veil paints must win even as earlier callbacks run.
      params.set(id, other)
      c.clearOverride(id)
      for (const apply of pending.splice(0)) {
        apply()
        expect(shade.value).toBe(initial)
      }
      // The registry accepts fractions, but the showroom draws the nearest tier.
      params.set(id, initial + Math.sign(other - initial) * 0.1)
      c.clearOverride(id)
      c.clearOverrides()
      expect(pending).toHaveLength(0)
    } finally { c.dispose() }
  })
  it('undoes only the timed-out shading choice, including a reset, without pinning the level (#151)', async () => {
    const { c, local } = await boot({ adapter: 'available' })
    try {
      const id = 'gfx.vehicleShading', shade = params.get(id)!
      const initial = shade.value, other = initial === shade.def.min ? shade.def.max! : shade.def.min!
      const pending: (() => void)[] = []
      c.preparePostChange = (_label, apply, rollback) => { apply(); if (rollback) pending.push(rollback) }
      params.set('post.on', !params.get('post.on')!.value)
      const before = c.getQualityState()
      params.set(id, other)
      pending.shift()!()
      expect(shade.value).toBe(initial)
      expect(c.getQualityState()).toEqual(before)
      expect(loadSavedQuality([local])?.overrides).toEqual(before.overrides)

      params.set(id, other)
      const superseded = pending.shift()!
      const tuned = c.getQualityState()
      c.clearOverride(id)
      pending.shift()!()
      expect(shade.value).toBe(other)
      expect(c.getQualityState()).toEqual(tuned)
      superseded() // Same value as the first request, but a different operation.
      expect(shade.value).toBe(other)
      expect(loadSavedQuality([local])?.overrides).toEqual(tuned.overrides)

      c.clearOverrides() // A mixed reset must keep the general fallback.
      expect(pending).toHaveLength(0)
      params.set(id, other)
      pending.shift()
      c.clearOverrides()
      pending.shift()!()
      expect(c.getQualityState().overrides).toEqual({ [id]: other })
    } finally { c.dispose() }
  })
  it('returns the same state object until something changes, and announces each change once', async () => {
    const { c } = await boot({ adapter: 'available' })
    const seen: QualityState[] = []
    const stop = c.subscribeQuality(state => seen.push(state))
    expect(seen).toHaveLength(1); expect(c.getQualityState()).toBe(seen[0]); expect(Object.isFrozen(seen[0])).toBe(true)
    play(c, 3000)
    expect(c.getQualityState()).toBe(seen[0]); expect(seen).toHaveLength(1)
    c.setLevel(2); expect(seen).toHaveLength(2); expect(seen[1]).not.toBe(seen[0]); expect(seen[1].level).toBe(2)
    params.set('post.shafts', 0.2); expect(seen).toHaveLength(3); expect(seen[2].overrides).toEqual({ 'post.shafts': 0.2 })
    c.clearOverrides(); expect(seen.at(-1)!.overrides).toEqual({}); expect(params.get('post.shafts')!.value).toBe(presetFor(2)['post.shafts'])
    expect(seen.at(-1)!.presetIds).toBe(PRESET_IDS); expect(c.qualityLevels.map(l => l.name)).toEqual(LEVELS.map(l => l.name))
    stop(); c.setLevel(3); const n = seen.length; c.setLevel(1); expect(seen).toHaveLength(n)
    c.dispose()
  })
  it('says what it is easing inside a level', async () => {
    const { c } = await boot({ adapter: 'available' })
    c.setLevel(4); c.setPostActive(true)
    expect(c.getQualityState().easing).toBeNull()
    // Picked by hand on a computer: sharpness goes first, the effects after it (#1835).
    play(c, 13000, 40); expect(c.getQualityState()).toMatchObject({ level: 4, easing: 'resolution' })
    for (let i = 0; i < 20 && c.getQualityState().easing !== 'post'; i++) play(c, 1000, 40)
    expect(c.getQualityState()).toMatchObject({ level: 4, easing: 'post' })
    // A hand-set level is never left, however slow it gets.
    play(c, 60000, 40); expect(c.getQualityState().level).toBe(4)
    c.dispose()
  })
  it('keeps an earned level climb through the lobby, and records what it built once an entry takes it', async () => {
    // The automatic ceiling held to High's own ratio: earn any TAAU/terrain rung at High first, then pending level climb to 4.
    const { c } = await boot({ adapter: 'available', local: store({ [MAX_RATIO_KEY]: String(LEVELS[3].pixelRatio) }) })
    for (let i = 0; i < 40 && c.governor.pendingLevel === null; i++) play(c, 2500)
    expect(c.getQualityState().level).toBe(3); expect(c.governor.pendingLevel).toBe(4)
    // The lobby: nothing climbs there, where it stalled the galaxy, and nothing is forgotten (#932).
    for (let i = 0; i < 200; i++) c.frame(metrics(VSYNC), false)
    expect(c.getQualityState().level).toBe(3); expect(c.governor.pendingLevel).toBe(4)
    expect(c.takePendingClimb()?.level).toBe(4)
    expect(c.getQualityState().level).toBe(4)
    c.frame(metrics(VSYNC, 7)); c.frame(metrics(VSYNC, 2))
    expect(c.levelChanges.at(-1)).toEqual({ from: 3, to: 4, by: 'governor', covered: true, pipelinesCreated: 9 })
    // Without an entry the climb is taken after the grace period, and says so.
    play(c, 120000)
    expect(c.getQualityState().level).toBe(5)
    expect(c.levelChanges.at(-1)).toMatchObject({ from: 4, to: 5, covered: false })
    c.dispose()
  })
  it('still answers code that sets the older three-step value', async () => {
    const { c } = await boot({ adapter: 'available' })
    params.set('gfx.level', 0)
    expect(c.getQualityState()).toMatchObject({ level: 0, pinned: true })
    params.set('gfx.level', 1); expect(c.getQualityState().level).toBe(2)
    c.dispose()
  })

  it('defers heavy post sliders to release, wakes shed post effects and routes cold changes through preparePostChange (#103)', async () => {
    for (const p of [postBloom, postMotionBlur, postFlare, postClouds]) expect(p.def.deferred).toBe(true)

    const { c } = await boot({ adapter: 'available' })
    c.setLevel(1)
    expect(c.postTier).toBe('base')
    params.set('post.clouds', 1)
    expect(c.postTier).toBe('lite')
    expect(c.getQualityState().postTier).toBe('lite')

    // When Auto has shed post budget (rung > 0), enabling a post effect or disabling Auto restores full post via preparePostChange.
    c.setLevel(3); c.setAuto(true); c.setPostActive(true)
    play(c, 13000, 40)
    expect(c.getQualityState().easing).toBe('post')
    expect(c.postBudget).toBeLessThan(1)

    const warmLabels: string[] = []
    let finishWarm: (() => void) | null = null
    c.needsPostWarm = (shed?: number) => shed === 0 || c.governor.easing
    c.preparePostChange = (label, apply) => { warmLabels.push(label); finishWarm = apply }

    const start = c.governor.startRung()
    params.set('post.ao', 1)
    expect(warmLabels).toEqual(['Updating post effects'])
    expect(c.getQualityState().rung).toBe(start + 1)
    finishWarm!()
    expect(c.getQualityState().rung).toBe(start)

    play(c, 13000, 40)
    expect(['post', 'resolution']).toContain(c.getQualityState().easing)
    expect(c.getQualityState().rung).toBeGreaterThan(start)
    c.setAuto(false)
    expect(warmLabels).toHaveLength(2)
    expect(c.getQualityState().rung).toBeGreaterThan(start)
    finishWarm!()
    expect(c.getQualityState()).toMatchObject({ auto: false, rung: start })
    c.dispose()
  })

  it('prepares a new choice of who draws the mist behind the veil, and only when it needs a build (#954)', async () => {
    const { c } = await boot({ adapter: 'available' })
    const labels: string[] = []
    let cold = true
    c.needsPostWarm = () => cold
    c.preparePostChange = (label, apply) => { labels.push(label); apply() }
    try {
      params.set('post.mistMatch', 1)
      expect(labels).toEqual(['Updating post effects'])
      cold = false
      params.set('post.mistMatch', 2)
      expect(labels).toHaveLength(1)
    } finally {
      params.set('post.mistMatch', 0)
      c.dispose()
    }
  })

  // A player would see new headlight beams on a phone, or a freeze while a change of them is built in view.
  it('leaves a phone the volume\'s own beams, and builds a change of them under the veil (#860)', async () => {
    const { c } = await boot({ adapter: 'available' })
    const beams = params.get('post.beamSum')!
    try {
      params.set('gfx.profile', 1)
      for (const level of [3, 4, 5] as const) { c.setLevel(level); expect(beams.value, `level ${level}`).toBe(0) }
      params.set('gfx.profile', 2)
      c.setLevel(4)
      expect(beams.value).toBe(beams.def.default)
      const labels: string[] = []
      c.needsPostWarm = () => true
      c.preparePostChange = (label, apply) => { labels.push(label); apply() }
      params.set('post.beamSum', 0)
      expect(labels).toEqual(['Updating post effects'])
    } finally {
      params.set('gfx.profile', 0)
      params.set('post.beamSum', beams.def.default)
      c.dispose()
    }
  })

  it('reports the measured display rate (#105)', async () => {
    const { c } = await boot({ adapter: 'available' })
    for (let i = 0; i < 140; i++) c.governor.noteInterval(1000 / 120)
    expect(c.getPerformanceSnapshot().displayHz).toBe(120)
    c.dispose()
  })
})
