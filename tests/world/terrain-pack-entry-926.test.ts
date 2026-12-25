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
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('asks for the chosen world\'s file at the tap, before its ground is built, and only once', async () => {
  packs.fetchTerrainPbrPackAhead('tropic')
  await settled()
  asked[0].arrive()
  packs.setResidentTerrainPbrPack('tropic')
  await packs.terrainPbrPackForEntry()
  expect(asked.map(a => a.id)).toEqual(['tropic'])
  expect(packs.terrainPbrStats('tropic')?.ready).toBe(true)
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

it('leaves a file that is too late out of the visit, and the next entry asks again', async () => {
  packs.fetchTerrainPbrPackAhead('volcanic')
  await settled()
  await packs.terrainPbrPackForEntry(performance.now() - 60_000)
  const seen = packs.pbrPackVersion('volcanic')
  asked[0].arrive()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(packs.pbrPackVersion('volcanic')).toBe(seen)

  packs.fetchTerrainPbrPackAhead('volcanic')
  await vi.waitFor(() => { expect(asked).toHaveLength(2) })
  asked[1].arrive()
  await packs.terrainPbrPackForEntry()
  expect(packs.terrainPbrStats('volcanic')?.ready).toBe(true)
})
