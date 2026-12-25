// A covered quality climb's job control (src/core/coveredClimb.ts). The bugs these catch: a
// player who leaves a world mid-climb must not leave the job drawing a disposed scene; a slow
// device behind an open menu must not have its climb cut short when nobody is waiting; and Resume
// must give the game back at once, whatever the climb is doing (#932).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Game } from '../../src/core/Game'
import { CoveredClimbRun } from '../../src/core/coveredClimb'
import { GOVERNOR, QualityGovernor } from '../../src/core/quality'
import { params } from '../../shared/params'
import { holdShaders } from '../../src/core/heldShaders'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

/** A job of `steps` steps, one per `stepMs`, checking between steps as Game's job does. */
function job(steps: number, stepMs: number, ran: { steps: number }) {
  return async (run: CoveredClimbRun) => {
    for (let i = 0; i < steps; i++) {
      await new Promise(resolve => setTimeout(resolve, stepMs))
      run.check()
      ran.steps++
    }
  }
}

it('stops a job at its next step when the world goes away, and runs no step after', async () => {
  const run = new CoveredClimbRun(), ran = { steps: 0 }
  const outcome = run.run(job(10, 100, ran))
  await vi.advanceTimersByTimeAsync(350)
  const before = ran.steps
  run.abort()
  await expect(outcome).resolves.toBe('aborted')
  await vi.advanceTimersByTimeAsync(2_000)
  expect(ran.steps).toBe(before)
  expect(run.signal.aborted).toBe(true)
})

it('lets a job behind the open menu take as long as it needs', async () => {
  const run = new CoveredClimbRun(), ran = { steps: 0 }
  const steps = 240
  const outcome = run.run(job(steps, 100, ran))
  await vi.advanceTimersByTimeAsync(24_100)
  await expect(outcome).resolves.toBe('done')
  expect(ran.steps).toBe(steps)
})

/** A real Game's loop and climb, without a GPU: a climb from Low to Medium under way behind the menu. */
async function climbing() {
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const governor = { level: 1, pendingLevel: 2 as number | null, auto: true, levelPinned: false, noteCoveredClimb: vi.fn() }
  const quality = {
    governor, isLoading: false, takePixelRatio() {}, frame: vi.fn(),
    pendingClimbReady: () => governor.pendingLevel !== null,
    takePendingClimb: () => { governor.pendingLevel = null; return ++governor.level },
    abandonClimb: vi.fn((level: number) => { governor.level = level }),
  }
  const game = Object.assign(Object.create(Game.prototype), {
    canvas: { style: { visibility: '' } }, drawsHeld: false, view: () => 'lobby', quality, renderer: {},
    systems: [{ abandonClimb: vi.fn(() => { expect(governor.level).toBe(1) }) }],
    climbStats: { taken: 0, abandoned: 0 }, abortCoveredClimb: Game.prototype.abortCoveredClimb,
  })
  game.climbJob = game.takeCoveredClimb()
  await vi.advanceTimersByTimeAsync(16)
  expect(governor.level).toBe(2)
  expect(game.isApplyingQuality).toBe(true)
  return { game, governor, quality }
}
/** One turn of the loop, as far as the view decides what a climb under way does. */
async function resume(game: { view: () => string; resumePlay(view: string): void }) {
  game.view = () => 'playing'
  game.resumePlay(game.view())
  await vi.advanceTimersByTimeAsync(0)
}

it('gives the game back at the old level when Resume interrupts a climb', async () => {
  const { game, governor, quality } = await climbing()
  game.resumePlay('lobby')
  await vi.advanceTimersByTimeAsync(0)
  expect(governor.level).toBe(2) // the menu is still open: the climb goes on
  await resume(game)
  expect(quality.abandonClimb).toHaveBeenCalledExactlyOnceWith(1)
  expect(governor.level).toBe(1)
  expect(game.isApplyingQuality).toBe(false) // the next frame draws
  expect(game.climbJob).toBeNull()
  expect(governor.noteCoveredClimb).toHaveBeenCalledExactlyOnceWith(2, false)
})

it('draws the first frame of play at the level the climb left, not at the half-built one', async () => {
  const { game, governor } = await climbing()
  game.view = () => 'playing'
  game.resumePlay('playing')
  expect(governor.level).toBe(1) // at once: this same frame goes on to draw
  // The headlights a climb switched on leave the scene before that frame too, and only then.
  expect(game.systems[0].abandonClimb).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(0)
  expect(game.systems[0].abandonClimb).toHaveBeenCalledOnce()
})

