// Issue #1217. Bug caught: the graphics rise to Cinematic came due as the player left a world, and preparing it
// in one draw held the flight out to the lobby for many seconds. A due rise waits while the player is away.
import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { holdsPendingClimb } from '../../src/core/coveredClimb'
import { PRESET_IDS, QualityController } from '../../src/core/quality'
import { Shell } from '../../src/ui/Shell'

const VSYNC = 1000 / 60
const metrics = { frameMs: VSYNC, fps: 60, physicsMs: 1, drawCalls: 100, triangles: 1000, firstFrameMs: 1, pipelinesLive: 10, pipelinesFresh: 0 }
afterEach(() => { vi.unstubAllGlobals(); for (const id of PRESET_IDS) { const def = params.get(id)?.def; if (def) params.set(id, def.default) } })

/** A controller at High whose rise to Cinematic has come due in play, and a player in the world, asked whether to leave. */
async function due() {
  const store = () => ({ getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('window', { localStorage: store(), sessionStorage: store(), devicePixelRatio: 2, innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true })
  vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', { userAgent: 'anything', maxTouchPoints: 0, gpu: { requestAdapter: async () => ({ isFallbackAdapter: false, limits: { maxTextureDimension2D: 16384 } }) } })
  vi.stubGlobal('location', { search: '' })
  const quality = new QualityController()
  await quality.initialize()
  const g = quality.governor
  g.canClimbVisible = () => false
  g.reset(3, 'manual')
  for (let ms = 0; ms < 180_000 && g.pendingLevel === null; ms += VSYNC) quality.frame(metrics, true)
  expect([g.level, g.pendingLevel]).toEqual([3, 4])
  const shell = Object.assign(Object.create(Shell.prototype), {
    started: true, leftWorld: false, exitAsking: true, game: { input: {} }, setExitAsking() {}, ascent: async () => {}, sessionNet: () => undefined,
    element: { querySelector: () => null },
  }) as { hasLeftWorld: boolean; leftWorld: boolean; answerExit(leave: boolean): void }
  /** Frames outside play, as Game.ts runs them. */
  const outsidePlay = (frames: number) => { for (let i = 0; i < frames; i++) { quality.holdPendingClimb = holdsPendingClimb(g.pendingLevel, shell.hasLeftWorld); quality.frame(metrics, false) } }
  return { g, shell, outsidePlay }
}

it('takes no due rise to Cinematic on the way out or in the lobby, and takes it in the next world\'s pause', async () => {
  const { g, shell, outsidePlay } = await due()
  shell.answerExit(true)
  outsidePlay(3_600)
  expect([g.level, g.pendingLevel]).toEqual([3, 4])
  shell.leftWorld = false // a world is entered
  outsidePlay(1)
  expect([g.level, g.pendingLevel]).toEqual([4, null])
})

it('still takes it in the pause menu, and when the player stays', async () => {
  const { g, shell, outsidePlay } = await due()
  shell.answerExit(false)
  outsidePlay(1)
  expect(g.level).toBe(4)
})

it('holds Ultra as well while the player is away, and nothing when no rise is due', () => {
  expect(holdsPendingClimb(5, true)).toBe(true)
  expect(holdsPendingClimb(5, false)).toBe(false)
  expect(holdsPendingClimb(null, true)).toBe(false)
})
