import { afterEach, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function inPlay() {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const remove = vi.fn(), release = vi.fn()
  vi.stubGlobal('document', { createElement: () => ({
    append() {}, setAttribute() {}, isConnected: true, matches: () => true, remove,
  }) })
  const game = { holdDraws: false, input: { suspended: false }, precompile: vi.fn(async () => {}) }
  const ground = { staged: false, ready: true, whenReady: vi.fn(async () => {}) }
  const shell = Object.assign(Object.create(Shell.prototype), {
    game, ground, started: true, menuVisible: false, dropping: false, savedEntering: false, abort: new AbortController(),
    audio: { holdLoadingAudio: () => release }, element: { append: vi.fn() },
    onPrepareWorldArrival: vi.fn(), onWorldArrival: vi.fn(),
  })
  return { shell, game, ground, release, remove }
}

it('holds the first draw and the visible arrival until both the terrain and its pipelines are ready', async () => {
  const { shell, game, ground, release, remove } = inPlay()
  let built!: () => void, compiled!: () => void
  ground.whenReady.mockReturnValue(new Promise<void>(resolve => { built = resolve }))
  game.precompile.mockReturnValue(new Promise<void>(resolve => { compiled = resolve }))
  shell.coverBiomeChange('terrain.look')
  // The parameter batch queues one terrain rebuild in a microtask. It must already see staged.
  expect(ground.staged && game.holdDraws && shell.isShaderCovered()).toBe(true)
  expect(game.input.suspended).toBe(true)
  ground.ready = false
  await vi.advanceTimersByTimeAsync(1)
  expect(game.precompile).not.toHaveBeenCalled()
  shell.arriveInPlay()
  expect(shell.onPrepareWorldArrival).toHaveBeenCalledOnce()
  ground.ready = true
  built()
  await vi.advanceTimersByTimeAsync(0)
  expect(game.precompile).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).not.toHaveBeenCalled()
  expect(game.holdDraws && shell.isShaderCovered()).toBe(true)
  compiled()
  await vi.advanceTimersByTimeAsync(0)
  expect(ground.staged || game.holdDraws || game.input.suspended || shell.transitioning).toBe(false)
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
})

it('keeps one cover when a room replaces the ground during compilation and prepares the latest ground', async () => {
  const { shell, game, remove } = inPlay()
  game.precompile.mockImplementationOnce(async () => { shell.coverBiomeChange('world.seed') })
  shell.coverBiomeChange('terrain.look')
  await vi.advanceTimersByTimeAsync(1)
  expect(game.holdDraws).toBe(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(game.precompile).toHaveBeenCalledTimes(2)
  expect(shell.element.append).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).not.toHaveBeenCalled()
})

it('leaves a paused player paused and releases the draw hold on preparation failure', async () => {
  const { shell, game, ground, release } = inPlay()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  game.input.suspended = true
  game.precompile.mockRejectedValue(new Error('preparation failed'))
  shell.coverBiomeChange('terrain.look')
  await vi.advanceTimersByTimeAsync(1)
  expect(game.input.suspended).toBe(true)
  expect(game.holdDraws || ground.staged || shell.transitioning).toBe(false)
  expect(release).toHaveBeenCalledOnce()
})

it('leaves lobby entry, flights and edits within a biome alone', () => {
  const { shell, game, ground } = inPlay()
  shell.coverBiomeChange('world.seed')
  shell.coverBiomeChange('terrain.islandRadius')
  shell.menuVisible = true
  shell.coverBiomeChange('terrain.look')
  shell.menuVisible = false
  shell.dropping = true
  shell.coverBiomeChange('terrain.look')
  expect(shell.element.append).not.toHaveBeenCalled()
  expect(game.holdDraws || ground.staged).toBe(false)
})
