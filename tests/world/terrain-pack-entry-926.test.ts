/**
 * The ground pack of the world a player has just chosen (#926).
 *
 * A slow line must not hold the cover or change the shader, and the right file must
 * still reach the current world even after a failed request or a change of profile.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

interface Asked { id: string; tier: string; signal: AbortSignal; arrive(): THREE.CompressedArrayTexture; fail(): void }
const asked = vi.hoisted(() => [] as Asked[])
vi.mock('../../src/world/terrain/pbrTerrainPackLoad', () => ({
  fetchAndTranscodeTerrainPack: (id: string, tier: string, _renderer: unknown, signal: AbortSignal) => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    signal.addEventListener('abort', () => reject(signal.reason))
    asked.push({ id, tier, signal, fail: () => reject(new Error('no such file')), arrive() {
      const texture = new THREE.CompressedArrayTexture([], 4, 4, 8, THREE.RGBA_ASTC_4x4_Format)
      resolve({ texture, url: id, wireBytes: 1, fetchMs: 0, transcodeMs: 0, totalMs: 0 })
      return texture
    } })
  }),
}))

type Packs = typeof import('../../src/world/terrain/pbrTerrainPacks')
let packs: Packs
const settled = () => vi.waitFor(() => { expect(asked.length).toBeGreaterThan(0) })

beforeEach(async () => {
  asked.length = 0
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.resetModules()
  packs = await import('../../src/world/terrain/pbrTerrainPacks')
  vi.stubGlobal('window', globalThis)
  packs.attachTerrainPbrRenderer({} as THREE.WebGPURenderer)
  // The lobby, with Volcanic built behind it.
  packs.holdTerrainPbrPacks()
  packs.setResidentTerrainPbrPack('volcanic')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('asks for the chosen world\'s file at the tap, before its ground is built, and only once', async () => {
  packs.fetchTerrainPbrPackAhead('tropic')
  await settled()
  asked[0].arrive()
  packs.setResidentTerrainPbrPack('tropic')
  await packs.terrainPbrPackForEntry()
  expect(asked.map(a => a.id)).toEqual(['tropic'])
  expect(packs.terrainPbrStats('tropic')?.ready).toBe(true)
})

it('starts on a page\'s own world before there is a renderer, and the built world takes that file', async () => {
  vi.resetModules()
  packs = await import('../../src/world/terrain/pbrTerrainPacks')
  packs.fetchTerrainPbrPackAhead('desert', 'low')
  await settled()
  packs.attachTerrainPbrRenderer({} as THREE.WebGPURenderer)
  packs.setResidentTerrainPbrPack('desert')
  asked[0].arrive()
  await packs.terrainPbrPackForEntry()
  expect(asked.map(a => a.id)).toEqual(['desert'])
  expect(packs.terrainPbrStats('desert')?.ready).toBe(true)
})

it('ends the first world\'s file when a second is chosen, and can ask for it again later', async () => {
  packs.fetchTerrainPbrPackAhead('volcanic')
  await settled()
  packs.fetchTerrainPbrPackAhead('mars')
  await vi.waitFor(() => { expect(asked).toHaveLength(2) })
  expect(asked[0].signal.aborted).toBe(true)
  asked[1].arrive()
  packs.setResidentTerrainPbrPack('mars')
  await packs.terrainPbrPackForEntry()
  expect(packs.terrainPbrStats('mars')?.ready).toBe(true)

  packs.setResidentTerrainPbrPack('volcanic')
  await vi.waitFor(() => { expect(asked.map(a => a.id)).toEqual(['volcanic', 'mars', 'volcanic']) })
  expect(packs.pbrRocksActive('volcanic')).toBe(true)
})

it('asks again for a world chosen, changed for another, and chosen straight back', async () => {
  packs.fetchTerrainPbrPackAhead('volcanic')
  packs.fetchTerrainPbrPackAhead('mars')
  packs.fetchTerrainPbrPackAhead('volcanic')
  await vi.waitFor(() => { expect(asked.filter(a => !a.signal.aborted).map(a => a.id)).toEqual(['volcanic']) })
  asked.at(-1)!.arrive()
  await packs.terrainPbrPackForEntry()
  expect(packs.terrainPbrStats('volcanic')?.ready).toBe(true)
})

/** Everything else is ready: the entry waits for its ground, whose file comes `ms` from now. */
async function enterWithFileAfter(ms: number) {
  packs.fetchTerrainPbrPackAhead('volcanic')
  await settled()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let entered = false
  void packs.terrainPbrPackForEntry().then(() => { entered = true })
  setTimeout(() => asked[0].arrive(), ms)
  return { entered: () => entered }
}

it('waits for a file that comes half a second after everything else', async () => {
  const entry = await enterWithFileAfter(500)
  await vi.advanceTimersByTimeAsync(490)
  expect(entry.entered()).toBe(false)
  await vi.advanceTimersByTimeAsync(20)
  expect(entry.entered()).toBe(true)
  expect(packs.terrainPbrStats('volcanic')?.ready).toBe(true)
  expect(packs.terrainPbrPackReady('volcanic').value).toBe(1)
})

