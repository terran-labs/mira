import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import type { LateJob, SliceStep } from '../../src/core/sliced'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

/**
 * A world rebuilt in slices behind the dive (regenerateStaged) must always finish, even when
 * a step throws: the dive waits on whenReady(), and a ground that never reports ready would
 * hold every later descent and reject into the page.
 */
describe('a staged terrain rebuild', () => {
  function terrain(steps: () => Generator<undefined>) {
    const t = Object.create(ProceduralTerrain.prototype) as { rebuildSteps: () => Generator<undefined>; regenerateStaged(): Promise<void>; readonly ready: boolean; whenReady(): Promise<void> }
    Object.assign(t, { serial: 0, building: 0, built: Promise.resolve() })
    t.rebuildSteps = steps
    return t
  }

  it('reports ready and resolves when a step throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const t = terrain(function* () { yield; throw new Error('mesh build failed') })
      const done = t.regenerateStaged()
      expect(t.ready).toBe(false)
      await expect(done).resolves.toBeUndefined()
      expect(t.ready).toBe(true)
      await expect(t.whenReady()).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })
})

describe('Fire animal setup', () => {
  function fire() {
    const terrain = Object.create(ProceduralTerrain.prototype) as {
      staged: boolean
      rebuildFaunaSteps(): Generator<SliceStep>
      refreshFauna(): void
      fireRefresh?: LateJob
    }
    return Object.assign(terrain, { data: { settings: { look: 0 } }, building: 1 })
  }

  it('resumes between paints only while the world switch is covered and preserves worker waits', () => {
    const wait = Promise.resolve()
    const terrain = Object.assign(fire(), { *faunaSteps() { yield; yield wait; yield } })
    terrain.staged = true
    const steps = terrain.rebuildFaunaSteps()
    expect(steps.next().value).toBe('task')
    expect(steps.next().value).toBe(wait)
    terrain.staged = false
    expect(steps.next()).toEqual({ done: false, value: undefined })
  })

  it('spreads a grotto change during play across frames', async () => {
    let frame = 0
    const seen: number[] = []
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => seen.length * 10)
    vi.stubGlobal('requestAnimationFrame', (paint: FrameRequestCallback) => {
      queueMicrotask(() => paint(performance.now()))
      return ++frame
    })
    try {
      const terrain = Object.assign(fire(), { *faunaSteps() { seen.push(frame); yield; seen.push(frame) } })
      terrain.refreshFauna()
      expect(seen).toEqual([])
      expect(frame).toBe(1)
      await terrain.fireRefresh?.sliced()
      expect(seen).toEqual([1, 2])
    } finally {
      clock.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

// The room's welcome sets its world and places the player in one task; the ground follows in the
// next. Bug caught: a reload in a private room whose world is not the link's judged the saved place
// on the old ground, said it had resumed, and left the player on the arrival pad (#968).
describe('a reload into a room with another world', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([false, true])('restores the saved place on the room\'s ground, not the one it replaces (staged %s)', async (staged) => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const saved: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room: 'friends', seed: 1, wasHost: false, world: {}, kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' },
      p: [10, 5, 20], q: [0, 0, 0, 1], v: [1, 2, 3], w: [0, 0, 0], wingsOpen: true, special: false, cameraMode: 0, timeOfDay: 10,
    }
    let ground = 100
    const events: string[] = []
    const terrain = Object.create(ProceduralTerrain.prototype) as { readonly ready: boolean; queueRebuild(): void }
    Object.defineProperties(terrain, { size: { value: 2000 }, heightAt: { value: () => ground }, supportBelow: { value: undefined } })
    Object.assign(terrain, {
      serial: 0, building: 0, built: Promise.resolve(), pending: false, staged,
      *rebuildSteps() { ground = 0; events.push('rebuilt: onto the pad'); yield },
    })
    const player = {
      kind: 'buggy', colors: saved.colors, input: {}, setColors() {}, postPhysics() {}, getState: () => saved,
      teleport: () => events.push('restored'), body: { setRotation() {}, setLinvel() {}, setAngvel() {}, numColliders: () => 0 },
    }
    const session = new ResumeSession({
      game: { input: { state: {} } }, terrain, player, room: 'friends', saved, toast() {},
      network: { connected: true, isHost: false }, storage: { setItem() {} },
    } as never)
    try {
      terrain.queueRebuild()
      expect(session.restoreOnEntry(false)).toBe(false)
      await vi.waitFor(() => expect(terrain.ready).toBe(true))
      expect(session.restoreOnEntry(false)).toBe(true)
      expect(events).toEqual(['rebuilt: onto the pad', 'restored'])
    } finally { session.dispose() }
  })
})
