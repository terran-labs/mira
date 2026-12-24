/**
 * The bug this catches (#866): the lobby comes up and then stands still in full view while the first
 * world is built behind it. The other half is the one the wait must not cause: a lobby that could be
 * used while the engine downloads on a slow line, hidden behind the loading screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENGINE_WAIT_MS, FirstWorldWait } from '../../src/ui/LoadingScreen'

describe('the loading screen and the first world (#866)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('lifts at once on a page that builds no world', () => {
    const lift = vi.fn()
    new FirstWorldWait().whenClear(lift)
    expect(lift).toHaveBeenCalledTimes(1)
  })

  it('stays up until the world is built once the engine is here, however long that takes', () => {
    const world = new FirstWorldWait(), lift = vi.fn()
    world.expect()
    world.whenClear(lift)
    world.engineReady()
    vi.advanceTimersByTime(ENGINE_WAIT_MS * 10)
    expect(lift).not.toHaveBeenCalled()
    world.built()
    expect(lift).toHaveBeenCalledTimes(1)
  })

  it('shows the lobby while an engine is still downloading, and does not lift twice', () => {
    const world = new FirstWorldWait(), lift = vi.fn()
    world.expect()
    world.whenClear(lift)
    vi.advanceTimersByTime(ENGINE_WAIT_MS)
    expect(lift).toHaveBeenCalledTimes(1)
    world.engineReady()
    world.built()
    expect(lift).toHaveBeenCalledTimes(1)
  })

  it('does not wait for a world built before the lobby was ready', () => {
    const world = new FirstWorldWait(), lift = vi.fn()
    world.expect(); world.engineReady(); world.built()
    world.whenClear(lift)
    expect(lift).toHaveBeenCalledTimes(1)
  })
})