// three discards a graph with its last user. A climb redraws objects for the next level's lights, and
// the graphs it let go of had to be built again in front of the player the moment Resume was pressed.
it('keeps the shaders play was using until the climb lets go of them, and no longer', () => {
  const graph = { usedTimes: 1 }, program = { usedTimes: 2 }, pipeline = { usedTimes: 1, cacheKey: 'p', vertexProgram: program }
  const cache = new Map([['g', graph]]), caches = new Map([['p', pipeline]])
  const freed: unknown[] = []
  const release = holdShaders({
    _nodes: { nodeBuilderCache: cache },
    _pipelines: { caches, _releasePipeline: p => { freed.push(p); caches.delete('p') }, _releaseProgram: p => { freed.push(p) } },
  })
  graph.usedTimes--; pipeline.usedTimes--; program.usedTimes-- // the only object using them is redrawn, as three counts it
  expect([graph.usedTimes, pipeline.usedTimes]).toEqual([1, 1])
  release(); release()
  expect(cache.size).toBe(0)
  expect(freed).toEqual([pipeline]) // the program still has another user
  expect(program.usedTimes).toBe(1)
})

// After a stopped climb the last change reads "from High", as a drop from High in play does. Only the
// second leaves High's shaders alive; the first would build the rest of them in front of the player.
it('takes no climb in view to a level that was left half prepared', () => {
  const change = { from: 3, to: 2, by: 'governor', covered: false, abandoned: undefined as true | undefined }
  const governor = {} as { canClimbVisible(level: number): boolean }
  const quality = { governor, levelChanges: [change], renderPreset: () => ({ value: () => params.get('gfx.shadowQuality')?.value }) }
  Object.assign(Object.create(Game.prototype), { quality }).setPostChain({ hasRenderPreset: () => true })
  expect(governor.canClimbVisible(3)).toBe(true)
  change.abandoned = true
  expect(governor.canClimbVisible(3)).toBe(false)
})

it('does not blame a level for a climb the world ended', async () => {
  const { game, governor } = await climbing()
  game.abortCoveredClimb()
  await vi.advanceTimersByTimeAsync(0)
  expect(governor.level).toBe(1)
  expect(governor.noteCoveredClimb).not.toHaveBeenCalled()
})

it('waits longer after each climb Resume stops, and as before once one finishes', () => {
  const governor = new QualityGovernor({ level: 1, auto: true, levelPinned: false, devicePixelRatio: 1, resolution: 1 })
  /** Play with frames to spare until a pause would climb: how long that took, in milliseconds. */
  const earn = () => {
    let ms = 0
    for (; !governor.pendingClimbReady() && ms < 2 * GOVERNOR.maxClimbWaitMs; ms += 8) governor.sample(8)
    expect(governor.pendingClimbReady()).toBe(true)
    return ms
  }
  const climb = (finished: boolean) => {
    expect(governor.applyPendingClimb()?.level).toBe(2)
    governor.noteCoveredClimb(2, finished)
    governor.reset(1, 'climb-abandoned')
    expect(governor.pendingClimbReady()).toBe(false) // a pause right after does not try again
  }
  const first = earn()
  climb(false)
  const second = earn()
  climb(false)
  const third = earn()
  expect(second).toBeGreaterThan(first)
  expect(third).toBeGreaterThan(second)
  climb(true)
  expect(earn()).toBeLessThan(second)
})

it.each([{ levelPinned: true }, { auto: false }, { level: 3, levelPinned: true }])('keeps what the player chose in the menu during a climb (%o)', async choice => {
  const { game, governor, quality } = await climbing()
  Object.assign(governor, choice)
  await resume(game)
  expect(quality.abandonClimb).not.toHaveBeenCalled()
  expect(governor).toMatchObject(choice)
})

it('keeps a climb whose level is already prepared and drawing', async () => {
  const { game, governor } = await climbing()
  game.applyingQuality = false; game.settlingQuality = true
  await resume(game)
  expect(governor.level).toBe(2)
  game.abortCoveredClimb()
  await vi.advanceTimersByTimeAsync(0)
})
