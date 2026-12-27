/**
 * The ground pack of the world a player has just chosen (#926).
 *
 * The bugs this catches: the entry waits for a whole download because it started only after the
 * ground was built; a player on a slow line pays for two worlds' files; a file that comes late
 * changes the ground, and builds its shader again, while they are driving; or Alpine, which has no
 * ground under its photographs, is driven in flat stand-in colours for a whole visit; or the shaders
 * of one slow visit are remembered as the ones this world always needs (#904).
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

interface Asked { id: string; signal: AbortSignal; arrive(): void; fail(): void }
const asked = vi.hoisted(() => [] as Asked[])
vi.mock('../../src/world/terrain/pbrTerrainPackLoad', () => ({
  fetchAndTranscodeTerrainPack: (id: string, _tier: string, _renderer: unknown, signal: AbortSignal) => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    signal.addEventListener('abort', () => reject(signal.reason))
    asked.push({ id, signal, fail: () => reject(new Error('no such file')), arrive: () => resolve({ texture: new THREE.CompressedArrayTexture([], 4, 4, 8, THREE.RGBA_ASTC_4x4_Format), url: id, wireBytes: 1, fetchMs: 0, transcodeMs: 0, totalMs: 0 }) })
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
  // Its ground shader is the same with and without them.
  expect(packs.groundGeneratedForVisit()).toBe(false)
  vi.useRealTimers()

  // The next entry has them.
  packs.fetchTerrainPbrPackAhead('volcanic')
  await vi.waitFor(() => { expect(asked).toHaveLength(2) })
  asked[1].arrive()
  await packs.terrainPbrPackForEntry()
  expect(packs.terrainPbrStats('volcanic')?.ready).toBe(true)
})

it('drives Alpine on its generated ground when its file is late, and with its photographs at the next entry', async () => {
  const { groundReportLine } = await import('../../src/core/groundReport')
  packs.fetchTerrainPbrPackAhead('alpine')
  packs.setResidentTerrainPbrPack('alpine')
  await settled()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const told: boolean[] = []
  packs.onTerrainPbrStateChange(() => { told.push(packs.pbrRocksActive('alpine')) })
  expect(packs.pbrRocksActive('alpine')).toBe(true)
  let entered = false
  void packs.terrainPbrPackForEntry().then(() => { entered = true })
  await vi.advanceTimersByTimeAsync(1100)
  // The ground is told before the entry goes on to ask for its shader.
  expect({ entered, told }).toEqual({ entered: true, told: [false] })
  expect(groundReportLine()).toContain('generated for this visit; the alpine photographs came too late')
  // The file landing in play changes nothing.
  asked[0].arrive()
  await vi.advanceTimersByTimeAsync(100)
  expect(packs.pbrRocksActive('alpine')).toBe(false)
  expect(packs.groundGeneratedForVisit()).toBe(true)
  vi.useRealTimers()

  packs.fetchTerrainPbrPackAhead('alpine')
  await vi.waitFor(() => { expect(asked).toHaveLength(2) })
  asked[1].arrive()
  await packs.terrainPbrPackForEntry()
  expect(told).toEqual([false, true])
  expect(packs.groundGeneratedForVisit()).toBe(false)
  expect(packs.terrainPbrStats('alpine')?.ready).toBe(true)
  expect(groundReportLine()).toContain('alpine photographs')
})

it('gives Alpine its photographs again after a late visit and another world between', async () => {
  packs.fetchTerrainPbrPackAhead('alpine')
  packs.setResidentTerrainPbrPack('alpine')
  await settled()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  void packs.terrainPbrPackForEntry()
  await vi.advanceTimersByTimeAsync(1100)
  vi.useRealTimers()
  packs.fetchTerrainPbrPackAhead(null)
  packs.setResidentTerrainPbrPack(null)
  await packs.terrainPbrPackForEntry()
  expect(packs.pbrRocksActive('alpine')).toBe(true)
})

it('tells a visit whose file failed from one where the player has the photographs switched off', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  packs.fetchTerrainPbrPackAhead('volcanic')
  await settled()
  asked[0].fail()
  await packs.terrainPbrPackForEntry()
  expect(packs.pbrRocksActive('volcanic')).toBe(false)
  expect(packs.groundGeneratedForVisit()).toBe(true)

  const { params } = await import('../../shared/params')
  params.set(packs.terrainPbrRocks.def.id, 0)
  expect(packs.groundGeneratedForVisit()).toBe(false)
})
