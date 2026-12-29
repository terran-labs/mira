/**
 * World arch (#993): the world in the ring is made in a terrain worker, which loads the code for it when
 * first asked. If that worker stopped answering, the page would build the next world itself, a slice in
 * every frame of play; if it answered with another world, the ring would show one place and lead to another.
 */
import { expect, it, vi } from 'vitest'
import '../../src/core/clientDefaults'
import { buildFarWorld } from '../../src/world/arch/farWorld'
import type { FarWorldResponse } from '../../src/world/arch/farWorldJob'

it('the terrain worker answers with the same next world as the page would make', async () => {
  const scope = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage(_message: FarWorldResponse) {} }
  vi.stubGlobal('self', scope)
  try {
    await import('../../src/world/terrain/terrainWorker')
    const dest = { recipe: 'desert', seed: 7 }
    const answer = await new Promise<FarWorldResponse>(resolve => {
      scope.postMessage = resolve
      scope.onmessage!({ data: { kind: 'farWorld', id: 3, dest, hour: 12 } })
    })
    if ('error' in answer) throw new Error(answer.error)
    const own = buildFarWorld(dest, 12)
    expect(answer.id).toBe(3)
    expect(answer.world.site).toEqual(own.site)
    expect(answer.world.heights).toEqual(own.heights)
    expect(answer.mesh.positions.length).toBeGreaterThan(0)
  } finally { vi.unstubAllGlobals() }
}, 60_000)
