// Issue #1090. Bug caught: Copy diagnostics said "0 draws, 0 triangles" with the world on screen, because it was
// pressed after a refresh the frame cap had skipped.
import { afterEach, expect, it } from 'vitest'
import { FramePacer, Game } from '../../src/core/Game'
import { flashSwitches } from '../../src/core/flashSwitches'

afterEach(() => { flashSwitches.frameCap30 = false })

/** A real Game's frame step over a renderer that only counts, emptied at the start of every refresh as three does. */
function counting(view: 'playing' | 'covered') {
  const render = { drawCalls: 0, triangles: 0 }, none: never[] = []
  const game = Object.assign(Object.create(Game.prototype), {
    view: () => view, vehicleKind: () => 'buggy', input: { poll() {} }, world: { step() {} }, scene: { userData: {} }, canvas: { style: {} },
    renderer: { info: { render }, backend: {}, getPixelRatio: () => 1 }, profiler: {}, pipelineCounter: { scan: () => null },
    quality: { governor: { level: 0, pendingLevel: null }, takePixelRatio() {}, frame() {} }, framePacer: new FramePacer(),
    fixedSystems: none, postPhysicsSystems: none, updateSystems: none, renderUpdateSystems: none, prepareWorldDrawSystems: none,
    performance: { firstFrameMs: null }, vsyncRing: [0, 0, 0], vsyncScratch: [0, 0, 0], vsyncIndex: 0, vsyncCount: 0, liveVsyncMs: 0,
    drawsHeld: false, canvasHidden: false, startupFrames: 3, last: 0, lastDraw: 0, lastRafTime: 0, accumulator: 0, updateDt: 0, renderDt: 0,
    pendingPhysicsMs: 0, averageFrameMs: 16, frames: 0, draws: 0, time: 0, tick: 0,
    requestStartupPipelines: () => null, rememberVehicleLevel() {}, drawPresentedWorld() { render.drawCalls = 166; render.triangles = 90_000 },
  }) as { step(time: number): void; draws: number; performance: { drawCalls: number; triangles: number } }
  return Array.from({ length: 8 }, (_, i) => {
    render.drawCalls = render.triangles = 0
    game.step(1000 + i * 1000 / 60)
    return { drawn: game.draws, drawCalls: game.performance.drawCalls, triangles: game.performance.triangles }
  })
}

it('keeps the last drawn frame\'s counts through a refresh the frame cap skipped', () => {
  flashSwitches.frameCap30 = true
  const refreshes = counting('playing')
  expect(refreshes.at(-1)!.drawn, 'the cap skipped some and drew some').toBe(4)
  for (const { drawCalls, triangles } of refreshes) expect({ drawCalls, triangles }).toEqual({ drawCalls: 166, triangles: 90_000 })
})

it('still says nothing is drawn while the lobby covers the world', () => {
  flashSwitches.frameCap30 = true
  expect(counting('covered').at(-1)).toEqual({ drawn: 0, drawCalls: 0, triangles: 0 })
})
