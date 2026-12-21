import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestTerrain, type TerrainWorkerLike } from '../../src/world/terrain/terrainWorkerClient'
import type { TerrainSettings } from '../../src/world/terrain/settings'

afterEach(() => vi.unstubAllGlobals())

/**
 * Entering a world must never wait on a terrain worker that cannot help: each failure ends in
 * an answer, so the world is generated on the main thread and the dive lands.
 */
function fakeWorker(answer: (post: (type: 'message' | 'error' | 'messageerror', event: Event) => void, message: { key: string }) => void): TerrainWorkerLike & { listeners: number } {
  const listeners = new Map<string, Set<(event: Event) => void>>()
  const emit = (type: string, event: Event) => { for (const l of [...(listeners.get(type) ?? [])]) l(event) }
  return {
    get listeners() { let n = 0; for (const set of listeners.values()) n += set.size; return n },
    postMessage(message: unknown) { answer(emit, message as { key: string }) },
    addEventListener(type, l) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(l) },
    removeEventListener(type, l) { listeners.get(type)?.delete(l) },
  }
}
const settings = {} as TerrainSettings
const reply = (data: unknown) => ({ data } as MessageEvent)

describe('the terrain worker client', () => {
  it('returns the worker\'s heights when it answers', async () => {
    const heights = { heights: new Float32Array(4) }
    const worker = fakeWorker((emit, m) => queueMicrotask(() => emit('message', reply({ key: m.key, data: heights, seam: 1, ms: 9 }))))
    const result = await requestTerrain(worker, 'a', 1, settings)
    expect(result).toEqual({ data: heights, seam: 1, ms: 9 })
    expect(worker.listeners).toBe(0)
  })

  it('falls back when the worker reports an error, and keeps the worker', async () => {
    const worker = fakeWorker((emit, m) => queueMicrotask(() => emit('message', reply({ key: m.key, error: 'boom' }))))
    expect(await requestTerrain(worker, 'a', 1, settings)).toEqual({ failed: 'boom' })
  })

  it('gives the worker up when it fails to load (a blocked or missing script)', async () => {
    const worker = fakeWorker(emit => queueMicrotask(() => emit('error', new Event('error'))))
    expect(await requestTerrain(worker, 'a', 1, settings)).toHaveProperty('broken')
    expect(worker.listeners).toBe(0)
  })

  it('gives the worker up when it never answers, instead of holding the world', async () => {
    const worker = fakeWorker(() => {})
    const result = await requestTerrain(worker, 'a', 1, settings, 20)
    expect(result).toEqual({ broken: 'no answer in 20 ms' })
    expect(worker.listeners).toBe(0)
  })

  it('ignores answers for other worlds', async () => {
    const worker = fakeWorker((emit, m) => queueMicrotask(() => { emit('message', reply({ key: 'other', error: 'x' })); emit('message', reply({ key: m.key, error: 'mine' })) }))
    expect(await requestTerrain(worker, 'a', 1, settings)).toEqual({ failed: 'mine' })
  })

  it('keeps planetMap free of planets/three side-effect imports and handles planetMap requests in terrainWorker (#476)', async () => {
    const source = readFileSync(new URL('../../src/world/planetMap.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from\s+['"]\.\/planets['"]/)
    expect(source).not.toMatch(/from\s+['"]three(?:\/[^'"]+)?['"]/)

    vi.resetModules()
    const posted: { msg: Record<string, unknown>; transfer?: Transferable[] }[] = []
    const scope: { onmessage: ((event: MessageEvent) => void) | null; postMessage(msg: Record<string, unknown>, transfer?: Transferable[]): void } = {
      onmessage: null,
      postMessage(msg, transfer) { posted.push({ msg, transfer }) },
    }
    vi.stubGlobal('self', scope)
    await import('../../src/world/terrain/terrainWorker')
    expect(typeof scope.onmessage).toBe('function')
    scope.onmessage!({
      data: { kind: 'planetMap', key: 'alpine:4', id: 'alpine', seed: 4, width: 32, height: 16, relief: true },
    } as MessageEvent)
    expect(posted).toHaveLength(1)
    expect(posted[0].msg.key).toBe('alpine:4')
    expect(posted[0].msg.width).toBe(32)
    expect(posted[0].msg.height).toBe(16)
    expect(posted[0].msg.data).toBeInstanceOf(Uint8ClampedArray)
    expect((posted[0].msg.relief as { data?: unknown })?.data).toBeInstanceOf(Uint8Array)
    expect(posted[0].transfer).toHaveLength(2)
  })
})