it.each(['alpine', 'mire', 'tropic', 'mars', 'desert', 'volcanic'] as const)(
  'enters %s after one second, then fades in its file through the same bindings', async id => {
    const { groundReportLine } = await import('../../src/core/groundReport')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    packs.fetchTerrainPbrPackAhead(id)
    packs.setResidentTerrainPbrPack(id)
    await settled()
    const node = packs.terrainPbrPackNode(id), weight = packs.terrainPbrPackReady(id)
    const changed = vi.fn()
    packs.onTerrainPbrStateChange(changed)
    const entered = vi.fn()
    const beforeWait = performance.now()
    void packs.terrainPbrPackForEntry().then(entered)
    await vi.advanceTimersByTimeAsync(999)
    expect(entered).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(entered).toHaveBeenCalledOnce()
    expect(groundReportLine()).toContain('still coming')
    expect(weight.value).toBe(0)
    const photo = asked[0].arrive()
    await packs.ensureTerrainPbrPackLoaded(id)
    expect(packs.terrainPbrPackNode(id)).toBe(node)
    expect(node.value).toBe(photo)
    expect(groundReportLine()).toContain(id + ' photographs, arrived ' + ((beforeWait + 1000) / 1000).toFixed(1) + ' s')
    for (const expected of [0, 0.5, 1]) {
      weight.update()
      expect(weight.value).toBeCloseTo(expected)
      await vi.advanceTimersByTimeAsync(750)
    }
    expect(changed).not.toHaveBeenCalled()
    expect(packs.pbrRocksActive(id)).toBe(true)
    expect(asked).toHaveLength(1)
  },
)

it('retries four times at the requested intervals, then reports the last error without rebuilding', async () => {
  const { groundReportLine } = await import('../../src/core/groundReport')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  packs.fetchTerrainPbrPackAhead('volcanic')
  await settled()
  vi.useFakeTimers()
  const changed = vi.fn()
  packs.onTerrainPbrStateChange(changed)
  for (const [i, ms] of [2000, 5000, 15000, 30000].entries()) {
    asked[i].fail()
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(asked).toHaveLength(i + 1)
    expect(groundReportLine()).toContain('still coming')
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(asked).toHaveLength(i + 2))
  }
  asked[4].fail()
  await vi.advanceTimersByTimeAsync(60000)
  await packs.ensureTerrainPbrPackLoaded('volcanic')
  expect(asked).toHaveLength(5)
  expect(groundReportLine()).toContain('failed (Error: no such file)')
  expect(changed).not.toHaveBeenCalled()
  expect(packs.terrainPbrPackReady('volcanic').value).toBe(0)
})

it('cancels a pending retry on departure and lets the new world take its own file', async () => {
  packs.fetchTerrainPbrPackAhead('volcanic')
  await settled()
  vi.useFakeTimers()
  asked[0].fail()
  await vi.advanceTimersByTimeAsync(1000)
  packs.setResidentTerrainPbrPack('mire')
  await vi.waitFor(() => expect(asked).toHaveLength(2))
  const next = asked[1].arrive()
  await packs.ensureTerrainPbrPackLoaded('mire')
  await vi.advanceTimersByTimeAsync(60000)
  expect(asked.map(a => a.id)).toEqual(['volcanic', 'mire'])
  expect(packs.terrainPbrPackNode('mire').value).toBe(next)
})

it('reopens the same world with a fresh request after going back on hold', async () => {
  const first = packs.terrainPbrPackForEntry()
  await settled()
  packs.holdTerrainPbrPacks()
  await first
  const reopened = packs.terrainPbrPackForEntry()
  await vi.waitFor(() => expect(asked).toHaveLength(2))
  expect(asked[0].signal.aborted).toBe(true)
  const photo = asked[1].arrive()
  await reopened
  expect(packs.terrainPbrPackNode('volcanic').value).toBe(photo)
  expect(packs.terrainPbrPackReady('volcanic').value).toBe(1)
})

it('replaces a pending file for a different profile only on the next entry', async () => {
  const { params } = await import('../../shared/params')
  params.set('gfx.profile', 2)
  packs.fetchTerrainPbrPackAhead('volcanic')
  await settled()
  const stale = asked[0].arrive()
  const dispose = vi.spyOn(stale, 'dispose')
  params.set('gfx.profile', 1)
  expect(asked[0].signal.aborted).toBe(false)
  const next = packs.terrainPbrPackForEntry()
  await vi.waitFor(() => expect(asked.map(a => a.tier)).toEqual(['desktop', 'mobile']))
  const phone = asked[1].arrive()
  await next
  expect(dispose).toHaveBeenCalledOnce()
  expect(packs.terrainPbrPackNode('volcanic').value).toBe(phone)
})

it('releases a prefetched texture if the room chooses a different world before installation', async () => {
  packs.fetchTerrainPbrPackAhead('desert')
  await settled()
  const discard = vi.spyOn(asked[0].arrive(), 'dispose')
  packs.fetchTerrainPbrPackAhead(null)
  await vi.waitFor(() => expect(discard).toHaveBeenCalledOnce())
})
