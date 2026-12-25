/**
 * The ground pack of the world a player has just chosen (#926).
 *
 * The bugs this catches: the entry waits for a whole download because it started only after the
 * ground was built; a player on a slow line pays for two worlds' files; or a file that comes late
 * changes the ground, and builds its shader again, while they are driving.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

interface Asked { id: string; signal: AbortSignal; arrive(): void }
const asked = vi.hoisted(() => [] as Asked[])
vi.mock('../../src/world/terrain/pbrTerrainPackLoad', () => ({
  fetchAndTranscodeTerrainPack: (id: string, _tier: string, _renderer: unknown, signal: AbortSignal) => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    signal.addEventListener('abort', () => reject(signal.reason))
    asked.push({ id, signal, arrive: () => resolve({ texture: new THREE.CompressedArrayTexture([], 4, 4, 8, THREE.RGBA_ASTC_4x4_Format), url: id, wireBytes: 1, fetchMs: 0, transcodeMs: 0, totalMs: 0 }) })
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
  const seen = packs.pbrPackVersion('volcanic')
  let entered = false
  void packs.terrainPbrPackForEntry().then(() => { entered = true })
  setTimeout(() => asked[0].arrive(), ms)
  return { seen, entered: () => entered }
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

it('lets the player in without a file that comes a second and a half after everything else, for the whole visit', async () => {
  const entry = await enterWithFileAfter(1500)
  await vi.advanceTimersByTimeAsync(1400)
  expect(entry.entered()).toBe(true)
  await vi.advanceTimersByTimeAsync(5000)
  // The version decides the ground's shader, the other whether its photographs show.
  expect(packs.pbrPackVersion('volcanic')).toBe(entry.seen)
  expect(packs.terrainPbrPackReady('volcanic').value).toBe(0)
  vi.useRealTimers()

  // The next entry has them.
  packs.fetchTerrainPbrPackAhead('volcanic')
  await vi.waitFor(() => { expect(asked).toHaveLength(2) })
  asked[1].arrive()
  await packs.terrainPbrPackForEntry()
  expect(packs.terrainPbrStats('volcanic')?.ready).toBe(true)
})
