// Issue #1217. Bugs caught: the graphics rise to Cinematic came due as the player left a world, and preparing it in one
// draw held the flight out to the lobby for many seconds; and, once it was held back, a rise that nothing ever took.
import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { holdsPendingClimb } from '../../src/core/coveredClimb'
import { Game } from '../../src/core/Game'
import { PRESET_IDS, QualityController } from '../../src/core/quality'
import { Shell } from '../../src/ui/Shell'

const VSYNC = 1000 / 60
const metrics = { frameMs: VSYNC, fps: 60, physicsMs: 1, drawCalls: 100, triangles: 1000, firstFrameMs: 1, pipelinesLive: 10, pipelinesFresh: 0 }
afterEach(() => { vi.unstubAllGlobals(); for (const id of PRESET_IDS) { const def = params.get(id)?.def; if (def) params.set(id, def.default) } })

/** A player in a world at High whose rise to Cinematic has come due, asked whether to leave. */
async function due() {
  const store = () => ({ getItem: () => null, setItem() {}, removeItem() {} })
  const page = new EventTarget()
  vi.stubGlobal('window', { localStorage: store(), sessionStorage: store(), devicePixelRatio: 2, innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true })
  vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {}, getElementById: () => null })
  vi.stubGlobal('navigator', { userAgent: 'anything', maxTouchPoints: 0, gpu: { requestAdapter: async () => ({ isFallbackAdapter: false, limits: { maxTextureDimension2D: 16384 } }) } })
  vi.stubGlobal('location', { search: '' })
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  vi.stubGlobal('addEventListener', page.addEventListener.bind(page))
  const quality = new QualityController()
  await quality.initialize()
  const g = quality.governor
  g.canClimbVisible = () => false
  g.reset(3, 'manual')
  for (let ms = 0; ms < 180_000 && g.pendingLevel === null; ms += VSYNC) quality.frame(metrics, true)
  expect([g.level, g.pendingLevel]).toEqual([3, 4])
  /** The level at each moment of an entry. */
  const levels: Record<string, number> = {}
  const note = (moment: string) => { levels[moment] = g.level }
  const game = { quality, input: {}, holdDraws: false, takeHeldClimb: Game.prototype.takeHeldClimb }
  const classList = { add() {}, remove() {} }
  const shell = Object.assign(Object.create(Shell.prototype), {
    started: true, leftWorld: false, exitAsking: true, game, setExitAsking() {}, ascent: async () => {}, sessionNet: () => undefined,
    element: { querySelector: () => null, classList }, ground: { staged: false }, overlay: { style: { removeProperty() {} } }, abort: new AbortController(),
    audio: { holdLoadingAudio: () => () => {}, roomArrival: (reveal: () => void) => reveal() }, showHelp() {}, releaseCursor() {}, closeMenu() { note('play') },
    galaxy: { descend: async () => { note('dive'); return true }, setSurfaceWorld() {}, home() {} },
    descentPose: () => () => {}, waitForEntryWorld: async () => {}, warmEntryGraphics: async () => { note('shaders') },
  }) as { hasLeftWorld: boolean; galaxy: { descend(): Promise<boolean> }; answerExit(leave: boolean): void
    descent(world: string, build: () => void): Promise<void>; enterWithoutFlight(build: () => void): Promise<void> }
  /** Frames outside play, as Game.ts runs them. */
  const outsidePlay = (frames: number) => { for (let i = 0; i < frames; i++) { quality.holdPendingClimb = holdsPendingClimb(g.pendingLevel, shell.hasLeftWorld); quality.frame(metrics, false) } }
  // The terrain queues its rebuild when the world is asked for and builds it after that turn (queueRebuild).
  const build = () => { note('tap'); queueMicrotask(() => note('world')) }
  return { g, shell, outsidePlay, levels, build }
}

it.each(['a flight', 'no flight'])('takes no due rise to Cinematic on the way out or in the lobby, and makes the next world at it: %s', async how => {
  const { g, shell, outsidePlay, levels, build } = await due()
  shell.answerExit(true)
  outsidePlay(3_600)
  expect([g.level, g.pendingLevel]).toEqual([3, 4])
  await (how === 'a flight' ? shell.descent('desert', build) : shell.enterWithoutFlight(build))
  // The flight itself is at the old level: a change of level is a long frame.
  expect(levels).toEqual({ ...(how === 'a flight' ? { dive: 3 } : {}), tap: 3, world: 4, shaders: 4, play: 4 })
  expect(g.pendingLevel).toBeNull()
})

it('keeps the rise due when the flight is called off', async () => {
  const { g, shell, build } = await due()
  shell.answerExit(true)
  shell.galaxy.descend = async () => false
  await shell.descent('desert', build)
  expect([g.level, g.pendingLevel]).toEqual([3, 4])
})

it('does not rise into an entry whose level heat has just lowered', async () => {
  const { g, shell, build, levels } = await due()
  shell.answerExit(true)
  Object.assign(window, { MiraNative: { thermalStatus: () => 4 } })
  await shell.descent('desert', build)
  expect([levels.world, g.level, g.pendingLevel]).toEqual([1, 1, null])
})

it('holds Ultra as well while the player is away, and nothing when no rise is due', () => {
  expect(holdsPendingClimb(5, true)).toBe(true)
  expect(holdsPendingClimb(5, false)).toBe(false)
  expect(holdsPendingClimb(null, true)).toBe(false)
})
